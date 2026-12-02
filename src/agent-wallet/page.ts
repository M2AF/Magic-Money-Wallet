/**
 * The add-on page shown in Nebula's Agent Wallet tab.
 *
 * Two kinds of UI:
 *  - Display: status, every chain's address and balance, tokens, sends, swaps
 *    and an activity feed. Live tool events move the agent cursor to the matching
 *    control. Events are never turned into clicks; the agent acts only through
 *    its MCP tools.
 *  - Owner controls (the human): create the wallet, payout shortcuts,
 *    Stop/Resume, seed backup, clearing an uncertain send or swap. Everything except
 *    Stop needs the owner passphrase, checked by the service.
 * All dynamic text is set with textContent.
 *
 * Look: Magic Money's own (the desktop wallet's default "Moonlight" palette,
 * glass cards, Space Grotesk headings where installed, its logo and chain
 * icons). Nebula's colour parameters only choose light or dark.
 */
import { CHAIN_ICONS, LOGO_MARK } from './page-assets'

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

/** Light or dark from Nebula's background colour; null = follow the system setting. */
export function toneOf(theme: PageTheme): 'light' | 'dark' | null {
  if (!theme.bg) return null
  const [r, g, b] = [1, 3, 5].map(i => parseInt(theme.bg!.slice(i, i + 2), 16) / 255)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.5 ? 'light' : 'dark'
}
// JSON inside an inline script: no "<" may survive (no </script> breakout).
const scriptJson = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c')

