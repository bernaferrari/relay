import { createHash } from "node:crypto";
import { journeys, routes, type Route } from "../examples/cursor-ide/navigation.js";

type Entry = {
  file: string;
  caseId: string;
  route: string;
  stepIndex: number;
  sha256?: string;
  reportSha256?: string;
};

const key = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,95}$/;
const digest = /^[a-f0-9]{64}$/;
const basename = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,243}\.png$/;

// Only the explicit approval fields and reviewed navigation labels belong
// in this page. In particular, upstream artifact paths must never become URLs.
function reviewData(entries: Entry[]) {
  if (!entries.length || entries.length > 128) throw Error("Invalid review size.");
  const seen = new Set<string>();
  return entries.map(({ file, caseId, route, stepIndex, sha256, reportSha256 }) => {
    if (
      typeof file !== "string" ||
      !basename.test(file) ||
      seen.has(file.toLowerCase()) ||
      typeof caseId !== "string" ||
      !key.test(caseId) ||
      typeof route !== "string" ||
      !key.test(route) ||
      !Number.isSafeInteger(stepIndex) ||
      stepIndex < 0 ||
      stepIndex >= Number.MAX_SAFE_INTEGER ||
      (sha256 !== undefined && (typeof sha256 !== "string" || !digest.test(sha256))) ||
      (reportSha256 !== undefined &&
        (typeof reportSha256 !== "string" || !digest.test(reportSha256)))
    )
      throw Error("Invalid private capture.");
    seen.add(file.toLowerCase());
    return {
      entry: { file, caseId, route, stepIndex, sha256, reportSha256 },
      title: Object.hasOwn(journeys, caseId)
        ? journeys[caseId as keyof typeof journeys].title
        : caseId,
      action: Object.hasOwn(routes, route) ? routes[route as Route].action : route,
    };
  });
}

function integrity(content: string) {
  return "'sha256-" + createHash("sha256").update(content).digest("base64") + "'";
}

