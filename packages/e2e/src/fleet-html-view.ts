// The only script on the page is static and covered by a CSP hash. All data lives in text nodes.
export const filter = `
const buttons=document.querySelectorAll('button'), search=document.querySelector('input'), slot=document.querySelector('select');
const items=Array.from(document.querySelectorAll('details'),row=>({row,text:row.querySelector('summary').textContent.toLowerCase()}));
function update(){
  const tab=document.querySelector('[aria-pressed=true]').textContent,q=search.value.toLowerCase().trim();
  let count=0;
  for(const {row,text} of items){
    row.hidden=(tab!=='All'&&tab!==row.dataset.state)||(slot.value&&slot.value!==row.dataset.slot)||!text.includes(q);
    if(!row.hidden)count++;
  }
  document.getElementById('count').textContent=String(count);
  document.getElementById('empty').hidden=count!==0;
}
for(const b of buttons)b.onclick=()=>{
  for(const x of buttons)x.setAttribute('aria-pressed',String(x===b));
  update();
};
slot.onchange=search.oninput=update;
`;

export const css = `
:root{color-scheme:light dark;--bg:light-dark(#f8f9fb,#131519);--card:light-dark(#fff,#1b1e24);--line:light-dark(#dce1e8,#343944);--muted:light-dark(#576475,#a3afc1);--fg:light-dark(#172334,#ebf1f8);--accent:light-dark(#235dc7,#85b6ff);--cols:minmax(0,1fr) 104px 88px 70px 84px}
*{box-sizing:border-box}body{margin:0 0 64px;background:var(--bg);color:var(--fg);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;font-variant-numeric:tabular-nums}
[hidden]{display:none!important}.wrap{width:min(1080px,92%);margin:auto}
header{border-bottom:1px solid var(--line);background:var(--card);margin-bottom:32px}
header div,header b,.toolbar,.filters,.numbers,.budget,.worker,.columns,summary,li{display:flex;align-items:center}
header div{height:60px;gap:16px;color:var(--muted)}header b{font-size:18px;letter-spacing:-.5px;color:var(--fg);gap:9px}i{display:block;transform:skew(-22deg);width:8px;height:18px;background:var(--accent);box-shadow:10px 0 var(--accent);margin:0 12px 0 3px;border-radius:2px}header time{margin-left:auto;font-size:12px}
.overview{display:grid;grid-template-columns:1fr 1fr;gap:20px}
section,.table,.alert{border:1px solid var(--line);background:var(--card);border-radius:14px}
section{padding:24px 26px;min-width:0}h1,h2,h4,p{margin:0}h1{font-size:26px;letter-spacing:-.9px}h2{font-size:18px;letter-spacing:-.5px}h2 small{margin-left:3px}
p,small,.columns,li code,.detail time{color:var(--muted);font-size:13px;letter-spacing:normal;font-weight:400}
.numbers{gap:15%;margin:23px 0}.numbers b{font-size:28px;line-height:1.2;letter-spacing:-.6px}.numbers small{display:block;margin-top:5px}
.good{color:light-dark(#087657,#65d5ae)}.warn{color:light-dark(#986005,#f0bc66)}.bad{color:light-dark(#bb3643,#ff9399)}.blue{color:var(--accent)}
.budget{justify-content:space-between;font-size:13px;gap:8px}.budget span{color:var(--muted)}
progress{display:block;height:6px;width:100%;border:none;background:var(--line);border-radius:9px;overflow:hidden;appearance:none;accent-color:currentColor}
progress::-webkit-progress-bar{background:var(--line)}progress::-webkit-progress-value{background:currentColor;border-radius:9px}
section>progress{margin-top:10px}.workers{max-height:177px;overflow:auto;margin-top:10px}.worker{gap:16px;height:34px;font-size:13px;white-space:nowrap}.worker strong{min-width:48px}.worker span{min-width:68px;text-align:right}.worker span:last-child{min-width:82px}
.alert{margin-top:14px;padding:10px 16px;overflow-wrap:anywhere;color:var(--muted)}
.toolbar{gap:10px;margin:30px 0 14px;flex-wrap:wrap}.toolbar h2{margin-right:auto}
button,input,select{cursor:pointer;font:inherit;font-size:13px;color:inherit;background:var(--card);border:1px solid var(--line);padding:8px 12px;border-radius:9px}
input{cursor:text;width:210px}.filters{gap:2px}.filters button{background:none;border-color:transparent;color:var(--muted)}
.filters [aria-pressed=true]{border-color:var(--line);background:var(--card);color:var(--fg);font-weight:600}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}.table{overflow:clip}
.columns,summary{display:grid;grid-template-columns:var(--cols);padding:14px 20px;gap:12px}.columns{font-size:12px;font-weight:600;background:var(--bg);padding-top:9px;padding-bottom:9px}
summary::-webkit-details-marker{display:none}summary{cursor:pointer;list-style:none;border-top:1px solid var(--line);font-size:13px}
summary:hover,button:hover,details[open] summary{background:var(--bg)}summary:focus-visible{outline-offset:-3px}
.title{font-size:14px;font-weight:550;padding-left:19px;position:relative;overflow-wrap:anywhere}.title small{display:block;font-size:12px;margin-top:2px}
.title:before{content:"";position:absolute;left:0;top:6px;width:6px;height:6px;border:solid var(--muted);border-width:0 1.5px 1.5px 0;transform:rotate(-45deg)}
details[open] .title:before{transform:rotate(45deg)}summary span:last-child,.columns span:last-child,li span:last-child{text-align:right}
.status{font-weight:550}.status:before{content:"";display:inline-block;width:7px;height:7px;border-radius:100%;background:currentColor;margin-right:7px}
.detail{padding:16px 40px 24px;overflow-wrap:anywhere}h4{font-size:13px;margin:12px 0 6px}ol{margin:0;padding:0}li{display:grid;grid-template-columns:80px 1fr minmax(80px,1fr) 70px;gap:8px;border-top:1px solid var(--line);padding:7px 0;font-size:13px}code{font-size:12px}#empty{text-align:center;padding:32px}
@media(max-width:880px){.overview{grid-template-columns:1fr;gap:12px}.toolbar h2{width:100%}:root{--cols:minmax(0,1fr) 80px 62px 44px 75px}.worker{gap:9px}}
@media(max-width:620px){header div{height:54px}header{margin-bottom:14px}header span{display:none}section{padding:18px}header time,.worker{font-size:11px}.toolbar{margin-top:20px}.filters{width:100%;justify-content:space-between}.filters button{padding:8px}input{width:0;flex:1;min-width:125px}.worker span{min-width:51px}.worker span:last-child{min-width:68px}.columns,summary{padding:12px;gap:7px 4px;grid-template-columns:1fr 50px 44px 58px;font-size:12px}.title{grid-column:1/-1}.columns span:first-child{display:none}.detail{padding:12px}.numbers{gap:14%}li{grid-template-columns:1fr 1fr}li code{font-size:11px}}
`;
