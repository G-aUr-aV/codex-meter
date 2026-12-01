"""Passive numeric accounting. No network code and no raw-content persistence."""
import argparse
from collections import deque
import datetime as dt
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import stat
import time
from zoneinfo import ZoneInfo

from pricing import load_catalog

try:
    from compression import zstd
except ImportError:
    zstd = None

FIELDS = ('input_tokens', 'cached_input_tokens', 'cache_write_input_tokens',
          'output_tokens', 'reasoning_output_tokens', 'total_tokens')
SAME_EVENT_TOKENS = ' AND '.join(f'events.{key}=excluded.{key}' for key in FIELDS)
MAX_LINE = 4 * 1024 * 1024
MAX_SCAN = 16 * 1024 * 1024
FILE_PREFIX_BYTES = 4096
ARCHIVE_WINDOW_LOG_MAX = 25
MAX_USAGE_EVENTS = 10000
SCAN_VERSION = 4
ROLLOUT_ID = r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
ROLLOUT_NAME = re.compile(
    rf'rollout-\d{{4}}-\d{{2}}-\d{{2}}T\d{{2}}-\d{{2}}-\d{{2}}-'
    rf'({ROLLOUT_ID})(?:_{ROLLOUT_ID})?\.jsonl(?:\.zst)?'
)
TIERS = {'default': 'standard', 'standard': 'standard', 'priority': 'fast',
         'fast': 'fast', 'flex': 'flex', 'batch': 'batch', 'ultrafast': 'ultrafast'}
