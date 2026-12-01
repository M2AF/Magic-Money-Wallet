/**
 * The add-on page shown in Nebula's Agent Wallet tab. Display only: it reads
 * state and live tool events and moves a cursor to the matching control. It
 * never turns events into clicks, and it has no controls that act in phase 1.
 */
export interface PageTheme { bg?: string; fg?: string; accent?: string; muted?: string }
const HEX = /^#[0-9a-fA-F]{6}$/

/** Accept only plain #rrggbb colours; anything else falls back to the page's own palette. */
export function parseTheme(params: URLSearchParams): PageTheme {
  const theme: PageTheme = {}
  for (const key of ['bg', 'fg', 'accent', 'muted'] as const) {
    const value = params.get(key)
    if (value && HEX.test(value)) theme[key] = value
  }
  return theme
}

export function renderPage(nonce: string, theme: PageTheme): string {
  const overrides = Object.entries(theme).map(([k, v]) => `--${k}:${v};`).join('')
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agent Wallet</title>
<style nonce="${nonce}">
:root{--bg:#f7f7f9;--fg:#17171c;--muted:#5f6170;--accent:#5b5bd6;--card:rgba(127,127,140,.08);--line:rgba(127,127,140,.25)}
@media (prefers-color-scheme:dark){:root{--bg:#121217;--fg:#ececf1;--muted:#a0a2b0;--accent:#8b8bf5}}
:root{${overrides}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:960px;margin:0 auto;padding:16px;display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(260px,1fr))}
header{grid-column:1/-1;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
h1{font-size:18px;margin:0}h2{font-size:13px;margin:0 0 8px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted)}
section{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px;transition:box-shadow .2s,border-color .2s}
section.wide{grid-column:1/-1}
.pill{display:inline-block;padding:2px 8px;border-radius:999px;border:1px solid var(--line);color:var(--muted);font-size:12px}
.muted{color:var(--muted)}
button{font:inherit;padding:6px 12px;border-radius:8px;border:1px solid var(--line);background:transparent;color:var(--muted)}
button:disabled{cursor:not-allowed;opacity:.7}
dl{display:grid;grid-template-columns:auto 1fr;gap:4px 12px;margin:0}dt{color:var(--muted)}dd{margin:0}
ol{margin:0;padding:0;list-style:none;max-height:220px;overflow:auto}li{margin:2px 0;font-variant-numeric:tabular-nums}
.active{border-color:var(--accent);box-shadow:0 0 0 2px var(--accent)}
#cursor{position:fixed;left:0;top:0;width:22px;height:22px;pointer-events:none;z-index:10;opacity:0;transition:transform .45s cubic-bezier(.2,.8,.2,1),opacity .2s}
#cursor svg{display:block;filter:drop-shadow(0 1px 2px rgba(0,0,0,.35))}
#cursor span{position:absolute;left:20px;top:16px;white-space:nowrap;background:var(--accent);color:#fff;border-radius:6px;padding:1px 6px;font-size:11px}
</style></head>
<body>
<div id="cursor" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24"><path d="M4 2l16 9-7 2-3 7z" fill="var(--accent)" stroke="#fff" stroke-width="1.5"/></svg><span id="cursor-label"></span></div>
<main>
  <header><h1>Agent Wallet</h1><span class="pill" id="mode">Testnet · read-only</span></header>
  <section data-target="status" aria-labelledby="h-status"><h2 id="h-status">Status</h2>
    <p id="status-text" class="muted">Loading…</p></section>
  <section data-target="addresses" aria-labelledby="h-addr"><h2 id="h-addr">Addresses</h2>
    <p class="muted">No agent wallet yet. The owner creates it here in a later version.</p></section>
  <section data-target="balances" aria-labelledby="h-bal"><h2 id="h-bal">Balances</h2>
    <p class="muted">Nothing to show until the wallet exists and is funded.</p></section>
  <section data-target="swap-panel" aria-labelledby="h-swap"><h2 id="h-swap">Trade</h2>
    <p class="muted">Quotes and swaps on allowlisted routes arrive in a later version.</p>
    <button type="button" disabled data-target="swap-button">Swap</button> <button type="button" disabled data-target="payout-button">Pay out</button></section>
  <section data-target="limits" aria-labelledby="h-lim"><h2 id="h-lim">Limits (proposed defaults)</h2>
    <dl><dt>Per trade</dt><dd>10% of funded value</dd><dt>Per day</dt><dd>30% of funded value</dd>
    <dt>Loss stop</dt><dd>20% drawdown</dd><dt>Chains</dt><dd>Sepolia, Solana Devnet, Cardano Preprod</dd><dt>Payouts</dt><dd>Owner addresses only</dd></dl></section>
  <section data-target="stop" aria-labelledby="h-stop"><h2 id="h-stop">Stop</h2>
    <p class="muted">Nothing can sign in this version, so there is nothing to stop yet.</p><button type="button" disabled>Stop agent wallet</button></section>
  <section class="wide" data-target="activity" aria-labelledby="h-act"><h2 id="h-act">Agent activity</h2>
    <ol id="activity" aria-live="polite"></ol><p id="activity-empty" class="muted">No tool calls yet.</p></section>
</main>
<script nonce="${nonce}">
(function(){
  var cursor=document.getElementById('cursor'),label=document.getElementById('cursor-label'),list=document.getElementById('activity'),empty=document.getElementById('activity-empty');
  var names={agent_wallet_status:'status',agent_wallet_addresses:'addresses',agent_wallet_balances:'balances',agent_wallet_history:'history',agent_wallet_quote:'quote',agent_wallet_limits:'limits'};
  var current=null;
  function place(){
    if(!current) return;
    var r=current.getBoundingClientRect();
    cursor.style.transform='translate('+Math.round(r.left+Math.min(r.width-30,48))+'px,'+Math.round(r.top+14)+'px)';
  }
  function point(target,tool){
    var el=document.querySelector('[data-target="'+target+'"]'); if(!el) return;
    document.querySelectorAll('.active').forEach(function(n){n.classList.remove('active')});
    current=el; el.classList.add('active'); el.scrollIntoView({block:'nearest',behavior:'smooth'});
    place(); cursor.style.opacity='1'; label.textContent=names[tool]||'tool';
  }
  // The cursor is fixed-position: follow the target while a smooth scroll or resize moves it.
  window.addEventListener('scroll',place,{passive:true}); window.addEventListener('resize',place);
  function add(e){
    var li=document.createElement('li');
    li.textContent=new Date(e.at).toLocaleTimeString()+' · '+(names[e.tool]||'tool')+' · '+(e.type==='tool-start'?'started':e.outcome);
    list.appendChild(li); empty.hidden=true; while(list.children.length>50) list.removeChild(list.firstChild); list.scrollTop=list.scrollHeight;
  }
  function onEvent(e){ if(!e||typeof e.tool!=='string'||typeof e.target!=='string') return; add(e); if(e.type==='tool-start') point(e.target,e.tool); else setTimeout(function(){var a=document.querySelector('.active'); if(a) a.classList.remove('active')},900); }
  fetch('state').then(function(r){return r.json()}).then(function(s){
    document.getElementById('status-text').textContent=s.status.exists?'Agent wallet ready.':'No agent wallet yet. Signing is not available in this version.';
    (s.recent||[]).forEach(add);
  }).catch(function(){document.getElementById('status-text').textContent='Service unavailable.'});
  var es=new EventSource('events'); es.onmessage=function(m){try{onEvent(JSON.parse(m.data))}catch(_){}};
})();
</script>
</body></html>`
}
