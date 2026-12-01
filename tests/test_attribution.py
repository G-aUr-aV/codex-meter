import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from collector import Collector, zstd


PRICING = Path(__file__).resolve().parents[1] / 'pricing.json'
THREAD = '01234567-89ab-cdef-0123-456789abcdef'
SESSION = '23456789-abcd-ef01-2345-6789abcdef01'
ROLLOUT = 'rollout-2026-10-20T00-00-00-' + THREAD
TOKENS = {'input_tokens': 1000, 'output_tokens': 100, 'total_tokens': 1100}


def record(kind, second=0, **payload):
    return {'type': kind, 'timestamp': f'2026-10-20T00:00:{second:02d}Z', 'payload': payload}


def settings(thread, second=0, tier='default'):
    return record('event_msg', second, type='thread_settings_applied', thread_id=thread,
                  thread_settings={'service_tier': tier, 'model': 'gpt-6.1-sol'})


def start(session):
    return [
        record('session_meta', id=session, session_id=session),
        record('event_msg', 1, type='task_started', turn_id='turn-1'),
        record('turn_context', 1, turn_id='turn-1', model='gpt-6.1-sol'),
    ]


def request(thread, response='response-1', second=2):
    return record('token_usage_record', second, session_id=SESSION, thread_id=thread,
                  response_id=response, turn_id='turn-1', usage=TOKENS)


def legacy():
    return record('event_msg', 3, type='token_count',
                  info={'last_token_usage': TOKENS, 'total_token_usage': TOKENS})


class AttributionTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.source = root / 'sessions'
        self.source.mkdir()
        self.output = root / 'report.json'
        self.collector = Collector([self.source], root / 'state', self.output, PRICING)
        self.addCleanup(self.collector.db.close)
        self.addCleanup(self.collector.close_archive)

    def write(self, name, rows):
        path = self.source / name
        data = ''.join(json.dumps(row) + '\n' for row in rows).encode()
        path.write_bytes(zstd.compress(data) if path.suffix == '.zst' else data)
        return path

    def scan(self):
        self.collector.scan()
        return json.loads(self.output.read_text())

    def session(self, owner):
        return self.collector.ident('session:' + owner)

    def test_canonical_thread_owns_resumed_requests_and_turn_details(self):
        meta, started, context = start(SESSION)
        tool = record('response_item', 2, type='function_call', call_id='call-1')
        self.write(f'{ROLLOUT}_{SESSION}.jsonl',
                   [meta, settings(THREAD), started, context, tool, request(THREAD), legacy()])
        self.write('copied.jsonl', [*start(SESSION), request(THREAD), legacy()])

        report = self.scan()
        self.assertEqual(report['totals']['requests'], 1)
        self.assertEqual(report['totals']['pricedRequests'], 1)
        self.assertEqual(report['sessions'][0]['id'], self.session(THREAD))
        self.assertEqual(report['turns'][0]['toolCalls'], 1)
        self.assertEqual(report['usageEvents'][0]['tier'], 'standard')

    @unittest.skipIf(zstd is None, 'Python zstd is unavailable')
    def test_archive_replay_repairs_metadata_ownership_and_legacy_fallback(self):
        self.write('old-copy.jsonl', [*start(SESSION), request(None), legacy()])
        before = self.scan()
        self.assertEqual(before['sessions'][0]['id'], self.session(SESSION))
        self.assertEqual(before['totals']['unpricedRequests'], 1)

        meta, started, context = start(SESSION)
        self.write(ROLLOUT + '.jsonl.zst',
                   [meta, settings(THREAD), started, context, request(THREAD), legacy()])
        report = self.scan()
        self.assertEqual(report['sessions'][0]['id'], self.session(THREAD))
        self.assertEqual(report['totals']['requests'], 1)
        self.assertEqual(report['totals']['pricedRequests'], 1)
        self.assertEqual(report['totals']['legacyRequests'], 0)
        self.assertEqual(self.scan()['totals'], report['totals'])

    def test_replay_repairs_tier_from_early_own_settings_only(self):
        meta, started, context = start(THREAD)
        name = ROLLOUT + '.jsonl'
        self.write(name, [meta, started, context, request(THREAD),
                          settings(THREAD, 3, tier='priority'), request(THREAD, 'response-2', 4)])
        before = self.scan()
        self.assertEqual([item['tier'] for item in before['usageEvents']], ['unknown', 'fast'])

        self.write(name, [meta, settings(THREAD), started, context,
                          settings(SESSION, 1, tier='priority'), request(THREAD),
                          settings(THREAD, 3, tier='priority'), request(THREAD, 'response-2', 4)])
        self.collector.db.execute("UPDATE files SET state=json_set(state,'$.scanVersion',2)")
        report = self.scan()
        self.assertEqual([item['tier'] for item in report['usageEvents']], ['standard', 'fast'])
        self.assertEqual(report['totals']['pricedRequests'], 2)
        self.assertEqual(self.scan()['totals'], report['totals'])

    def test_replay_removes_only_legacy_rows_that_match_cumulative_usage(self):
        original = self.write('old-session.jsonl', [*start(SESSION), legacy()])
        balance = legacy()
        balance['timestamp'] = record('event_msg', 2)['timestamp']
        next_count = legacy()
        next_count['payload']['info']['total_token_usage'] = {
            key: count * 2 for key, count in TOKENS.items()
        }
        unrelated = self.write('other.jsonl', [
            *start('another-session'), balance, next_count,
        ])
        self.assertEqual(self.scan()['totals']['legacyRequests'], 3)
        original.unlink()
        unrelated.unlink()

        self.write(ROLLOUT + '.jsonl', [*start(THREAD), legacy()])
        report = self.scan()
        self.assertEqual(report['totals']['legacyRequests'], 3)
        self.assertEqual({item['id'] for item in report['sessions']},
                         {self.session(THREAD), self.session('another-session')})


if __name__ == '__main__':
    unittest.main()
