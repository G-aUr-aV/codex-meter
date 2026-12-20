'use strict';
import {PRESETS,dateKey,timeKey,timestampLabel,resolveRange,shiftRange,rangeLabel} from './time-range.mjs';
import {METRICS,zero,plus,selectSessions,selectUsage,usageTimeline,comparisonPeriod} from './usage.mjs';
const $=id=>document.getElementById(id);
const compact=new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:1});
const integer=new Intl.NumberFormat('en-US');
const usd=digits=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',minimumFractionDigits:2,maximumFractionDigits:digits});
const dollars=usd(2),subDollar=usd(4);
const money=n=>(n<1?subDollar:dollars).format(n);
const keys=METRICS;
function share(part,total){
 if(!total)return '—';
 const pct=100*part/total;
 return pct>0&&pct<0.05?'<0.1%':pct.toFixed(1)+'%';
}
const labelShare=(part,total,label)=>total ? share(part,total)+' of '+label : 'Share unavailable';
const moneyDetail=usd(9);
let sessionId=null,sessionOrder='recent',sessionLimit=12,sessionTurnLimit=12,sessionScroll=0,drawerSource=null;
const prettyModel=s=>s==='codex-auto-review'?'Internal review':s==='unknown'?'Unrecognized model':s==='mixed'?'Multiple models':s.replace('gpt-','GPT-').replace(/-sol$/,' Sol').replace(/-luna$/,' Luna').replace(/-astra$/,' Astra').replace(/-terra$/,' Terra');
const shortDate=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Kolkata',month:'short',day:'numeric'});
const dateLabel=s=>shortDate.format(new Date(s+'T00:00:00+05:30'));
const localClock=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Kolkata',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',second:'2-digit'});
const clock=s=>localClock.format(new Date(s*1000));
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
function signedOut(){
 clearShare();closeTurn();csrf=null;report=null;displayed=null;sessionId=null;
 zoomStack=[];zoomIndex=0;selection={preset:'7d'};filter='all';limit=12;
 $('role-filter').value='all';$('turn-sort').value='recent';
 $('global-error').hidden=true;$('global-error').textContent='';
 history.replaceState(null,'',location.pathname);changeView('overview');
 $('range-dialog').close();$('password-dialog').close();$('password-form').reset();
 $('app').hidden=true;$('login-screen').hidden=false;
 for(const id of ['session-turns-body','session-models','session-accounting','session-metrics','turn-detail',
  'turns-body','sessions-body','models-body','model-mix','chart','token-composition','privacy-coverage',
  'date-caption','turn-meta','turn-title','chart-total','chart-peak','chart-legend','comparison-note','turns-caption',
  'cost-change','tokens-change','requests-change','turns-change','session-scope','sessions-caption','session-turn-note',
  'reasoning-note','sync-status','model-filter','prices-body','undo-zoom'])$(id).replaceChildren();
 $('coverage-note').lastElementChild.textContent='';
 for(const label of document.querySelectorAll('[id^=metric-]'))label.textContent='—';
 for(const label of document.querySelectorAll('.reading small')){label.removeAttribute('title');label.removeAttribute('aria-label');}
 $('period-select').value=selection.preset;$('range-history').hidden=true;
 $('range-form').reset();$('range-history').textContent='';$('range-error').textContent='';
 $('password-error').textContent='';$('login-error').textContent='';
 $('clear-filters').hidden=true;$('back-chart').hidden=true;
}
function toast(text){$('toast').textContent=text;$('toast').hidden=false;setTimeout(()=>{$('toast').hidden=true;},3500);}
async function signedIn(session){
 csrf=session.csrf;requiredChange=session.mustChangePassword;
 if(requiredChange){$('login-screen').hidden=false;$('app').hidden=true;openPassword(true);return;}
 readNavigation();
 $('login-screen').hidden=true;$('app').hidden=false;
 await refresh();
}
// Reuse the visible snapshot until a refresh or range change. A rolling
// window must not move independently when sorting, charting or exporting.
let displayed=null;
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
function setTheme(theme){
 const light=theme==='light';
 document.documentElement.dataset.theme=light?'light':'dark';
 document.querySelector('meta[name="theme-color"]').content=light?'#f6f6fa':'#111116';
 $('theme').title='Switch to '+(light?'dark':'light')+' theme';
 $('theme').setAttribute('aria-label',$('theme').title);
 $('theme').querySelector('use').setAttribute('href',light?'#moon':'#sun');
}
let preferredTheme;
try{preferredTheme=localStorage.getItem('meter-theme');}catch{}
setTheme(preferredTheme);
$('theme').addEventListener('click',()=>{
 const next=document.documentElement.dataset.theme==='dark'?'light':'dark';
 setTheme(next);
 try{localStorage.setItem('meter-theme',next);}catch{}
});

