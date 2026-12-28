import { createHash } from "node:crypto";
import { css } from "./fleet-html-view.js";
import { hostScript } from "./host-view-script.js";

// This page also runs on workers without the React application. Reuse the
// standalone fleet report's typography, color system and navigation.
const style =
  css +
  String.raw`
:root{--cols:minmax(0,1fr) minmax(126px,24%) 108px;--quiet:color-mix(in srgb,var(--accent) 7%,var(--card))}
body{font-size:13px}header{margin-bottom:28px}header .wrap{gap:14px}
.wrap{width:min(1184px,92%)}header b:after{content:"";height:18px;width:1px;background:var(--line);margin-left:6px}
h1{font-size:28px;line-height:1.3}h2{font-size:16px}h3{font-size:14px;margin:0}small,time{font-size:12px}
button,select,input{min-height:40px}button{font-weight:500}
button[aria-pressed=true]{background:var(--quiet);border-color:transparent;color:var(--accent)}
button:hover{background:var(--bg)}
button:disabled{cursor:default;color:var(--muted)}
button:focus-visible,select:focus-visible,input:focus-visible,summary:focus-visible{outline:2px solid var(--accent)}
#live{margin-left:auto;display:inline-flex;align-items:center;gap:10px}
#live time{color:var(--muted);margin:0}
#intro,.heading,.row,.panel-head,.pager,.tags{display:flex;align-items:center;flex-wrap:wrap;gap:8px}
#intro,.row,.panel-head{justify-content:space-between}
#intro{margin-bottom:20px}#intro p{margin-top:4px}
#alert{margin-bottom:16px;padding:12px 16px}
#summary{margin-bottom:28px;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));padding:20px 0}
#summary div{padding:0 24px}#summary div+div{border-left:1px solid var(--line)}
#summary dt{color:var(--muted)}#summary dd{font-size:26px;letter-spacing:-.6px;line-height:1.25;font-weight:600;margin:4px 0 0}
#summary small{font-size:16px;color:var(--muted)}
.split{display:grid;grid-template-columns:minmax(0,1fr) 324px;gap:24px;align-items:start}
.split>*{min-width:0}.panel-head{margin:0 0 12px;min-height:40px}.panel-head small{font-size:13px}
#search{width:192px;padding-left:12px;background:var(--card)}
#filters{display:flex;align-items:center;gap:2px}
#filters button{padding:8px 11px;color:var(--muted);background:transparent;border-color:transparent}
#filters button:hover{background:var(--card)}
#filters button[aria-pressed=true]{color:var(--fg);background:var(--card);border-color:var(--line);font-weight:600}
#filters button:focus-visible{outline-offset:0}
.columns,summary{grid-template-columns:var(--cols);align-items:center;gap:16px;padding:16px 20px}
.columns{padding:11px 20px;background:var(--card)}
.columns span:last-child,summary>.status{text-align:right}
details[open]>summary{background:var(--quiet)}
summary .title{min-width:0}.title strong,.pc strong{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.title small{margin-top:3px}.muted{color:var(--muted)}.status{white-space:nowrap;font-size:13px}
.track{display:block;width:100%;height:7px;margin-top:6px;background:var(--line);border-radius:3px}
.track rect{fill:currentColor}
.done{font-size:12px;color:var(--muted)}.done b{color:var(--fg);font-weight:550}
#workers>article{padding:16px 18px}#workers>article+article{border-top:1px solid var(--line)}
.pc{display:flex;align-items:center;gap:10px;min-width:0;flex:1}
.pc strong{font-size:14px}.pc svg{flex:none;color:var(--muted)}
.meta{margin:6px 0 0;line-height:1.55;color:var(--muted);font-size:12px;overflow-wrap:anywhere}
.assignment{padding:0 12px;margin-top:10px;background:var(--bg);display:flex;width:100%;align-items:center;justify-content:space-between;gap:8px;color:var(--accent)}
.assignment:hover{border-color:var(--accent)}.assignment span{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.guide{line-height:1.6;margin:12px 0 16px;max-width:84ch;color:var(--fg);overflow-wrap:anywhere}
#workers .guide{font-size:12px;margin-bottom:0}
.detail{padding:16px 20px 20px}.detail code{font-family:ui-monospace,monospace;color:var(--muted);user-select:all;overflow-wrap:anywhere}
.identity{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:6px 16px;font-size:12px;margin:0 0 14px}
.identity dd{margin:0;overflow-wrap:anywhere}.identity dt{font-weight:600}
#investigations{margin-top:24px}
#issues .owner{overflow-wrap:anywhere;font-size:13px}
#issues .suspect{font-weight:550}
#issues code:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
#issues button,#jump-issues{color:var(--accent)}
.tags{gap:6px 14px;margin:12px 0 16px}.tags span{font-weight:500;font-size:12px}
#workers>article:has(.hold),.warning{background:color-mix(in srgb,light-dark(#cd870d,#cb871f) 6%,var(--card))}
.warning{padding:12px 14px;border-radius:8px;margin:0 0 14px}
.warning h3{font-size:13px}.warning p{color:var(--fg);margin-top:4px}
.jobpage{display:flex;justify-content:space-between;gap:8px;align-items:center;flex-wrap:wrap;padding-bottom:10px}
.jobpage select{font-size:13px;max-width:100%}
table{table-layout:fixed;border-collapse:collapse;width:100%;text-align:left}
th,td{border-top:1px solid var(--line);padding:9px 8px;overflow-wrap:anywhere}
tr>*:first-child{width:14%;padding-left:0}tr>*:nth-child(2){width:25%}tr>*:nth-child(3){width:13%}
tr>*:last-child{width:22%;text-align:right;padding-right:0}
th{font-size:12px;color:var(--muted);font-weight:550}
td time{color:var(--muted)}td .reason{display:block;font-size:12px;color:var(--muted)}
.pager{justify-content:flex-end;margin:12px 0 0}.pager button{padding:7px 12px}.pager span{margin-right:auto;color:var(--muted)}
.empty{padding:28px 20px;text-align:center}.empty h3{margin-bottom:5px}.empty p{max-width:44ch;margin:auto}
#loading{padding:36px 0}footer{font-size:12px;color:var(--muted);margin-top:24px}
#workers>article .hold{font-weight:600}
#connection{min-width:0}#workers .row{flex-wrap:nowrap}
@media(max-width:1060px){.split{grid-template-columns:minmax(0,1fr) 286px;gap:16px}.panel-head{align-items:center}#search{width:164px}#summary div{padding:0 20px}:root{--cols:minmax(0,1fr) 110px 88px}}
@media(max-width:920px){.split{grid-template-columns:1fr;gap:24px}#search{width:220px}:root{--cols:minmax(0,1fr) 23% 106px}#workers{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}#workers>article+article{border:0}#workers>article:nth-child(even){border-left:1px solid var(--line)}#workers>article:nth-child(n+3){border-top:1px solid var(--line)}#workers .empty{grid-column:1/-1}}
@media(max-width:640px){
  #workers{display:block}#workers>article:nth-child(even){border-left:0}#workers>article+article{border-top:1px solid var(--line)}
  header .wrap{gap:8px}header b:after{display:none}header, #intro{margin-bottom:16px}
  #live{gap:5px}#live time{font-size:11px}#connection{display:inline;font-size:12px}
  h1{font-size:24px}#intro p{display:none}#intro button{padding:8px 10px}
  #summary{grid-template-columns:repeat(2,minmax(0,1fr));padding:16px 0;gap:16px 0;margin:0 0 20px}
  #summary div{padding:0 16px}#summary div:nth-child(3){border:0}
  #summary dd{font-size:22px}#summary dt{font-size:12px}
  #search{flex:auto;min-width:0;width:128px}#filters{order:3;width:100%}#filters button{flex:auto}
  #run-heading{flex:auto}.columns{display:none}.title{grid-column:1;grid-row:1}.title small{font-size:11px}
  summary{grid-template-columns:minmax(0,1fr) auto;gap:8px;padding:14px}
  .table details:first-child>summary{border:0}
  #issues .title strong{white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
  #issues summary>.status{align-self:start}
  #issues .owner{grid-row:2;grid-column:1/-1;padding-left:19px;font-size:12px;color:var(--muted)}
  #issues .owner:before{content:"Owner · "}
  summary>.status{grid-row:1;grid-column:2}.done{grid-column:1/-1;display:flex;align-items:center;gap:12px;padding-left:19px}
  .done span{white-space:nowrap}.track{margin-top:0}
  .detail{padding:14px}.identity{gap:6px 12px}.tags{gap:4px 10px}
  th,td{font-size:12px;padding:10px 4px}tr>*:first-child{width:17%}tr>*:nth-child(2){width:32%}
  tr>*:nth-child(3){width:17%}tr>*:last-child{display:none}td .status{font-size:12px}td .status:before{display:none}
}
@media(max-width:365px){
  #live time{display:none}#summary div{padding:0 10px}.pager button{padding:7px 8px}
  #intro .heading{flex-wrap:nowrap}#intro button{font-size:12px;padding:6px 8px}
}
`;

