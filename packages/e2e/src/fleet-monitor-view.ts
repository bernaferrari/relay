import { createHash } from "node:crypto";
import { capacity, minimumWorkers } from "@relay/protocol/desktop-suite";
import { css } from "./fleet-html-view.js";
import type { MonitorData } from "./fleet-monitor.js";
import { checkedWorkload, defaults, validateSuite, type Suite } from "./suite.js";

const style =
  css +
  `
section+section{margin-top:20px} .overview section+section{margin-top:0}
h1{line-height:1.3;margin-bottom:6px}h2{line-height:1.4}h3{margin:0;font-size:15px}
header .wrap{gap:16px}header time{font-variant-numeric:tabular-nums}
#activity,#schedule{margin-bottom:20px}#issues{margin-top:20px}
#activity .numbers{justify-content:space-between;gap:5%}
.eyebrow{font-weight:550;letter-spacing:.02em;font-size:12px;color:var(--muted)}
#workers{overflow:auto;max-height:228px;margin:10px -4px -5px}
#workers .slot{padding:8px 4px;font-size:13px;border-top:1px solid var(--line);display:grid;grid-template-columns:65px minmax(80px,1fr) auto;gap:6px}
.slot span:last-child{color:var(--muted);text-align:right}
#groups article{display:grid;grid-template-columns:minmax(116px,1fr) 3fr;gap:16px;border-top:1px solid var(--line);padding:14px 0}
#groups{max-height:350px;overflow:auto;margin-top:12px}#groups b{text-transform:capitalize}
#groups small{display:block;margin-top:3px}#groups p{color:var(--fg)}#groups code{display:block;user-select:all;overflow-wrap:anywhere;color:var(--muted);margin-top:5px}#groups article>div{min-width:0}
#notice{margin:0 0 14px}
#planner{display:grid;gap:22px}
#planner form{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin:0}
label{display:grid;min-width:0;gap:6px;font-size:13px;align-content:end;font-weight:500}
input{width:100%;max-width:100%;min-width:0;cursor:text;font-size:15px;font-weight:500;padding:9px 11px}
input:invalid{border-color:currentColor;color:light-dark(#bb3643,#ff9399)}
#planner .toolbar{margin:0;justify-content:space-between;gap:8px}
#planner .toolbar p{max-width:68ch}
#planner button{font-weight:550}#planner button:hover,.choice:hover{background:var(--bg)}
#planner .options{display:flex;align-items:center;flex-wrap:wrap;gap:6px}
#save-suite,#download-suite{background:var(--accent);border-color:var(--accent);color:light-dark(white,#101d30)}
#save-suite:hover,#download-suite:hover{filter:brightness(.93)}
dialog{color:var(--fg);background:var(--card);border:1px solid var(--line);border-radius:14px;padding:22px;width:min(92%,430px);margin:auto;box-shadow:0 16px 52px #0817282b}
dialog::backdrop{background:#0a12234d}
dialog form{display:grid;gap:16px}dialog h2{margin:0 0 4px}dialog p{line-height:1.55}
dialog .toolbar{margin:0;justify-content:flex-end}dialog .pair{display:grid;grid-template-columns:1fr 1fr;gap:12px}
#save-error{margin-top:6px}
#result{padding:18px 20px;background:var(--bg);border-radius:10px;display:grid;grid-template-columns:1fr 1fr;gap:24px}
#result h2{margin-bottom:6px;letter-spacing:-.5px}
#result b{font-size:14px;letter-spacing:-.1px}
#result p{line-height:1.65}
#scale{display:grid;gap:7px}
.choice{display:grid;grid-template-columns:72px 1fr 105px;gap:14px;align-items:center;text-align:left;padding:7px 10px;border-color:transparent;font-size:13px;line-height:1.4}
.choice[aria-pressed=true]{border-color:var(--line);background:var(--bg)}
.choice span:last-child{text-align:right}
.choice small{font-size:12px}.choice progress{height:9px}
#foot{margin-top:15px;max-width:88ch}
@media(max-width:720px){#planner form{grid-template-columns:repeat(2,minmax(0,1fr));gap:14px 10px}#result,#groups article{grid-template-columns:1fr;gap:8px}.choice{grid-template-columns:54px 1fr 90px;gap:9px}.options button{font-size:12px}#planner{gap:16px}#workers .slot{grid-template-columns:55px 1fr auto}#result{padding:15px}header time{font-size:12px}}
`;