// The history entry holds only an opaque index. Keep dates and filters in
// memory so a reload or sign-out forgets the investigation.
let zoomStack=[],zoomIndex=0;
function zoomLabel(){
 const parent=zoomStack[zoomIndex-1]?.selection;
 $('undo-zoom').hidden=!parent||view!=='overview';
 if(parent)$('undo-zoom').textContent='← Back to '+(parent.preset==='custom'?rangeLabel(resolveRange(parent)):PRESETS.find(([key])=>key===parent.preset)[1]);
}
function captureZoom(){
 return {selection,filter,limit,role:$('role-filter').value,sort:$('turn-sort').value,scroll:scrollY,left:$('chart').querySelector('.plot')?.scrollLeft||0};
}
function zoomTo(next,index){
 zoomStack.length=zoomIndex;
 zoomStack.push({...captureZoom(),index});
 history.replaceState({...history.state,zoom:zoomIndex},'',location.href);
 zoomIndex++;
 selection=next;limit=12;sessionLimit=12;sessionTurnLimit=12;
 zoomStack.push(captureZoom());
 history.pushState({meter:true,zoom:zoomIndex},'',location.href);
 render();
 window.scrollTo(0,0);
 $('undo-zoom').focus({preventScroll:true});
}
function restoreZoom(index){
 const saved=zoomStack[index];
 if(!saved||index===zoomIndex)return false;
 zoomIndex=index;
 selection=saved.selection;filter=saved.filter;limit=saved.limit;
 $('role-filter').value=saved.role;$('turn-sort').value=saved.sort;
 render();
 const plot=$('chart').querySelector('.plot');
 if(plot)plot.scrollLeft=saved.left;
 window.scrollTo(0,saved.scroll);
 ($('bucket-'+saved.index)||$('undo-zoom')).focus({preventScroll:true});
 return true;
}
$('undo-zoom').addEventListener('click',()=>{
 if(history.state?.zoom===zoomIndex)history.back();
 else restoreZoom(zoomIndex-1);
});
function chooseRange(next){
 zoomStack=[];zoomIndex=0;
 selection=next;limit=12;sessionLimit=12;sessionTurnLimit=12;
 render();
}

