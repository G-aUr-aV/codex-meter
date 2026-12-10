'use strict';
import {PRESETS,dateKey,timeKey,timestampLabel,resolveRange,shiftRange,rangeLabel,chartWindow} from './time-range.mjs';
import {METRICS,zero,plus,selectSessions,selectUsage,timeBuckets} from './usage.mjs';
const $=id=>document.getElementById(id);
const compact=new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:1});
const integer=new Intl.NumberFormat('en-US');
const money=n=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',minimumFractionDigits:2,maximumFractionDigits:n<1?4:2}).format(n);
const keys=METRICS;
function share(part,total){
 if(!total)return '—';
 const pct=100*part/total;
 return pct>0&&pct<0.05?'<0.1%':pct.toFixed(1)+'%';
}
const labelShare=(part,total,label)=>total ? share(part,total)+' of '+label : 'Share unavailable';
const moneyDetail=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',minimumFractionDigits:2,maximumFractionDigits:9});
let sessionId=null,sessionOrder='recent',sessionLimit=12,sessionTurnLimit=12,sessionScroll=0,drawerSource=null;
const prettyModel=s=>s==='codex-auto-review'?'Internal review':s==='unknown'?'Unrecognized model':s==='mixed'?'Multiple models':s.replace('gpt-','GPT-').replace(/-sol$/,' Sol').replace(/-luna$/,' Luna').replace(/-astra$/,' Astra');
const dateLabel=s=>new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Kolkata',month:'short',day:'numeric'}).format(new Date(s+'T00:00:00+05:30'));
const clock=s=>new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Kolkata',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',second:'2-digit'}).format(new Date(s*1000));
const node=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;};
const svg=(tag,attrs,text)=>{const e=document.createElementNS('http://www.w3.org/2000/svg',tag);for(const[k,v]of Object.entries(attrs))e.setAttribute(k,String(v));if(text!==undefined)e.textContent=text;return e;};
let csrf=null,report=null,selection={preset:'7d'},view='overview',measure='cost',filter='all',limit=12,requiredChange=false;
let polling=false;
const narrowChart=matchMedia('(max-width:700px)');
async function api(url,method='GET',data){
 const headers={};if(method==='POST'){headers['Content-Type']='application/json';if(csrf)headers['X-CSRF-Token']=csrf;}
 const response=await fetch(url,{method,headers,credentials:'same-origin',cache:'no-store',...(data!==undefined?{body:JSON.stringify(data)}:{})});
 const result=await response.json();
 if(!response.ok){if(response.status===401&&url!=='/api/login'&&url!=='/api/password')signedOut();throw new Error(result.error||'The request could not be completed');}
 return result;
}
function signedOut(){clearShare();closeTurn();csrf=null;report=null;sessionId=null;history.replaceState(null,'',location.pathname);changeView('overview');$('range-dialog').close();$('session-turns-body').replaceChildren();$('session-models').replaceChildren();$('session-accounting').replaceChildren();$('session-metrics').replaceChildren();$('turn-detail').replaceChildren();$('app').hidden=true;$('login-screen').hidden=false;$('turns-body').replaceChildren();$('sessions-body').replaceChildren();$('models-body').replaceChildren();$('model-mix').replaceChildren();$('chart').replaceChildren();}
function toast(text){$('toast').textContent=text;$('toast').hidden=false;setTimeout(()=>{$('toast').hidden=true;},3500);}
async function signedIn(session){
 csrf=session.csrf;requiredChange=session.mustChangePassword;
 if(requiredChange){$('login-screen').hidden=false;$('app').hidden=true;openPassword(true);return;}
 readNavigation();
 $('login-screen').hidden=true;$('app').hidden=false;
 await refresh();
}
function period(){return selectUsage(report,resolveRange(selection));}
function renderRange(p){
 $('period-select').value=selection.preset;
 $('date-caption').textContent=rangeLabel(p.range)+' · Asia/Kolkata';
 $('previous-period').disabled=!shiftRange(p.range,-1);
 $('next-period').disabled=!shiftRange(p.range,1);
 $('custom-range').classList.toggle('active',selection.preset==='custom');
 $('range-history').hidden=!p.incomplete;
 $('range-history').textContent=p.incomplete?(p.range.timed?'Partial time detail. Older usage remains in date totals and All time.':'Partial daily history in this range. All time includes older usage.'):'';
 $('turn-time-note').textContent=p.range.timed?'Usage within the selected times · select a percentage for its calculation.':'Select a percentage for its calculation. Turns use start dates and period totals use request dates.';
}
function chooseRange(next){selection=next;limit=12;sessionLimit=12;sessionTurnLimit=12;render();}
function openRange(){
 const r=resolveRange(selection),today=dateKey(Date.now()/1000);
 $('range-start').max=today;$('range-end').max=today;
 $('range-start').value=r.start||report?.daily[0]?.date||today;$('range-end').value=r.end;
 $('include-time').checked=!!r.timed;$('time-fields').hidden=!r.timed;
 $('range-start-time').value=r.timed?timeKey(r.from):'00:00:00';
 $('range-end-time').value=r.timed?timeKey(r.to-1):r.end===today?timeKey(Date.now()/1000):'23:59:59';
 $('range-error').textContent='';for(const b of $('quick-ranges').children)b.classList.toggle('selected',b.dataset.preset===selection.preset);$('range-dialog').showModal();
}
function emptyTable(body,columns,text){const tr=node('tr'),td=node('td','empty-state',text);td.colSpan=columns;tr.append(td);body.replaceChildren(tr);}
function costText(t){return t.pricedRequests?money(t.costUSD)+(t.unpricedRequests?' + unpriced':''):'Unpriced';}
function render(){
 if(!report)return;
 const focused=document.activeElement?.id;
 clearShare();
 const p=period(),t=p.totals;
 renderRegisterCost(t.pricedRequests?money(t.costUSD):t.requests?'—':'$0.00');
 $('metric-coverage').textContent=t.requests?`${integer.format(t.pricedRequests)} of ${integer.format(t.requests)} requests priced · ${share(t.pricedRequests,t.requests)}`:'No recorded requests in this period';
 $('metric-tokens').textContent=compact.format(t.total_tokens);
 $('metric-io').textContent=`${compact.format(t.input_tokens)} input (${share(t.input_tokens,t.total_tokens)}) · ${compact.format(t.output_tokens)} output (${share(t.output_tokens,t.total_tokens)})`;
 $('metric-cache').textContent=share(t.cached_input_tokens,t.input_tokens);
 $('metric-cached').textContent=`${compact.format(t.cached_input_tokens)} input tokens read from cache`;
 $('metric-turns').textContent=integer.format(p.range.all?report.coverage.allTurns:p.turns.length);
 $('metric-sessions').textContent=`Across ${p.range.all?report.coverage.allSessions:new Set(p.turns.map(t=>t.session)).size} local sessions${!p.range.all&&report.coverage.omittedTurns?' · retained turns':''}`;
 renderStatistics(p);
 renderRange(p);
 const age=Math.max(0,Math.round(Date.now()/1000-report.generatedAt));
 $('sync-status').replaceChildren(node('span','status-dot'),document.createTextNode(age>90?`Snapshot ${Math.floor(age/60)}m old`:'Updated just now'));
 let note='Costs are API-equivalent estimates, not subscription charges.';
 if(t.unpricedRequests)note+=` ${integer.format(t.unpricedRequests)} requests have no reliable price and are excluded from the cost subtotal. Their tokens are included.`;
 if(report.coverage.lagBytes)note+=' Some log bytes are awaiting collection.';
 if(report.coverage.malformedLines||report.coverage.oversizedLines||report.coverage.counterResets||report.coverage.compressedFilesFailed||report.coverage.unsupportedFiles)note+=' Some source records could not be counted reliably; see Pricing & coverage.';
 if(p.range.timed)note+=' Usage is assigned to each logged timestamp; it does not reconstruct when individual tokens were generated. Legacy batches are assigned to their log timestamp.';
 if(p.incomplete)note+=p.range.timed?' This window reaches beyond available time detail; the displayed subtotal is partial. Older usage remains in date totals and All time.':' This date range reaches beyond available daily history; the displayed subtotal may be incomplete. All time retains the full ledger total.';
 if(p.range.timed&&p.available===false)note+=' Time detail is not ready; refresh after the next collection.';
 $('coverage-note').lastElementChild.textContent=note;
 renderChart(p);renderComposition(t);renderMix(p);renderTurns(p);renderSessions(p);renderSessionDetail(p);renderModels(p);renderPrices();
 if(focused&&document.activeElement===document.body)$(focused)?.focus({preventScroll:true});
 $('privacy-coverage').textContent=`Current coverage: ${report.coverage.sourceFiles} retained files; ${report.coverage.allSessions} sessions; ${report.coverage.allTurns} turns. ${report.coverage.malformedLines} malformed lines, ${report.coverage.oversizedLines} oversized lines, ${report.coverage.counterResets} ambiguous counter resets, ${report.coverage.compressedFilesCompleted} of ${report.coverage.compressedFiles} archives read, ${report.coverage.compressedFilesFailed} unreadable, ${report.coverage.unsupportedFiles} unsupported. Turns belong to individual threads; delegated agents and automatic review have separate rows. ${report.coverage.omittedTurns?report.coverage.omittedTurns+' older turns are outside the detailed list; aggregate totals are retained.':''}`;
}
function renderChart(p){
 const wrap=$('chart');wrap.replaceChildren();
 const metric=measure==='cost'?'costUSD':'total_tokens';
 let grouped,plotted,clipped,granularity='day';
 if(p.range.timed){
  const timeline=timeBuckets(p);plotted=timeline.totals;clipped=timeline.clipped;granularity=timeline.granularity;
  grouped=timeline.buckets.map(b=>({value:b[metric],label:granularity==='day'?dateLabel(dateKey(b.at)):timeKey(b.at).slice(0,granularity==='second'?8:5),description:timestampLabel(b.at)+' – '+timestampLabel(b.endAt)}));
 }else{
  const window=chartWindow(p.range,p.daily);clipped=window.clipped;
  plotted=p.daily.filter(d=>d.date>=window.start&&d.date<=window.end).reduce(plus,zero());
  const buckets=window.dates.map(date=>({date,value:p.daily.find(d=>d.date===date)?.[metric]||0}));
  grouped=[];const step=Math.max(1,Math.ceil(buckets.length/31));
  for(let i=0;i<buckets.length;i+=step){const group=buckets.slice(i,i+step);grouped.push({value:group.reduce((a,b)=>a+b.value,0),label:dateLabel(group[0].date),description:dateLabel(group[0].date)+(group.at(-1).date!==group[0].date?' – '+dateLabel(group.at(-1).date):'')});}
 }
 $('chart-subtitle').textContent=(p.range.timed?'Usage by '+granularity+(measure==='cost'?' · USD estimates':''):(measure==='cost'?'Daily priced subtotal · USD estimates':'A daily view of your token usage'))+(clipped?' · latest 365 days of this range':'');
 $('chart-legend').textContent=measure==='cost'?'API-equivalent cost · priced work':'Input + output tokens';
 $('chart-total').textContent=measure==='cost'?money(plotted.costUSD)+' plotted':compact.format(plotted.total_tokens)+' plotted';
 if(!plotted.requests){wrap.append(node('div','empty-state',p.incomplete?'No retained records available in this range.':clipped?'No recorded activity in the chart’s date window.':'No recorded activity in this period.'));return;}
 const chartWidth=narrowChart.matches?300:620;
 const graph=svg('svg',{viewBox:`0 0 ${chartWidth} 155`,role:'img','aria-label':(p.range.timed?'Recorded ':'Daily ')+(measure==='cost'?'API-equivalent cost chart':'token activity chart')});
 const defs=svg('defs',{}),stripe=svg('pattern',{id:'meter-stripe',width:1,height:4,patternUnits:'userSpaceOnUse'});
 stripe.append(svg('rect',{width:1,height:2.8,fill:'white'}));defs.append(stripe);
 const mask=svg('mask',{id:'meter-bar-mask'});mask.append(svg('rect',{width:chartWidth,height:155,fill:'url(#meter-stripe)'}));defs.append(mask);graph.append(defs);
 const max=Math.max(...grouped.map(d=>d.value)),top=25,bottom=112,height=bottom-top,left=8,width=chartWidth-16;
 for(let i=0;i<=3;i++){
  const y=top+i*height/3;
  graph.append(svg('line',{x1:left,y1:y,x2:chartWidth-left,y2:y,class:'chart-gridline'}));
 }
 const gap=width/Math.max(grouped.length,1),bar=Math.min(54,gap*.68),labelStep=Math.max(1,Math.ceil(grouped.length/(narrowChart.matches?5:7)));
 const formatted=value=>measure==='cost'?money(value):compact.format(value);
 grouped.forEach((d,i)=>{
  const h=max?d.value/max*height:0,center=left+gap*i+gap/2;
  const fraction=share(d.value,p.totals[metric]);
  const rect=svg('rect',{x:center-bar/2,y:bottom-h,width:bar,height:h,class:'chart-bar'+(d.value&&d.value===max?' peak':''),mask:'url(#meter-bar-mask)'});
  rect.append(svg('title',{},`${d.description} · ${formatted(d.value)} · ${fraction} of period ${measure==='cost'?'cost':'tokens'}`));
  graph.append(rect);
  if(i%labelStep===0){
   if(grouped.length<=8&&d.value)graph.append(svg('text',{x:center,y:bottom-h-4,'text-anchor':'middle',class:'chart-label'},formatted(d.value)));
   graph.append(svg('text',{x:center,y:130,'text-anchor':'middle',class:'chart-label'},d.label));
   if(grouped.length<=8)graph.append(svg('text',{x:center,y:145,'text-anchor':'middle',class:'chart-share'},fraction));
  }
 });
 wrap.append(graph);
}

