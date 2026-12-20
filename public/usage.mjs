import {addDays,chartWindow,dateKey,resolveRange,shiftRange,timeKey} from './time-range.mjs';
export const METRICS=['input_tokens','cached_input_tokens','cache_write_input_tokens','output_tokens','reasoning_output_tokens','total_tokens','requests','pricedRequests','unpricedRequests','costUSD','legacyRequests'];
export const zero=()=>Object.fromEntries(METRICS.map(k=>[k,0]));
export const plus=(a,b)=>{for(const k of METRICS)a[k]+=(b[k]||0);return a;};
export function selectSessions(report, period){
 if(period.range.all&&report.sessions?.length){
  return report.sessions.map(s=>({...s,at:s.lastAt}));
 }
 const sessions=new Map();
 for(const t of period.turns){
  if(!sessions.has(t.session))sessions.set(t.session,{id:t.session,at:t.at,turns:0,role:t.role,...zero()});
  const s=sessions.get(t.session);
  s.at=Math.max(s.at,t.lastUsageAt??t.at);
  s.turns++;plus(s,t);
 }
 return [...sessions.values()];
}
function missingDailyHistory(report){
 return report.daily.reduce((n,d)=>n+d.requests,0)<report.totals.requests;
}
function partialTime(coverage,from){
 // Multiple requests can share the first retained timestamp.
 return coverage.eventDetailsVersion!==1||(coverage.omittedEvents>0&&from<=coverage.eventsFrom);
}
export function selectUsage(report,range){
 const daily=report.daily.filter(d=>(!range.start||d.date>=range.start)&&d.date<=range.end);
 if(!range.timed){
  const models=new Map();for(const d of daily)for(const m of d.models){if(!models.has(m.model))models.set(m.model,{model:m.model,...zero()});plus(models.get(m.model),m);}
  return {range,daily,totals:range.all?report.totals:daily.reduce(plus,zero()),
   models:(range.all?[...report.models]:[...models.values()]).sort((a,b)=>b.total_tokens-a.total_tokens),
   turns:report.turns.filter(t=>(!range.start||dateKey(t.at)>=range.start)&&dateKey(t.at)<=range.end),
   incomplete:!range.all&&missingDailyHistory(report)&&(!report.daily.length||range.start<report.daily[0].date)};
 }
 const available=report.coverage.eventDetailsVersion===1;
 const events=(report.usageEvents||[]).filter(e=>e.at>=range.from&&e.at<range.to);
 const totals=zero(),models=new Map(),turns=new Map(),metadata=new Map(report.turns.map(t=>[t.id,t]));
 for(const e of events){
  plus(totals,e);if(!models.has(e.model))models.set(e.model,{model:e.model,...zero()});plus(models.get(e.model),e);
  if(!turns.has(e.turn)){
   const meta=metadata.get(e.turn);
   turns.set(e.turn,{id:e.turn,session:e.session,at:e.at,lastUsageAt:e.at,startedAt:meta?.at??null,model:e.model,tier:e.tier,effort:e.effort,role:e.role,
    toolCalls:meta?.toolCalls??null,durationSeconds:meta?.durationSeconds??null,windowed:true,...zero()});
  }
  const t=turns.get(e.turn);plus(t,e);t.at=Math.min(t.at,e.at);t.lastUsageAt=Math.max(t.lastUsageAt,e.at);
  if(t.model!==e.model)t.model='mixed';if(t.tier!==e.tier)t.tier='unknown';if(t.effort!==e.effort)t.effort='unknown';
 }
 return {range,daily:[],events,totals,available,models:[...models.values()].sort((a,b)=>b.total_tokens-a.total_tokens),turns:[...turns.values()].sort((a,b)=>b.at-a.at),
  incomplete:partialTime(report.coverage,range.from)};
}
export function comparisonPeriod(report,period,now=Date.now()){
 const {range}=period;
 if(period.incomplete)return null;
 const previous=shiftRange(range,-1,now);
 if(!previous)return null;
 // Navigation steps by whole weeks, months and years. Comparisons of an
 // ongoing calendar period need only the elapsed dates of the prior one.
 if(['week','month','year'].includes(range.unit)&&
    (range.preset.startsWith('this-')||range.end===dateKey(now/1000))){
  const through=addDays(previous.start,range.span-1);
  if(through<previous.end)previous.end=through;
 }
 const result=selectUsage(report,resolveRange(previous,now));
 return result.incomplete?null:result;
}
export function timeBuckets(period,{hourly=false}={}){
 const r=period.range,clipped=r.to-r.from>365*86400,start=Math.max(r.from,r.to-365*86400),span=r.to-start;
 const step=hourly?3600:span<=120?1:span<=7200?60:span<=172800?3600:86400;
 const buckets=Array.from({length:Math.ceil(span/step)},(_,i)=>({at:start+i*step,endAt:Math.min(start+(i+1)*step,r.to)-1,...zero()}));
 const totals=zero();for(const e of period.events){if(e.at<start)continue;plus(buckets[Math.floor((e.at-start)/step)],e);plus(totals,e);}
 return {buckets,totals,clipped,granularity:step===1?'second':step===60?'minute':step===3600?'hour':'day'};
}

function hourlyTimeline(report,period,now){
 const {range,totals}=period;
 if(range.span!==1||period.incomplete||partialTime(report.coverage,range.from))return null;
 const from=range.from,to=Math.min(range.to,Math.floor(now/1000)+1);
 if(to<=from)return null;
 const events=(report.usageEvents||[]).filter(e=>e.at>=from&&e.at<to);
 const plot=timeBuckets({range:{from,to},events},{hourly:true});
 // Detailed events expire independently of daily totals. Never replace
 // a full day with an unreconciled breakdown, even if the counts agree.
 const matches=METRICS.every(k=>k==='costUSD'
  ? Math.abs(plot.totals[k]-totals[k])<1e-8
  : plot.totals[k]===totals[k]);
 return matches?plot:null;
}

export function usageTimeline(report,period,now=Date.now()){
 const {range,daily}=period;
 const plot=range.timed?timeBuckets(period):hourlyTimeline(report,period,now);
 if(plot){
  for(const b of plot.buckets){
   b.partial=partialTime(report.coverage,b.at);
   b.selection={preset:'custom',timed:true,start:dateKey(b.at),end:dateKey(b.endAt),
    startTime:timeKey(b.at),endTime:timeKey(b.endAt)};
  }
  return plot;
 }
 const {dates,clipped}=chartWindow(range,daily);
 const missing=missingDailyHistory(report);
 const step=Math.max(1,Math.ceil(dates.length/31)),buckets=[];
 for(let i=0;i<dates.length;i+=step){
  const start=dates[i],end=dates[Math.min(i+step,dates.length)-1];
  const totals=daily.filter(d=>d.date>=start&&d.date<=end).reduce(plus,zero());
  buckets.push({...totals,selection:{preset:'custom',start,end},
   partial:missing&&(!report.daily.length||start<report.daily[0].date)});
 }
 return {buckets,totals:buckets.reduce(plus,zero()),clipped:clipped||(range.all&&missing),
  granularity:step===1?'day':'days'};
}