function openRange(){
 const r=displayed?.range||resolveRange(selection),today=dateKey(Date.now()/1000);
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
 displayed=selectUsage(report,resolveRange(selection));
 const p=displayed,t=p.totals;
 zoomLabel();
 $('metric-cost').textContent=t.pricedRequests?money(t.costUSD):t.requests?'—':'$0.00';
 $('metric-coverage').textContent=t.requests?(t.unpricedRequests?integer.format(t.pricedRequests)+' of '+integer.format(t.requests)+' requests priced':'Estimated in USD'):'No recorded requests';
 $('metric-tokens').textContent=compact.format(t.total_tokens);
 $('metric-io').textContent=compact.format(t.input_tokens)+' input · '+compact.format(t.output_tokens)+' output';
 $('metric-cache').textContent=share(t.cached_input_tokens,t.input_tokens);
 $('metric-cached').textContent=`${compact.format(t.cached_input_tokens)} of input cached`;
 $('metric-turns').textContent=integer.format(p.range.all?report.coverage.allTurns:p.turns.length);
 const sessions=p.range.all?report.coverage.allSessions:new Set(p.turns.map(t=>t.session)).size;
 $('metric-sessions').textContent=integer.format(sessions)+(sessions===1?' local session':' local sessions')+
  (!p.range.all&&!p.range.timed&&report.coverage.omittedTurns?' · retained turns':'');
 renderStatistics(p);
 renderRange(p);
 const age=Math.max(0,Math.round(Date.now()/1000-report.generatedAt));
 $('sync-status').classList.toggle('stale',age>90);
 $('sync-status').replaceChildren(node('span','status-dot'),document.createTextNode(age>90?`Snapshot ${Math.floor(age/60)}m old`:'Updated just now'));
 let note='Costs estimate equivalent API usage in USD. Subscription charges are excluded.';
 if(t.unpricedRequests)note+=` ${integer.format(t.unpricedRequests)} requests have no reliable price and are excluded from the cost subtotal. Their tokens are included.`;
 if(report.coverage.lagBytes)note+=' Some log bytes are awaiting collection.';
 if(report.coverage.malformedLines||report.coverage.oversizedLines||report.coverage.counterResets||report.coverage.compressedFilesFailed||report.coverage.unsupportedFiles)note+=' Some source records could not be counted reliably; see Pricing & coverage.';
 if(p.range.timed)note+=' Usage is assigned to each logged timestamp; it does not reconstruct when individual tokens were generated. Legacy batches are assigned to their log timestamp.';
 if(p.incomplete)note+=p.range.timed?' This window reaches beyond available time detail; the displayed subtotal is partial. Older usage remains in date totals and All time.':' This date range reaches beyond available daily history; the displayed subtotal may be incomplete. All time retains the full ledger total.';
 if(p.range.timed&&p.available===false)note+=' Time detail is not ready; refresh after the next collection.';
 $('coverage-note').lastElementChild.textContent=note;
 renderChart(p);renderComposition(t);renderMix(p);renderTurns(p);renderSessions(p);renderSessionDetail(p);renderModels(p);renderPrices();
 if(focused&&document.activeElement===document.body)$(focused)?.focus({preventScroll:true});
 renderCoverage(report.coverage);
}
function renderCoverage(c){
 const list=$('privacy-coverage');
 list.replaceChildren();
 appendRecord(list,'Retained files',integer.format(c.sourceFiles));
 appendRecord(list,'Sessions',integer.format(c.allSessions));
 appendRecord(list,'Recorded turns',integer.format(c.allTurns),c.omittedTurns?integer.format(c.omittedTurns)+' older turns outside the detailed list':'');
 appendRecord(list,'Archives read',integer.format(c.compressedFilesCompleted)+' of '+integer.format(c.compressedFiles));
 const problems=[
  ['Malformed lines',c.malformedLines],['Oversized lines',c.oversizedLines],['Ambiguous counter resets',c.counterResets],
  ['Unreadable archives',c.compressedFilesFailed],['Unsupported files',c.unsupportedFiles],['Bytes awaiting collection',c.lagBytes]
 ];
 for(const [label,count] of problems)if(count)appendRecord(list,label,integer.format(count));
}
const measures={
 cost:{label:'Cost',metric:'costUSD',format:money},
 tokens:{label:'Tokens',metric:'total_tokens',format:v=>compact.format(v)},
 requests:{label:'Requests',metric:'requests',format:v=>integer.format(v)}
};
function measureValue(row){
 const {format,metric}=measures[measure];
 if(measure==='cost'&&row.requests&&!row.pricedRequests)return 'Unpriced';
 return format(row[metric]);
}

function describeBucket(bucket,granularity){
 const {start,end,timed,startTime,endTime}=bucket.selection;
 const date=dateLabel(start);
 if(!timed)return {tick:date,description:date+(start!==end?' – '+dateLabel(end):'')};
 const tick=granularity==='day'?date:startTime.slice(0,granularity==='second'?8:5);
 const description=date+' '+startTime+(bucket.at===bucket.endAt?'':' – '+(end===start?'':dateLabel(end)+' ')+endTime);
 return {tick,description};
}