EFFORTS = {'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'minimal', 'none'}
DEFAULT_RATE_TIERS = {'standard': 1, 'fast': 2, 'flex': .5, 'batch': .5}


def counters(value):
    if not isinstance(value, dict):
        return None
    out = {}
    for key in FIELDS:
        n = value.get(key, 0)
        if type(n) is not int or not 0 <= n <= 10**12:
            return None
        out[key] = n
    if (out['cached_input_tokens'] + out['cache_write_input_tokens'] > out['input_tokens']
            or out['reasoning_output_tokens'] > out['output_tokens']
            or out['total_tokens'] != out['input_tokens'] + out['output_tokens']):
        return None
    return out


def timestamp(value):
    try:
        parsed = dt.datetime.fromisoformat(value.replace('Z', '+00:00'))
        if parsed.tzinfo is None:
            return None
        n = parsed.timestamp()
        return n if 1577836800 <= n <= time.time() + 86400 else None
    except (ValueError, TypeError, AttributeError, OverflowError):
        return None


def price(tokens, model, tier, rates, legacy=False, at=None):
    row = rates['models'].get(model)
    # Unknown routing aliases and legacy batches must never acquire invented prices.
    if not row or legacy:
        return None
    multiplier = row.get('tiers', DEFAULT_RATE_TIERS).get(tier)
    if multiplier is None or ('write' not in row and tokens['cache_write_input_tokens']):
        return None
    if tier == 'ultrafast' and (promo := row.get('ultrafast_promo')):
        if at is None:
            return None
        if at < dt.datetime.fromisoformat(promo['until'].replace('Z', '+00:00')).timestamp():
            multiplier = promo['multiplier']
    long = 'long_threshold' in row and tokens['input_tokens'] > row['long_threshold']
    im = row['long_input'] if long else 1
    cm = row.get('long_cached', im) if long else 1
    om = row['long_output'] if long else 1
    plain = tokens['input_tokens'] - tokens['cached_input_tokens'] - tokens['cache_write_input_tokens']
    return round(multiplier * (plain * row['input'] * im
                 + tokens['cached_input_tokens'] * row['cached'] * cm
                 + tokens['cache_write_input_tokens'] * row.get('write', 0) * im
                 + tokens['output_tokens'] * row['output'] * om) / 1_000_000, 10)


def empty():
    return {**{k: 0 for k in FIELDS}, 'requests': 0, 'pricedRequests': 0,
            'unpricedRequests': 0, 'costUSD': 0.0, 'legacyRequests': 0}


def add(bucket, row):
    for k in FIELDS:
        bucket[k] += row[k]
    bucket['requests'] += 1
    bucket['legacyRequests'] += row['kind'] == 'legacy'
    if row['cost'] is None:
        bucket['unpricedRequests'] += 1
    else:
        bucket['pricedRequests'] += 1
        bucket['costUSD'] = round(bucket['costUSD'] + row['cost'], 10)


class Archive:
    def __init__(self, key, signature, source):
        self.key = key
        self.signature = signature
        self.raw = os.fdopen(os.dup(source.fileno()), 'rb')
        try:
            self.stream = zstd.ZstdFile(self.raw, options={
                zstd.DecompressionParameter.window_log_max: ARCHIVE_WINDOW_LOG_MAX,
            })
        except Exception:
            self.raw.close()
            raise

    def close(self):
        self.stream.close()
        self.raw.close()


class Collector:
    def __init__(self, roots, state, output, pricing, timezone='Asia/Kolkata'):
        self.roots = [Path(p) for p in roots]
        self.state_dir = Path(state)
        self.state_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.output = Path(output)
        self.output.parent.mkdir(parents=True, exist_ok=True)
        secret = self.state_dir / 'identity.key'
        if not secret.exists():
            fd = os.open(secret, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, 'wb') as f:
                f.write(secrets.token_bytes(32))
        self.key = secret.read_bytes()
        self.pricing = Path(pricing)
        self.rates = load_catalog(self.pricing)
        self.zone = ZoneInfo(timezone)
        self.archive = None
        self.db = sqlite3.connect(self.state_dir / 'ledger.sqlite')
        self.db.row_factory = sqlite3.Row
        self.db.executescript('''
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, cursor INTEGER, state TEXT);
            CREATE TABLE IF NOT EXISTS events (
              id TEXT PRIMARY KEY, sid TEXT, tid TEXT, ts REAL, model TEXT, tier TEXT,
              effort TEXT, role TEXT, kind TEXT, input_tokens INTEGER,
              cached_input_tokens INTEGER, cache_write_input_tokens INTEGER,
              output_tokens INTEGER, reasoning_output_tokens INTEGER, total_tokens INTEGER,
              cost REAL, legacy_verified INTEGER NOT NULL DEFAULT 0);
            CREATE INDEX IF NOT EXISTS event_turn ON events(sid,tid,kind);
            CREATE TABLE IF NOT EXISTS turns (id TEXT PRIMARY KEY, started REAL, ended REAL);
            CREATE TABLE IF NOT EXISTS tools (id TEXT PRIMARY KEY, tid TEXT);
        ''')
        if 'legacy_verified' not in {row['name'] for row in self.db.execute('PRAGMA table_info(events)')}:
            self.db.execute('ALTER TABLE events ADD COLUMN legacy_verified INTEGER NOT NULL DEFAULT 0')
        self.db.execute("""CREATE INDEX IF NOT EXISTS unverified_legacy_at ON events(ts)
            WHERE kind='legacy' AND legacy_verified=0""")

    def ident(self, value):
        return hmac.new(self.key, str(value).encode(), hashlib.sha256).hexdigest()[:24]

    def rollout_sid(self, name):
        match = ROLLOUT_NAME.fullmatch(name)
        return self.ident('session:' + match[1]) if match else None

    def initial(self, fkey):
        return {'sid': fkey, 'tid': self.ident(fkey + 'unassigned'), 'model': 'unknown',
                'tier': 'unknown', 'effort': 'unknown', 'role': 'Codex', 'created': 0,
                'own': False, 'has_meta': False, 'total': {k: 0 for k in FIELDS}, 'invalid': 0,
                'oversized': 0, 'resets': 0, 'dropping': False, 'started': False}

    def safe_files(self, suffix='.jsonl'):
        # All traversal is fd-relative; symlink components and non-regular files are rejected.
        for root in self.roots:
            try:
                fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            except OSError:
                continue
            try:
                yield from self.walk(fd, 0, suffix)
            finally:
                os.close(fd)

    def walk(self, fd, depth, suffix):
        if depth > 6:
            return
        with os.scandir(fd) as scan:
            entries = sorted(scan, key=lambda e: e.name)
        for e in entries:
            if e.is_symlink():
                continue
            if e.is_dir(follow_symlinks=False):
                try:
                    sub = os.open(e.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
                except OSError:
                    continue
                try:
                    yield from self.walk(sub, depth + 1, suffix)
                finally:
                    os.close(sub)
            elif e.name.endswith(suffix) and e.is_file(follow_symlinks=False):
                try:
                    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | getattr(os, 'O_NOATIME', 0)
                    source = os.open(e.name, flags, dir_fd=fd)
                    s = os.fstat(source)
                    if not stat.S_ISREG(s.st_mode) or s.st_nlink != 1:
                        os.close(source)
                        continue
                except OSError:
                    continue
                yield source, s, e.name

    def event(self, r, state):
        p = r.get('payload')
        if not isinstance(p, dict):
            return
        typ = r.get('type')
        event = p.get('type') if typ == 'event_msg' else typ
        ts = timestamp(r.get('timestamp'))
        if typ == 'session_meta':
            sid = p.get('id') or p.get('session_id')
            if not isinstance(sid, str) or len(sid) > 200:
                return
            state['metadataSid'] = self.ident('session:' + sid)
            # The rollout identifies the thread. A resumed rollout may record a separate session ID.
            state['sid'] = state.get('rolloutSid') or state['metadataSid']
            state['has_meta'] = True
            state['created'] = timestamp(p.get('timestamp')) or ts or 0
            state['tid'] = self.ident(state['sid'] + ':unassigned')
            state['role'] = 'Agent' if isinstance(p.get('source'), dict) else 'Codex'
            state['own'] = False
            state['started'] = False
            state.update(model='unknown', tier='unknown', effort='unknown')
            state.pop('copiedTurn', None)
            return
        if not state.get('has_meta'):
            return
        if ts is None:
            return
        if event == 'task_started':
            # Parent history prefixes have timestamps older than the child's session creation.
            if ts + .001 < state['created']:
                return
            state['own'] = True
            state['started'] = True
            tid = p.get('turn_id')
            if isinstance(tid, str) and len(tid) <= 200:
                state['tid'] = self.ident(state['sid'] + ':' + tid)
            self.db.execute('INSERT INTO turns VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET started=min(started,excluded.started)',
                            (state['tid'], ts, ts))
        if typ == 'turn_context' and ts + .001 >= state['created']:
            state['own'] = True
            if isinstance(p.get('turn_id'), str):
                state['tid'] = self.ident(state['sid'] + ':' + p['turn_id'][:200])
            model = p.get('model')
            state['model'] = model if isinstance(model, str) and (
                model in self.rates['models'] or model == 'codex-auto-review') else 'unknown'
            state['effort'] = p.get('effort') if p.get('effort') in EFFORTS else 'unknown'
            if state['model'] == 'codex-auto-review':
                state['role'] = 'Review'
        if event == 'thread_settings_applied' and ts + .001 >= state['created']:
            thread = p.get('thread_id')
            settings = p.get('thread_settings')
            if isinstance(settings, dict) and (thread is None or (
                    isinstance(thread, str) and self.ident('session:' + thread) == state['sid'])):
                tier = settings.get('service_tier')
                state['tier'] = TIERS.get(tier, 'unknown') if isinstance(tier, str) else 'unknown'
        if event == 'token_count':
            info = p.get('info')
            if info is None:
                return  # Codex also emits status-only token_count events.
            if not isinstance(info, dict):
                state['invalid'] += 1
                return
            current = counters(info.get('total_token_usage'))
            if not current:
                state['invalid'] += 1
                return
            previous = state['total']
            state['total'] = current
            if not state['own'] or ts + .001 < state['created']:
                return
            if current == previous:
                return
            if any(current[k] < previous[k] for k in FIELDS):
                state['resets'] += 1
                return  # Fail conservatively on ambiguous resets; structured records still count.
            delta = counters({k: current[k] - previous[k] for k in FIELDS})
            if not delta or not delta['total_tokens']:
                return
            identity = ':' + str(ts) + ':' + json.dumps(current, sort_keys=True)
            event_id = self.ident('legacy:' + state['sid'] + identity)
            if state['metadataSid'] != state['sid']:
                old_id = self.ident('legacy:' + state['metadataSid'] + identity)
                self.db.execute("DELETE FROM events WHERE id=? AND kind='legacy'", (old_id,))
            if state['tid'] == state.get('copiedTurn'):
                return
            last = counters(info.get('last_token_usage'))
            if not state['started'] and not previous['total_tokens'] and last and last != current:
                # A resumed thread can log its starting balance before its first task.
                self.db.execute("DELETE FROM events WHERE id=? AND kind='legacy'", (event_id,))
                return
            self.insert(event_id, state, ts, delta, 'legacy', legacy=True)
            if state.get('rolloutSid') == state['sid']:
                self.reconcile_legacy(event_id, state['sid'], ts, delta, identity)
        if event == 'token_usage_record' and state['own'] and ts + .001 >= state['created']:
            thread = p.get('thread_id')
            tid = p.get('turn_id')
            active = dict(state)
            if isinstance(tid, str):
                active['tid'] = self.ident(state['sid'] + ':' + tid[:200])
            if isinstance(thread, str) and self.ident('session:' + thread) != state['sid']:
                if isinstance(tid, str):
                    state['copiedTurn'] = active['tid']
                    self.clear_legacy(state['sid'], active['tid'])
                return  # A structured response in copied history belongs to its source thread.
            usage = counters(p.get('usage'))
            rid = p.get('response_id')
            # Response IDs are opaque. The input line is bounded before parsing,
            # and the ledger stores only a fixed-size keyed hash.
            if not usage or not isinstance(rid, str) or not rid:
                state['invalid'] += 1
                return
            self.insert(self.ident('response:' + rid), active, ts, usage, 'request',
                        owned=isinstance(thread, str))
        if state['own']:
            self.db.execute('INSERT INTO turns VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET ended=max(ended,excluded.ended)',
                            (state['tid'], ts, ts))
            item = p if typ in {'response_item', 'item_completed'} else None
            if isinstance(item, dict) and isinstance(item.get('item'), dict):
                item = item['item']
            tool = typ in {'function_call', 'custom_tool_call'} or (item and item.get('type') in {'function_call', 'custom_tool_call'})
            if tool:
                call = (item or p).get('call_id') or (item or p).get('id') or str(ts)
                self.db.execute('INSERT OR IGNORE INTO tools VALUES(?,?)',
                                (self.ident(state['sid'] + ':tool:' + str(call)[:300]), state['tid']))

    def insert(self, eid, state, ts, usage, kind, legacy=False, owned=False):
        cost = price(usage, state['model'], state['tier'], self.rates, legacy, at=ts)
        if owned:
            self.reassign_response(eid, state, ts, usage, cost)
        # Replay uses newly established model or tier evidence without repricing unchanged events.
        self.db.execute(f'''INSERT INTO events VALUES({','.join('?' for _ in range(17))})
            ON CONFLICT(id) DO UPDATE SET model=excluded.model, tier=excluded.tier, cost=excluded.cost
            WHERE events.sid=excluded.sid AND events.tid=excluded.tid AND events.ts=excluded.ts
              AND events.kind=excluded.kind AND {SAME_EVENT_TOKENS}
              AND (events.model=excluded.model OR (events.model='unknown' AND excluded.model<>'unknown'))
              AND (events.tier=excluded.tier OR (events.tier='unknown' AND excluded.tier<>'unknown'))
              AND (events.model<>excluded.model OR events.tier<>excluded.tier)''',
            (eid, state['sid'], state['tid'], ts, state['model'], state['tier'],
             state['effort'], state['role'], kind, *(usage[k] for k in FIELDS), cost, 0))

    def reconcile_legacy(self, eid, sid, ts, usage, identity):
        # A retained rollout can prove an older row used the wrong session ID.
        # Its timestamp, cumulative counters and every stored token delta must match.
        match = ' AND '.join(f'{key}=?' for key in FIELDS)
        values = (ts, *(usage[key] for key in FIELDS))
        self.db.execute(f"""UPDATE events SET legacy_verified=1
            WHERE id=? AND kind='legacy' AND legacy_verified=0 AND ts=? AND {match}""",
            (eid, *values))
        duplicates = self.db.execute(f"""SELECT id, sid FROM events
            WHERE kind='legacy' AND legacy_verified=0 AND ts=? AND {match} AND sid<>?""",
            (*values, sid)).fetchall()
        for old in duplicates:
            if old['id'] == self.ident('legacy:' + old['sid'] + identity):
                self.db.execute('DELETE FROM events WHERE id=?', (old['id'],))

    def reassign_response(self, eid, state, ts, usage, cost):
        # Earlier versions could keep the first copy of a response under a fork.
        match = ' AND '.join(f'{k}=?' for k in FIELDS)
        original = self.db.execute(f"""SELECT sid, tid FROM events
            WHERE id=? AND kind='request' AND sid<>? AND ts=? AND {match}""",
            (eid, state['sid'], ts, *(usage[k] for k in FIELDS))).fetchone()
        if original is None:
            return
        # These fallback rows were already hidden by structured usage in the copied turn.
        self.clear_legacy(original['sid'], original['tid'])
        self.db.execute("""UPDATE events SET sid=?, tid=?, model=?, tier=?, effort=?, role=?, cost=?
            WHERE id=?""", (state['sid'], state['tid'], state['model'], state['tier'],
                            state['effort'], state['role'], cost, eid))

    def clear_legacy(self, sid, tid):
        self.db.execute("DELETE FROM events WHERE sid=? AND tid=? AND kind='legacy'", (sid, tid))

    def fresh_file(self, key, model_catalog, rollout_sid):
        state = self.initial(key)
        state.update(modelCatalog=model_catalog, scanVersion=SCAN_VERSION, rolloutSid=rollout_sid)
        return state

    def file_state(self, key, model_catalog, rollout_sid, signature=None):
        self.active_files.add(key)
        previous = self.db.execute('SELECT cursor,state FROM files WHERE id=?', (key,)).fetchone()
        if previous:
            state = json.loads(previous['state'])
            current_schema = (state.get('modelCatalog') == model_catalog
                              and state.get('scanVersion') == SCAN_VERSION
                              and state.get('rolloutSid') == rollout_sid)
            # A model catalog change cannot repair an unchanged failed archive.
            failed = state.get('archiveStatus') == 'failed'
            if state.get('archiveSignature') == signature and (current_schema or failed):
                return previous['cursor'], state
        state = self.fresh_file(key, model_catalog, rollout_sid)
        if signature is not None:
            state['archiveSignature'] = signature
        return 0, state

    def save_file(self, key, cursor, state):
        self.db.execute('INSERT OR REPLACE INTO files VALUES(?,?,?)', (key, cursor, json.dumps(state)))

    def prefix(self, fd, length):
        data = os.pread(fd, length, 0)
        return hmac.digest(self.key, data, 'sha256').hex()

    def read_lines(self, source, cursor, state, allowance, archived=False):
        consumed = 0
        while allowance > consumed:
            offset = source.tell()
            line = source.readline(MAX_LINE + 1)
            if not line:
                return cursor, consumed, True
            complete_line = line.endswith(b'\n')
            if state['dropping']:
                state['dropping'] = not complete_line
            elif len(line) > MAX_LINE:
                state['oversized'] += 1
                state['dropping'] = not complete_line
            elif not complete_line and not archived:
                break  # An active writer's incomplete last line is retried next scan.
            else:
                try:
                    row = json.loads(line)
                    if isinstance(row, dict):
                        self.event(row, state)
                except (ValueError, TypeError, KeyError, OverflowError, RecursionError):
                    state['invalid'] += 1
            cursor = source.tell()
            consumed += cursor - offset
        return cursor, consumed, False

    def scan_plain(self, model_catalog, remaining):
        files = lag = 0
        for fd, info, name in self.safe_files():
            files += 1
            key = self.ident(f'{info.st_dev}:{info.st_ino}')
            rollout_sid = self.rollout_sid(name)
            cursor, state = self.file_state(key, model_catalog, rollout_sid)
            try:
                with os.fdopen(fd, 'rb') as source:
                    length = state.get('prefixLength', 0)
                    replaced = cursor and (not length or self.prefix(fd, length) != state.get('prefixHash'))
                    truncated = info.st_size < cursor
                    if replaced or truncated:
                        cursor, state = 0, self.fresh_file(key, model_catalog, rollout_sid)
                        state['resets'] = int(truncated)
                    source.seek(cursor)
                    cursor, consumed, _ = self.read_lines(source, cursor, state, min(2 * 1024 * 1024, remaining))
                    length = min(cursor, FILE_PREFIX_BYTES)
                    if length > state.get('prefixLength', 0):
                        state.update(prefixLength=length, prefixHash=self.prefix(fd, length))
                    remaining = max(0, remaining - consumed)
            except OSError:
                state['invalid'] += 1
            lag += max(0, info.st_size - cursor)
            self.save_file(key, cursor, state)
        return files, lag, remaining

    @staticmethod
    def archive_signature(info):
        return [info.st_size, info.st_mtime_ns, info.st_ctime_ns]

    def close_archive(self):
        if self.archive:
            self.archive.close()
            self.archive = None

    def scan_archive(self, source, key, signature, cursor, state, remaining):
        self.db.execute('SAVEPOINT archive_scan')
        try:
            if not self.archive:
                self.archive = Archive(key, signature, source)
                if self.archive.stream.seek(cursor) != cursor:
                    raise EOFError('Archive ended before saved cursor')
            cursor, consumed, finished = self.read_lines(self.archive.stream, cursor, state, remaining, archived=True)
            if signature != self.archive_signature(os.fstat(source.fileno())):
                self.db.execute('ROLLBACK TO archive_scan')
                self.close_archive()
                return None, consumed
            status = 'completed' if finished else None
            if finished:
                self.close_archive()
            state['archiveStatus'] = status
            self.save_file(key, cursor, state)
            return status, consumed
        except (OSError, EOFError, zstd.ZstdError):
            self.db.execute('ROLLBACK TO archive_scan')
            self.close_archive()
            if signature != self.archive_signature(os.fstat(source.fileno())):
                return None, remaining
            # Retain numeric usage already committed and mark this archive incomplete.
            self.save_file(key, 0, {**self.initial(key), 'archiveSignature': signature, 'archiveStatus': 'failed'})
            return 'failed', remaining
        finally:
            self.db.execute('RELEASE archive_scan')

    def scan_archives(self, model_catalog, remaining):
        coverage = {'compressedFiles': 0, 'compressedFilesCompleted': 0,
                    'compressedFilesFailed': 0, 'unsupportedFiles': 0}
        lag = 0
        seen = set()
        for fd, info, name in self.safe_files('.jsonl.zst'):
            with os.fdopen(fd, 'rb') as source:
                coverage['compressedFiles'] += 1
                if zstd is None:
                    coverage['unsupportedFiles'] += 1
                    continue
                key = self.ident(f'zstd:{info.st_dev}:{info.st_ino}')
                seen.add(key)
                signature = self.archive_signature(info)
                cursor, state = self.file_state(key, model_catalog, self.rollout_sid(name), signature)
                status = state.get('archiveStatus')
                if self.archive and self.archive.key == key:
                    if self.archive.signature != signature or self.archive.stream.tell() != cursor:
                        self.close_archive()
                if not status and remaining and (not self.archive or self.archive.key == key):
                    status, consumed = self.scan_archive(source, key, signature, cursor, state, remaining)
                    remaining = max(0, remaining - consumed)
                if status == 'completed':
                    coverage['compressedFilesCompleted'] += 1
                elif status == 'failed':
                    coverage['compressedFilesFailed'] += 1
                else:
                    lag += max(1, info.st_size)
        if self.archive and self.archive.key not in seen:
            self.close_archive()
        return coverage, lag

    def scan(self):
        self.active_files = set()
        start = time.monotonic()
        self.rates = load_catalog(self.pricing)
        model_catalog = hashlib.sha256(json.dumps(sorted(self.rates['models'])).encode()).hexdigest()
        files, lag, remaining = self.scan_plain(model_catalog, MAX_SCAN)
        archives, archive_lag = self.scan_archives(model_catalog, remaining)
        lag += archive_lag
        files += archives['compressedFiles']
        self.db.commit()
        self.publish(files, lag, round((time.monotonic() - start) * 1000), archives)
        return lag

    def publish(self, files, lag, duration, archives):
        rows = self.db.execute('''SELECT e.* FROM events e WHERE kind='request' OR
             NOT EXISTS(SELECT 1 FROM events q WHERE q.sid=e.sid AND q.tid=e.tid AND q.kind='request') ORDER BY ts''')
        total = empty()
        usage_events = deque(maxlen=MAX_USAGE_EVENTS)
        days, models, sessions, turns = {}, {}, {}, {}
        last = None
        for row in rows:
            add(total, row)
            usage_events.append({'at': row['ts'], 'session': row['sid'], 'turn': row['tid'],
                'model': row['model'], 'tier': row['tier'], 'effort': row['effort'], 'role': row['role'],
                **empty()})
            add(usage_events[-1], row)
            last = row['ts']
            day = dt.datetime.fromtimestamp(row['ts'], self.zone).date().isoformat()
            d = days.setdefault(day, {'date': day, **empty(), 'models': {}})
            add(d, row)
            add(d['models'].setdefault(row['model'], {'model': row['model'], **empty()}), row)
            add(models.setdefault(row['model'], {'model': row['model'], **empty()}), row)
            s = sessions.setdefault(row['sid'], {'id': row['sid'], 'firstAt': row['ts'], 'lastAt': row['ts'],
                                                 'role': row['role'], 'turns': 0, **empty()})
            s['lastAt'] = row['ts']
            add(s, row)
            t = turns.setdefault(row['tid'], {'id': row['tid'], 'session': row['sid'], 'at': row['ts'],
                    'model': row['model'], 'tier': row['tier'], 'effort': row['effort'],
                    'role': row['role'], 'toolCalls': 0, 'durationSeconds': 0, **empty()})
            if t['model'] != row['model']:
                t['model'] = 'mixed'
            add(t, row)
        for tid, turn in turns.items():
            sessions[turn['session']]['turns'] += 1
            meta = self.db.execute('SELECT started,ended FROM turns WHERE id=?', (tid,)).fetchone()
            if meta:
                turn['at'] = meta['started']
                turn['durationSeconds'] = max(0, round(meta['ended'] - meta['started'], 1))
            turn['toolCalls'] = self.db.execute('SELECT count(*) FROM tools WHERE tid=?', (tid,)).fetchone()[0]
        for day in days.values():
            day['models'] = list(day['models'].values())
        states = [json.loads(state) for key, state in self.db.execute('SELECT id,state FROM files')
                  if key in self.active_files]
        snapshot = {'version': 1, 'generatedAt': time.time(), 'timezone': str(self.zone),
          'totals': total, 'daily': list(days.values())[-365:], 'models': list(models.values()),
          'sessions': sorted(sessions.values(), key=lambda s: s['lastAt'], reverse=True)[:2000],
          'turns': sorted(turns.values(), key=lambda t: t['at'], reverse=True)[:2500],
          'usageEvents': list(usage_events),
          'coverage': {'sourceFiles': files, 'lagBytes': lag, 'lastEventAt': last,
             **archives,
             'eventDetailsVersion': 1, 'eventLimit': MAX_USAGE_EVENTS,
             'omittedEvents': max(0, total['requests'] - len(usage_events)),
             'eventsFrom': usage_events[0]['at'] if usage_events else 0,
             'scanMs': duration, 'allSessions': len(sessions), 'allTurns': len(turns),
             'omittedTurns': max(0, len(turns) - 2500), 'daysLimit': 365,
             'malformedLines': sum(s['invalid'] for s in states),
             'oversizedLines': sum(s['oversized'] for s in states),
             'counterResets': sum(s['resets'] for s in states)},
          'pricing': self.rates}
        temporary = self.output.with_suffix('.tmp')
        fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o640)
        with os.fdopen(fd, 'w') as out:
            json.dump(snapshot, out, separators=(',', ':'), allow_nan=False)
            out.flush()
            os.fsync(out.fileno())
        os.replace(temporary, self.output)


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--source', action='append', required=True)
    p.add_argument('--state', required=True)
    p.add_argument('--output', required=True)
    p.add_argument('--pricing', required=True)
    p.add_argument('--timezone', default='Asia/Kolkata')
    p.add_argument('--once', action='store_true')
    args = p.parse_args()
    os.umask(0o027)
    collector = Collector(args.source, args.state, args.output, args.pricing, args.timezone)
    try:
        while True:
            lag = collector.scan()
            if args.once:
                break
            time.sleep(2 if lag else 15)
    finally:
        collector.close_archive()


if __name__ == '__main__':
    main()