const digest = (value: string) =>
  "'sha256-" + createHash("sha256").update(value).digest("base64") + "'";

/** Only the fixed client executable is trusted. No status, report, worker
 * credentials or API origin are interpolated into this page. */
export function hostPage() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src 'self'; script-src ${digest(hostScript)}; style-src ${digest(style)}; img-src data:; base-uri 'none'; form-action 'none'">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="referrer" content="no-referrer"><link rel="icon" href="data:,">
  <title>Relay · Fleet overview</title><style>${style}</style>
</head><body>
  <header><div class="wrap"><b><i></i>Relay</b><span>Self-hosted</span>
    <span id="live"><span id="connection" class="status">Connecting</span><time id="stamp"></time></span>
  </div></header>
  <main class="wrap">
    <div id="intro"><div><h1>Fleet overview</h1><p>Read-only view of runs and workers on your coordinator.</p></div>
      <div class="heading"><button type="button" id="jump-issues" hidden>Investigations ↓</button><button type="button" id="pause">Pause updates</button></div>
    </div>
    <p id="alert" role="alert" class="alert warn" hidden></p>
    <p id="loading" role="status">Contacting the coordinator…</p>
    <div id="snapshot" hidden>
      <dl id="summary" class="table" aria-label="Fleet totals">
        <div><dt>Workers online</dt><dd><span id="online"></span> <small id="total"></small></dd></div>
        <div><dt>Ready workers</dt><dd id="ready"></dd></div>
        <div><dt>Queued tests</dt><dd id="queued"></dd></div>
        <div><dt>Runs to review</dt><dd id="attention"></dd></div>
      </dl>
      <div class="split">
        <div>
        <div role="region" aria-labelledby="run-heading">
          <div class="panel-head"><h2 id="run-heading">Runs <small id="count"></small></h2>
            <div id="filters" role="group" aria-label="Filter runs">
              <button type="button" data-filter="all" aria-pressed="true">All</button>
              <button type="button" data-filter="active" aria-pressed="false">Active</button>
              <button type="button" data-filter="attention" aria-pressed="false">To review</button>
            </div>
            <input id="search" type="search" placeholder="Find a run or worker" aria-label="Find by target, run ID or worker" autocomplete="off" spellcheck="false">
          </div>
          <div class="table"><div class="columns" aria-hidden="true"><span>Run</span><span>Shards reported</span><span>Status</span></div>
            <div id="runs"></div>
          </div>
          <div id="pages" class="pager"></div>
        </div>
        <div id="investigations" role="region" aria-labelledby="issues-heading" hidden>
          <div class="panel-head"><h2 id="issues-heading" tabindex="-1">Investigations <small id="issues-count"></small></h2>
            <select id="issue-filter" aria-label="Filter investigations">
              <option value="all">All states</option><option value="open">Open</option>
              <option value="passing">Passing</option><option value="resolved">Resolved</option>
            </select>
          </div>
          <div class="table"><div class="columns" aria-hidden="true"><span>Failure</span><span>Owner</span><span>State</span></div>
            <div id="issues"></div>
          </div>
          <div id="issue-pages" class="pager"></div>
        </div>
        </div>
        <aside aria-labelledby="worker-heading">
          <div class="panel-head"><h2 id="worker-heading">Workers</h2><small id="activity"></small></div>
          <div id="workers" class="table"></div>
        </aside>
      </div>
      <footer>Times in UTC · Updates every 4 seconds · Read only</footer>
    </div>
    <noscript>Enable JavaScript to view the local coordinator.</noscript>
  </main>
  <script>${hostScript}</script>
</body></html>`;
}