function renderChart(p){
 const chart=$('chart');
 const oldPlot=chart.querySelector('.plot'),oldScroll=oldPlot?.scrollLeft;
 const onLatest=oldPlot&&oldPlot.scrollWidth-oldPlot.clientWidth-oldScroll<2;
 $('chart-peak').textContent='';
 const {metric,label}=measures[measure],{buckets,totals,clipped,granularity}=usageTimeline(report,p);
 const unit=granularity==='days'?'Grouped days':'By '+granularity;
 const subtitle=[unit,measure==='cost'?'USD estimates':'',clipped?'latest 365 days of retained history':''];
 const unpriced=measure==='cost'&&totals.requests&&!totals.pricedRequests;
 $('chart-subtitle').textContent=subtitle.filter(Boolean).join(' · ');
 const sum=measureValue(totals);
 $('chart-total').textContent=(clipped?'Plotted':measure==='cost'?'Total':label)+' · '+sum;
 const legend=$('chart-legend');
 chart.replaceChildren();
 if(!totals.requests){
  legend.textContent='';
  chart.append(node('p','empty-state',p.incomplete?'No retained records available in this range.':clipped?'No recorded activity in the chart’s date window.':'No recorded activity in this period.'));
  return;
 }
 if(unpriced){
  legend.textContent='No priced requests';
  chart.append(node('p','empty-state','No cost estimate is available. Switch to Tokens or Requests to inspect activity.'));
  return;
 }
 const max=Math.max(...buckets.map(d=>d[metric]));
 if(max&&buckets.length>1){
  const peak=buckets.find(b=>b[metric]===max);
  $('chart-peak').textContent='Peak · '+describeBucket(peak,granularity).tick;
 }
 const step=Math.pow(10,Math.floor(Math.log10(max||1))-1);
 const ceiling=Math.ceil((max||1)/(4*step))*4*step;
 const plot=node('div','plot'),axis=node('div','axis');
 const dense=buckets.length>8,short=narrowChart.matches;
 const maxTicks=short?5:8;
 const labelStep=buckets.length<=7&&!buckets[0].selection.timed?1:Math.min(4,Math.ceil(buckets.length/maxTicks));
 const one=buckets.length===1;
 const hint=one?'':(buckets.some(b=>b.partial)?'Partial history · ':'')+'Select a bar to zoom in';
 if(one&&!p.range.timed&&granularity==='day')$('chart-subtitle').textContent+=' · Hourly detail unavailable';
 legend.textContent=hint;
 axis.setAttribute('aria-hidden','true');
 const tickCount=measure==='requests'&&max<4?Math.max(1,max):4;
 const top=measure==='requests'?Math.ceil(max/tickCount)*tickCount:ceiling;
 for(let i=tickCount;i>=0;i--){
  const n=top*i/tickCount;
  const value=measure==='cost'?'$'+(top<1?Number(n.toPrecision(3)):compact.format(n)):compact.format(n);
  axis.append(node('span','',value));
 }
 const columns=node('div','columns');
 columns.classList.toggle('dense',dense);
 columns.style.setProperty('--grid-step',100/tickCount+'%');

 buckets.forEach((bucket,i)=>{
  const {tick,description}=describeBucket(bucket,granularity);
  const value=bucket[metric],peak=value>0&&value===max;
  const missing=bucket.partial&&!bucket.requests;
  const noRate=measure==='cost'&&bucket.requests&&!bucket.pricedRequests;
  const display=missing?'No detail':measureValue(bucket);
  const text=[description,display,(!missing&&!noRate)?share(value,p.totals[metric])+' of period':'',
   bucket.partial?'Partial history':'',measure==='cost'&&bucket.unpricedRequests?integer.format(bucket.unpricedRequests)+' unpriced':''].filter(Boolean).join(' · ');

  const button=node('button','bucket'+(peak?' peak':''));
  button.id='bucket-'+i;
  button.setAttribute('aria-label',text+(one?'':'. Zoom in'));
  if(one)button.setAttribute('aria-disabled','true');
  button.tabIndex=i===buckets.length-1?0:-1;
  const height=top?100*value/top:0;
  const bar=svg('svg',{'aria-hidden':'true',width:'100%',height:'100%'});
  bar.append(svg('rect',{x:0,y:0,width:'100%',height:'100%',class:'chart-bar'}));
  const fill=node('span','bar-fill');
  fill.style.height=height+'%';
  if(noRate||missing)fill.classList.add('missing');
  const marker=node('span','bar-value',noRate?'N/A':missing?'—':display);
  if(display.length>7)marker.classList.add('long');
  if(!dense)fill.append(marker);
  const labelNode=node('span','bar-label');
  if(i%labelStep===0){
   labelNode.textContent=short&&labelStep===1&&buckets.length>4&&tick.includes(' ')?tick.split(' ')[1]:tick;
  }
  fill.prepend(bar);
  button.append(fill,labelNode);
  const show=()=>{legend.textContent=text;};
  button.addEventListener('pointerenter',show);
  button.addEventListener('focus',show);
  button.addEventListener('blur',()=>{legend.textContent=hint;});
  if(!one)button.addEventListener('click',()=>zoomTo(bucket.selection,i));
  columns.append(button);
 });
 columns.addEventListener('keydown',event=>{
  const index=[...columns.children].indexOf(document.activeElement);
  const dest={ArrowLeft:index-1,ArrowRight:index+1,Home:0,End:buckets.length-1}[event.key];
  if(dest===undefined)return;
  event.preventDefault();
  columns.children[Math.max(0,Math.min(buckets.length-1,dest))].focus();
 });
 columns.addEventListener('focusin',e=>{
  for(const b of columns.children)b.tabIndex=e.target===b?0:-1;
 });
 columns.addEventListener('pointerleave',()=>{
  if(!columns.contains(document.activeElement))legend.textContent=hint;
 });
 plot.append(columns);
 chart.append(axis,plot);
 const plotKey=p.range.preset+'-'+(p.range.preset==='custom'?p.range.from:'')+'-'+granularity;
 chart.classList.toggle('changed',oldPlot?.dataset.key!==plotKey||oldPlot?.dataset.measure!==measure);
 plot.dataset.key=plotKey;plot.dataset.measure=measure;
 plot.scrollLeft=oldPlot?.dataset.key===plotKey&&!onLatest?oldScroll:plot.scrollWidth;
}

