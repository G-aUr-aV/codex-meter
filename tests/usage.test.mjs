import test from 'node:test';
import assert from 'node:assert/strict';
import {comparisonPeriod,plus,selectSessions,selectUsage,timeBuckets,usageTimeline,zero} from '../public/usage.mjs';
import {resolveRange,shiftRange} from '../public/time-range.mjs';
const now=Date.parse('2026-10-20T12:00:00+05:30'),at=Date.parse('2026-10-20T10:00:00+05:30')/1000;
const event=(offset,tokens,extra={})=>({at:at+offset,session:'a'.repeat(24),turn:'b'.repeat(24),model:'gpt-6.1-sol',tier:'standard',effort:'high',role:'Codex',...zero(),requests:1,pricedRequests:1,total_tokens:tokens,input_tokens:tokens,costUSD:tokens/1000,...extra});
function fixture(){return {totals:{...zero(),requests:4,total_tokens:10000},models:[],daily:[],turns:[{id:'b'.repeat(24),at:at-300,toolCalls:7,durationSeconds:600}],coverage:{eventDetailsVersion:1,omittedEvents:0},usageEvents:[event(-.001,1000),event(0,2000),event(.999,3000),event(1,4000)]};}
const range=(startTime='10:00:00',endTime=startTime)=>resolveRange({preset:'custom',timed:true,start:'2026-10-20',end:'2026-10-20',startTime,endTime},now);
test('fractional boundaries count only selected request records, including a turn started earlier',()=>{
 const p=selectUsage(fixture(),range());assert.equal(p.totals.total_tokens,5000);assert.equal(p.totals.requests,2);
 assert.equal(p.turns.length,1);assert.equal(p.turns[0].total_tokens,5000);assert.equal(p.turns[0].startedAt,at-300);
 assert.equal(p.turns[0].at,at);assert.equal(p.turns[0].lastUsageAt,at+.999);assert.equal(p.turns[0].toolCalls,7);
 assert.equal(p.models[0].total_tokens,5000);assert.equal(p.incomplete,false);
 const plot=timeBuckets(p);assert.equal(plot.buckets.length,1);assert.equal(plot.totals.total_tokens,5000);assert.equal(plot.granularity,'second');
});
test('partial cutoff at a tied timestamp is disclosed, while later windows are complete',()=>{
 const f=fixture();f.coverage.omittedEvents=3;f.coverage.eventsFrom=at;
 assert.equal(selectUsage(f,range()).incomplete,true);
 assert.equal(selectUsage(f,range('10:00:01')).incomplete,false);
 assert.equal(selectUsage({...f,usageEvents:[]},range('09:00:00')).incomplete,true);
});
test('legacy and unknown models stay unpriced; mixed-model turns do not duplicate totals',()=>{
 const f=fixture();f.usageEvents[2]=event(.999,3000,{model:'unknown',pricedRequests:0,unpricedRequests:1,legacyRequests:1,costUSD:0});
 const p=selectUsage(f,range());assert.equal(p.totals.costUSD,2);assert.equal(p.totals.unpricedRequests,1);
 assert.equal(p.turns[0].model,'mixed');assert.equal(p.models.length,2);assert.equal(p.turns[0].total_tokens,5000);
});
test('missing detail fails visibly and missing turn metadata remains unknown rather than zero',()=>{
 const f=fixture();f.turns=[];const p=selectUsage(f,range());assert.equal(p.turns[0].toolCalls,null);assert.equal(p.turns[0].durationSeconds,null);
 delete f.coverage.eventDetailsVersion;f.usageEvents=[];assert.equal(selectUsage(f,range()).available,false);assert.equal(selectUsage(f,range()).incomplete,true);
});
test('date and all-time paths preserve original aggregates independently of retained events',()=>{
 const f=fixture();f.daily=[{date:'2026-10-20',...zero(),total_tokens:12345,models:[]}];
 assert.equal(selectUsage(f,resolveRange({preset:'today'},now)).totals.total_tokens,12345);
 assert.equal(selectUsage(f,resolveRange({preset:'all'},now)).totals.total_tokens,10000);
});
test('all-time sessions keep totals from turns outside the detail limit',()=>{
 const f=fixture();
 f.sessions=[{id:'a'.repeat(24),lastAt:at+1,turns:20,total_tokens:10000}];
 const all=selectUsage(f,resolveRange({preset:'all'},now));
 assert.equal(selectSessions(f,all)[0].total_tokens,10000);
 assert.equal(selectSessions(f,all)[0].turns,20);
 const timed=selectUsage(f,range());
 assert.equal(selectSessions(f,timed)[0].total_tokens,5000);
 assert.equal(selectSessions(f,timed)[0].turns,1);
});
test('chart switches second/minute/hour/day buckets without losing selected totals',()=>{
 const f=fixture();for(const [seconds,granularity]of [[60,'second'],[3600,'minute'],[86400,'hour'],[864000,'day']]){
  const p=selectUsage(f,{...range(),from:at,to:at+seconds});const plot=timeBuckets(p);
  assert.equal(plot.granularity,granularity);assert.equal(plot.totals.total_tokens,9000);
  assert.equal(plot.buckets.reduce((n,b)=>n+b.total_tokens,0),9000);assert.ok(plot.buckets.length<=365);
 }
 const clipped=timeBuckets({...selectUsage(f,range()),range:{...range(),from:at-500*86400,to:at+2}});
 assert.equal(clipped.clipped,true);assert.ok(clipped.buckets.length<=365);
});