function renderMix(p){
 const target=$('model-mix');target.replaceChildren();
 if(!p.models.length){target.append(node('p','empty-state','Your models will appear here.'));return;}
 const sorted=[...p.models].sort((a,b)=>b.costUSD-a.costUSD);
 for(const m of sorted.slice(0,5)){
  const row=node('div','model-line'),ratio=p.totals.costUSD?m.costUSD/p.totals.costUSD:0;
  const bar=svg('svg',{viewBox:'0 0 100 5',preserveAspectRatio:'none','aria-hidden':'true'});
  bar.append(svg('rect',{width:100,height:5,class:'model-track-bg'}),svg('rect',{width:ratio*100,height:5,class:'model-track-fill'}));
  row.append(node('span','',prettyModel(m.model)),bar,
   node('span','',m.pricedRequests?money(m.costUSD)+' · '+share(m.costUSD,p.totals.costUSD):'Unpriced'));
  target.append(row);
 }
}

function renderRegisterCost(value){
 const display=$('metric-cost');
 if(display.textContent===value)return;
 display.replaceChildren(...[...value].map(d=>node('span',/\d/.test(d)?'drum':'cost-punctuation',d)));
 display.setAttribute('aria-label',value);
 for(const glyph of display.children)glyph.setAttribute('aria-hidden','true');
}