$('back-chart').addEventListener('click',()=>{
 const source=[...$('model-mix').querySelectorAll('.model-line')].find(b=>b.dataset.model===filter);
 const target=source||$('chart-heading');
 target.scrollIntoView({block:'center'});
 target.focus({preventScroll:true});
});
function inspectModel(model){
 if(view!=='overview')navigate('overview');
 filter=model;$('role-filter').value='all';limit=12;
 renderTurns(displayed);
 $('turns-heading').focus({preventScroll:true});
 $('turns-panel').scrollIntoView({block:'start'});
}

function renderMix(p){
 const target=$('model-mix'),{label,metric}=measures[measure];
 $('mix-title').textContent=label+' by model';
 target.replaceChildren();
 if(!p.models.length){target.append(node('p','empty-state','No model activity in this period.'));return;}
 const sorted=[...p.models].sort((a,b)=>b[metric]-a[metric]);
 const models=sorted.length>5?[...sorted.slice(0,4),{...sorted.slice(4).reduce(plus,zero()),other:true}]:sorted;
 const ring=node('div','ring');
 const graph=svg('svg',{viewBox:'0 0 120 120','aria-hidden':'true'});
 const circle={cx:60,cy:60,r:52,pathLength:100,fill:'none','stroke-width':14};
 graph.append(svg('circle',{...circle,class:'track'}));
 const total=p.totals[metric];
 let offset=0;
 const number=node('strong','',p.models.length);
 const caption=node('small','',p.models.length===1?'model':'models');
 const center=node('div');
 center.append(number,caption);ring.append(graph,center);
 const rows=node('div','model-rows');
 models.forEach((m,i)=>{
  const title=m.other?'Other models':prettyModel(m.model);
  const width=total?m[metric]*100/total:0;
  const arc=svg('circle',{...circle,class:'slice series-'+i,transform:'rotate(-90 60 60)',
   'stroke-dasharray':Math.max(0,width-(width===100?0:Math.min(.65,width/3)))+' 100','stroke-dashoffset':-offset});
  offset+=width;graph.append(arc);
  const amount=measureValue(m);
  const pct=measure==='cost'&&!m.pricedRequests?'—':share(m[metric],total);
  const row=node('button','model-line series-'+i);
  row.id='model-row-'+i;
  if(!m.other)row.dataset.model=m.model;
  row.title=m.other?'View all models':'Filter turns by '+title;
  row.setAttribute('aria-label',title+', '+amount+', '+pct+'. '+row.title);
  row.append(node('i'),node('span','model-name',title),node('strong','',amount),node('small','',pct));
  row.addEventListener('click',()=>m.other?navigate('models'):inspectModel(m.model));
  const highlight=active=>{
   arc.classList.toggle('highlight',active);
   number.textContent=active?pct:p.models.length;
   caption.textContent=active?'of '+label.toLowerCase():p.models.length===1?'model':'models';
  };
  row.addEventListener('pointerenter',()=>highlight(true));
  row.addEventListener('pointerleave',()=>highlight(false));
  row.addEventListener('focus',()=>highlight(true));
  row.addEventListener('blur',()=>highlight(false));
  rows.append(row);
 });
 target.append(ring,rows);
}