function dayFixture(){
 const f=fixture();
 f.totals=f.usageEvents.reduce(plus,zero());
 f.daily=[{date:'2026-10-20',...f.totals,models:[]}];
 return f;
}
function checkBucket(report,bucket){
 const selected=selectUsage(report,resolveRange(bucket.selection,now));
 assert.equal(selected.incomplete,bucket.partial);
 for(const [key,value] of Object.entries(selected.totals))assert.equal(bucket[key],value,key);
 return selected;
}
test('timed session recency follows the last request across interleaved turns',()=>{
 const f=fixture();
 f.usageEvents[1].turn='c'.repeat(24);
 f.usageEvents[2].session='d'.repeat(24);
 f.usageEvents[2].turn='e'.repeat(24);
 const period=selectUsage(f,range('09:59:59','10:00:01'));
 const recent=selectSessions(f,period).sort((a,b)=>b.at-a.at);
 assert.equal(recent[0].id,'a'.repeat(24));
 assert.equal(recent[0].at,at+1);
 assert.equal(recent[0].turns,2);
 assert.equal(recent[0].requests,3);
 assert.equal(recent[1].at,at+.999);
});
test('each timed bucket opens the same fractional records and flags only affected intervals',()=>{
 const f=fixture();
 f.coverage.omittedEvents=2;f.coverage.eventsFrom=at;
 const p=selectUsage(f,range('09:59:59','10:00:01'));
 const plot=usageTimeline(f,p,now);
 assert.equal(plot.granularity,'second');
 assert.deepEqual(plot.buckets.map(b=>b.partial),[true,true,false]);
 assert.deepEqual(plot.buckets.map(b=>b.total_tokens),[1000,5000,4000]);
 for(const b of plot.buckets)checkBucket(f,b);
});
test('a reconciled day opens exact hours through the current second in Kolkata',()=>{
 const f=dayFixture(),today=resolveRange({preset:'today'},now);
 const plot=usageTimeline(f,selectUsage(f,today),now);
 assert.equal(plot.granularity,'hour');
 assert.equal(plot.buckets.length,13);
 assert.equal(plot.buckets[0].selection.startTime,'00:00:00');
 assert.equal(plot.buckets.at(-1).selection.endTime,'12:00:00');
 assert.equal(plot.buckets[9].total_tokens,1000);
 assert.equal(plot.buckets[10].total_tokens,9000);
 for(const b of plot.buckets)checkBucket(f,b);
 const early=Date.parse('2026-10-20T00:00:45+05:30');
 f.usageEvents=[event(-36000,1000)];f.totals=f.usageEvents.reduce(plus,zero());
 f.daily=[{date:'2026-10-20',...f.totals,models:[]}];
 const first=usageTimeline(f,selectUsage(f,today),early);
 assert.equal(first.granularity,'hour');
 assert.equal(first.buckets.length,1);
 assert.equal(first.buckets[0].selection.endTime,'00:00:45');
});
test('missing, truncated or mismatched detail preserves the single daily aggregate',()=>{
 const today=resolveRange({preset:'today'},now);
 for(const modify of [
  f=>{f.coverage.eventDetailsVersion=0;},
  f=>{f.coverage.omittedEvents=1;f.coverage.eventsFrom=today.from;},
  f=>{f.usageEvents.pop();},
  f=>{f.usageEvents[0].cached_input_tokens=500;},
  f=>{f.usageEvents[0].costUSD=0;}
 ]){
  const f=dayFixture();modify(f);
  const plot=usageTimeline(f,selectUsage(f,today),now);
  assert.equal(plot.granularity,'day');
  assert.equal(plot.buckets.length,1);
  assert.equal(plot.buckets[0].selection.timed,undefined);
  assert.deepEqual(plot.totals,f.totals);
  checkBucket(f,plot.buckets[0]);
 }
});
test('grouped calendar intervals span empty dates, mark partial history and exclude days beyond the plot',()=>{
 const f=dayFixture();
 const older={date:'2025-01-01',...f.totals,models:[]};
 f.daily.unshift(older);plus(f.totals,older);
 const all=selectUsage(f,resolveRange({preset:'all'},now));
 const plot=usageTimeline(f,all,now);
 assert.equal(plot.clipped,true);
 assert.equal(plot.totals.total_tokens,10000);
 assert.equal(all.totals.total_tokens,20000);
 assert.ok(plot.buckets.length<=31);
 assert.equal(plot.granularity,'days');
 const intervals=plot.buckets.map(b=>checkBucket(f,b).range);
 assert.equal(intervals[0].start,'2025-10-21');
 assert.equal(intervals.at(-1).end,'2026-10-20');
 for(let i=1;i<intervals.length;i++)assert.equal(intervals[i].from,intervals[i-1].to);
 f.daily.shift();
 const partial=usageTimeline(f,selectUsage(f,resolveRange({preset:'7d'},now)),now);
 assert.deepEqual(partial.buckets.map(b=>b.partial),[true,true,true,true,true,true,false]);
 for(const b of partial.buckets)checkBucket(f,b);
});
test('comparisons use elapsed calendar days, including a shorter previous month',()=>{
 const f=dayFixture();
 for(const [date,preset,start,end] of [
  ['2026-10-20','this-week','2026-10-12','2026-10-13'],
  ['2026-10-20','this-month','2026-09-01','2026-09-20'],
  ['2026-10-20','this-year','2025-01-01','2025-10-20'],
  ['2024-03-30','this-month','2024-02-01','2024-02-29'],
  ['2026-10-20','last-month','2026-08-01','2026-08-31'],
  ['2026-10-20','7d','2026-10-07','2026-10-13']
 ]){
  const stamp=Date.parse(date+'T12:00:00+05:30');
  const period=selectUsage(f,resolveRange({preset},stamp));
  const previous=comparisonPeriod(f,period,stamp);
  assert.deepEqual([previous.range.start,previous.range.end],[start,end]);
 }
 const month=resolveRange({preset:'this-month'},now);
 const last=resolveRange(shiftRange(month,-1,now),now);
 const forward=selectUsage(f,resolveRange(shiftRange(last,1,now),now));
 assert.equal(comparisonPeriod(f,forward,now).range.end,'2026-09-20');
});
test('timed comparisons are adjacent and incomplete comparisons are omitted',()=>{
 const f=dayFixture();
 const period=selectUsage(f,range('10:00:00','10:00:01'));
 const previous=comparisonPeriod(f,period,now);
 assert.equal(previous.range.to,period.range.from);
 assert.equal(previous.range.span,period.range.span);
 assert.equal(previous.totals.total_tokens,1000);
 f.coverage.omittedEvents=1;f.coverage.eventsFrom=at-1;
 assert.equal(comparisonPeriod(f,period,now),null);
 assert.equal(comparisonPeriod(f,selectUsage(f,resolveRange({preset:'all'},now)),now),null);
 f.totals.requests++;
 for(const preset of ['today','7d']){
  const p=selectUsage(f,resolveRange({preset},now));
  assert.equal(p.incomplete,preset==='7d');
  assert.equal(comparisonPeriod(f,p,now),null);
 }
});