function renderStatistics(p){
 const t=p.totals, previous=shiftRange(p.range,-1);
 const old=previous?selectUsage(report,resolveRange(previous)):null;
 const comparable=old&&!old.incomplete&&!p.incomplete;
 function compare(id,current,baseline,format){
  $(id).textContent=comparable&&baseline ? (current>=baseline?'+':'−')+
   share(Math.abs(current-baseline),baseline)+' vs previous period'+(format?' · '+format(baseline):'') : '';
 }
 compare('cost-change',t.costUSD,old?.totals.costUSD,money);
 compare('tokens-change',t.total_tokens,old?.totals.total_tokens);
 // Calendar turns are attributed by start, and older turn details may be truncated.
 compare('turns-change',p.turns.length,p.range.timed||!report.coverage.omittedTurns?old?.turns.length:0);
 compare('requests-change',t.requests,old?.totals.requests);
 $('metric-requests').textContent=integer.format(t.requests);
 $('metric-unpriced').textContent=integer.format(t.unpricedRequests)+' unpriced · '+share(t.unpricedRequests,t.requests);
 const pricedTokens=p.range.timed ? p.events.reduce((n,event)=>n+(event.pricedRequests?event.total_tokens:0),0)
  : t.pricedRequests===t.requests?t.total_tokens:0;
 $('efficiency-label').textContent=pricedTokens?'Cost / 1M priced tokens':'Price coverage';
 $('metric-efficiency').textContent=pricedTokens?money(t.costUSD*1e6/pricedTokens):share(t.pricedRequests,t.requests);
 $('efficiency-caption').textContent=pricedTokens?'Across priced requests':'Of recorded requests';
}

