// Keep runtime values out of the document source. This is a static, hashed,
// dependency-free browser client; even failure reasons are plain text.
export const hostScript = String.raw`
'use strict';
const byId=id=>document.getElementById(id);
const node=(tag,text='',cls='')=>{
  const el=document.createElement(tag);
  el.textContent=text;
  if(cls)el.className=cls;
  return el;
};
const set=(id,text,cls='')=>{
  const el=byId(id);
  el.textContent=text;
  el.className=cls;
};
const button=(text,key,click)=>{
  const b=node('button',text);
  b.type='button';
  b.dataset.key=key;
  b.onclick=click;
  return b;
};
function svg(tag,attrs){
  const el=document.createElementNS('http://www.w3.org/2000/svg',tag);
  for(const [key,value] of Object.entries(attrs))el.setAttribute(key,value);
  return el;
}
function desktop(){
  const icon=svg('svg',{width:18,height:18,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':1.6,'stroke-linecap':'round','aria-hidden':true});
  icon.append(svg('rect',{x:2,y:3,width:20,height:14,rx:2}),svg('path',{d:'M12 17v4m-4 0h8'}));
  return icon;
}
const color={queued:'muted',reserved:'blue',running:'blue',passed:'good',failed:'bad',blocked:'warn',cancelled:'muted',expired:'warn'};
const labels={queued:'Queued',reserved:'Reserved',running:'Running',passed:'Passed',failed:'Failed',blocked:'Blocked',cancelled:'Cancelled',expired:'Expired'};
const status=state=>node('span',labels[state],'status '+color[state]);
const review=job=>['blocked','failed','expired'].includes(job.status)||job.shards.some(s=>s.state==='blocked'||s.state==='failed');
const active=job=>['queued','running'].includes(job.status);
const goodTime=n=>Number.isSafeInteger(n)&&Number.isFinite(new Date(n).valueOf());
const natural=n=>Number.isSafeInteger(n)&&n>=0;
const word=v=>typeof v==='string'&&v.length>0;
const strings=v=>Array.isArray(v)&&v.every(word);
function validIncident(i){
  return i&&word(i.id)&&word(i.kind)&&word(i.target)&&['open','passing','resolved'].includes(i.state)&&
    word(i.firstJob)&&word(i.lastJob)&&natural(i.occurrences)&&natural(i.affected)&&
    (i.owner===undefined||word(i.owner))&&typeof i.possibleFlake==='boolean'&&goodTime(i.updatedAt);
}
function valid(data){
  return data && goodTime(data.now) && Array.isArray(data.jobs) && Array.isArray(data.workers) &&
    (data.incidents===undefined||Array.isArray(data.incidents)&&data.incidents.every(validIncident))&&
    data.workers.every(w=>w&&word(w.id)&&strings(w.targets)&&
      (w.resources===undefined||strings(w.resources))&&typeof w.online==='boolean'&&
      typeof w.draining==='boolean'&&(w.quarantined===undefined||typeof w.quarantined==='boolean')&&
      (w.seenAt===null||goodTime(w.seenAt))&&(w.jobId===undefined||word(w.jobId))&&
      (w.index===undefined||natural(w.index))) &&
    data.jobs.every(j=>j&&word(j.id)&&word(j.target)&&word(j.digest)&&goodTime(j.createdAt)&&goodTime(j.deadline)&&
      natural(j.tests)&&word(j.status)&&Object.hasOwn(labels,j.status)&&j.status!=='reserved'&&Array.isArray(j.shards)&&
      j.shards.every(s=>s&&natural(s.index)&&natural(s.tests)&&goodTime(s.updatedAt)&&
        (s.worker===undefined||word(s.worker))&&(s.reason===undefined||typeof s.reason==='string')&&
        word(s.state)&&Object.hasOwn(labels,s.state)&&s.state!=='expired'));
}
const fmt=new Intl.NumberFormat('en-US');
const count=n=>fmt.format(n);
const plural=(n,unit)=>count(n)+' '+unit+(n===1?'':'s');
const clock=n=>new Date(n).toISOString().slice(11,19);
const dateTime=n=>new Date(n).toISOString().slice(0,19).replace('T',' ')+' UTC';
const stamp=n=>new Date(n).toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'UTC'})+' UTC';
function age(n){
  const seconds=Math.max(0,Math.floor(n/1000));
  if(seconds<60)return seconds+'s';
  if(seconds<3600)return Math.floor(seconds/60)+'m';
  if(seconds<86400)return Math.floor(seconds/3600)+'h '+Math.floor(seconds/60)%60+'m';
  return Math.floor(seconds/86400)+'d';
}
function empty(title,copy){
  const box=node('div','','empty');
  box.append(node('h3',title),node('p',copy));
  return box;
}
const totals=(items,field)=>items.reduce((n,x)=>n+x[field],0);
const runLimit=12,shardLimit=15;
const search=byId('search');
let data,paused=false,request,offline=false,filter='all',page=0;
const expanded=new Map();
const resourceOwners=new Map();
const filters=Array.from(document.querySelectorAll('[data-filter]'));
function pageControls(root,total,offset,limit,key,change){
  root.replaceChildren();
  root.hidden=total<=limit;
  if(root.hidden)return;
  const back=button('Previous',key+'-prev',()=>change(offset-1));
  const next=button('Next',key+'-next',()=>change(offset+1));
  back.disabled=!offset;
  next.disabled=(offset+1)*limit>=total;
  const from=offset*limit;
  root.append(node('span',count(from+1)+'–'+count(Math.min(from+limit,total))+' of '+count(total)),back,next);
}
function tally(job){
  const counts=new Map();
  for(const shard of job.shards)counts.set(shard.state,(counts.get(shard.state)||0)+1);
  return counts;
}
function progress(job,counts){
  const total=job.shards.length;
  const reported=(counts.get('passed')||0)+(counts.get('failed')||0);
  const wrap=node('div','','done'), label=node('span');
  label.append(node('b',count(reported)),document.createTextNode(' / '+plural(total,'shard')));
  const bar=svg('svg',{viewBox:'0 0 '+Math.max(1,total)+' 1',preserveAspectRatio:'none',class:'track','aria-hidden':true});
  let left=0;
  for(const state of ['passed','failed','blocked','running','reserved']){
    const width=counts.get(state);
    if(!width)continue;
    bar.append(svg('rect',{x:left,y:0,width,height:1,class:color[state]}));
    left+=width;
  }
  wrap.append(label,bar);
  return wrap;
}
function guidance(job,counts){
  if(counts.has('blocked')||job.status==='blocked')
    return ['Inspect the interrupted work','Check the last action on the worker and the app state. A missing report can mean an action already ran. Confirm the outcome before starting a new run.'];
  if(job.status==='expired')
    return ['The run missed its deadline','Review unfinished work and check worker availability before scheduling a new run.'];
  if(counts.has('failed')||job.status==='failed')
    return ['Review failed shards','Inspect the original report and test evidence before retrying a failed action.'];
  if(job.status==='cancelled')
    return ['Run cancelled','Check the result of any action already in progress before starting another run.'];
  if(active(job)&&counts.has('queued')){
    const eligible=data.workers.filter(w=>w.targets.includes(job.target));
    if(!eligible.length)return ['No matching worker','Check the configured targets and start a worker that supports this run.'];
    const online=eligible.filter(w=>w.online&&!w.quarantined&&!w.draining);
    if(!online.length)
      return ['Waiting for a worker','Matching workers are offline, on hold or draining. Check their status before scheduling more tests.'];
    if(online.every(w=>w.mismatch))
      return ['Build mismatch','Check the project and build on the worker, then restart it with the reviewed versions.'];
    if(online.every(w=>waitingFor(w)))
      return ['Waiting for shared resources','Check the workers holding the required resources. A hold must be reviewed before those resources can be reassigned.'];
  }
}
function field(info,label,text,code=false){
  const dd=node('dd'),value=node(code?'code':'span',text);
  dd.append(value);
  info.append(node('dt',label),dd);
  return value;
}
function detailsBody(job,counts){
  const body=node('div','','detail');
  const info=node('dl','','identity');
  field(info,'Run ID',job.id,true);
  field(info,'Deadline',dateTime(job.deadline)+(active(job)&&job.deadline>data.now?' · '+age(job.deadline-data.now)+' left':''));
  field(info,'Plan digest',job.digest,true);
  body.append(info);
  const guide=guidance(job,counts);
  if(guide){
    const callout=node('div','','warning');
    callout.append(node('h3',guide[0]),node('p',guide[1]));
    body.append(callout);
  }
  const tags=node('div','','tags');
  for(const [state,n] of counts)tags.append(node('span',count(n)+' '+labels[state].toLowerCase(),'status '+color[state]));
  const controls=node('div','','jobpage');
  const select=node('select');
  select.setAttribute('aria-label','Filter shards');
  select.dataset.key='filter-'+job.id;
  select.add(new Option('All shards','all'));
  for(const state of Object.keys(labels))if(counts.has(state))select.add(new Option(labels[state],state));
  const prefs=expanded.get(job.id);
  if(!counts.has(prefs.filter))prefs.filter='all';
  select.value=prefs.filter;
  select.onchange=()=>{prefs.filter=select.value;prefs.page=0;renderRuns()};
  controls.append(node('h3','Shards'),select);
  const table=node('table');
  table.setAttribute('aria-label','Shards for '+job.target);
  const head=table.createTHead().insertRow();
  for(const title of ['Shard','Status','Tests','Worker','Updated']){
    const cell=node('th',title);
    cell.scope='col';
    head.append(cell);
  }
  const list=job.shards.filter(s=>prefs.filter==='all'||s.state===prefs.filter);
  prefs.page=Math.min(prefs.page,Math.max(0,Math.ceil(list.length/shardLimit)-1));
  const rows=table.createTBody(),start=shardLimit*prefs.page;
  for(const shard of list.slice(start,start+shardLimit)){
    const row=rows.insertRow();
    row.insertCell().textContent='#'+shard.index;
    const state=row.insertCell();
    state.append(status(shard.state));
    if(shard.reason)state.append(node('small',shard.reason,'reason'));
    row.insertCell().textContent=count(shard.tests);
    row.insertCell().textContent=shard.worker||'—';
    const when=node('time',clock(shard.updatedAt));
    when.dateTime=new Date(shard.updatedAt).toISOString();
    when.title=dateTime(shard.updatedAt);
    row.insertCell().append(when);
  }
  const pager=node('div','','pager');
  pageControls(pager,list.length,prefs.page,shardLimit,'shards-'+job.id,n=>{prefs.page=n;renderRuns()});
  body.append(controls,tags,table,pager);
  return body;
}
function runRow(job){
  const details=node('details'),summary=node('summary');
  const name=node('div','','title');
  const title=node('strong',job.target);
  title.title=job.target;
  name.append(title,node('small',stamp(job.createdAt)+' · '+plural(job.tests,'test')));
  const counts=tally(job);
  summary.dataset.key='run-'+job.id;
  summary.append(name,progress(job,counts),status(job.status));
  details.append(summary);
  if(expanded.has(job.id)){
    details.open=true;
    details.append(detailsBody(job,counts));
  }
  details.ontoggle=()=>{
    if(!details.isConnected)return;
    if(details.open&&!expanded.has(job.id)){
      expanded.set(job.id,{filter:'all',page:0});
      details.append(detailsBody(job,counts));
    }else if(!details.open){
      expanded.delete(job.id);
      details.querySelector('.detail')?.remove();
    }
  };
  return details;
}
function matches(job){
  if(filter==='attention'&&!review(job)||filter==='active'&&!active(job))return false;
  const query=search.value.trim().toLowerCase();
  return !query||[job.id,job.target].some(v=>v.toLowerCase().includes(query))||
    job.shards.some(s=>s.worker&&s.worker.toLowerCase().includes(query));
}
function refocus(key){
  if(key===undefined)return;
  const controls=Array.from(document.querySelectorAll('[data-key]'));
  const dest=controls.find(el=>el.dataset.key===key);
  if(dest&&!dest.disabled)dest.focus({preventScroll:true});
  else if(dest)dest.parentElement.querySelector('button:not(:disabled)')?.focus({preventScroll:true});
}
function renderRuns(){
  const focus=document.activeElement?.dataset.key;
  for(const tab of filters)tab.setAttribute('aria-pressed',String(tab.dataset.filter===filter));
  const jobs=data.jobs.filter(matches);
  set('count',count(jobs.length));
  page=Math.min(page,Math.max(0,Math.ceil(jobs.length/runLimit)-1));
  const start=runLimit*page;
  const list=byId('runs');
  if(!data.jobs.length)list.replaceChildren(empty('No runs yet','Submit a plan to this coordinator to see its progress here.'));
  else if(!jobs.length)list.replaceChildren(empty('No matching runs','Try another name or change the run filter.'));
  else list.replaceChildren(...jobs.slice(start,start+runLimit).map(runRow));
  pageControls(byId('pages'),jobs.length,page,runLimit,'runs',n=>{page=n;renderRuns()});
  refocus(focus);
}
for(const tab of filters)tab.onclick=()=>{filter=tab.dataset.filter;page=0;renderRuns()};
search.oninput=()=>{page=0;renderRuns()};
function jump(job,index){
  filter='all';search.value='';
  page=Math.floor(data.jobs.indexOf(job)/runLimit);
  const i=job.shards.findIndex(s=>s.index===index);
  expanded.set(job.id,{filter:'all',page:Math.floor(Math.max(0,i)/shardLimit)});
  renderRuns();
  refocus('run-'+job.id);
  document.activeElement?.scrollIntoView({block:'start'});
}
const kinds={deadline:'Missed deadline',selector:'Control not found',ambiguous:'Ambiguous match',assertion:'Failed assertion',
  setup:'Setup failure',cleanup:'Cleanup failure',infrastructure:'Infrastructure failure',retry:'Retried test',run:'Run error',review:'Unclassified failure'};
const states={open:['Open','bad'],passing:['Passing','blue'],resolved:['Resolved','good']};
const openIssues=new Set(),issueFilter=byId('issue-filter'),issueLimit=6;
let issuePage=0;
function issueRow(item){
  const row=node('details'),summary=node('summary'),title=node('div','','title');
  const kind=Object.hasOwn(kinds,item.kind)?kinds[item.kind]:'Unclassified failure';
  const name=node('strong',kind+' · '+item.target);
  name.title=name.textContent;
  title.append(name,node('small',plural(item.affected,'test')+' affected · '+plural(item.occurrences,'occurrence')));
  if(item.possibleFlake)title.append(node('small','Possible flake','warn suspect'));
  const [text,cls]=states[item.state];
  summary.dataset.key='issue-'+item.id;
  summary.append(title,node('div',item.owner||'Unassigned','owner'),node('span',text,'status '+cls));
  const body=node('div','','detail'),info=node('dl','','identity');
  field(info,'Target',item.target);
  const id=field(info,'Incident ID',item.id,true);
  id.tabIndex=0;id.dataset.key='select-'+item.id;
  id.onfocus=id.onclick=()=>getSelection()?.selectAllChildren(id);
  field(info,'First run',item.firstJob,true);
  field(info,'Latest run',item.lastJob,true);
  field(info,'Updated',dateTime(item.updatedAt));
  body.append(info);
  if(item.possibleFlake)body.append(node('p','The affected tests passed after failing on the same build. A pass alone cannot explain the earlier failures.','guide'));
  else if(item.state==='passing')body.append(node('p','A clean run covered all affected tests. Review the result before closing the investigation.','guide'));
  const job=data.jobs.find(j=>j.id===item.lastJob);
  if(job)body.append(button('View latest run →','latest-'+item.id,()=>jump(job)));
  row.append(summary,body);
  row.open=openIssues.has(item.id);
  row.ontoggle=()=>{
    if(!row.isConnected)return;
    if(row.open)openIssues.add(item.id);
    else openIssues.delete(item.id);
  };
  return row;
}
function renderIssues(){
  const focus=document.activeElement?.dataset.key;
  const issues=data.incidents||[],shortcut=byId('jump-issues');
  shortcut.hidden=byId('investigations').hidden=!issues.length;
  const list=byId('issues');
  for(const id of openIssues)if(!issues.some(i=>i.id===id))openIssues.delete(id);
  if(!issues.length){list.replaceChildren();return}
  const opened=issues.filter(i=>i.state==='open').length;
  shortcut.textContent='Investigations'+(opened?' · '+count(opened)+' open':'')+' ↓';
  const rows=issues.filter(i=>issueFilter.value==='all'||i.state===issueFilter.value);
  set('issues-count',count(rows.length));
  issuePage=Math.min(issuePage,Math.max(0,Math.ceil(rows.length/issueLimit)-1));
  const start=issuePage*issueLimit;
  if(!rows.length)list.replaceChildren(empty('No matching investigations','Change the state filter to see other investigations.'));
  else list.replaceChildren(...rows.slice(start,start+issueLimit).map(issueRow));
  pageControls(byId('issue-pages'),rows.length,issuePage,issueLimit,'issues',n=>{issuePage=n;renderIssues()});
  refocus(focus);
}
byId('jump-issues').onclick=()=>{
  issueFilter.value='all';issuePage=0;renderIssues();
  byId('issues-heading').focus({preventScroll:true});
  byId('investigations').scrollIntoView({block:'start'});
};
issueFilter.onchange=()=>{issuePage=0;renderIssues()};
function waitingFor(w){
  if(!w.jobId)for(const resource of w.resources||[]){
    const owner=resourceOwners.get(resource);
    if(owner)return {resource,owner};
  }
}
function ready(w){return w.online&&!w.mismatch&&!w.draining&&!w.quarantined&&!w.jobId&&!waitingFor(w)}
function workerRow(w){
  const box=node('article');
  const head=node('div','','row'),name=node('div','','pc');
  const title=node('strong',w.id);title.title=w.id;
  name.append(desktop(),title);
  const wait=waitingFor(w);
  let text='Ready',cls='good';
  if(w.quarantined){text='On hold';cls='warn hold'}
  else if(!w.online){text='Offline';cls='muted'}
  else if(w.draining){text='Draining';cls='warn'}
  else if(w.mismatch){text='Build mismatch';cls='warn'}
  else if(w.jobId){text='Assigned';cls='blue'}
  else if(wait){text='Waiting';cls='warn'}
  head.append(name,node('span',text,'status '+cls));
  const seen=w.seenAt===null?'Never connected':'Seen '+age(data.now-w.seenAt)+' ago';
  const detail=node('p',[w.targets.join(', '),seen].filter(Boolean).join(' · '),'meta');
  box.append(head,detail);
  if(w.resources?.length)box.append(node('p',w.resources.join(' · '),'meta'));
  if(w.quarantined){
    box.append(node('p','Inspect the worker and any reserved resources before clearing the hold.','guide'));
    if(w.recoveryId)box.append(node('p','Recovery ID '+w.recoveryId,'meta'));
  }else if(w.mismatch&&w.online){
    box.append(node('p','Restart with the reviewed project and build.','guide'));
  }else if(wait){
    box.append(node('p',wait.resource+' is held by '+wait.owner+'.','guide'));
  }
  const job=w.jobId&&data.jobs.find(j=>j.id===w.jobId);
  if(job){
    const b=button('','worker-'+w.id,()=>jump(job,w.index));
    b.className='assignment';
    b.append(node('span',job.target+(w.index?' · Shard '+w.index:'')),node('b','→'));
    b.setAttribute('aria-label','View '+w.id+' assignment'+(w.index?' on shard '+w.index:''));
    box.append(b);
  }else if(w.jobId){
    box.append(node('p','Run '+w.jobId+(w.index?' · Shard '+w.index:''),'meta'));
  }
  return box;
}
function render(){
  const jobs=data.jobs, workers=data.workers;
  resourceOwners.clear();
  for(const w of workers)if(w.jobId)for(const key of w.resources||[])resourceOwners.set(key,w.id);
  const focus=document.activeElement?.dataset.key;
  const queued=jobs.filter(active).reduce((n,j)=>n+totals(j.shards.filter(s=>s.state==='queued'),'tests'),0);
  const attention=jobs.filter(review).length;
  set('online',count(workers.filter(w=>w.online).length));
  set('total','/ '+count(workers.length));
  set('ready',count(workers.filter(ready).length));
  set('queued',count(queued));
  set('attention',count(attention),attention?'warn':'');
  const held=workers.filter(w=>w.quarantined).length;
  set('activity',held?plural(held,'worker')+' on hold':plural(workers.length,'worker'),held?'warn':'muted');
  byId('workers').replaceChildren(...(workers.length?workers.map(workerRow):[empty('No workers enrolled','Configure workers on the coordinator to start accepting runs.')]));
  renderRuns();
  renderIssues();
  refocus(focus);
}
function connection(){
  set('connection',paused?'Paused':offline?'Offline':data?'Live':'Connecting','status '+(paused||offline?'warn':data?'good':'muted'));
  byId('loading').hidden=Boolean(data||offline||paused);
  byId('snapshot').hidden=!data;
  byId('alert').hidden=!offline&&!paused;
  const message=byId('alert').hidden?'':(paused?'Updates paused. Resume to see changes.':'Coordinator unavailable. Check the connection. Retrying automatically.')+(data?' Showing results from '+dateTime(data.now)+'.':'');
  if(byId('alert').textContent!==message)byId('alert').textContent=message;
  if(data){
    byId('stamp').textContent=clock(data.now)+' UTC';
    byId('stamp').dateTime=new Date(data.now).toISOString();
  }
}
async function refresh(){
  if(paused||request)return;
  const current=new AbortController();
  request=current;
  const timeout=setTimeout(()=>current.abort(),7500);
  try{
    const response=await fetch('snapshot',{credentials:'omit',cache:'no-store',mode:'same-origin',redirect:'error',signal:current.signal});
    if(!response.ok)throw Error();
    const next=await response.json();
    if(!valid(next))throw Error();
    if(request!==current||paused)return;
    next.jobs.sort((a,b)=>b.createdAt-a.createdAt||a.id.localeCompare(b.id));
    const rank={open:0,passing:1,resolved:2};
    next.incidents?.sort((a,b)=>rank[a.state]-rank[b.state]||b.updatedAt-a.updatedAt||a.id.localeCompare(b.id));
    for(const id of expanded.keys())if(!next.jobs.some(job=>job.id===id))expanded.delete(id);
    data=next;
    offline=false;
    render();
  }catch{
    if(request===current)offline=true;
  }finally{
    clearTimeout(timeout);
    if(request===current){request=undefined;connection()}
  }
}
byId('pause').onclick=()=>{
  paused=!paused;
  request?.abort();request=undefined;
  byId('pause').textContent=paused?'Resume updates':'Pause updates';
  connection();
  if(!paused)refresh();
};
refresh();
setInterval(refresh,4000);
`;
