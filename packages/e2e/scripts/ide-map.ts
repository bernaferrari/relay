import { routes, type Route } from "../examples/cursor-ide/navigation.js";

function label(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function navigationPanel(keys: ReadonlySet<Route>): string {
  // Walk the reviewed catalog so input order and unrecognized keys never reach the page.
  const groups = new Map<string, Route[]>();
  let count = 0;
  for (const key of Object.keys(routes) as Route[]) {
    if (!keys.has(key)) continue;
    const { from } = routes[key];
    const entries = groups.get(from) ?? [];
    entries.push(key);
    groups.set(from, entries);
    count++;
  }
  if (!count) return "";

  const states = [...groups.keys()];
  const stateId = (state: string) => "map-state-" + states.indexOf(state);
  function edge(key: Route) {
    const { action, to, check, from } = routes[key];
    const target =
      to !== from && groups.has(to) ? `<a href="#${stateId(to)}">${label(to)}</a>` : label(to);
    return `<li>
      <span class="map-action">${label(action)}<code>${label(key)}</code></span>
      <span class="map-target"><span aria-hidden="true">→</span> <span class="sr">To </span>${target}</span>
      <p><span class="sr">Expected check. </span>${label(check)}</p>
    </li>`;
  }
  const contents = states
    .map(
      (state) => `<div class="map-group">
    <h3 id="${stateId(state)}" tabindex="-1"><span class="sr">From </span>${label(state)}</h3>
    <ul role="list" aria-labelledby="${stateId(state)}">${groups.get(state)!.map(edge).join("")}</ul>
  </div>`,
    )
    .join("");
  return `<details class="route-map">
    <summary><b>Navigation map</b><small>${count} ${count === 1 ? "route" : "routes"} · ${states.length} starting ${states.length === 1 ? "state" : "states"}</small><span class="chevron" aria-hidden="true"></span></summary>
    <p>Find your starting state and use the route key under each action. Follow a linked destination to see the next available actions.</p>
    <div class="map-labels" aria-hidden="true"><span>Starting state</span><span>Action and route key</span><span>Destination</span><span>Expected check</span></div>
    ${contents}
  </details>`;
}

export const mapStyles = `
.route-map{--pad:clamp(14px,2.4vw,24px);--columns:1fr .85fr 1.45fr;margin-top:20px;border:1px solid var(--rule);border-radius:15px;overflow:hidden}
.route-map>summary{display:grid;grid-template-columns:1fr auto 10px;align-items:center;gap:0 16px;min-height:56px;padding:12px var(--pad)}
.route-map>summary b{font-size:16px;letter-spacing:-.015em}
.route-map>summary small{font-size:13px}
.route-map>p{padding:0 var(--pad) 16px}
.map-group,.map-labels,.map-group li{display:grid;grid-template-columns:18% 1fr;gap:16px;padding-inline:var(--pad);align-items:baseline;border-top:1px solid var(--rule)}
.map-labels{grid-template-columns:18% var(--columns);background:var(--muted);color:var(--sub);font-size:12px;font-weight:540;padding-block:9px}
.map-group h3{font-size:14px;font-weight:600;line-height:1.5;margin:14px 0;scroll-margin-top:24px}
.map-group h3:target{color:var(--blue);text-decoration:underline;text-underline-offset:4px}
.map-group ul{list-style:none;margin:0;padding:0}
.map-group li{grid-template-columns:var(--columns);margin:0;padding:13px 0;font-size:14px;break-inside:avoid}
.map-group li:first-child{border:0}
.map-action{font-weight:530}
.map-action code{margin:3px 0 0;color:var(--blue);width:fit-content;user-select:all;-webkit-user-select:all}
.map-target,.map-group p{font-size:13px}
.map-target a{color:var(--blue);text-underline-offset:3px;text-decoration-color:currentColor}
.map-target a:focus-visible{outline:2px solid var(--ink);outline-offset:3px}
@media(max-width:800px){
 .map-labels{display:none}
 .map-group{display:block;padding:0}
 .map-group h3{background:var(--muted);padding:9px var(--pad);margin:0}
 .map-group ul{padding-inline:var(--pad)}
 .map-group li{grid-template-columns:1.2fr 1fr;gap:7px 12px}
 .map-group p{grid-column:1/-1}
}
@media(max-width:540px){
 .route-map>summary{grid-template-columns:1fr 10px}
 .route-map>summary .chevron{grid-area:1/2/3/3}
 .map-group li{grid-template-columns:1fr}
}`;