export function renderReview(entries: Entry[]) {
  const data = JSON.stringify(reviewData(entries)).replaceAll("<", "\\u003c");
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; img-src file:; style-src ${integrity(styles)}; script-src ${integrity(program)}">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Private screenshot review · Relay</title>
<style>${styles}</style>
</head>
<body>
<header>
  <div><strong>Relay</strong><span> / </span>Private review</div>
  <div class="row"><span id="count" aria-live="polite">No approvals</span>
    <button id="save" class="primary" disabled>Download approved.json</button>
  </div>
</header>
<main>
  <aside>
    <h2>Captures</h2>
    <nav id="list" aria-label="Captures"></nav>
  </aside>
  <section aria-labelledby="action">
    <div class="title">
      <div><p id="context"></p><h1 id="action">Select a screenshot</h1></div>
      <div class="row">
        <button id="previous" aria-label="Previous capture" title="Previous capture (←)">←</button>
        <span id="position"></span>
        <button id="next" aria-label="Next capture" title="Next capture (→)">→</button>
      </div>
    </div>
    <div class="toolbar">
      <strong id="dimensions"></strong>
      <button id="zoom" disabled>Actual size</button>
      <button id="manual" disabled>Enter mask</button>
      <button id="undo" title="Undo last mask (⌘/Ctrl Z)" disabled>Undo</button>
      <button id="copy" disabled>Apply to same size…</button>
      <span id="masks"></span>
    </div>
    <div id="stage" aria-label="Drag on the capture to draw a mask">
      <p id="problem" role="status">Open this page locally with JavaScript enabled.</p>
      <canvas hidden id="canvas" aria-label="Capture preview. Drag to mask an area or use Enter mask to specify coordinates."></canvas>
    </div>
    <div class="decision">
      <div><label><input type="checkbox" id="approve" disabled autocomplete="off"> Approve this capture</label>
        <p id="message" role="status"></p>
      </div>
      <button id="advance">Next unapproved</button>
    </div>
    <p class="guide">Drag over private details to mask them. Edits clear approval. Save <b>approved.json</b> beside these PNGs for export. Only the exported map applies the masks. Keep this folder private.</p>
  </section>
</main>
<dialog id="entry" aria-labelledby="entry-title">
  <form id="rect">
    <h2 id="entry-title">Add a mask</h2>
    <p>Enter whole pixels from the top left of the screenshot.</p>
    <div class="fields">
      <label>Left<input id="x" type="number" min="0" required></label>
      <label>Top<input id="y" type="number" min="0" required></label>
      <label>Width<input id="w" type="number" min="1" required></label>
      <label>Height<input id="h" type="number" min="1" required></label>
    </div>
    <p id="bounds" role="alert"></p>
    <div class="choices"><button type="button" id="cancelEntry">Cancel</button><button class="primary">Add mask</button></div>
  </form>
</dialog>
<dialog id="batch" aria-labelledby="batch-title">
  <h2 id="batch-title">Apply masks to matching captures</h2>
  <p id="summary" role="status"></p>
  <p>Existing masks stay in place. Review each changed capture again before approving it.</p>
  <div class="choices"><button id="cancelBatch">Cancel</button><button id="apply" class="primary" disabled>Apply masks</button></div>
</dialog>
<script type="application/json" id="data">${data}</script>
<script>${program}</script>
</body></html>\n`;
}

const styles = `
:root {
  color-scheme: light dark;
  --bg: #f4f6fa; --paper: white; --text: #1a2536; --sub: #576579;
  --line: #dce1e9; --blue: #1657c1; --on: white; --good: #00744f;
  --select: color-mix(in srgb, var(--blue) 8%, var(--paper));
  font: 14px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  font-variant-numeric: tabular-nums;
}
@media(prefers-color-scheme:dark) {
  :root {
    --bg:#141920; --paper:#1e242b; --text:#ebeff7; --sub:#adb9c9;
    --line:#36404b; --blue:#8ab7ff; --on:#112035; --good:#76dfbb;
  }
}
* {box-sizing:border-box}
body,h1,h2,p {margin:0}
body {height:100dvh; display:flex; flex-direction:column; background:var(--paper); color:var(--text)}
strong,h2,h1,b {font-weight:620}
h1 {font-size:21px; letter-spacing:-.025em}
h2 {font-size:17px}
p {font-size:13px; color:var(--sub); text-wrap:pretty}
button,input {font:inherit; color:inherit; accent-color:var(--blue)}
button {
  cursor:pointer; padding:7px 12px; min-height:34px; line-height:1.3; font-size:13px;
  font-weight:520; border:1px solid var(--line); border-radius:8px; background:var(--paper);
}
button:hover:enabled {background:var(--bg)}
button:disabled {cursor:default; opacity:.48}
button.primary {background:var(--blue); color:var(--on); border-color:transparent}
button.primary:hover:enabled {background:color-mix(in srgb,var(--blue) 87%,var(--text))}
:focus-visible {outline:2px solid var(--blue); outline-offset:2px}
header,.row,.title,.toolbar,.decision,.choices {display:flex; gap:10px; align-items:center}
header,.title,.decision {justify-content:space-between}
header {min-height:62px; padding:12px 22px; border-bottom:1px solid var(--line)}
header strong {font-size:16px; letter-spacing:-.025em}
header span {color:var(--sub); margin-inline:6px}
main {flex:1; display:flex; min-height:0}
aside {width:clamp(220px,23vw,300px); display:flex; flex-direction:column; border-right:1px solid var(--line)}
aside h2 {font-size:14px; padding:18px 19px 6px}
nav {overflow:auto; padding:6px 8px 24px; scrollbar-width:thin; scroll-padding:10px}
nav button {
  display:grid; grid-template-columns:auto minmax(0,1fr); width:100%; gap:3px 10px;
  align-items:start; padding:11px; text-align:left; border-color:transparent;
  overflow-wrap:anywhere; margin-bottom:2px;
}
nav button b {grid-row:span 2; font-size:12px; color:var(--sub); padding-top:1px}
nav button small {color:var(--sub); font-size:12px; font-weight:410}
nav button[aria-current=true],nav button[aria-current=true]:hover {color:var(--blue); background:var(--select)}
nav button[data-approved=true] b,nav button[data-approved=true] small {color:var(--good)}
section {flex:1; padding:20px 24px 14px; display:flex; flex-direction:column; min-width:0; gap:12px; overflow:auto}
.title {overflow-wrap:anywhere}
.title .row {flex-shrink:0}
.title button {font-size:18px; padding:3px 9px}
#position,#dimensions,#masks,.guide {font-size:12px; color:var(--sub)}
.toolbar {flex-wrap:wrap; gap:7px}
.toolbar button {padding-inline:10px}
#dimensions {margin-right:auto}
#masks {min-width:62px; text-align:center}
#stage {
  flex:1; background:var(--bg); border:1px solid var(--line); border-radius:12px;
  display:grid; grid-template: minmax(0,1fr) / minmax(0,1fr); place-items:center;
  min-height:220px; padding:10px; overflow:auto; overscroll-behavior:contain;
}
#stage p {max-width:42ch; text-align:center}
canvas {max-width:100%; max-height:100%; cursor:crosshair; touch-action:none; user-select:none; box-shadow:0 1px 6px #18213120}
#stage[data-native=true] canvas {max-width:none; max-height:none; align-self:start; justify-self:start}
.decision label {display:inline-flex; gap:8px; align-items:center; font-weight:580; cursor:pointer; min-height:30px}
#approve {margin:0; width:17px; height:17px}
.decision button {flex-shrink:0}
#message {min-height:19px}
.guide {border-top:1px solid var(--line); padding-top:10px}
dialog {
  width:min(440px,94vw); padding:22px; background:var(--paper); color:var(--text);
  border:1px solid var(--line); border-radius:14px; box-shadow:0 15px 55px #03091b24;
}
dialog::backdrop {background:#08152966}
dialog p {margin:10px 0}
.choices {justify-content:flex-end; margin-top:18px}
.fields {display:grid; grid-template-columns:1fr 1fr; gap:12px}
.fields label {min-width:0; font-size:13px}
.fields input {display:block; width:100%; margin-top:4px; border-radius:6px; padding:8px; background:var(--bg); border:1px solid var(--line)}
@media(max-width:790px) {
  header {padding:10px 14px; flex-wrap:wrap; gap:5px}
  header span {margin-inline:3px}
  header .row {gap:6px; font-size:12px}
  main {flex-direction:column}
  aside {width:100%; border:none; border-bottom:1px solid var(--line)}
  aside h2 {display:none}
  nav {display:flex; padding:6px; gap:3px}
  nav button {flex-shrink:0; width:180px; padding:7px; font-size:12px}
  section {padding:12px; gap:9px}
  h1 {font-size:17px}
  .title .row {gap:4px}
  #dimensions {width:100%}
  .toolbar button {padding-inline:7px}
  .decision {align-items:start}
}
`;

// This program runs on file: without fetching a report or sending pixels
// anywhere. The preview is local. Only the CLI can flatten the mask pixels.
const program = String.raw`
"use strict";
(function () {
  const el = id => document.getElementById(id);
  if (location.protocol !== "file:") {
    el("problem").textContent = "Open review.html from the private folder on this computer.";
    return;
  }
  const rows = JSON.parse(el("data").textContent).map(row =>
    ({ ...row, masks: [], approved: false, size: null, missing: false }));
  const canvas = el("canvas");
  const ctx = canvas.getContext("2d");
  const limit = 24;
  let active = 0, image = null, drag = null, request = 0, batch = 0, changes = [];
  const current = () => rows[active];
  const text = (id, message) => { el(id).textContent = message; };
  const notice = message => text("message", message);
  const plural = (n, noun) => n + " " + noun + (n === 1 ? "" : "s");
  const run = row => row.entry.reportSha256 ? " · " + row.entry.reportSha256.slice(0, 8) : "";

  rows.forEach((row, i) => {
    const button = document.createElement("button");
    const badge = document.createElement("b");
    const name = document.createElement("span");
    const detail = document.createElement("small");
    name.textContent = row.action;
    button.title = row.entry.file;
    button.append(badge, name, detail);
    button.onclick = () => select(i);
    el("list").append(button);
    row.button = button;
    row.update = () => {
      badge.textContent = row.approved ? "✓" : String(i+1).padStart(2, "0");
      detail.textContent = row.missing ? "Unavailable" :
        (row.approved ? "Approved · " : "") + row.entry.caseId + " · Step " + (row.entry.stepIndex + 1) +
        (row.masks.length ? " · " + plural(row.masks.length, "mask") : "");
      button.dataset.approved = String(row.approved);
      button.setAttribute("aria-current", String(i === active));
    };
  });

  function refresh() {
    const row = current();
    const size = row.masks.length;
    const count = rows.filter(r => r.approved).length;
    rows.forEach(r => r.update());
    text("count", count + " of " + rows.length + " approved");
    text("masks", plural(size, "mask"));
    text("position", (active + 1) + " / " + rows.length);
    el("approve").checked = row.approved;
    el("approve").disabled = !image || !!drag;
    el("save").disabled = !count || !!drag || (!image && row.approved);
    el("manual").disabled = !image || size >= limit;
    el("undo").disabled = !image || !size;
    el("copy").disabled = !image || !size || rows.length < 2;
    el("zoom").disabled = !image;
    el("previous").disabled = !active;
    el("next").disabled = active === rows.length-1;
    el("advance").disabled = !rows.some((r, i) => !r.approved && !r.missing && i !== active);
  }

  async function read(row) {
    const img = new Image();
    img.src = "./" + row.entry.file;
    await img.decode();
    const w = img.naturalWidth, h = img.naturalHeight;
    if (!w || !h || w > 8192 || h > 8192 || w * h > 16777216) throw Error();
    if (row.size && (w !== row.size[0] || h !== row.size[1])) throw Error();
    row.size = [w, h];
    return img;
  }

  function paint(preview) {
    if (!image) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0);
    ctx.fillStyle = "#2d323b";
    for (const mask of current().masks) ctx.fillRect(...mask);
    if (preview) ctx.fillRect(...preview);
  }

  function zoom(native) {
    const stage = el("stage");
    stage.dataset.native = String(native);
    stage.scrollTo(0, 0);
    text("zoom", native ? "Fit to view" : "Actual size");
  }

  async function select(i) {
    if (i < 0 || i >= rows.length || drag) return;
    const id = ++request;
    active = i;
    image = null;
    canvas.hidden = true;
    canvas.width = 0;
    const row = current();
    el("problem").hidden = false;
    text("problem", "Opening capture…");
    text("action", row.action);
    text("context", row.title + " · Step " + (row.entry.stepIndex + 1) + run(row));
    text("dimensions", "");
    notice("");
    zoom(false);
    refresh();
    row.button.scrollIntoView({ block: "nearest", inline: "nearest" });
    try {
      const loaded = await read(row);
      if (request !== id) return;
      canvas.width = loaded.naturalWidth;
      canvas.height = loaded.naturalHeight;
      image = loaded;
      paint();
      row.missing = false;
      text("dimensions", row.size.join(" × ") + " px");
      el("problem").hidden = true;
      canvas.hidden = false;
      notice(row.approved ? "Included in the approval file." : "Check the entire capture before approval.");
    } catch {
      if (request !== id) return;
      image = null;
      row.missing = true;
      row.approved = false;
      text("problem", "Cannot display this capture. Restore the original PNG and select it again.");
    }
    refresh();
  }

  function changed() {
    current().approved = false;
    paint();
    refresh();
    notice("Masks changed. Review this capture again before approving.");
  }
  function within(mask) {
    const [x, y, w, h] = mask;
    return mask.every(Number.isSafeInteger) && x >= 0 && y >= 0 && w > 0 && h > 0 &&
      x + w <= canvas.width && y + h <= canvas.height;
  }
  function add(mask) {
    if (!image || !mask || !within(mask) || current().masks.length >= limit) return;
    current().masks.push(mask);
    changed();
    if (current().masks.length === limit) notice("24 masks reached. Undo one before adding another.");
  }

  function point(e) {
    const b = canvas.getBoundingClientRect();
    const clamp = (n, max) => Math.max(0, Math.min(n, max));
    return [clamp((e.clientX-b.left)*canvas.width/b.width, canvas.width),
            clamp((e.clientY-b.top)*canvas.height/b.height, canvas.height)];
  }
  function area(e) {
    const [x,y] = point(e), [a,b] = drag.origin;
    if (x === a || y === b) return;
    const left = Math.floor(Math.min(x,a)), top = Math.floor(Math.min(y,b));
    return [left, top, Math.ceil(Math.max(a,x))-left, Math.ceil(Math.max(b,y))-top];
  }
  canvas.onpointerdown = e => {
    if (!image || drag || !e.isPrimary || e.button !== 0) return;
    if (current().masks.length >= limit) {
      notice("24 masks reached. Undo one before adding another.");
      return;
    }
    canvas.setPointerCapture(e.pointerId);
    drag = { id:e.pointerId, origin:point(e) };
    el("approve").disabled = true;
    el("save").disabled = true;
  };
  canvas.onpointermove = e => {
    if (!drag || drag.id !== e.pointerId) return;
    drag.preview = area(e);
    if (drag.pending) return;
    const activeDrag = drag;
    activeDrag.pending = true;
    requestAnimationFrame(() => {
      if (drag !== activeDrag) return;
      activeDrag.pending = false;
      paint(activeDrag.preview);
    });
  };
  function end(e, commit) {
    if (!drag || (e && drag.id !== e.pointerId)) return;
    const mask = commit && area(e);
    drag = null;
    if (mask && within(mask)) add(mask);
    else { paint(); refresh(); }
  }
  canvas.onpointerup = e => end(e, true);
  canvas.onpointercancel = canvas.onlostpointercapture = e => end(e, false);
  window.onblur = () => end(null, false);
  el("manual").onclick = () => {
    if (!image || drag) return;
    el("rect").reset();
    text("bounds", "");
    el("entry").showModal();
  };
  el("cancelEntry").onclick = () => el("entry").close();
  el("rect").onsubmit = e => {
    e.preventDefault();
    const box = ["x","y","w","h"].map(id => el(id).valueAsNumber);
    if (!within(box)) {
      text("bounds", "Keep the mask within " + canvas.width + " × " + canvas.height + " pixels.");
      return;
    }
    add(box);
    el("entry").close();
  };
  el("undo").onclick = () => {
    if (!drag && image && current().masks.length) { current().masks.pop(); changed(); }
  };
  el("zoom").onclick = () => { if (!drag) zoom(el("stage").dataset.native !== "true"); };

  // Inspect dimensions sequentially, without retaining a gallery of decoded
  // full-resolution images. No masks change until the second explicit click.
  el("copy").onclick = async () => {
    if (!image || drag || !current().masks.length) return;
    const id = ++batch;
    const dialog = el("batch");
    const source = current();
    const proposal = [];
    let unavailable = 0, full = 0;
    el("apply").disabled = true;
    text("summary", "Checking capture sizes…");
    dialog.showModal();
    for (const row of rows) {
      if (id !== batch || !dialog.open) return;
      if (row === source) continue;
      if (!row.size || row.missing) {
        try { await read(row); }
        catch { unavailable++; continue; }
        if (id !== batch || !dialog.open) return;
      }
      if (source.size[0] !== row.size[0] || source.size[1] !== row.size[1]) continue;
      const next = row.masks.slice();
      for (const area of source.masks) {
        if (!next.some(m => m.every((x,i) => x === area[i]))) next.push(area);
      }
      if (next.length > limit) full++;
      else if (next.length !== row.masks.length) proposal.push({row, next});
    }
    if (id !== batch || !dialog.open) return;
    changes = proposal;
    text("summary", plural(changes.length, "other capture") + " at " + source.size.join(" × ") +
      " px will change." + (unavailable ? " Skipped " + plural(unavailable,"unavailable file") + "." : "") +
      (full ? " " + plural(full,"capture") + " would exceed 24 masks." : ""));
    el("apply").disabled = changes.length === 0;
  };
  el("cancelBatch").onclick = () => el("batch").close();
  el("batch").onclose = () => {
    if (!el("batch").open) { batch++; changes = []; }
  };
  el("apply").onclick = () => {
    if (!el("batch").open || el("apply").disabled) return;
    for (const {row, next} of changes) {
      row.masks = next;
      row.approved = false;
    }
    notice("Updated " + plural(changes.length, "other capture") + ". Check each before approval.");
    el("batch").close();
    refresh();
  };

  el("previous").onclick = () => select(active-1);
  el("next").onclick = () => select(active+1);
  el("advance").onclick = () => {
    for (let i=1; i<rows.length; i++) {
      const j=(active+i)%rows.length;
      if (!rows[j].approved && !rows[j].missing) return select(j);
    }
  };
  el("approve").onchange = () => {
    const row = current();
    row.approved = Boolean(image && !drag && !row.missing && el("approve").checked);
    refresh();
    notice(row.approved ? "Included in the approval file." : "Excluded from export.");
  };
  document.onkeydown = e => {
    if (el("entry").open || el("batch").open) return;
    if (drag) { if (e.key === "Escape") end(null,false); return; }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
      e.preventDefault();
      el("undo").click();
    }
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      select(active + (e.key === "ArrowLeft" ? -1 : 1));
    }
  };
  el("save").onclick = () => {
    if (drag) return;
    const selected = rows.filter(row => row.approved && row.size && !row.missing);
    if (!selected.length) return;
    const payload = selected.map(({entry, masks}) => masks.length ? { ...entry, masks } : entry);
    const file = new Blob([JSON.stringify(payload) + "\n"], { type:"application/json" });
    if (file.size > 131072) {
      notice("Approval file too large. Include fewer captures or masks.");
      return;
    }
    const link = document.createElement("a");
    const url = URL.createObjectURL(file);
    link.href = url;
    link.download = "approved.json";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    notice("Save approved.json beside the PNGs before exporting the map.");
  };
  select(0);
})();
`;