function renderStatistics(p){
 const t=p.totals,old=comparisonPeriod(report,p);
 let comparing=false;
 function compare(id,current,baseline,format=integer){
  const tag=$(id);
  tag.textContent='';
  tag.removeAttribute('aria-label');tag.removeAttribute('title');
  if(!baseline)return;
  comparing=true;
  const magnitude=share(Math.abs(current-baseline),baseline);
  tag.className=current>baseline?'increase':current<baseline?'decrease':'flat';
  tag.textContent=(current>baseline?'↑ ':current<baseline?'↓ ':'')+magnitude;
  const previous='Previous period · '+(typeof format==='function'?format(baseline):format.format(baseline));
  tag.title=previous;
  tag.setAttribute('aria-label',tag.textContent+' · '+previous);
 }
 compare('cost-change',t.costUSD,t.unpricedRequests||old?.totals.unpricedRequests?0:old?.totals.costUSD,money);
 compare('tokens-change',t.total_tokens,old?.totals.total_tokens);
 compare('turns-change',p.turns.length,p.range.timed||!report.coverage.omittedTurns?old?.turns.length:0);
 compare('requests-change',t.requests,old?.totals.requests);
 $('comparison-note').hidden=!comparing;
 if(comparing){
  const ongoing=!p.range.timed&&p.range.end===dateKey(Date.now()/1000);
  $('comparison-note').textContent='Change vs '+rangeLabel(old.range)+(ongoing?' · Today is still in progress':'');
 }
 $('metric-requests').textContent=integer.format(t.requests);
 $('metric-unpriced').textContent=t.unpricedRequests?integer.format(t.unpricedRequests)+' unpriced · '+share(t.unpricedRequests,t.requests):
  t.requests?'All requests priced':'No requests';
 const pricedTokens=p.range.timed?p.events.reduce((n,e)=>n+(e.pricedRequests?e.total_tokens:0),0)
  : t.pricedRequests===t.requests?t.total_tokens:0;
 $('efficiency-label').textContent=pricedTokens?'Cost per 1M':'Price coverage';
 $('metric-efficiency').textContent=pricedTokens?money(t.costUSD*1e6/pricedTokens):share(t.pricedRequests,t.requests);
 $('efficiency-caption').textContent=pricedTokens?'Priced tokens':'Of requests';
}