// Data is rendered through textContent and form properties only, including diagnostics.
const app = `
const el = id=>document.getElementById(id);
const put=(id,text)=>{el(id).textContent=text};
const node=(tag,text,cls='')=>{const n=document.createElement(tag);n.textContent=text;n.className=cls;return n};
function span(value){
  const s=Math.ceil(value);
  const units=[Math.floor(s/3600),Math.floor(s/60)%60,s%60];
  return units.map((n,i)=>n?n+'hms'[i]:'').filter(Boolean).join(' ')||'0s';
}
const clock=(n)=>new Date(n).toISOString().slice(11,19)+' UTC';
const fields=Array.from(document.querySelectorAll('#planner form input'));
const values=()=>fields.map(input=>input.valueAsNumber);
let sample=null;
function recalc(){
  el('save-error').hidden=true;
  const v=values(), [tests,seconds,machines,minutes,batch,overhead,reserve]=v;
  el('floor-warning').hidden=!settings || !Number.isFinite(tests) || tests>=settings.minimumTests;
  if(!el('floor-warning').hidden)put('floor-warning','The loaded suite requires at least '+settings.minimumTests+' tests. This smaller workload would stop before dispatch.');
  const plan=capacity(...v);
  const rows=el('scale');
  rows.replaceChildren();
  if(!plan){
    put('outcome','Check your assumptions');
    el('outcome').className='warn';
    put('margin','Use a positive test time and keep the reserve below the window.');
    put('outage','');put('minimum','');put('fallback','');
    return;
  }
  const model=(count,down=0)=>capacity(tests,seconds,count,minutes,batch,overhead,reserve,down);
  const minimum=minimumWorkers(model)??129, resilient=minimumWorkers(model,1);
  put('minimum', minimum>128?'No fit within 128 Macs':'Estimated minimum · '+minimum+(minimum===1?' Mac':' Macs'));
  put('outcome', !machines ? 'No Macs selected' : plan.fits ? 'Fits with '+span(plan.spare)+' spare' : span(-plan.spare)+' over budget');
  el('outcome').className=machines?(plan.fits?'good':'bad'):'warn';
  put('margin',machines?span(plan.needed)+' including reserve · '+plan.shards+' shards':'Choose a Mac count below to try a configuration.');
  const reduced=model(machines,1);
  put('outage',!machines?'You can save this workload before connecting a Mac.':machines===1?'A single desktop session has no spare worker.': 'With one unavailable at the start, '+span(reduced.needed)+' total · '+span(Math.abs(reduced.spare))+(reduced.fits?' spare':' over budget'));
  put('fallback',resilient?'For a shared pool with one Mac offline, plan for at least '+resilient+' Macs.':'No shared pool up to 128 Macs fits with one offline.');
  const counts=[...new Set([1,3,5,8,10,machines,minimum,minimum+1,resilient])].filter(m=>m>0 && m<=128).sort((a,b)=>a-b);
  const max=Math.max(minutes*60,...counts.map(m=>model(m).needed));
  for(const count of counts){
    const p=model(count), row=node('button','','choice');
    row.type='button';
    row.setAttribute('aria-pressed',String(count===machines));
    row.onclick=()=>{fields[2].value=count;recalc();el('mac-'+count)?.focus({preventScroll:true})};
    row.id='mac-'+count;
    const progress=node('progress','',p.fits?'good':'warn');
    progress.max=max;
    progress.value=p.needed;
    progress.setAttribute('aria-label','Total time in seconds');
    row.append(node('span',count+(count===1?' Mac':' Macs')),progress,node('span',span(p.needed),p.fits?'good':'warn'));
    rows.append(row);
  }
}
const form=document.querySelector('#planner form');
form.oninput=recalc;
form.onsubmit=event=>event.preventDefault();
el('reset').onclick=()=>{form.reset();recalc()};
const dialog=el('suite-dialog');
const settings=JSON.parse(el('settings').textContent);
function workload(offsetMinutes=el('offset-minutes').valueAsNumber){
  const [,seconds,,periodMinutes,batch,overhead,reserveMinutes]=values();
  return checkedWorkload({
    version:1,target:el('suite-target').value.trim(),periodMinutes,batch,reserveMinutes,
    estimateSeconds:Math.ceil(seconds),overheadSeconds:Math.ceil(overhead),
    minimumTests:el('minimum-tests').valueAsNumber,offsetMinutes,
    ...(settings?.selectionDigest && {selectionDigest:settings.selectionDigest}),
  });
}
el('save-suite').onclick=()=>{
  if(!form.reportValidity())return;
  el('suite-target').value=settings?.target??'macOS';
  el('suite-target').readOnly=!!settings?.selectionDigest;
  el('pinned-selection').hidden=!settings?.selectionDigest;
  el('offset-minutes').value=settings?.offsetMinutes??0;
  el('minimum-tests').value=settings?.minimumTests??fields[0].value;
  el('offset-minutes').max=fields[3].valueAsNumber-1;
  el('dialog-error').hidden=el('save-error').hidden=true;
  try{
    const s=workload(0);
    put('cadence','Every '+span(s.periodMinutes*60)+' · '+s.batch+' tests per shard · '+s.estimateSeconds+'s per test · '+s.overheadSeconds+'s setup · '+s.reserveMinutes+'m reserve');
    dialog.showModal();
    const offset=el('offset-minutes');
    if(!offset.validity.valid){
      put('dialog-error','Choose an offset from 0 to '+offset.max+' minutes for this window.');
      el('dialog-error').hidden=false;
      offset.focus();
    }
  }catch(e){
    put('save-error',e.message);
    el('save-error').hidden=false;
    fields[fields[6].valueAsNumber>=fields[3].valueAsNumber ? 6 : 3].focus();
  }
};
el('cancel-suite').onclick=()=>dialog.close();
el('download-form').oninput=()=>{el('dialog-error').hidden=true};
el('download-form').onsubmit=event=>{
  event.preventDefault();
  let suite;
  try{suite=workload()}catch(e){put('dialog-error',e.message);el('dialog-error').hidden=false;return}
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([JSON.stringify(suite,null,2)+'\\n'],{type:'application/json'}));
  link.download='suite.json';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
  dialog.close();
};
function useSample(key){
  if(!sample)return;
  fields[1].value=Math.max(.001,sample[key]/1000);
  fields[5].value=sample.overheadMs/1000;
  recalc();
}
el('mean').onclick=()=>useSample('meanMs');
el('tail').onclick=()=>useSample('p95Ms');
function render(data){
  const pending=data && 'expectedAt' in data;
  el('activity').hidden=!data || pending;
  el('schedule').hidden=!pending;
  el('notice').hidden=!!data||!live;
  if(!data && live)put('notice','Waiting for the first scheduled run. You can plan capacity below.');
  sample=data?.sample;
  el('mean').hidden=el('tail').hidden=!sample;
  put('stamp',(live?'Connected':'Offline')+(data?' · '+clock(data.observedAt):''));
  if(!data || pending){
    put('measure','Change the estimates to see how many Macs the suite needs.');
    if(pending) {
      const start=new Date(data.expectedAt).toISOString().slice(0,16).replace('T',' ')+' UTC';
      put('expected','Scheduled for '+start);
      put('schedule-state',({starting:'Waiting for the plan',missing:'No plan for this window',blocked:'Planning failed',mismatch:'Plan verification failed'})[data.state]);
      el('schedule-state').className=data.state==='starting'?'':'bad';
      put('schedule-help',data.state==='starting'?'Allow time for test discovery.':data.state==='blocked'?'Check the coordinator logs for a discovery or build error. No work was dispatched.':data.state==='mismatch'?'Check the coordinator’s plan, target, schedule and minimum test count.':'Check the scheduler and coordinator logs. Confirm whether planning is still in progress before starting another run.');
    }
    return;
  }
  const {planned,slots,findings,state,completed,unclean}=data;
  const finished=['passed','failed'].includes(state);
  put('status',({passed:'Run passed',failed:'Run failed',incomplete:'Incomplete run',running:'In progress',waiting:'Waiting for a worker'})[state]);
  el('status').className=state==='passed'?'good':state==='failed'?'bad':state==='incomplete'?'warn':'';
  put('slot-label',data.rehearsal?'Local workers':'Macs');
  put('build',(data.rehearsal?'Offline rehearsal · No app launched · ':'')+new Date(data.createdAt).toISOString().slice(0,10)+(data.portable?' · CI artifacts':'')+' · Build '+data.build+' · '+data.done+' of '+planned.shards+' shards reported');
  put('complete',completed+' / '+planned.tests);
  put('unclean',unclean);
  el('unclean').className=unclean?'bad':'';
  put('queued',data.queued);put('queue-label',data.portable?'Shards missing':'Shards queued');
  put('elapsed',span(Math.ceil(data.elapsedMs/1000))+' elapsed');
  put('limit',finished?'Window '+span(Math.ceil((data.deadline-data.createdAt)/1000)):'Deadline '+clock(data.deadline));
  el('progress').value=completed;el('progress').max=planned.tests;
  put('slot-count',slots.length);
  put('worker-state',data.inProgress+' claimed without results · '+data.invalid+' invalid');
  const workers=el('workers');workers.replaceChildren();
  for(const slot of slots){
    const row=node('div','','slot');
    const label=slot.state==='online'&&slot.working.length?'Shard '+slot.working.join(', '):slot.state==='idle'?'No report':slot.state;
    row.append(node('strong',(data.rehearsal?'Slot ':'Mac ')+slot.slot),node('span',label[0].toUpperCase()+label.slice(1),['stale','interrupted','missing'].includes(slot.state)?'bad':slot.state==='online'?'good':''),node('span',slot.completed+' reported'+(slot.unclean?' · '+slot.unclean+' to review':'')));
    workers.append(row);
  }
  el('issues').hidden=!findings.length && !data.noBaseline;
  put('issue-count',findings.length);
  put('baseline',data.noBaseline?'Earlier results unavailable. Showing this run only.':'');
  const groups=el('groups');groups.replaceChildren();
  for(const item of findings){
    const row=node('article',''), name=node('div',''), note=node('div','');
    name.append(node('b',item.kind,'bad'),node('small',item.count+' affected'+(item.history?' · '+item.history+' recurring':'')));
    note.append(node('p',item.action),node('small','Shard '+item.shards.join(', ')+(item.line?' · First example at line '+item.line:'')+(item.step?' · Step '+item.step:'')));
    if(item.exampleId){const id=node('code',item.exampleId);id.title='Example case ID';note.append(node('small','Example case ID'),id)}
    row.append(name,note);groups.append(row);
  }
  put('measure',data.rehearsal?'Offline checks do not measure app speed. Use a desktop pilot to estimate test times.':sample?'Use timings from '+sample.size+' tests in passing shards. The 95th percentile models a slower workload.':'Enter estimates now. You can use measured timings once a shard passes.');
}
async function refresh(){
  try{
    const result=await fetch('./snapshot',{cache:'no-store',signal:AbortSignal.timeout(10000)});
    if(!result.ok)throw Error();
    const data=await result.json();
    render(data);
  }catch{
    render(null);
    put('stamp','Disconnected');
    el('notice').hidden=false;
    put('notice','No fresh results. Check the monitor process, suite file and run directory.');
  }
  setTimeout(refresh,4000);
}
render(JSON.parse(el('data').textContent));
recalc();
if(live)refresh();
`;