function renderComposition(t){
 const parts=[
  ['Cache read','read',t.cached_input_tokens],
  ['Uncached input','input',Math.max(0,t.input_tokens-t.cached_input_tokens-t.cache_write_input_tokens)],
  ['Cache write','write',t.cache_write_input_tokens],
  ['Output','output',t.output_tokens]
 ];
 const track=svg('svg',{viewBox:'0 0 100 10',preserveAspectRatio:'none',class:'composition-track','aria-hidden':'true'});
 const ledger=node('dl','record-list composition-ledger');
 let offset=0;
 for(const [label,key,value] of parts){
  const width=t.total_tokens?value/t.total_tokens*100:0;
  track.append(svg('rect',{x:offset,y:0,width,height:10,class:'fill-'+key}));offset+=width;
  const row=node('div'),name=node('dt'),detail=node('dd');
  name.append(node('i','key-'+key),document.createTextNode(label));
  detail.append(node('span','',compact.format(value)),node('small','',share(value,t.total_tokens)));
  row.append(name,detail);ledger.append(row);
 }
 $('token-composition').replaceChildren(track,ledger,node('p','muted',
  compact.format(t.reasoning_output_tokens)+' reasoning tokens · '+labelShare(t.reasoning_output_tokens,t.output_tokens,'output')));
 const gauge=svg('svg',{viewBox:'0 0 120 77'});
 const ratio=t.input_tokens?Math.min(1,t.cached_input_tokens/t.input_tokens):0;
 for(let i=0;i<=30;i++){
  const a=Math.PI*i/30, x=(r)=>60-r*Math.cos(a), y=(r)=>65-r*Math.sin(a);
  gauge.append(svg('line',{x1:x(51),y1:y(51),x2:x(56),y2:y(56),class:i/30<=ratio&&t.input_tokens?'gauge-on':'gauge-off'}));
 }
 if(t.input_tokens){
  const a=Math.PI*ratio;
  gauge.append(svg('line',{x1:60,y1:65,x2:60-46*Math.cos(a),y2:65-46*Math.sin(a),class:'needle'}),svg('circle',{cx:60,cy:65,r:4,class:'needle-hub'}));
 }
 gauge.append(svg('text',{x:6,y:77},'0'),svg('text',{x:98,y:77},'100'));
 $('cache-gauge').replaceChildren(gauge);
}

let shareAnchor=null,sharePinned=false,shareTimer;
const shareTip=$('share-tip');
function clearShare(){
 clearTimeout(shareTimer);
 shareAnchor?.removeAttribute('aria-describedby');
 shareAnchor=null;sharePinned=false;
 shareTip.hidden=true;
 shareTip.replaceChildren();
}
function positionShare(){
 if(!shareAnchor)return;
 const bounds=shareAnchor.getBoundingClientRect(), clip=shareAnchor.closest('.table-scroll')?.getBoundingClientRect();
 if(bounds.bottom<0||bounds.top>innerHeight||bounds.right<0||bounds.left>innerWidth||
    (clip&&(bounds.right<=clip.left||bounds.left>=clip.right))){clearShare();return;}
 const tip=shareTip.getBoundingClientRect();
 shareTip.style.left=Math.max(8,Math.min(innerWidth-tip.width-8,bounds.left+(bounds.width-tip.width)/2))+'px';
 shareTip.style.top=(bounds.top>=tip.height+10?bounds.top-tip.height-3:bounds.bottom+3)+'px';
}
function openShare(trigger){
 clearTimeout(shareTimer);
 if(shareAnchor===trigger)return;
 clearShare();shareAnchor=trigger;
 shareTip.replaceChildren(node('strong','',trigger.dataset.heading),node('span','',trigger.dataset.formula));
 trigger.setAttribute('aria-describedby','share-tip');
 shareTip.hidden=false;
 positionShare();
}
function dismissShareSoon(){
 clearTimeout(shareTimer);
 if(!sharePinned)shareTimer=setTimeout(clearShare,180);
}
shareTip.addEventListener('pointerenter',()=>clearTimeout(shareTimer));
shareTip.addEventListener('pointerleave',()=>{if(document.activeElement!==shareAnchor)dismissShareSoon();});
document.addEventListener('click',e=>{if(!e.target.closest('.share-trigger')&&!shareTip.contains(e.target))clearShare();});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&shareAnchor){e.preventDefault();clearShare();}});
window.addEventListener('scroll',positionShare,true);
window.addEventListener('resize',positionShare);

function usageCell(raw,value,total,base,numerator,denominator,format=integer,unpriced=false){
 const cell=node('td','usage-cell');
 const pct=unpriced?'—':share(value,total);
 const trigger=node('button','share-trigger',pct);
 trigger.type='button';
 trigger.dataset.heading=pct==='—'?`Share of ${base} unavailable`:`${pct} of ${base}`;
 trigger.dataset.formula=unpriced?'This row has no priced requests.':total===0?'The total is zero.':
  `${format.format(value)} ${numerator} ÷ ${format.format(total)} ${denominator}.`;
 trigger.setAttribute('aria-label',`${numerator}. ${trigger.dataset.heading}. Show calculation`);
 trigger.addEventListener('pointerenter',e=>{if(e.pointerType!=='touch')openShare(trigger);});
 trigger.addEventListener('pointerleave',e=>{if(e.pointerType!=='touch'&&document.activeElement!==trigger)dismissShareSoon();});
 trigger.addEventListener('focus',()=>openShare(trigger));
 trigger.addEventListener('blur',()=>{if(shareAnchor===trigger)clearShare();});
 trigger.addEventListener('click',()=>{if(shareAnchor===trigger&&sharePinned)clearShare();else{openShare(trigger);sharePinned=true;}});
 cell.append(node('span','cell-value',raw),trigger);
 return cell;
}
function costShareCell(t,total,scope,entity){
 return usageCell(costText(t),t.costUSD,total,`${scope} cost`,`priced cost for this ${entity}`,
  `priced cost in the ${scope}`,moneyDetail,!t.pricedRequests);
}