function renderComposition(t){
 const parts=[
  ['Cache read','read',t.cached_input_tokens],
  ['Uncached input','input',Math.max(0,t.input_tokens-t.cached_input_tokens-t.cache_write_input_tokens)],
  ['Cache write','write',t.cache_write_input_tokens],
  ['Output','output',t.output_tokens]
 ];
 const track=svg('svg',{viewBox:'0 0 100 10',preserveAspectRatio:'none',class:'composition-track','aria-hidden':'true'});
 const ledger=node('dl','composition-ledger');
 let offset=0;
 for(const [label,key,value] of parts){
  const width=t.total_tokens?value/t.total_tokens*100:0;
  track.append(svg('rect',{x:offset,y:0,width,height:10,class:'fill-'+key}));offset+=width;
  const row=node('div'),name=node('dt'),detail=node('dd');
  name.append(node('i','key-'+key),document.createTextNode(label));
  detail.append(node('span','',compact.format(value)),node('small','',share(value,t.total_tokens)));
  row.title=integer.format(value)+' of '+integer.format(t.total_tokens)+' tokens';
  row.append(name,detail);ledger.append(row);
 }
 $('token-composition').replaceChildren(track,ledger);
 $('reasoning-note').textContent=t.output_tokens?compact.format(t.reasoning_output_tokens)+' reasoning · '+labelShare(t.reasoning_output_tokens,t.output_tokens,'output'):'';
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
  first.append(button,node('div','turn-meta',t.role==='Review'?'Automatic review':t.role));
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
function matchingTurns(p){
 const role=$('role-filter').value,order=$('turn-sort').value;
 const participating=filter!=='all'&&p.events?new Set(p.events.filter(e=>e.model===filter).map(e=>e.turn)):null;
 const rows=p.turns.filter(t=>(filter==='all'||t.model===filter||participating?.has(t.id))&&(role==='all'||t.role===role));
 if(order==='cost')rows.sort((a,b)=>Number(!!b.pricedRequests)-Number(!!a.pricedRequests)||b.costUSD-a.costUSD);
 if(order==='tokens')rows.sort((a,b)=>b.total_tokens-a.total_tokens);
 return rows;
}
function renderTurns(p){
 clearShare();
 const select=$('model-filter'),models=[...new Set([...p.models.map(m=>m.model),...p.turns.map(t=>t.model)])];
 select.replaceChildren(new Option('All models','all'),...models.map(m=>new Option(prettyModel(m),m)));
 filter=models.includes(filter)?filter:'all';select.value=filter;
 const all=matchingTurns(p),shown=all.slice(0,limit);
 $('clear-filters').hidden=filter==='all'&&$('role-filter').value==='all';
 $('back-chart').hidden=filter==='all';
 turnRows('turns',shown,p.totals,'period');
 $('turns-caption').textContent='Showing '+shown.length+' of '+all.length+' retained turns'+(!p.range.timed&&report.coverage.omittedTurns?' · older details omitted':'');
 if(filter!=='all'&&filter!=='mixed'&&p.turns.some(t=>t.model==='mixed')){
  $('turns-caption').textContent+=p.range.timed?' · Mixed turns include all their models in this window.':' · Mixed turns have a separate model filter.';
 }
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
function sessionRows(p){
 return selectSessions(report,p).sort((a,b)=>(sessionOrder==='cost'?b.costUSD-a.costUSD:0)||b.at-a.at);
}
function renderSessions(p){
 const sessions=sessionRows(p);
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
 if(report)renderSessionDetail(displayed);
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
 if(!wasOpen&&view==='overview'&&!location.hash&&restoreZoom(next?.zoom))return;
 if(wasOpen&&!next?.turnId&&location.hash===currentViewHash()){closeTurn();return;}
 readNavigation();
 if(next?.turnId&&report){
  const p=displayed,turn=p.turns.find(t=>t.id===next.turnId&&(!sessionId||t.session===sessionId));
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
 const headers=[...body.closest('table').querySelectorAll('th')];
 for(const m of p.models){
  const row=node('tr');
  const first=node('td'),link=node('button','text-button',prettyModel(m.model)+' ›');
  link.id='model-'+m.model;
  link.addEventListener('click',()=>inspectModel(m.model));
  first.append(link);
  row.append(first,node('td','',integer.format(m.requests)),node('td','',compact.format(m.input_tokens)),
   node('td','',compact.format(m.cached_input_tokens)),node('td','',compact.format(m.output_tokens)),
   costShareCell(m,p.totals.costUSD,'period','model'),
   usageCell(compact.format(m.total_tokens),m.total_tokens,p.totals.total_tokens,'period tokens','tokens for this model','tokens in the selected period'),
   node('td','',compact.format(m.cache_write_input_tokens)),node('td','',share(m.cached_input_tokens,m.input_tokens)),
   node('td','',integer.format(m.unpricedRequests)));
  for(const [i,heading] of headers.entries()){
   const caption=node('span','mobile-label');
   caption.dataset.label=heading.textContent;
   caption.setAttribute('aria-hidden','true');row.cells[i].prepend(caption);
   const trigger=row.cells[i].querySelector('.share-trigger');
   if(trigger)trigger.id=link.id+'-share-'+i;
  }
  body.append(row);
 }
 if(!p.models.length)emptyTable(body,10,'No model activity in this period.');
}

function renderPrices(){const body=$('prices-body');body.replaceChildren();for(const [name,p]of Object.entries(report.pricing.models)){const row=node('tr');row.append(node('td','',prettyModel(name)),node('td','',money(p.input)),node('td','',money(p.cached)),node('td','',p.write===undefined?'—':money(p.write)),node('td','',money(p.output)));body.append(row);}}
async function refresh(){
 if(polling||!csrf||requiredChange)return;
 polling=true;
 const requestedSession=csrf;
 $('refresh').disabled=true;
 $('refresh').setAttribute('aria-busy','true');
 try{
  const next=await api('/api/report');
  if(csrf!==requestedSession)return;
  report=next;
  $('global-error').hidden=true;
  render();
 }catch(e){
  if(csrf===requestedSession){
   $('sync-status').classList.add('stale');
   $('sync-status').textContent=report?'Last snapshot':'No snapshot';
   $('global-error').textContent=e.message+(report?' Showing the last snapshot.':'')+' Use Refresh to retry.';
   $('global-error').hidden=false;
  }
 }finally{
  polling=false;
  $('refresh').disabled=false;
  $('refresh').removeAttribute('aria-busy');
 }
}
function changeView(name){
 if(view!==name)clearShare();
 view=name;
 for(const v of ['overview','sessions','models','privacy'])$('view-'+v).hidden=v!==name;
 for(const button of document.querySelectorAll('[data-view]')){
  const active=button.dataset.view===name;
  button.classList.toggle('active',active);
  if(active)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current');
 }
 const titles={overview:'Usage overview',sessions:'Sessions',models:'Models',privacy:'Pricing & coverage'};
 $('page-title').textContent=name==='sessions'&&sessionId?'Session '+sessionId.slice(0,8):titles[name];
 zoomLabel();
 $('export').title='Export '+(view==='models'?'model totals':view==='sessions'&&!sessionId?'session totals':'matching turns')+' as CSV';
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
for(const [id,direction]of [['previous-period',-1],['next-period',1]])$(id).addEventListener('click',()=>{const next=shiftRange(displayed?.range||resolveRange(selection),direction);if(next)chooseRange(next);});
for(const m of Object.keys(measures))$('chart-'+m).addEventListener('click',()=>{
 measure=m;
 for(const option of Object.keys(measures))$('chart-'+option).setAttribute('aria-pressed',option===m);
 if(report){const p=displayed;renderChart(p);renderMix(p);}
});
for(const control of ['turn-sort','role-filter','model-filter'])$(control).addEventListener('change',()=>{
 filter=$('model-filter').value;limit=12;
 if(report)renderTurns(displayed);
});
$('clear-filters').addEventListener('click',()=>{
 filter='all';$('role-filter').value='all';limit=12;
 if(report)renderTurns(displayed);
 $('model-filter').focus();
});
$('more-turns').addEventListener('click',()=>{limit+=20;renderTurns(displayed);});
function exportCSV(){
 if(!report)return;
 const p=displayed,r=p.range;
 let rows,columns,name;
 if(view==='models'){
  name='models';rows=p.models;columns=['model',...keys];
 }else if(view==='sessions'&&!sessionId){
  name='sessions';rows=sessionRows(p);columns=['id','role','at','turns',...keys];
 }else{
  name='turns'+(sessionId?'-session-'+sessionId.slice(0,8):'');
  rows=sessionId?p.turns.filter(t=>t.session===sessionId):matchingTurns(p);
  columns=['id','session','at','model','tier','effort','role',...keys,'toolCalls','durationSeconds','scope','lastUsageAt','turnStartedAt'];
 }
 function value(row,key){
  switch(key){
   case 'at':return new Date(row.at*1000).toISOString();
   case 'scope':return row.windowed?'selected-time':'whole-turn';
   case 'lastUsageAt':return row.windowed?new Date(row.lastUsageAt*1000).toISOString():'';
   case 'turnStartedAt':return row.startedAt!=null?new Date(row.startedAt*1000).toISOString():'';
   default:return row[key];
  }
 }
 // Values are the server's sanitized identifiers, numeric metrics and fixed enums.
 const csv=[columns.join(','),...rows.map(row=>columns.map(k=>value(row,k)).join(','))].join('\r\n');
 const suffix=r.all?'all-time':r.timed?r.start+'T'+timeKey(r.from).replaceAll(':','-')+'_'+r.end+'T'+timeKey(r.to-1).replaceAll(':','-')+'-IST':r.start+'_'+r.end;
 const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
 const link=node('a');link.href=url;link.download='meter-'+name+'-'+suffix+'.csv';link.click();
 setTimeout(()=>URL.revokeObjectURL(url),1000);
}
$('export').addEventListener('click',exportCSV);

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
  if(report)renderSessions(displayed);
 });
}
$('more-sessions').addEventListener('click',()=>{sessionLimit+=12;renderSessions(displayed);});
$('more-session-turns').addEventListener('click',()=>{sessionTurnLimit+=12;renderSessionDetail(displayed);});
if(history.state?.turnId){
 const {turnId,turnSource,...viewState}=history.state;
 history.replaceState(viewState,'',location.href);
}
readNavigation();
narrowChart.addEventListener('change',()=>{if(report)renderChart(displayed);});
setInterval(()=>{if(!document.hidden&&csrf&&!requiredChange)refresh();},30000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&csrf)refresh();});
api('/api/session').then(s=>{if(s.authenticated)signedIn(s);}).catch(()=>{$('login-error').textContent='Unable to connect. Please try again.';});

if ('serviceWorker' in navigator) {
 navigator.serviceWorker.register('/service-worker.js').catch(error => {
  console.warn('Meter could not set up offline startup:', error.message);
 });
}