export function renderPage(nonce: string, theme: PageTheme, ownerControls = true): string {
  const tone = toneOf(theme)
  return `<!doctype html>
<html lang="en"${tone ? ` data-tone="${tone}"` : ''}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agent Wallet</title>
<style nonce="${nonce}">
:root{--bg:#060b18;--bg2:#0a0f1e;--card:rgba(17,28,53,.75);--card-solid:#111c35;--fg:#e8f4ff;--muted:#7ba3cc;--faint:#3d5a7e;
  --accent:#00aaff;--accent-rgb:0,170,255;--accent-text:#7dd3fc;--danger:#ef4444;--ok:#22c55e;--warn:#f59e0b;
  --line:rgba(var(--accent-rgb),.14);--line-strong:rgba(var(--accent-rgb),.45);--input:rgba(0,0,0,.3);
  --glow:radial-gradient(1200px 600px at 15% -10%,rgba(var(--accent-rgb),.14),transparent 60%),radial-gradient(900px 500px at 110% 10%,rgba(5,217,255,.08),transparent 60%);
  --display:'Space Grotesk','Segoe UI Variable Display','Segoe UI',system-ui,sans-serif;--body:Inter,'Segoe UI',system-ui,-apple-system,sans-serif;--mono:'JetBrains Mono',ui-monospace,Consolas,monospace}
@media (prefers-color-scheme:light){:root:not([data-tone=dark]){--bg:#eef4fb;--bg2:#e3edf8;--card:rgba(255,255,255,.88);--card-solid:#fff;--fg:#0b1a33;--muted:#3f5d80;--faint:#7d93ad;
  --accent:#0088cc;--accent-rgb:0,136,204;--accent-text:#006fa8;--danger:#c62828;--ok:#15803d;--line:rgba(var(--accent-rgb),.18);--input:#fff}}
:root[data-tone=light]{--bg:#eef4fb;--bg2:#e3edf8;--card:rgba(255,255,255,.88);--card-solid:#fff;--fg:#0b1a33;--muted:#3f5d80;--faint:#7d93ad;
  --accent:#0088cc;--accent-rgb:0,136,204;--accent-text:#006fa8;--danger:#c62828;--ok:#15803d;--line:rgba(var(--accent-rgb),.18);--input:#fff}
*{box-sizing:border-box}
body{margin:0;background:var(--glow),var(--bg);background-attachment:fixed;color:var(--fg);font:14px/1.5 var(--body)}
main{max-width:1120px;margin:0 auto;padding:16px;display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(290px,1fr))}
header{grid-column:1/-1;display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;padding:18px 20px;
  background:linear-gradient(135deg,rgba(var(--accent-rgb),.16),rgba(var(--accent-rgb),.03));border:1px solid var(--line);border-radius:16px}
.brand{display:flex;align-items:center;gap:12px;min-width:0}.brand img{width:44px;height:44px;border-radius:12px;filter:drop-shadow(0 0 12px rgba(var(--accent-rgb),.45))}
h1{font:600 20px/1.2 var(--display);margin:0;letter-spacing:.01em}.sub{color:var(--muted);font-size:12px;margin:2px 0 0}
.total{text-align:right}.total-label{color:var(--muted);font-size:11px;text-transform:uppercase;letter-spacing:.08em}
.total-value{font:600 28px/1.1 var(--display);font-variant-numeric:tabular-nums}
h2{font:600 12px/1.2 var(--display);margin:0 0 10px;text-transform:uppercase;letter-spacing:.09em;color:var(--accent-text)}
section{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:16px;min-width:0;backdrop-filter:blur(20px);transition:box-shadow .2s,border-color .2s}
section.wide{grid-column:1/-1}
.pill{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:999px;border:1px solid var(--line-strong);color:var(--accent-text);font-size:12px;font-weight:500}
.pill::before{content:'';width:7px;height:7px;border-radius:50%;background:var(--ok);box-shadow:0 0 8px var(--ok)}
.pill.stopped{color:var(--danger);border-color:var(--danger)}.pill.stopped::before{background:var(--danger);box-shadow:0 0 8px var(--danger)}
.muted{color:var(--muted)}.err{color:var(--danger)}.ok{color:var(--ok)}
a{color:var(--accent-text)}
.mono{font-family:var(--mono);font-size:12px;overflow-wrap:anywhere}
button{font:500 13px var(--body);padding:7px 14px;border-radius:10px;border:1px solid var(--line-strong);background:transparent;color:var(--fg);cursor:pointer;transition:background .18s,border-color .18s}
button:hover:not(:disabled){background:rgba(var(--accent-rgb),.12)}
button.primary{background:var(--accent);border-color:var(--accent);color:#00131f}
button.danger{border-color:var(--danger);color:var(--danger)}
button:disabled{cursor:not-allowed;opacity:.55}
.display{background:rgba(var(--accent-rgb),.08)}
textarea{font:13px/1.5 var(--mono);width:100%;min-height:70px;padding:8px 10px;border-radius:10px;border:1px solid var(--line);background:var(--input);color:var(--fg);resize:vertical}
input,select{font:inherit;width:100%;padding:7px 10px;border-radius:10px;border:1px solid var(--line);background:var(--input);color:var(--fg)}
input:focus,select:focus{outline:none;border-color:var(--line-strong)}
select{background:var(--card-solid)}
label{display:block;margin:8px 0;color:var(--muted);font-size:12px}
summary{cursor:pointer;color:var(--accent-text)}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:10px}
dl{display:grid;grid-template-columns:auto 1fr;gap:4px 12px;margin:0}dt{color:var(--muted)}dd{margin:0;min-width:0;overflow-wrap:anywhere}
ol{margin:0;padding:0;list-style:none;max-height:300px;overflow:auto}
ol li{margin:0;padding:8px 2px;border-top:1px solid var(--line);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}ol li:first-child{border-top:0}
.tbl{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
.tbl td,.tbl th{padding:8px 6px;border-top:1px solid var(--line);text-align:left;vertical-align:middle}
.tbl th{color:var(--muted);font-weight:500;font-size:11px;text-transform:uppercase;letter-spacing:.06em;border-top:0}.tbl .num{text-align:right;white-space:nowrap}
.tbl tbody tr:hover{background:rgba(var(--accent-rgb),.05)}
.chain{display:flex;align-items:center;gap:10px;font-weight:500}
.icon{width:26px;height:26px;border-radius:50%;flex:none;background:var(--card-solid);object-fit:cover}
.badge{display:inline-grid;place-items:center;width:26px;height:26px;border-radius:50%;flex:none;background:rgba(var(--accent-rgb),.18);color:var(--accent-text);font:600 11px var(--display)}
.usd{color:var(--muted);font-size:12px}
.scroll{overflow:auto;max-height:480px}
.payrow{display:grid;grid-template-columns:140px 1fr 2fr;gap:6px;margin:4px 0}
.netform{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:0 10px}
.request{border:1px solid var(--warn);border-radius:12px;padding:10px 12px;margin:0 0 10px;background:rgba(245,158,11,.08)}
.request strong{font-family:var(--display)}
.seed{padding:10px;border:1px dashed var(--danger);border-radius:10px;margin-top:8px}
.active{border-color:var(--accent);box-shadow:0 0 0 2px rgba(var(--accent-rgb),.6),0 0 24px rgba(var(--accent-rgb),.25)}
[hidden]{display:none!important}
#cursor{position:fixed;left:0;top:0;width:22px;height:22px;pointer-events:none;z-index:10;opacity:0;transition:transform .45s cubic-bezier(.2,.8,.2,1),opacity .2s}
#cursor svg{display:block;filter:drop-shadow(0 1px 2px rgba(0,0,0,.35))}
#cursor span{position:absolute;left:20px;top:16px;white-space:nowrap;background:var(--accent);color:#00131f;border-radius:6px;padding:1px 6px;font-size:11px;font-weight:600}
.addr-inline{display:none;color:var(--muted);font-weight:400;margin-top:2px}
.chain-cell{min-width:0}
@media (max-width:560px){main{padding:12px 16px}header{padding:14px}.total{text-align:left}.payrow{grid-template-columns:1fr}.tbl .addr,.tbl th.addr{display:none}.tbl .path{display:none}.addr-inline{display:block}}
</style></head>
<body>
<div id="cursor" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24"><path d="M4 2l16 9-7 2-3 7z" fill="var(--accent)" stroke="#fff" stroke-width="1.5"/></svg><span id="cursor-label"></span></div>
<main>
  <header>
    <div class="brand"><img src="${LOGO_MARK}" alt="" width="44" height="44"><div><h1>Agent Wallet</h1><p class="sub">Magic Money · Gemma's own wallet · <span class="pill" id="mode">Mainnet</span></p></div></div>
    <div class="total"><div class="total-label">Total value</div><div class="total-value" id="total">—</div><div class="usd" id="total-note"></div></div>
  </header>

  <section data-target="status" aria-labelledby="h-status"><h2 id="h-status">Status</h2>
    <p id="status-text" class="muted">Loading…</p>
    <p class="muted">Real funds on mainnet. The agent signs its own sends and swaps with no per-transaction approval and no spending caps. Token approvals are for the exact amount only. Stop is the limit, so fund it only with what you are willing to let it spend.</p>
  </section>

  <section data-target="stop" aria-labelledby="h-stop"><h2 id="h-stop">Stop</h2>
    <p class="muted">Stop blocks every signature on every chain at once, even mid-send, and stays on after restarts.</p>
    <div class="row"><button class="danger" id="stop-btn" type="button" disabled>Stop agent wallet</button></div>
    <div id="resume" hidden><label>Owner passphrase to resume<input id="resume-pass" type="password" autocomplete="current-password"></label>
      <div class="row"><button id="resume-btn" type="button">Resume</button></div></div>
    <p id="stop-msg" role="status"></p>
  </section>

  <section id="setup" hidden aria-labelledby="h-setup"><h2 id="h-setup">Create the agent wallet</h2>
    <p class="muted">Creates a new wallet with its own seed, separate from your Magic Money wallets. The seed is protected by Windows for this user account. Your passphrase is needed for payout shortcuts, resuming after Stop and backing up the seed.</p>
    <label>Owner passphrase (12+ characters)<input id="setup-pass" type="password" autocomplete="new-password"></label>
    <label>Repeat passphrase<input id="setup-pass2" type="password" autocomplete="new-password"></label>
    <div class="row"><button class="primary" id="setup-btn" type="button">Create agent wallet</button></div>
    <p id="setup-msg" role="status"></p>
    <details id="restore-box"><summary>Restore from a seed phrase</summary>
      <p class="muted">Bring back an agent wallet you backed up: type its 12 or 24 words. They stay on this PC and are protected by Windows like a new wallet.</p>
      <label>Seed phrase<textarea id="rs-seed" autocomplete="off" spellcheck="false"></textarea></label>
      <label>Owner passphrase (12+ characters)<input id="rs-pass" type="password" autocomplete="new-password"></label>
      <label>Repeat passphrase<input id="rs-pass2" type="password" autocomplete="new-password"></label>
      <div class="row"><button class="primary" id="restore-btn" type="button">Restore agent wallet</button></div>
      <p id="restore-msg" role="status"></p>
    </details>
  </section>

  <section class="wide" data-target="balances" aria-labelledby="h-bal"><h2 id="h-bal">Chains</h2>
    <p id="bal-msg" class="muted">No agent wallet yet.</p>
    <div class="scroll" data-target="addresses"><table class="tbl" id="chains" hidden><thead><tr><th>Chain</th><th class="addr">Address</th><th class="num">Balance</th><th class="path">Path</th></tr></thead><tbody></tbody></table></div>
    <p class="muted" id="fund-hint" hidden>To fund it, send from your own wallet to the address for that chain, with your normal approval there.</p>
  </section>

  <section class="wide" aria-labelledby="h-tok"><h2 id="h-tok">Tokens</h2>
    <p class="muted">Names and symbols come from the chain and may be fake. Likely spam is marked.</p>
    <div class="scroll"><table class="tbl" id="tokens" hidden><thead><tr><th>Chain</th><th>Token</th><th class="num">Amount</th><th>Contract</th></tr></thead><tbody></tbody></table></div>
    <p id="tokens-empty" class="muted">No tokens found.</p>
  </section>

  <section data-target="swap-panel" aria-labelledby="h-swap"><h2 id="h-swap">Trade</h2>
    <p class="muted">The agent swaps and sends through its own tools. These buttons only show where it is acting; they cannot be clicked.</p>
    <div class="row"><button type="button" class="display" disabled data-target="swap-button" title="Display only: the agent swaps through its tool">Swap</button>
    <button type="button" class="display" disabled data-target="send-button" title="Display only: the agent sends through its tool">Send</button></div>
  </section>

  <section data-target="settings" aria-labelledby="h-set"><h2 id="h-set">Payout shortcuts</h2>
    <p class="muted">Your own addresses, so you can ask the agent to pay you. A convenience, not a restriction.</p>
    <dl id="payouts-view"></dl>
    <details id="payouts-edit" hidden><summary>Edit payout shortcuts</summary>
      <div id="pay-rows"></div>
      <label>Owner passphrase<input id="p-pass" type="password" autocomplete="current-password"></label>
      <div class="row"><button class="primary" id="payouts-btn" type="button">Save shortcuts</button></div>
      <p id="payouts-msg" role="status"></p>
    </details>
  </section>

  <section id="replace" class="wide" hidden aria-labelledby="h-replace"><h2 id="h-replace">This wallet cannot be opened</h2>
    <p class="muted">If Windows can no longer unlock it (for example a new PC or Windows account), restore it from its seed phrase. Your current passphrase is checked first; the old files are moved to a backup folder inside the wallet's data folder, never deleted.</p>
    <p id="replace-reason" class="err"></p>
    <label>Current owner passphrase<input id="rp-old" type="password" autocomplete="current-password"></label>
    <label>Seed phrase<textarea id="rp-seed" autocomplete="off" spellcheck="false"></textarea></label>
    <label>New owner passphrase (12+ characters, may be the same)<input id="rp-pass" type="password" autocomplete="new-password"></label>
    <label>Repeat new passphrase<input id="rp-pass2" type="password" autocomplete="new-password"></label>
    <div class="row"><button class="primary" id="replace-btn" type="button">Restore from seed phrase</button></div>
    <p id="replace-msg" role="status"></p>
  </section>

  <section id="backup" hidden aria-labelledby="h-backup"><h2 id="h-backup">Back up the seed</h2>
    <p class="muted">Write the 24 words down offline. Anyone with them controls this wallet on every chain. They are separate from your Magic Money seed and can be imported into Magic Money to inspect it.</p>
    <label>Owner passphrase<input id="reveal-pass" type="password" autocomplete="current-password"></label>
    <div class="row"><button id="reveal-btn" type="button">Show seed</button><button id="hide-btn" type="button" hidden>Hide</button></div>
    <p id="seed" class="seed mono" hidden></p><p id="reveal-msg" role="status"></p>
  </section>

  <section class="wide" data-target="networks" aria-labelledby="h-net"><h2 id="h-net">Custom networks</h2>
    <p class="muted">Any EVM chain, added by you. Gemma can only ask: a request does nothing until you approve it here. The wallet reads the chain id from the RPC and refuses chain ids it already knows.</p>
    <div id="net-requests"></div>
    <ol id="networks"></ol><p id="networks-empty" class="muted">No custom networks.</p>
    <details id="net-add" hidden><summary>Add a network</summary>
      <div class="netform"><label>Name<input id="n-name" maxlength="40" placeholder="BNB Smart Chain"></label>
      <label>Chain id<input id="n-id" inputmode="numeric" placeholder="56"></label>
      <label>RPC URL (https)<input id="n-rpc" class="mono" placeholder="https://bsc-dataseed.bnbchain.org"></label>
      <label>Native symbol<input id="n-sym" maxlength="10" placeholder="BNB"></label>
      <label>Explorer (optional)<input id="n-exp" class="mono" placeholder="https://bscscan.com"></label></div>
      <div class="row"><button class="primary" id="n-add" type="button">Check and add</button></div>
    </details>
    <p id="net-msg" role="status"></p>
  </section>

  <section class="wide" data-target="sends" aria-labelledby="h-sends"><h2 id="h-sends">Sends</h2>
    <ol id="sends"></ol><p id="sends-empty" class="muted">No sends yet.</p>
    <details id="resolve-edit" hidden><summary>Clear an uncertain send or swap</summary>
      <p class="muted">Only after you checked the chain and the transaction is not there. This unblocks further sends and swaps on that chain. Nothing is retried.</p>
      <label>requestId<input id="r-id" class="mono"></label><label>Owner passphrase<input id="r-pass" type="password" autocomplete="current-password"></label>
      <div class="row"><button id="resolve-btn" type="button">Mark as not sent</button></div><p id="resolve-msg" role="status"></p>
    </details>
  </section>

  <section class="wide" data-target="swaps" aria-labelledby="h-swaps"><h2 id="h-swaps">Swaps</h2>
    <p class="muted">Through the wallet's own swap routes. A cross-chain swap is settled only when delivery is reported, never from the quote.</p>
    <ol id="swaps"></ol><p id="swaps-empty" class="muted">No swaps yet.</p>
  </section>

  <section class="wide" data-target="activity" aria-labelledby="h-act"><h2 id="h-act">Agent activity</h2>
    <ol id="activity" aria-live="polite"></ol><p id="activity-empty" class="muted">No tool calls yet.</p></section>
</main>
<script nonce="${nonce}">
(function(){
  var OWNER=${ownerControls ? 'true' : 'false'};
  var ICONS=${scriptJson(CHAIN_ICONS)};
  function $(id){return document.getElementById(id)}
  var cursor=$('cursor'),label=$('cursor-label'),list=$('activity'),empty=$('activity-empty');
  var names={agent_wallet_status:'status',agent_wallet_addresses:'addresses',agent_wallet_balances:'balances',agent_wallet_history:'history',agent_wallet_quote:'quote',agent_wallet_settings:'settings',agent_wallet_send:'send',agent_wallet_swap:'swap',agent_wallet_request_network:'network request',agent_wallet_action:'status check'};
  var current=null, chains=[], balances={}, lastState=null, lastPayouts=null;
  function place(){ if(!current) return; var r=current.getBoundingClientRect();
    cursor.style.transform='translate('+Math.round(r.left+Math.min(Math.max(r.width-30,0),48))+'px,'+Math.round(r.top+14)+'px)'; }
  function point(target,tool){
    var el=document.querySelector('[data-target="'+target+'"]'); if(!el) return;
    document.querySelectorAll('.active').forEach(function(n){n.classList.remove('active')});
    current=el; el.classList.add('active');
    // Never scroll the page under the owner while they are typing in a form.
    var f=document.activeElement; if(!(f&&/^(INPUT|TEXTAREA|SELECT)$/.test(f.tagName))) el.scrollIntoView({block:'nearest',behavior:'smooth'});
    place(); cursor.style.opacity='1'; label.textContent=names[tool]||'tool';
  }
  window.addEventListener('scroll',place,{passive:true}); window.addEventListener('resize',place);
  function add(e){
    var li=document.createElement('li');
    li.textContent=new Date(e.at).toLocaleTimeString()+' · '+(names[e.tool]||'tool')+' · '+(e.type==='tool-start'?'started':e.outcome);
    list.appendChild(li); empty.hidden=true; while(list.children.length>50) list.removeChild(list.firstChild); list.scrollTop=list.scrollHeight;
  }
  function units(raw,dec){ var s=String(raw); if(!/^[0-9]+$/.test(s)||!(dec>=0)) return '?'; while(s.length<dec+1) s='0'+s;
    var w=s.slice(0,s.length-dec).replace(/^0+(?=[0-9])/,''), f=dec?s.slice(s.length-dec).replace(/0+$/,''):''; return w+(f?'.'+f:'') }
  function money(v){ try{ return v.toLocaleString(undefined,{style:'currency',currency:'USD'}) }catch(_){ return '$'+v.toFixed(2) } }
  function say(id,text,bad){ var el=$(id); el.textContent=text||''; el.className=bad?'err':'ok'; }
  function post(action,body){
    return fetch('owner/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body||{})})
      .then(function(r){return r.json()}).then(function(j){ if(!j.ok) throw new Error(j.error||'Failed.'); return j.result });
  }
  function cell(tr,text,cls){ var td=document.createElement('td'); td.textContent=text; if(cls) td.className=cls; tr.appendChild(td); return td }
  function dd(dl,k,v){ var t=document.createElement('dt'); t.textContent=k; var d=document.createElement('dd'); d.textContent=v; d.className='mono'; dl.appendChild(t); dl.appendChild(d); }
  function link(url){ if(typeof url!=='string'||!/^https:\\/\\/[a-z0-9.-]+\\/[^\\s"'<>]*$/i.test(url)) return null;
    var a=document.createElement('a'); a.href=url; a.target='_blank'; a.rel='noopener noreferrer'; a.textContent=' view'; return a }
  function renderChains(o){
    var t=$('chains'), body=t.querySelector('tbody'); body.textContent='';
    if(!o.addresses){ t.hidden=true; return } t.hidden=false;
    chains.forEach(function(c){ var tr=document.createElement('tr'), td=document.createElement('td'), box=document.createElement('span'); box.className='chain';
      var src=ICONS[c.id]; if(typeof src==='string'&&src.indexOf('data:image/')===0){ var im=document.createElement('img'); im.className='icon'; im.alt=''; im.src=src; box.appendChild(im) }
      else { var bd=document.createElement('span'); bd.className='badge'; bd.textContent=String(c.symbol||'?').slice(0,3); box.appendChild(bd) }
      var nm=document.createElement('div'); nm.className='chain-cell'; var nt=document.createElement('div'); nt.textContent=c.name; nm.appendChild(nt);
      var ai=document.createElement('div'); ai.className='addr-inline mono'; ai.textContent=o.addresses[c.id]||''; nm.appendChild(ai);
      box.appendChild(nm); td.appendChild(box); tr.appendChild(td);
      cell(tr,o.addresses[c.id]||'','mono addr');
      var b=balances[c.id], bal=cell(tr,b?(b.amount!==null?b.amount+' '+c.symbol:'unavailable'):'…','num');
      if(b&&typeof b.usd==='number'&&b.usd>0){ var u=document.createElement('div'); u.className='usd'; u.textContent=money(b.usd); bal.appendChild(u) }
      cell(tr,c.path==='strict'?'verified path':c.path==='one-step'?'core path':'read only','muted path'); body.appendChild(tr) });
  }
  var KINDS=[['ethereum','EVM chains'],['solana','Solana'],['cardano','Cardano'],['bitcoin','Bitcoin'],['tron','Tron'],['dogecoin','Dogecoin']];
  function payRows(payouts){
    var box=$('pay-rows'); box.textContent='';
    for(var i=0;i<4;i++){ var p=payouts[i]||{}; var row=document.createElement('div'); row.className='payrow';
      var sel=document.createElement('select'); sel.setAttribute('aria-label','Chain '+(i+1));
      KINDS.forEach(function(o){ var op=document.createElement('option'); op.value=o[0]; op.textContent=o[1]; sel.appendChild(op) });
      sel.value=p.family&&p.family!=='evm'?p.family:'ethereum';
      var lb=document.createElement('input'); lb.placeholder='Label'; lb.value=p.label||''; lb.setAttribute('aria-label','Label '+(i+1));
      var ad=document.createElement('input'); ad.placeholder='Address'; ad.className='mono'; ad.value=p.address||''; ad.setAttribute('aria-label','Address '+(i+1));
      row.appendChild(sel); row.appendChild(lb); row.appendChild(ad); box.appendChild(row) }
  }
  function render(s){
    var st=s.status||{}, o=s.owner||{};
    chains=o.chains||[];
    $('status-text').textContent=!st.exists?'No agent wallet yet.':st.signing==='active'?'Active on mainnet. The agent can send from its own wallet on every chain listed below.'
      :st.signing==='stopped'?'Stopped. No signing on any chain until you resume.':(st.message||'Unavailable.');
    $('mode').textContent=st.stopped?'Stopped':'Mainnet'; $('mode').className='pill'+(st.stopped?' stopped':'');
    $('setup').hidden=!OWNER||!!st.exists;
    var broken=!!st.exists&&!o.address&&!!o.error&&o.error!=='Opening…';
    $('replace').hidden=!OWNER||!broken; if(broken) $('replace-reason').textContent=o.error;
    $('fund-hint').hidden=!o.address; $('backup').hidden=!OWNER||!o.address; $('payouts-edit').hidden=!OWNER||!o.address; $('resolve-edit').hidden=!OWNER||!o.address;
    $('stop-btn').disabled=!OWNER||!o.address||!!o.stopped; $('resume').hidden=!OWNER||!o.stopped;
    if(!o.address) $('bal-msg').textContent=st.exists?(o.error||'Opening…'):'No agent wallet yet.';
    renderChains(o);
    var pv=$('payouts-view'); pv.textContent='';
    (o.payouts||[]).forEach(function(p){ dd(pv,p.id+' · '+p.label+' ('+p.family+')',p.address) });
    if(!(o.payouts&&o.payouts.length)) dd(pv,'None set','');
    var key=JSON.stringify(o.payouts||[]); if(key!==lastPayouts&&!$('payouts-edit').open){ lastPayouts=key; payRows(o.payouts||[]) }
    var sl=$('sends'); sl.textContent='';
    (o.sends||[]).forEach(function(p){ var li=document.createElement('li');
      li.textContent=new Date(p.createdAt).toLocaleString()+' · '+p.chain+' · '+units(p.amountRaw,p.decimals)+' '+p.symbol+' → '+p.to+' · '+p.state+' · '+p.requestId+(p.error?' · '+p.error:'');
      if(p.unresolved) li.className='err';
      var a=link(p.explorerUrl); if(a) li.appendChild(a); sl.appendChild(li); });
    $('sends-empty').hidden=!!(o.sends&&o.sends.length);
    var wl=$('swaps'); wl.textContent='';
    (o.swaps||[]).forEach(function(w){ var li=document.createElement('li'), d=w.destination;
      li.textContent=new Date(w.createdAt).toLocaleString()+' · '+w.fromChain+(w.toChain!==w.fromChain?' → '+w.toChain:'')+' · '+(w.sell.amount||'?')+' '+w.sell.symbol+' → '
        +(w.buy.estimate||w.buy.quoted||'?')+' '+w.buy.symbol+(w.buy.minimum?' (min '+w.buy.minimum+')':'')+(w.provider?' · '+w.provider:'')+' · '+w.state
        +(d?' · delivery: '+d.state+(d.delivered?' '+d.delivered+' '+w.buy.symbol+(d.deliveredSource==='onchain'?' (measured)':' (provider)'):''):'')
        +(w.handed&&w.handed.indexOf('approval')>=0?' · exact approval sent':'')+' · '+w.requestId+(w.error?' · '+w.error:'');
      if(w.unresolved) li.className='err';
      var a=link(w.explorerUrl); if(a) li.appendChild(a);
      var b=d&&link(d.destExplorerUrl); if(b){ b.textContent=' destination'; li.appendChild(b) }
      wl.appendChild(li); });
    $('swaps-empty').hidden=!!(o.swaps&&o.swaps.length);
    renderNetworks(o);
  }
  function host(u){ try{ return new URL(u).host }catch(_){ return '?' } }
  function renderNetworks(o){
    $('net-add').hidden=!OWNER||!o.address;
    var nl=$('networks'); nl.textContent='';
    (o.networks||[]).forEach(function(n){ var li=document.createElement('li');
      li.textContent=n.name+' · chain id '+n.chainId+' · '+n.nativeSymbol+' · '+host(n.rpcUrl)+' ';
      if(OWNER){ var b=document.createElement('button'); b.type='button'; b.textContent='Remove';
        b.onclick=function(){ netAction({action:'remove',network:n.id},'Removed.') }; li.appendChild(b) }
      nl.appendChild(li) });
    $('networks-empty').hidden=!!(o.networks&&o.networks.length);
    var rq=$('net-requests'); rq.textContent='';
    (o.networkRequests||[]).forEach(function(r){ var d=document.createElement('div'); d.className='request';
      var t=document.createElement('div'); var st=document.createElement('strong'); st.textContent='Gemma asks to add a network'; t.appendChild(st); d.appendChild(t);
      var dl=document.createElement('dl'); dd(dl,'Name',r.name); dd(dl,'Chain id',String(r.chainId)+(r.knownAs?' (this is '+r.knownAs+')':''));
      dd(dl,'RPC',r.rpcUrl); dd(dl,'Symbol',r.nativeSymbol); if(r.explorerUrl) dd(dl,'Explorer',r.explorerUrl); d.appendChild(dl);
      var note=document.createElement('p'); note.className='muted'; note.textContent='Approve only if you asked Gemma to add this network.'; d.appendChild(note);
      if(OWNER){ var row=document.createElement('div'); row.className='row';
        var ok=document.createElement('button'); ok.type='button'; ok.className='primary'; ok.textContent='Approve';
        ok.onclick=function(){ netAction({action:'approve',requestId:r.requestId},'Approved and added.') };
        var no=document.createElement('button'); no.type='button'; no.textContent='Decline';
        no.onclick=function(){ netAction({action:'decline',requestId:r.requestId},'Declined.') };
        row.appendChild(ok); row.appendChild(no); d.appendChild(row) }
      rq.appendChild(d) });
  }
  function netAction(body,done){ say('net-msg','Checking…'); post('network',body).then(function(){ say('net-msg',done); refresh(true) }).catch(function(e){ say('net-msg',e.message,true) }) }
  function renderHoldings(h){
    if(!h.ok){ $('bal-msg').textContent=h.error||'Balances unavailable right now.'; return }
    balances={}; var sum=0, missing=0; (h.balances||[]).forEach(function(b){ balances[b.chain]=b; if(typeof b.usd==='number') sum+=b.usd; else if(b.error) missing++ });
    (h.tokens||[]).forEach(function(k){ if(!k.suspectedSpam&&typeof k.usd==='number') sum+=k.usd });
    $('total').textContent=money(sum); $('total-note').textContent=missing?missing+' chain'+(missing>1?'s':'')+' unavailable: not counted':'Excludes likely spam';
    $('bal-msg').textContent='Updated '+new Date(h.fetchedAt).toLocaleTimeString()+'. An unavailable balance is not a zero balance.';
    var t=$('tokens'), body=t.querySelector('tbody'); body.textContent='';
    (h.tokens||[]).forEach(function(k){ var tr=document.createElement('tr'); cell(tr,k.chain); cell(tr,k.symbol+(k.suspectedSpam?' (likely spam)':''),k.suspectedSpam?'err':'');
      cell(tr,k.amount,'num'); cell(tr,k.asset,'mono addr'); body.appendChild(tr) });
    t.hidden=!(h.tokens&&h.tokens.length); $('tokens-empty').hidden=!t.hidden;
  }
  // Until the wallet has opened, check again every 1.5 s (the service also announces it), at most a minute.
  var openingChecks=0;
  function stillOpening(s){ var st=s.status||{}; return !!st.exists&&(/still opening/i.test(st.message||'')||(s.owner&&s.owner.error==='Opening…')) }
  function refresh(withHoldings){ return fetch('state').then(function(r){return r.json()}).then(function(s){ lastState=s; render(s);
      if(stillOpening(s)&&openingChecks<40){ openingChecks++; setTimeout(function(){ refresh(true) },1500) } else if(!stillOpening(s)) openingChecks=0;
      if(withHoldings&&s.owner&&s.owner.address){ $('bal-msg').textContent='Loading balances…';
        fetch('holdings').then(function(r){return r.json()}).then(function(h){ renderHoldings(h); render(lastState) }).catch(function(){ $('bal-msg').textContent='Balances unavailable right now.' }) }
      return s; })
    .catch(function(){ $('status-text').textContent='Service unavailable.' }); }
  refresh(true).then(function(s){ ((s&&s.recent)||[]).forEach(add) });
  var es=new EventSource('events'); es.onmessage=function(m){ try{ var e=JSON.parse(m.data);
    if(e.type==='state'){ refresh(false); return }
    if(typeof e.tool!=='string'||typeof e.target!=='string') return; add(e);
    if(e.type==='tool-start') point(e.target,e.tool);
    else { refresh(e.tool==='agent_wallet_send'||e.tool==='agent_wallet_swap'||e.tool==='agent_wallet_balances'); setTimeout(function(){var a=document.querySelector('.active'); if(a) a.classList.remove('active')},900); }
  }catch(_){} };
  if(!OWNER) return;
  $('restore-btn').onclick=function(){ var p=$('rs-pass').value;
    if(p!==$('rs-pass2').value){ say('restore-msg','Passphrases do not match.',true); return }
    var b=this; b.disabled=true; say('restore-msg','Restoring…');
    post('restore',{passphrase:p,seed:$('rs-seed').value}).then(function(r){ $('rs-seed').value=''; $('rs-pass').value=''; $('rs-pass2').value='';
      say('restore-msg','Restored '+r.address+'.'); refresh(true) }).catch(function(e){ say('restore-msg',e.message,true) }).then(function(){ b.disabled=false }) };
  $('replace-btn').onclick=function(){ var p=$('rp-pass').value;
    if(p!==$('rp-pass2').value){ say('replace-msg','New passphrases do not match.',true); return }
    var b=this; b.disabled=true; say('replace-msg','Checking…');
    post('replace',{currentPassphrase:$('rp-old').value,passphrase:p,seed:$('rp-seed').value}).then(function(r){ ['rp-old','rp-seed','rp-pass','rp-pass2'].forEach(function(id){ $(id).value='' });
      say('replace-msg','Restored '+r.address+'. Old files kept in '+r.backup+'.'); refresh(true) }).catch(function(e){ say('replace-msg',e.message,true) }).then(function(){ b.disabled=false }) };
  $('setup-btn').onclick=function(){ var p=$('setup-pass').value;
    if(p!==$('setup-pass2').value){ say('setup-msg','Passphrases do not match.',true); return }
    this.disabled=true; say('setup-msg','Creating…');
    var b=this; post('setup',{passphrase:p}).then(function(){ $('setup-pass').value=''; $('setup-pass2').value=''; say('setup-msg','Created. Back up the seed next.'); refresh(true) })
      .catch(function(e){ say('setup-msg',e.message,true) }).then(function(){ b.disabled=false }); };
  $('payouts-btn').onclick=function(){ var payouts=[];
    $('pay-rows').querySelectorAll('.payrow').forEach(function(r){ var f=r.querySelectorAll('select,input'); var a=f[2].value.trim(); if(a) payouts.push({chain:f[0].value,label:f[1].value.trim(),address:a}) });
    var b=this; b.disabled=true; say('payouts-msg','Checking…');
    post('payouts',{passphrase:$('p-pass').value,payouts:payouts})
      .then(function(){ $('p-pass').value=''; say('payouts-msg','Saved.'); lastPayouts=null; $('payouts-edit').open=false; refresh(false) })
      .catch(function(e){ say('payouts-msg',e.message,true) }).then(function(){ b.disabled=false }); };
  $('n-add').onclick=function(){ var id=$('n-id').value.trim();
    netAction({action:'add',name:$('n-name').value.trim(),chainId:/^[0-9]+$/.test(id)?Number(id):id,rpcUrl:$('n-rpc').value.trim(),nativeSymbol:$('n-sym').value.trim(),
      explorerUrl:$('n-exp').value.trim()},'Added.') };
  $('stop-btn').onclick=function(){ post('stop').then(function(){ say('stop-msg','Stopped.'); refresh(false) }).catch(function(e){ say('stop-msg',e.message,true) }) };
  $('resume-btn').onclick=function(){ post('resume',{passphrase:$('resume-pass').value}).then(function(){ $('resume-pass').value=''; say('stop-msg','Resumed.'); refresh(false) }).catch(function(e){ say('stop-msg',e.message,true) }) };
  $('resolve-btn').onclick=function(){ post('resolve',{passphrase:$('r-pass').value,requestId:$('r-id').value.trim()})
    .then(function(){ $('r-pass').value=''; $('r-id').value=''; say('resolve-msg','Marked as not sent.'); refresh(false) }).catch(function(e){ say('resolve-msg',e.message,true) }) };
  var hideTimer=null;
  function hideSeed(){ $('seed').textContent=''; $('seed').hidden=true; $('hide-btn').hidden=true; if(hideTimer) clearTimeout(hideTimer) }
  $('hide-btn').onclick=hideSeed;
  $('reveal-btn').onclick=function(){ post('reveal',{passphrase:$('reveal-pass').value}).then(function(r){ $('reveal-pass').value='';
      $('seed').textContent=r.seed; $('seed').hidden=false; $('hide-btn').hidden=false; say('reveal-msg','Hidden again in 60 seconds.'); hideTimer=setTimeout(hideSeed,60000) })
    .catch(function(e){ say('reveal-msg',e.message,true) }) };
})();
</script>
</body></html>`
}