function turnRows(container,turns,total,scope){
 const body=$(container+'-body'),timed=turns[0]?.windowed;
 body.closest('table').querySelector('[data-turn-time]').textContent=timed?'Usage · IST':'Start · IST';
 body.replaceChildren();
 if(!turns.length)emptyTable(body,7,'No retained turns in this selection.');
 for(const t of turns){
  const row=node('tr'),first=node('td'),model=node('td');
  const button=node('button','turn-link',`Turn ${t.id.slice(0,6)} ›`);
  button.id=container+'-'+t.id;
  button.setAttribute('aria-haspopup','dialog');
  button.addEventListener('click',()=>openTurn(t,total,scope,button.id));
  first.append(button);
  model.append(node('span','model-pill'+(t.role==='Review'?' review':''),prettyModel(t.model)));
  row.append(first,node('td','',clock(t.at)),model,
   usageCell(compact.format(t.total_tokens),t.total_tokens,total.total_tokens,`${scope} tokens`,'tokens in this turn',`tokens in the ${scope}`),
   usageCell(compact.format(t.cached_input_tokens),t.cached_input_tokens,t.input_tokens,'turn input','cached tokens read','input tokens in this turn'),
   usageCell(compact.format(t.cache_write_input_tokens),t.cache_write_input_tokens,t.input_tokens,'turn input','tokens written to cache','input tokens in this turn'),
   costShareCell(t,total.costUSD,scope,'turn'));
  for(const [i,label] of ['Turn',timed?'Usage · IST':'Start · IST','Model',`Tokens · % of ${scope} tokens`,
   'Cache read · % of turn input','Cache write · % of turn input',`Priced cost · % of ${scope} cost`].entries()){
   const caption=node('span','mobile-label',label);caption.setAttribute('aria-hidden','true');row.cells[i].prepend(caption);
   const control=row.cells[i].querySelector('.share-trigger');if(control)control.id=container+'-'+t.id+'-share-'+i;
  }
  body.append(row);
 }
}
function renderTurns(p){
 clearShare();
 const select=$('model-filter'),models=[...new Set([...p.models.map(m=>m.model),...p.turns.map(t=>t.model)])];
 select.replaceChildren(new Option('All models','all'),...models.map(m=>new Option(prettyModel(m),m)));
 filter=models.includes(filter)?filter:'all';select.value=filter;
 const all=p.turns.filter(t=>filter==='all'||t.model===filter),shown=all.slice(0,limit);
 turnRows('turns',shown,p.totals,'period');
 $('turns-caption').textContent=`Showing ${shown.length} of ${all.length} retained turns${report.coverage.omittedTurns?' · older details omitted':''}`;
 $('more-turns').hidden=limit>=all.length;
}

function openTurn(t,total,scope,source,recordHistory=true){
 if(recordHistory)history.pushState({...history.state,turnId:t.id,turnSource:source},'',location.href);
 clearShare();
 drawerSource=source;
 $('turn-title').textContent='Turn '+t.id.slice(0,8);
 $('turn-meta').textContent=`${prettyModel(t.model)} · Session ${t.session.slice(0,8)} · ${clock(t.at)} IST`;
 const details=$('turn-detail');
 const cost=node('section','drawer-cost');
 cost.append(node('strong','',costText(t)),node('p','',t.pricedRequests?labelShare(t.costUSD,total.costUSD,scope+' priced cost'):'Price unavailable'));
 details.replaceChildren(cost);
 function section(title,rows){
  const dl=node('dl','record-list');
  for(const row of rows)appendRecord(dl,...row);
  details.append(node('h3','',title),dl);
 }
 section('Token accounting',[
  ['Total tokens',integer.format(t.total_tokens),labelShare(t.total_tokens,total.total_tokens,scope+' tokens')],
  ['Input',integer.format(t.input_tokens)],['Cache read',integer.format(t.cached_input_tokens),labelShare(t.cached_input_tokens,t.input_tokens,'turn input')],
  ['Cache write',integer.format(t.cache_write_input_tokens),labelShare(t.cache_write_input_tokens,t.input_tokens,'turn input')],
  ['Output',integer.format(t.output_tokens)],['Reasoning (in output)',integer.format(t.reasoning_output_tokens),labelShare(t.reasoning_output_tokens,t.output_tokens,'output')]
 ]);
 section('Execution',[
  ['Model requests',integer.format(t.requests)],['Price coverage',`${t.pricedRequests} of ${t.requests} requests`,share(t.pricedRequests,t.requests)],
  [t.windowed?'Tool calls (full turn)':'Tool calls',t.toolCalls==null?'Unavailable':integer.format(t.toolCalls)],
  [t.windowed?'Duration (full turn)':'Duration',t.durationSeconds==null?'Unavailable':`${t.durationSeconds.toFixed(1)} sec`],
  ['Speed / reasoning',`${t.tier} / ${t.effort}`],['Accounting',t.legacyRequests?'Legacy cumulative · unpriced':'Recorded request IDs'],
  ...(t.windowed?[['Usage scope','Selected timestamps'],['First / last usage',clock(t.at)+' / '+clock(t.lastUsageAt)],['Turn started',t.startedAt==null?'Unavailable':timestampLabel(t.startedAt)]]:[])
 ]);
 $('turn-dialog').showModal();
}
function dismissTurn(){
 if(history.state?.turnId)history.back();else closeTurn();
}
function closeTurn(){
 const source=drawerSource;
 drawerSource=null;
 if($('turn-dialog').open)$('turn-dialog').close();
 if(source)$(source)?.focus({preventScroll:true});
}