export function monitorPage(data: MonitorData, live = false, preset?: Suite) {
  const suite = preset ? validateSuite(preset) : defaults;
  const script =
    '"use strict"; const capacity = ' +
    capacity.toString() +
    "; const minimumWorkers = " +
    minimumWorkers.toString() +
    "; const checkedWorkload = " +
    checkedWorkload.toString() +
    "; const live = " +
    live +
    ";" +
    app;
  const hash = (content: string) =>
    "'sha256-" + createHash("sha256").update(content).digest("base64") + "'";
  const inputs = [
    ["Tests", preset ? suite.minimumTests : 800, 1, 10000],
    ["Seconds per test", suite.estimateSeconds, 0.001, 86400],
    ["Macs", 5, 0, 128],
    ["Window (min)", suite.periodMinutes, 1, 1440],
    ["Tests per shard", suite.batch, 1, 10000],
    ["Setup per shard (s)", suite.overheadSeconds, 0, 86400],
    ["Reserve (min)", suite.reserveMinutes, 0, 1439],
  ];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src ${live ? "'self'" : "'none'"}; script-src ${hash(script)}; style-src ${hash(style)}; base-uri 'none'; form-action 'none'">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Relay · Desktop capacity</title><style>${style}</style></head><body>
    <header><div class="wrap"><b><i></i>Relay</b><span>Desktop fleet</span><time id="stamp"></time></div></header>
    <main class="wrap"><p role="alert" id="notice" class="alert warn" hidden></p>
    <section id="schedule" aria-live="polite" hidden><p id="expected"></p><h1 id="schedule-state"></h1><p id="schedule-help"></p></section>
    <div id="activity" hidden>
    <div class="overview"><section><h1 id="status" aria-live="polite"></h1><p id="build"></p>
      <div class="numbers"><b><span id="complete"></span><small>Tests reported</small></b><b><span id="unclean"></span><small>To review</small></b><b><span id="queued"></span><small id="queue-label">Shards queued</small></b></div>
      <div class="budget"><strong id="elapsed"></strong><span id="limit"></span></div><progress class="blue" aria-label="Tests reported" id="progress"></progress></section>
      <section><h2><span id="slot-label">Macs</span> <small id="slot-count"></small></h2><p id="worker-state"></p><div id="workers"></div></section></div>
    <section id="issues" hidden><h2>Findings <small id="issue-count"></small></h2><p id="baseline"></p><div id="groups"></div></section>
    </div>
    <section id="planner" aria-label="Capacity planner">
      <div class="toolbar"><div><h1>Capacity planner</h1><p id="measure">Change the estimates to see how many Macs the suite needs.</p></div>
        <div class="options"><button id="mean" hidden>Use mean</button><button id="tail" hidden>Use p95</button><button id="reset">Reset</button><button id="save-suite" aria-haspopup="dialog">Save suite…</button></div></div>
      <p class="bad" role="alert" id="save-error" hidden></p>
      <form>${inputs.map(([label, value, min, max], i) => `<label>${label}<input type="number" required value="${value}" min="${min}" max="${max}" step="${[1, 5].includes(i) ? "0.001" : "1"}"></label>`).join("")}</form>
      <div id="result" role="status"><div><h2 id="outcome"></h2><p id="margin"></p><p id="floor-warning" class="bad" hidden></p></div><div><b id="minimum"></b><p id="outage"></p><p id="fallback"></p></div></div>
      <div><div class="toolbar"><h3>Estimated time by fleet size</h3><small>Select a row to model it</small></div><div id="scale"></div></div>
    </section>
    <dialog id="suite-dialog" aria-labelledby="suite-title">
      <form id="download-form">
        <div><h2 id="suite-title">Save a desktop suite</h2><p id="cadence"></p></div>
        <p id="pinned-selection" hidden>This file keeps the exact set of tests and target from the loaded suite.</p>
        <label>E2E target<input id="suite-target" maxlength="128" required autocomplete="off"></label>
        <div class="pair">
          <label>Minimum tests<input type="number" min="1" max="10000" required id="minimum-tests"></label>
          <label>UTC offset (min)<input type="number" min="0" required id="offset-minutes"></label>
        </div>
        <p>Planning stops if fewer tests are found. The offset shifts every UTC start. Windows continue across midnight. Times round up to whole seconds.</p>
        <p>The file excludes worker counts, paths and credentials. Downloading it leaves your schedule unchanged.</p>
        <p id="dialog-error" role="alert" class="bad" hidden></p>
        <div class="toolbar"><button type="button" id="cancel-suite">Cancel</button><button id="download-suite" type="submit">Download suite.json</button></div>
      </form>
    </dialog>
    <script type="application/json" id="settings">${JSON.stringify(preset ? suite : null).replaceAll("<", "\\u003c")}</script>
    <p id="foot">Planning estimates assume independent tests of equal duration, one active session per Mac and balanced shards. Serial groups, shared accounts and throttling can change the result. The planner never starts a run or changes a schedule.</p></main>
    <script type="application/json" id="data">${JSON.stringify(data).replaceAll("<", "\\u003c")}</script><script>${script}</script></body></html>`;
}
