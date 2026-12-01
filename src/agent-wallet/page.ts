/**
 * The add-on page shown in Nebula's Agent Wallet tab.
 *
 * Two kinds of UI:
 *  - Display: status, balance, limits, payouts and an activity feed. Live tool
 *    events move the agent cursor to the matching control. Events are never
 *    turned into clicks; the agent acts only through its MCP tools.
 *  - Owner controls (the human): create the wallet, set limits and payout
 *    addresses, Stop/Resume, back up the seed. Everything except Stop needs
 *    the owner passphrase, checked by the service.
 * All dynamic text is set with textContent.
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

export function renderPage(nonce: string, theme: PageTheme, ownerControls = true): string {
  const overrides = Object.entries(theme).map(([k, v]) => `--${k}:${v};`).join('')
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agent Wallet</title>
<style nonce="${nonce}">
:root{--bg:#f7f7f9;--fg:#17171c;--muted:#5f6170;--accent:#5b5bd6;--danger:#c4314b;--ok:#2f8f5b;--card:rgba(127,127,140,.08);--line:rgba(127,127,140,.28)}
@media (prefers-color-scheme:dark){:root{--bg:#121217;--fg:#ececf1;--muted:#a0a2b0;--accent:#8b8bf5;--danger:#f07186;--ok:#5fcf91}}
:root{${overrides}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:980px;margin:0 auto;padding:16px;display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(280px,1fr))}
header{grid-column:1/-1;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
h1{font-size:18px;margin:0}h2{font-size:13px;margin:0 0 8px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted)}
section{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px;min-width:0;transition:box-shadow .2s,border-color .2s}
section.wide{grid-column:1/-1}
.pill{display:inline-block;padding:2px 8px;border-radius:999px;border:1px solid var(--line);color:var(--muted);font-size:12px}
.pill.stopped{color:var(--danger);border-color:var(--danger)}
.muted{color:var(--muted)}.err{color:var(--danger)}.ok{color:var(--ok)}
.mono{font-family:ui-monospace,Consolas,monospace;font-size:12px;overflow-wrap:anywhere}
button{font:inherit;padding:6px 12px;border-radius:8px;border:1px solid var(--line);background:transparent;color:var(--fg);cursor:pointer}
button.primary{background:var(--accent);border-color:var(--accent);color:#fff}
button.danger{border-color:var(--danger);color:var(--danger)}
button:disabled{cursor:not-allowed;opacity:.55}
input{font:inherit;width:100%;padding:6px 8px;border-radius:6px;border:1px solid var(--line);background:transparent;color:var(--fg)}
label{display:block;margin:6px 0;color:var(--muted);font-size:12px}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:0 8px}
dl{display:grid;grid-template-columns:auto 1fr;gap:4px 12px;margin:0}dt{color:var(--muted)}dd{margin:0;min-width:0;overflow-wrap:anywhere}
ol{margin:0;padding:0;list-style:none;max-height:240px;overflow:auto}li{margin:2px 0;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.seed{padding:8px;border:1px dashed var(--danger);border-radius:6px;margin-top:8px}
.active{border-color:var(--accent);box-shadow:0 0 0 2px var(--accent)}
[hidden]{display:none!important}
#cursor{position:fixed;left:0;top:0;width:22px;height:22px;pointer-events:none;z-index:10;opacity:0;transition:transform .45s cubic-bezier(.2,.8,.2,1),opacity .2s}
#cursor svg{display:block;filter:drop-shadow(0 1px 2px rgba(0,0,0,.35))}
#cursor span{position:absolute;left:20px;top:16px;white-space:nowrap;background:var(--accent);color:#fff;border-radius:6px;padding:1px 6px;font-size:11px}
</style></head>
<body>
<div id="cursor" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24"><path d="M4 2l16 9-7 2-3 7z" fill="var(--accent)" stroke="#fff" stroke-width="1.5"/></svg><span id="cursor-label"></span></div>
<main>
  <header><h1>Agent Wallet</h1><span class="pill" id="mode">Sepolia testnet</span></header>

  <section data-target="status" aria-labelledby="h-status"><h2 id="h-status">Status</h2>
    <p id="status-text" class="muted">Loading…</p>
    <dl id="addr-row" hidden><dt>Address</dt><dd id="address" class="mono" data-target="addresses"></dd></dl>
  </section>

  <section id="setup" hidden aria-labelledby="h-setup"><h2 id="h-setup">Create the agent wallet</h2>
    <p class="muted">Creates a new wallet with its own seed, separate from your Magic Money wallets. The seed is protected by Windows for this user account. Your passphrase is needed to change limits, resume after Stop and back up the seed.</p>
    <label>Owner passphrase (12+ characters)<input id="setup-pass" type="password" autocomplete="new-password"></label>
    <label>Repeat passphrase<input id="setup-pass2" type="password" autocomplete="new-password"></label>
    <div class="row"><button class="primary" id="setup-btn" type="button">Create agent wallet</button></div>
    <p id="setup-msg" role="status"></p>
  </section>

  <section data-target="balances" aria-labelledby="h-bal"><h2 id="h-bal">Balance</h2>
    <p id="balance" class="muted">No agent wallet yet.</p>
    <p class="muted" id="fund-hint" hidden>To fund it, send Sepolia ETH from your own wallet to the address above, with your normal approval there.</p>
  </section>

  <section data-target="swap-panel" aria-labelledby="h-swap"><h2 id="h-swap">Trade</h2>
    <p class="muted">The agent pays out through its own tool, within your limits. These buttons only show where it is acting.</p>
    <div class="row"><button type="button" disabled data-target="swap-button" title="Swaps arrive in a later version">Swap</button>
    <button type="button" disabled data-target="payout-button" title="Display only: the agent pays out through its tool">Pay out</button></div>
  </section>

  <section data-target="limits" aria-labelledby="h-lim"><h2 id="h-lim">Limits</h2>
    <dl id="limits-view"><dt>Per payout</dt><dd>Not set</dd></dl>
    <p class="muted" id="limits-note">Proposed defaults: 10% of funded value per trade, 30% per day, stop at 20% loss. Payouts only to your own addresses.</p>
    <details id="limits-edit" hidden><summary>Edit limits and payout addresses</summary>
      <p class="muted">Amounts are Sepolia ETH and include the maximum network fee.</p>
      <div class="grid2"><label>Payout 1 label<input id="p1-label" value="My wallet"></label><label>Payout 1 address<input id="p1-addr" placeholder="0x…" class="mono"></label>
      <label>Payout 2 label (optional)<input id="p2-label"></label><label>Payout 2 address<input id="p2-addr" placeholder="0x…" class="mono"></label></div>
      <div class="grid2"><label>Per payout<input id="l-per" inputmode="decimal" value="0.01"></label><label>Per day<input id="l-day" inputmode="decimal" value="0.03"></label>
      <label>Total<input id="l-total" inputmode="decimal" value="0.1"></label><label>Max fee per payout<input id="l-fee" inputmode="decimal" value="0.001"></label></div>
      <label>Owner passphrase<input id="l-pass" type="password" autocomplete="current-password"></label>
      <div class="row"><button class="primary" id="limits-btn" type="button">Save limits</button></div>
      <p id="limits-msg" role="status"></p>
    </details>
  </section>

  <section data-target="stop" aria-labelledby="h-stop"><h2 id="h-stop">Stop</h2>
    <p class="muted" id="stop-text">Stop blocks all agent signing at once, even mid-payout, and stays on after restarts.</p>
    <div class="row"><button class="danger" id="stop-btn" type="button" disabled>Stop agent wallet</button></div>
    <div id="resume" hidden><label>Owner passphrase to resume<input id="resume-pass" type="password" autocomplete="current-password"></label>
      <div class="row"><button id="resume-btn" type="button">Resume</button></div></div>
    <p id="stop-msg" role="status"></p>
  </section>

  <section id="backup" hidden aria-labelledby="h-backup"><h2 id="h-backup">Back up the seed</h2>
    <p class="muted">Write the 24 words down offline. Anyone with them controls this wallet. They are separate from your Magic Money seed.</p>
    <label>Owner passphrase<input id="reveal-pass" type="password" autocomplete="current-password"></label>
    <div class="row"><button id="reveal-btn" type="button">Show seed</button><button id="hide-btn" type="button" hidden>Hide</button></div>
    <p id="seed" class="seed mono" hidden></p><p id="reveal-msg" role="status"></p>
  </section>

  <section class="wide" aria-labelledby="h-pay"><h2 id="h-pay">Payouts</h2>
    <ol id="payouts"></ol><p id="payouts-empty" class="muted">No payouts yet.</p></section>

  <section class="wide" data-target="activity" aria-labelledby="h-act"><h2 id="h-act">Agent activity</h2>
    <ol id="activity" aria-live="polite"></ol><p id="activity-empty" class="muted">No tool calls yet.</p></section>
</main>
<script nonce="${nonce}">
(function(){
  var OWNER=${ownerControls ? 'true' : 'false'};
  function $(id){return document.getElementById(id)}
  var cursor=$('cursor'),label=$('cursor-label'),list=$('activity'),empty=$('activity-empty');
  var names={agent_wallet_status:'status',agent_wallet_addresses:'addresses',agent_wallet_balances:'balances',agent_wallet_history:'history',agent_wallet_quote:'quote',agent_wallet_limits:'limits',agent_wallet_payout:'payout',agent_wallet_action:'payout status'};
  var current=null;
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
  // The cursor is fixed-position: follow the target while a smooth scroll or resize moves it.
  window.addEventListener('scroll',place,{passive:true}); window.addEventListener('resize',place);
  function add(e){
    var li=document.createElement('li');
    li.textContent=new Date(e.at).toLocaleTimeString()+' · '+(names[e.tool]||'tool')+' · '+(e.type==='tool-start'?'started':e.outcome);
    list.appendChild(li); empty.hidden=true; while(list.children.length>50) list.removeChild(list.firstChild); list.scrollTop=list.scrollHeight;
  }
  function eth(raw){ try{ var s=String(raw).padStart(19,'0'); var w=s.slice(0,-18).replace(/^0+(?=\\d)/,''), f=s.slice(-18).replace(/0+$/,''); return w+(f?'.'+f:'') }catch(_){ return '?' } }
  function say(id,text,bad){ var el=$(id); el.textContent=text||''; el.className=bad?'err':'ok'; }
  function post(action,body){
    return fetch('owner/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body||{})})
      .then(function(r){return r.json()}).then(function(j){ if(!j.ok) throw new Error(j.error||'Failed.'); return j.result });
  }
  function dd(dl,k,v){ var t=document.createElement('dt'); t.textContent=k; var d=document.createElement('dd'); d.textContent=v; dl.appendChild(t); dl.appendChild(d); }
  function render(s){
    var st=s.status||{}, o=s.owner||{};
    $('status-text').textContent=!st.exists?'No agent wallet yet.':st.signing==='payouts-within-limits'?'Ready. The agent can pay out to your addresses within your limits.'
      :st.signing==='stopped'?'Stopped. No signing until you resume.':st.signing==='not-configured'?'Created. Set limits and payout addresses before the agent can pay out.':(st.message||'Unavailable.');
    $('mode').textContent=st.stopped?'Stopped':'Sepolia testnet'; $('mode').className='pill'+(st.stopped?' stopped':'');
    $('setup').hidden=!OWNER||!!st.exists;
    $('addr-row').hidden=!o.address; $('address').textContent=o.address||'';
    $('fund-hint').hidden=!o.address; $('backup').hidden=!OWNER||!o.address; $('limits-edit').hidden=!OWNER||!o.address;
    $('stop-btn').disabled=!OWNER||!o.address||!!o.stopped; $('resume').hidden=!OWNER||!o.stopped;
    var lv=$('limits-view'); lv.textContent='';
    if(o.config&&o.config.configured){ var c=o.config;
      dd(lv,'Per payout',eth(c.perSendRaw)+' ETH'); dd(lv,'Per day',eth(c.dailyRaw)+' ETH (left '+eth(o.remaining.dailyRaw)+')');
      dd(lv,'Total',eth(c.totalRaw)+' ETH (left '+eth(o.remaining.totalRaw)+')'); dd(lv,'Max fee',eth(c.maxFeeRaw)+' ETH');
      c.payouts.forEach(function(p){ dd(lv,p.id+' · '+p.label,p.address) }); $('limits-note').hidden=true;
    } else { dd(lv,'Per payout','Not set'); $('limits-note').hidden=false; }
    var pl=$('payouts'); pl.textContent='';
    (o.payouts||[]).forEach(function(p){ var li=document.createElement('li');
      li.textContent=new Date(p.createdAt).toLocaleString()+' · '+eth(p.valueRaw)+' ETH → '+p.to+' · '+p.state+(p.error?' · '+p.error:'');
      if(p.explorerUrl&&/^https:\\/\\/sepolia\\.etherscan\\.io\\/tx\\/0x[0-9a-fA-F]{64}$/.test(p.explorerUrl)){ var a=document.createElement('a'); a.href=p.explorerUrl; a.target='_blank'; a.rel='noopener noreferrer'; a.textContent=' view'; li.appendChild(a); }
      pl.appendChild(li); });
    $('payouts-empty').hidden=!!(o.payouts&&o.payouts.length);
  }
  function refresh(){ return fetch('state').then(function(r){return r.json()}).then(function(s){ render(s);
      if(s.owner&&s.owner.address) fetch('balance').then(function(r){return r.json()}).then(function(b){ $('balance').textContent=b.ok?eth(b.raw)+' Sepolia ETH':b.error; $('balance').className=b.ok?'':'muted'; });
      return s; })
    .catch(function(){ $('status-text').textContent='Service unavailable.' }); }
  refresh().then(function(s){ ((s&&s.recent)||[]).forEach(add) });
  var es=new EventSource('events'); es.onmessage=function(m){ try{ var e=JSON.parse(m.data);
    if(e.type==='state'){ refresh(); return }
    if(typeof e.tool!=='string'||typeof e.target!=='string') return; add(e);
    if(e.type==='tool-start') point(e.target,e.tool); else { refresh(); setTimeout(function(){var a=document.querySelector('.active'); if(a) a.classList.remove('active')},900); }
  }catch(_){} };
  if(!OWNER) return;
  $('setup-btn').onclick=function(){ var p=$('setup-pass').value;
    if(p!==$('setup-pass2').value){ say('setup-msg','Passphrases do not match.',true); return }
    this.disabled=true; say('setup-msg','Creating…');
    var b=this; post('setup',{passphrase:p}).then(function(){ $('setup-pass').value=''; $('setup-pass2').value=''; say('setup-msg','Created. Back up the seed next.'); refresh() })
      .catch(function(e){ say('setup-msg',e.message,true) }).then(function(){ b.disabled=false }); };
  $('limits-btn').onclick=function(){ var payouts=[];
    [['p1-label','p1-addr'],['p2-label','p2-addr']].forEach(function(k){ var a=$(k[1]).value.trim(); if(a) payouts.push({label:$(k[0]).value.trim(),address:a}) });
    var b=this; b.disabled=true; say('limits-msg','Checking…');
    post('configure',{passphrase:$('l-pass').value,payouts:payouts,perSend:$('l-per').value.trim(),daily:$('l-day').value.trim(),total:$('l-total').value.trim(),maxFee:$('l-fee').value.trim()})
      .then(function(){ $('l-pass').value=''; say('limits-msg','Saved.'); refresh() }).catch(function(e){ say('limits-msg',e.message,true) }).then(function(){ b.disabled=false }); };
  $('stop-btn').onclick=function(){ post('stop').then(function(){ say('stop-msg','Stopped.'); refresh() }).catch(function(e){ say('stop-msg',e.message,true) }) };
  $('resume-btn').onclick=function(){ post('resume',{passphrase:$('resume-pass').value}).then(function(){ $('resume-pass').value=''; say('stop-msg','Resumed.'); refresh() }).catch(function(e){ say('stop-msg',e.message,true) }) };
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