function appendRecord(list,label,value,caption){
 const row=node('div'),detail=node('dd','',value);
 if(caption)detail.append(node('small','',caption));
 row.append(node('dt','',label),detail);
 list.append(row);
}
function renderSessions(p){
 const sessions=selectSessions(report,p).sort((a,b)=>(sessionOrder==='cost'?b.costUSD-a.costUSD:0)||b.at-a.at);
 $('sessions-caption').textContent=p.range.all
  ? `Showing ${integer.format(Math.min(sessionLimit,sessions.length))} of ${integer.format(report.coverage.allSessions)} recorded sessions`
  : p.range.timed?'Usage within the selected times':'Usage from retained turns that started in this date range';
 const body=$('sessions-body');body.replaceChildren();
 for(const s of sessions.slice(0,sessionLimit)){
  const row=node('tr'),first=node('td'),button=node('button','turn-link',`Session ${s.id.slice(0,8)} ›`);
  button.id='session-'+s.id;
  button.addEventListener('click',()=>navigate('sessions',s.id));
  first.append(button,node('div','turn-meta',`${s.role==='Review'?'Automatic review':s.role} · ${clock(s.at)}`));
  row.append(first,node('td','',s.turns??'—'),
   usageCell(compact.format(s.total_tokens),s.total_tokens,p.totals.total_tokens,'period tokens','tokens in this session','tokens in the selected period'),
   usageCell(compact.format(s.cached_input_tokens),s.cached_input_tokens,s.input_tokens,'session input','cached tokens read','input tokens in this session'),
   costShareCell(s,p.totals.costUSD,'period','session'));
  for(const [i,label] of ['Session','Turns','Tokens · % of period tokens','Cache read · % of session input','Priced cost · % of period cost'].entries()){
   const caption=node('span','mobile-label',label);caption.setAttribute('aria-hidden','true');row.cells[i].prepend(caption);
   const control=row.cells[i].querySelector('.share-trigger');if(control)control.id=button.id+'-share-'+i;
  }
  body.append(row);
 }
 if(!sessions.length)emptyTable(body,5,'No sessions in this period.');
 $('more-sessions').hidden=sessionLimit>=sessions.length;
}
function renderSessionDetail(p){
 $('session-list').hidden=!!sessionId;
 $('session-detail').hidden=!sessionId;
 if(!sessionId)return;
 const session=selectSessions(report,p).find(s=>s.id===sessionId);
 const turns=p.turns.filter(t=>t.session===sessionId);
 const sums=turns.reduce(plus,zero());
 const summaries=$('session-metrics'),models=$('session-models'),account=$('session-accounting');
 summaries.replaceChildren();models.replaceChildren();account.replaceChildren();
 $('session-scope').textContent=session
  ? `${session.role} · ${p.range.timed?'Selected timestamps':p.range.all?'All retained history':'Turns started in the selected dates'}`
  : 'This session has no retained usage in the selected period.';
 $('session-turn-note').textContent=turns.length
  ? `Showing ${Math.min(turns.length,sessionTurnLimit)} of ${turns.length} retained turns${session?.turns>turns.length?' · older turn details omitted':''}.`
  : 'No turn details available.';
 if(session){
  const turnTotal=p.range.all?report.coverage.allTurns:p.turns.length;
  for(const [label,value,caption] of [
   ['Priced cost',costText(session),session.pricedRequests?labelShare(session.costUSD,p.totals.costUSD,'period priced cost'):'Price unavailable'],
   ['Tokens',compact.format(session.total_tokens),labelShare(session.total_tokens,p.totals.total_tokens,'period tokens')],
   ['Requests',integer.format(session.requests),labelShare(session.requests,p.totals.requests,'period requests')],
   ['Turns',session.turns??'—',session.turns!=null?labelShare(session.turns,turnTotal,'period turns'):'Count unavailable']
  ]){
   const box=node('div');
   box.append(node('span','',label),node('strong','',value),node('small','',caption));summaries.append(box);
  }
  const breakdown=new Map(),rows=p.range.timed?p.events.filter(e=>e.session===sessionId):turns;
  for(const t of rows){
   if(!breakdown.has(t.model))breakdown.set(t.model,zero());
   plus(breakdown.get(t.model),t);
  }
  const list=node('dl','record-list');
  for(const [model,m] of [...breakdown].sort((a,b)=>b[1].total_tokens-a[1].total_tokens)){
   appendRecord(list,prettyModel(model),`${compact.format(m.total_tokens)} tokens · ${costText(m)}`,
    `${labelShare(m.total_tokens,sums.total_tokens,'retained tokens')} · ${m.pricedRequests?labelShare(m.costUSD,sums.costUSD,'retained cost'):'Price unavailable'}`);
  }
  models.append(list);
  appendRecord(account,'Input read from cache',share(session.cached_input_tokens,session.input_tokens),integer.format(session.cached_input_tokens)+' tokens');
  appendRecord(account,'Cache write',share(session.cache_write_input_tokens,session.input_tokens),integer.format(session.cache_write_input_tokens)+' tokens');
  appendRecord(account,'Price coverage',share(session.pricedRequests,session.requests),`${session.pricedRequests} of ${session.requests} requests`);
  const highest=turns.reduce((best,t)=>t.pricedRequests&&(!best||t.costUSD>best.costUSD)?t:best,null);
  if(highest){
   appendRecord(account,'Highest-priced retained turn',costText(highest));
   const link=node('button','text-button','Turn '+highest.id.slice(0,6)+' ›');
   link.id='highest-cost-turn';link.addEventListener('click',()=>openTurn(highest,session,'session',link.id));
   account.lastElementChild.lastElementChild.append(link);
  }
 }
 turnRows('session-turns',turns.slice(0,sessionTurnLimit),session||sums,'session');
 $('more-session-turns').hidden=sessionTurnLimit>=turns.length;
}
function currentViewHash(){
 return view==='overview'?'':'#'+view+(sessionId?'/'+sessionId:'');
}
function navigate(tab,id=null){
 if(tab===view&&id===sessionId)return;
 if(tab==='sessions'&&!id&&sessionId){returnToSessions();return;}
 if(id){sessionScroll=scrollY;sessionTurnLimit=12;}
 history.pushState({meter:true,fromList:!!id},'',tab==='overview'?location.pathname:'#'+tab+(id?'/'+id:''));
 readNavigation();
 window.scrollTo(0,0);
 $('page-title').focus({preventScroll:true});
}
function readNavigation(){
 closeTurn();
 const [tab,id]=location.hash.slice(1).split('/');
 sessionId=tab==='sessions'&&/^[a-f0-9]{24}$/.test(id)?id:null;
 changeView(['sessions','models','privacy'].includes(tab)?tab:'overview');
 if(report)renderSessionDetail(period());
}
function returnToSessions(){
 if(history.state?.fromList){history.back();return;}
 const previous=sessionId;
 history.replaceState({meter:true},'','#sessions');
 readNavigation();
 restoreSessionRow(previous);
}
function restoreSessionRow(id){
 window.scrollTo(0,sessionScroll);
 ($(id?'session-'+id:'page-title')||$('page-title')).focus({preventScroll:true});
}
window.addEventListener('popstate',()=>{
 if(!csrf)return;
 const previous=sessionId,tab=view,wasOpen=$('turn-dialog').open;
 const next=history.state;
 if(wasOpen&&!next?.turnId&&location.hash===currentViewHash()){closeTurn();return;}
 readNavigation();
 if(next?.turnId&&report){
  const p=period(),turn=p.turns.find(t=>t.id===next.turnId&&(!sessionId||t.session===sessionId));
  if(turn){
   const total=sessionId?selectSessions(report,p).find(s=>s.id===sessionId):p.totals;
   if(total){openTurn(turn,total,sessionId?'session':'period',next.turnSource,false);return;}
  }
 }
 if(previous&&!sessionId&&view==='sessions')restoreSessionRow(previous);
 else if(previous!==sessionId||tab!==view){window.scrollTo(0,0);$('page-title').focus({preventScroll:true});}
});

function renderModels(p){
 const body=$('models-body');body.replaceChildren();
 for(const m of p.models){
  const row=node('tr');
  row.append(node('td','',prettyModel(m.model)),node('td','',integer.format(m.requests)),node('td','',compact.format(m.input_tokens)),
   node('td','',compact.format(m.cached_input_tokens)),node('td','',compact.format(m.output_tokens)),
   costShareCell(m,p.totals.costUSD,'period','model'),
   usageCell(compact.format(m.total_tokens),m.total_tokens,p.totals.total_tokens,'period tokens','tokens for this model','tokens in the selected period'),
   node('td','',compact.format(m.cache_write_input_tokens)));
  body.append(row);
 }
 if(!p.models.length)emptyTable(body,8,'No model activity in this period.');
}

function renderPrices(){const body=$('prices-body');body.replaceChildren();for(const [name,p]of Object.entries(report.pricing.models)){const row=node('tr');row.append(node('td','',prettyModel(name)),node('td','',money(p.input)),node('td','',money(p.cached)),node('td','',p.write===undefined?'—':money(p.write)),node('td','',money(p.output)));body.append(row);}}
async function refresh(){if(polling||!csrf||requiredChange)return;polling=true;const requestedSession=csrf;$('refresh').disabled=true;try{const next=await api('/api/report');if(csrf!==requestedSession)return;report=next;$('global-error').hidden=true;render();}catch(e){if(csrf===requestedSession){$('global-error').textContent=e.message;$('global-error').hidden=false;}}finally{polling=false;$('refresh').disabled=false;}}
function changeView(name){
 if(view!==name)clearShare();
 view=name;
 for(const v of ['overview','sessions','models','privacy'])$('view-'+v).hidden=v!==name;
 for(const button of document.querySelectorAll('[data-view]')){
  const active=button.dataset.view===name;
  button.classList.toggle('active',active);
  if(active)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current');
 }
 const titles={overview:'Usage register',sessions:'Sessions',models:'Models',privacy:'Pricing & coverage'};
 $('page-title').textContent=name==='sessions'&&sessionId?'Session '+sessionId.slice(0,8):titles[name];
 $('range-row').hidden=name==='privacy';
 $('date-caption').hidden=name==='privacy';
 $('back-sessions').hidden=name!=='sessions'||!sessionId;
}
function openPassword(required=false){requiredChange=required;$('password-title').textContent=required?'Set your personal passphrase':'Change your passphrase';$('cancel-password').hidden=required;$('password-error').textContent='';$('password-dialog').showModal();}
$('password-dialog').addEventListener('cancel',e=>{if(requiredChange)e.preventDefault();});
$('cancel-password').addEventListener('click',()=>$('password-dialog').close());
$('privacy-password').addEventListener('click',()=>openPassword());

$('password-form').addEventListener('submit',async e=>{e.preventDefault();const button=e.submitter;button.disabled=true;try{if($('new-passphrase').value!==$('confirm-passphrase').value)throw new Error('The new passphrases do not match.');const session=await api('/api/password','POST',{current:$('current-passphrase').value,newPassphrase:$('new-passphrase').value});$('password-form').reset();requiredChange=false;$('password-dialog').close();await signedIn(session);toast('Your passphrase was updated.');}catch(e){$('password-error').textContent=e.message;}finally{button.disabled=false;}});
$('login-form').addEventListener('submit',async e=>{e.preventDefault();const button=e.submitter;button.disabled=true;$('login-error').textContent='';try{const session=await api('/api/login','POST',{passphrase:$('passphrase').value});$('login-form').reset();await signedIn(session);}catch(e){$('login-error').textContent=e.message;}finally{button.disabled=false;}});
$('privacy-logout').addEventListener('click',async()=>{try{await api('/api/logout','POST',{});signedOut();}catch(e){toast(e.message);}});
$('refresh').addEventListener('click',refresh);
for(const b of document.querySelectorAll('[data-view]'))b.addEventListener('click',()=>navigate(b.dataset.view));
for(const [value,label]of PRESETS){
 $('period-select').add(new Option(label,value));
 if(['15m','1h','5h','24h','today','7d','30d','this-month'].includes(value)){
  const preset=node('button','secondary',label);preset.type='button';preset.dataset.preset=value;
  preset.addEventListener('click',()=>{chooseRange({preset:value});$('range-dialog').close();});
  $('quick-ranges').append(preset);
 }
}
$('period-select').value=selection.preset;
$('period-select').addEventListener('change',()=>{const preset=$('period-select').value;if(preset==='custom'){openRange();$('period-select').value=selection.preset;}else chooseRange({preset});});
$('custom-range').addEventListener('click',openRange);
$('cancel-range').addEventListener('click',()=>$('range-dialog').close());
$('include-time').addEventListener('change',()=>{$('time-fields').hidden=!$('include-time').checked;});
$('range-form').addEventListener('submit',e=>{e.preventDefault();try{const next={preset:'custom',start:$('range-start').value,end:$('range-end').value,timed:$('include-time').checked,startTime:$('range-start-time').value,endTime:$('range-end-time').value};resolveRange(next);chooseRange(next);$('range-dialog').close();}catch(error){$('range-error').textContent=error.message;}});
for(const [id,direction]of [['previous-period',-1],['next-period',1]])$(id).addEventListener('click',()=>{const next=shiftRange(resolveRange(selection),direction);if(next)chooseRange(next);});
for(const m of ['tokens','cost'])$('chart-'+m).addEventListener('click',()=>{measure=m;for(const a of ['tokens','cost']){$('chart-'+a).classList.toggle('selected',a===m);$('chart-'+a).setAttribute('aria-pressed',a===m);}if(report)renderChart(period());});
$('model-filter').addEventListener('change',()=>{filter=$('model-filter').value;limit=12;if(report)renderTurns(period());});
$('more-turns').addEventListener('click',()=>{limit+=20;renderTurns(period());});
$('export').addEventListener('click',()=>{if(!report)return;const p=period(),columns=['id','session','at','model','tier','effort','role',...keys,'toolCalls','durationSeconds','scope','lastUsageAt','turnStartedAt'];const rows=p.turns.filter(t=>view==='sessions'&&sessionId?t.session===sessionId:view!=='overview'||filter==='all'||t.model===filter);const csv=[columns.join(','),...rows.map(r=>columns.map(k=>k==='at'?new Date(r.at*1000).toISOString():k==='scope'?(r.windowed?'selected-time':'whole-turn'):k==='lastUsageAt'?(r.windowed?new Date(r.lastUsageAt*1000).toISOString():''):k==='turnStartedAt'?(r.startedAt!=null?new Date(r.startedAt*1000).toISOString():''):r[k]).join(','))].join('\r\n');const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));const link=node('a');link.href=url;link.download='meter-turns-'+(view==='sessions'&&sessionId?'session-'+sessionId.slice(0,8)+'-':'')+(p.range.all?'all-time':p.range.timed?p.range.start+'T'+timeKey(p.range.from).replaceAll(':','-')+'_'+p.range.end+'T'+timeKey(p.range.to-1).replaceAll(':','-')+'-IST':p.range.start+'_'+p.range.end)+'.csv';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);});
for(const [container,target,scope] of [['overview-turns','turns','period'],['session-turns','session-turns','session']]){
 const table=$('turn-table').content.cloneNode(true);
 table.querySelector('tbody').id=target+'-body';
 for(const label of table.querySelectorAll('[data-denominator]'))label.textContent='% of '+scope+' '+label.dataset.denominator;
 $(container).append(table);
}
$('close-turn').addEventListener('click',dismissTurn);
$('turn-dialog').addEventListener('cancel',e=>{e.preventDefault();dismissTurn();});
$('turn-dialog').addEventListener('click',e=>{
 if(e.target!==$('turn-dialog'))return;
 const b=e.target.getBoundingClientRect();
 if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom)dismissTurn();
});
$('back-sessions').addEventListener('click',returnToSessions);
$('view-models-link').addEventListener('click',()=>navigate('models'));
for(const order of ['recent','cost']){
 $('sort-'+order).addEventListener('click',()=>{
  sessionOrder=order;sessionLimit=12;
  for(const option of ['recent','cost']){
   $('sort-'+option).classList.toggle('selected',option===order);
   $('sort-'+option).setAttribute('aria-pressed',option===order);
  }
  if(report)renderSessions(period());
 });
}
$('more-sessions').addEventListener('click',()=>{sessionLimit+=12;renderSessions(period());});
$('more-session-turns').addEventListener('click',()=>{sessionTurnLimit+=12;renderSessionDetail(period());});
if(history.state?.turnId){
 const {turnId,turnSource,...viewState}=history.state;
 history.replaceState(viewState,'',location.href);
}
readNavigation();
narrowChart.addEventListener('change',()=>{if(report)renderChart(period());});
setInterval(()=>{if(!document.hidden&&csrf&&!requiredChange)refresh();},30000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&csrf)refresh();});
api('/api/session').then(s=>{if(s.authenticated)signedIn(s);}).catch(()=>{$('login-error').textContent='Unable to connect. Please try again.';});

if ('serviceWorker' in navigator) {
 navigator.serviceWorker.register('/service-worker.js').catch(error => {
  console.warn('Meter could not set up offline startup:', error.message);
 });
}
