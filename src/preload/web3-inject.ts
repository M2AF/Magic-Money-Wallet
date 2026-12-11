/**
 * web3-inject.ts — MagicMoney Wallet preload (dApp browser)
 *
 * Injects window.ethereum (EIP-1193), window.solana, window.cardano (CIP-30),
 * and Solana Wallet Standard into dApp pages loaded inside the Electron built-in browser.
 *
 * ethereum / solana — webFrame.executeJavaScript (main world plain object)
 *   dApps and wallet selectors inspect the page's own window, so provider
 *   objects must be created there. contextBridge is only used for IPC relay.
 *
 * cardano — webFrame.executeJavaScript (main world plain object)
 *   contextBridge proxies have null prototypes that many dApp wallet scanners
 *   reject via instanceof / constructor checks. Injecting as a plain object in
 *   the main world gives a normal prototype chain that passes all checks.
 *
 * Solana Wallet Standard — webFrame.executeJavaScript (async, main world)
 *   Must dispatch CustomEvents in the page's main world so wallet-standard
 *   listeners inside the dApp's own JS context receive them.
 */

import { contextBridge, ipcRenderer, webFrame } from 'electron'
import { WALLET_ICON as _ICON_IMPORT } from './wallet-icon'
import { isDappPageInvokeChannel } from '../shared/dapp-page-channels'

// ── IPC relay exposed to main world ──────────────────────────────────────────
// Only needs to pass primitive/array args and return Promises — no function objects.
//
// ⚠ This object lives in the PAGE's main world, so the page's own scripts can
// call it exactly as the injected providers do. It must only reach the
// provider channels in DAPP_PAGE_INVOKE_CHANNELS (each origin-gated in main
// and behind the approval window) — never a generic ipcRenderer.invoke, which
// would hand any website the wallet's send/swap/password/delete handlers. The
// main process enforces the same list (ipc-sender-guard.ts); this is the first
// of the two locks.

contextBridge.exposeInMainWorld('__mmBridge__', {
  call: (channel: unknown, args: unknown) => {
    if (!isDappPageInvokeChannel(channel)) {
      return Promise.reject(new Error('This wallet method is not available to web pages'))
    }
    return ipcRenderer.invoke(channel, ...(Array.isArray(args) ? args : []))
  }
})

// ── Main → page event bridge ─────────────────────────────────────────────────
// The injected providers live in the page's main world and listen for
// `__mm:'main→page:event'` window messages (e.g. EIP-1193 chainChanged). The
// main process emits these over the `web3:event` IPC channel; re-post them into
// the main world via postMessage (delivered to all worlds of this frame).
ipcRenderer.on('web3:event', (_e, payload: { chain: string; event: string; data: unknown }) => {
  webFrame.executeJavaScript(
    `window.postMessage(${JSON.stringify({ __mm: 'main→page:event', chain: payload.chain, event: payload.event, data: payload.data })}, '*')`
  ).catch(() => { /* page may be navigating */ })
})

// ── navigator.credentials passkey shim (main world, document-start) ──────────
//
// Password managers refuse to release site passkeys to an embedded browser and
// there is no API to join their allowlists, so the wallet becomes the
// authenticator instead. The shim marshals create()/get() over __mmBridge__ to
// the passkey:* IPC handlers, which take the ORIGIN from the tab's real URL and
// derive the key from the seed.
//
// It ships as a prebuilt IIFE (build:inject → out/inject/passkey-shim.js) rather
// than an import because this preload is typed without the DOM lib, and it is
// evaluated into the page's MAIN world because a patch applied here would land
// in the isolated world where the page can never see it.
//
// ⚠ The source is fetched over SYNCHRONOUS IPC, not read from disk. This preload
// is SANDBOXED (browser-manager sets sandbox:true for dApp views, as it must for
// untrusted pages), so `fs` does not exist here — an earlier readFileSync
// version threw, was swallowed, and let pages fall through to the OS
// authenticator with no visible sign anything was wrong. Sync is deliberate: the
// shim has to be installed before the page's first script runs, and an async
// fetch would race it.
try {
  const shimSource = ipcRenderer.sendSync('passkey:shim-source') as string | undefined
  if (typeof shimSource === 'string' && shimSource.length > 0) {
    webFrame.executeJavaScript(shimSource).catch((e) => {
      console.warn('[MagicMoney] passkey shim failed to install:', e)
    })
  } else {
    console.warn('[MagicMoney] passkey shim source unavailable — passkeys disabled for this page')
  }
} catch (e) {
  // Must never take the EVM/Solana/Cardano providers down with it; the page
  // simply has no Magic Money passkey support, the pre-Phase-3 state.
  console.warn('[MagicMoney] passkey shim unavailable:', e)
}

// ── Icon constant (used in both webFrame template strings below) ─────────────

const _ICON = _ICON_IMPORT
const _ICON_JSON = JSON.stringify(_ICON)

// ── Solana Wallet Standard + Cardano (main-world injection) ──────────────────
// webFrame.executeJavaScript runs in the dApp's main JS context giving plain
// objects with normal prototype chains — needed for both Cardano (so dApp wallet
// scanners accept it) and Solana Wallet Standard (event dispatch in main world).

webFrame.executeJavaScript(`(function () {
  const call = (ch, ...a) => window.__mmBridge__.call(ch, a);

  if (window.__MAGICMONEY_WEB3_INJECTED__) return;
  Object.defineProperty(window, '__MAGICMONEY_WEB3_INJECTED__', {
    value: true, configurable: false, enumerable: false
  });

  // ── EIP-1193 + EIP-6963 EVM provider ───────────────────────────────────
  try {
    const _ethListeners = {};
    function _ethOn(event, cb) {
      if (typeof cb !== 'function') return;
      if (!_ethListeners[event]) _ethListeners[event] = [];
      _ethListeners[event].push(cb);
    }
    function _ethRemove(event, cb) {
      if (!_ethListeners[event]) return;
      _ethListeners[event] = _ethListeners[event].filter(l => l !== cb);
    }
    function _ethEmit(event, ...args) {
      for (const cb of _ethListeners[event] ?? []) {
        try { cb(...args); } catch (e) { setTimeout(() => { throw e; }); }
      }
    }

    const mmEthereum = {
      isMagicMoney: true,
      chainId: '0x1',
      networkVersion: '1',
      selectedAddress: null,

      request({ method, params } = {}) {
        if (typeof method !== 'string') {
          const err = new Error('Invalid request: missing method');
          err.code = -32600;
          return Promise.reject(err);
        }
        return call('web3:request', { method, params: params ?? [] }).then(result => {
          if (method === 'eth_requestAccounts' || method === 'eth_accounts') {
            const accounts = Array.isArray(result) ? result : [];
            mmEthereum.selectedAddress = accounts[0] ?? null;
            _ethEmit('accountsChanged', accounts);
          }
          if (method === 'eth_chainId' && typeof result === 'string') {
            mmEthereum.chainId = result;
            mmEthereum.networkVersion = String(parseInt(result, 16));
          }
          if (method === 'wallet_switchEthereumChain' || method === 'wallet_addEthereumChain') {
            // Success (main resolved without throwing): reflect the new chain on the
            // provider SYNCHRONOUSLY so a dApp that reads provider.chainId right after
            // the switch promise resolves sees the new value instead of the stale one
            // (that race is why "Switch Network" appeared to do nothing). The
            // chainChanged EVENT is fired by the main process — we don't double-emit.
            const reqChain = params && params[0] && params[0].chainId;
            if (typeof reqChain === 'string') {
              mmEthereum.chainId = reqChain;
              mmEthereum.networkVersion = String(parseInt(reqChain, 16));
            }
          }
          return result;
        }).catch(rawErr => {
          // Electron IPC strips custom error props, so reconstruct an EIP-1193
          // error with the right .code from the (clean) message. dApps switch on
          // error.code (4001 = user rejected) to show the right UX.
          const raw = (rawErr && rawErr.message) || String(rawErr);
          const msg = raw.replace(/^Error invoking remote method '[^']+':\\s*/, '').replace(/^Error:\\s*/, '');
          let code = (rawErr && typeof rawErr.code === 'number') ? rawErr.code : -32603;
          if (/user rejected/i.test(msg)) code = 4001;
          else if (/support(s)? (this )?network|unrecognized chain|not supported/i.test(msg)) code = 4902;
          else if (/connect the wallet before/i.test(msg)) code = 4100;
          const e = new Error(msg);
          e.code = code;
          throw e;
        });
      },

      on(event, cb) { _ethOn(event, cb); return mmEthereum; },
      removeListener(event, cb) { _ethRemove(event, cb); return mmEthereum; },
      send(method, params) { return mmEthereum.request({ method, params }); },
      sendAsync(req, cb) {
        mmEthereum.request(req)
          .then(result => cb(null, { id: req?.id ?? 1, jsonrpc: '2.0', result }))
          .catch(error => cb(error, null));
      },
      enable() { return mmEthereum.request({ method: 'eth_requestAccounts', params: [] }); }
    };

    if (typeof window.ethereum === 'undefined') {
      try { window.ethereum = mmEthereum; } catch (_) {}
    }

    const mmProviderInfo = Object.freeze({
      uuid: 'b3e4f2a1-7c8d-4e9f-a0b1-2c3d4e5f6a7b',
      name: 'MagicMoney Wallet',
      icon: ${_ICON_JSON},
      rdns: 'info.chainlens.magicmoney'
    });

    function announceMagicMoneyProvider() {
      window.dispatchEvent(new CustomEvent('eip6963:announceProvider', {
        detail: Object.freeze({ info: mmProviderInfo, provider: mmEthereum })
      }));
    }

    announceMagicMoneyProvider();
    window.addEventListener('eip6963:requestProvider', announceMagicMoneyProvider);
    window.dispatchEvent(new Event('ethereum#initialized'));

    // Sync the real active chain (the wallet is multi-chain) so a freshly-loaded
    // dApp reads the correct chainId instead of the static default.
    mmEthereum.request({ method: 'eth_chainId', params: [] }).catch(function () {});

    window.addEventListener('message', event => {
      if (event.source !== window) return;
      const m = event.data;
      if (!m || m.__mm !== 'main→page:event' || m.chain !== 'eth') return;
      if (m.event === 'chainChanged') {
        mmEthereum.chainId = m.data;
        mmEthereum.networkVersion = String(parseInt(m.data, 16));
      }
      if (m.event === 'accountsChanged') {
        mmEthereum.selectedAddress = (m.data ?? [])[0] ?? null;
      }
      _ethEmit(m.event, m.data);
    });
  } catch(e) { console.error('[MagicMoney] EVM injection failed:', e); }

  // ── Legacy Solana provider (plain object in page main world) ───────────
  try {
    if (typeof window.solana === 'undefined') {
      window.solana = {
        isMagicMoney: true,
        isConnected: false,
        publicKey: null,
        connect() {
          return call('web3:solana-connect').then(pk => {
            const key = { toBase58: () => pk, toString: () => pk };
            this.publicKey = key;
            this.isConnected = true;
            return { publicKey: key };
          });
        },
        disconnect() {
          this.publicKey = null;
          this.isConnected = false;
          return Promise.resolve();
        },
        signMessage(message) {
          return call('web3:solana-sign-message', Array.from(message))
            .then(sig => ({ signature: new Uint8Array(sig) }));
        },
        signTransaction(transaction) {
          let bytes;
          if (transaction && typeof transaction.serialize === 'function') {
            bytes = Array.from(transaction.serialize({ requireAllSignatures: false }));
          } else if (transaction instanceof Uint8Array) {
            bytes = Array.from(transaction);
          } else {
            return Promise.reject(new Error('Cannot serialize transaction'));
          }
          return call('web3:solana-sign-tx', bytes).then(signed => new Uint8Array(signed));
        },
        signAllTransactions(transactions) {
          return Promise.all((transactions || []).map(tx => this.signTransaction(tx)));
        },
        signAndSendTransaction(transaction) {
          let bytes;
          if (transaction && typeof transaction.serialize === 'function') {
            bytes = Array.from(transaction.serialize({ requireAllSignatures: false }));
          } else if (transaction instanceof Uint8Array) {
            bytes = Array.from(transaction);
          } else {
            return Promise.reject(new Error('Cannot serialize transaction'));
          }
          return call('web3:solana-sign-and-send', { transaction: bytes });
        },
        on() {},
        removeListener() {}
      };
    }
  } catch(e) { console.error('[MagicMoney] Solana legacy injection failed:', e); }

  // ── Cardano CIP-30 (plain object — passes instanceof / constructor checks) ─
  try {
    const fullApi = () => ({
      getNetworkId:       ()                   => call('cardano:get-network-id'),
      getBalance:         ()                   => call('cardano:get-balance'),
      getUtxos:           ()                   => call('cardano:get-utxos'),
      getUsedAddresses:   ()                   => call('cardano:get-used-addresses'),
      getUnusedAddresses: ()                   => call('cardano:get-unused-addresses'),
      getChangeAddress:   ()                   => call('cardano:get-change-address'),
      getRewardAddresses: ()                   => call('cardano:get-reward-addresses'),
      getCollateral:      (p)                  => call('cardano:get-collateral', p && p.amount),
      signTx:   (tx, partial)                  => call('cardano:sign-tx', tx, !!partial),
      signData: (addr, payload)                => call('cardano:sign-data', addr, payload),
      submitTx: (tx)                           => call('cardano:submit-tx', tx),
      experimental: {
        getCollateral:    (p)                  => call('cardano:get-collateral', p && p.amount),
      },
    });
    const mmWallet = {
      apiVersion: '0.1.0',
      name:       'MagicMoney Wallet',
      icon:       ${_ICON_JSON},
      isEnabled:  () => call('cardano:is-enabled').catch(() => false),
      enable:     () => call('cardano:enable').then(() => fullApi()),
    };
    if (!window.cardano || typeof window.cardano !== 'object') {
      Object.defineProperty(window, 'cardano', { value: {}, writable: true, configurable: true, enumerable: true });
    }
    try {
      window.cardano.magicmoney = mmWallet;
    } catch (_) {
      Object.defineProperty(window.cardano, 'magicmoney', {
        value: mmWallet, writable: true, configurable: true, enumerable: true
      });
    }
    const vesprWallet = Object.assign({}, mmWallet, { name: 'MagicMoney Wallet (VESPR)' });
    // VESPR authorized this compatibility key for dApps that whitelist only
    // window.cardano.vespr. Label the alias distinctly and keep the same guarded
    // IPC routes, and do not replace a genuine VESPR provider if one is present.
    if (typeof window.cardano.vespr === 'undefined') {
      try {
        window.cardano.vespr = vesprWallet;
      } catch (_) {
        Object.defineProperty(window.cardano, 'vespr', {
          value: vesprWallet, writable: true, configurable: true, enumerable: true
        });
      }
    }
    if (window.cardano.vespr === vesprWallet &&
        (window.location.hostname === 'app.strikefinance.org' || window.location.hostname === 'app.dexhunter.io')) {
      const applyVesprCompatibilityBranding = function() {
        // Stop touching the page if a genuine VESPR extension takes ownership
        // of its provider key after MagicMoney was injected.
        if (window.cardano.vespr !== vesprWallet) return;
        for (const image of document.querySelectorAll('img[alt="Vespr"], img[alt="Vespr wallet"]')) {
          const source = (image.getAttribute('src') || '') + ' ' + (image.getAttribute('srcset') || '');
          if (!source.toLowerCase().includes('vespr')) continue;
          image.alt = 'MagicMoney Wallet (VESPR)';
          image.removeAttribute('srcset');
          image.src = ${_ICON_JSON};
          image.dataset.magicMoneyVesprBrand = 'true';
          const scope = window.location.hostname === 'app.dexhunter.io'
            ? image.parentElement && image.parentElement.parentElement
            : image.closest('button, [role="dialog"]') || (image.parentElement && image.parentElement.parentElement);
          if (!scope) continue;
          for (const element of scope.querySelectorAll('span, p, div, h1, h2, h3')) {
            if (element.children.length > 0) continue;
            const text = (element.textContent || '').trim();
            if (text === 'Vespr') element.textContent = 'MagicMoney Wallet (VESPR)';
            else if (/^Connecting to Vespr(?:\\.{3}|…)?$/i.test(text)) {
              element.textContent = 'Connecting to MagicMoney Wallet (VESPR)...';
            }
          }
        }
      };
      applyVesprCompatibilityBranding();
      new MutationObserver(applyVesprCompatibilityBranding).observe(document.documentElement || document, {
        childList: true, subtree: true
      });
    }
    // Trigger CIP-30 wallet scanners (e.g. Weld) that listen on focus/visibilitychange
    // to re-scan window.cardano after our injection. Weld sets up these listeners on
    // store init and uses them to refresh the wallet list.
    setTimeout(function() {
      try { window.dispatchEvent(new Event('focus')); } catch (_) {}
    }, 200);
  } catch(e) { console.error('[MagicMoney] Cardano injection failed:', e); }

  // ── Bitcoin: Unisat-compatible provider (window.unisat) ───────────────────
  try {
    const mmUnisat = {
      isMagicMoney: true,
      requestAccounts: () => call('bitcoin:request-accounts'),
      getAccounts:     () => call('bitcoin:get-accounts'),
      getNetwork:      () => Promise.resolve('livenet'),
      switchNetwork:   () => Promise.resolve('livenet'),
      getPublicKey:    () => call('bitcoin:get-public-key'),
      getBalance:      () => call('bitcoin:get-balance'),
      signMessage:     (msg, type) => call('bitcoin:sign-message', msg, type),
      signPsbt:        (psbtHex, opts) => call('bitcoin:sign-psbt', psbtHex, opts || {}).then(r => r.psbtHex),
      signPsbts:       (psbts, opts) => Promise.all((psbts || []).map(p => call('bitcoin:sign-psbt', p, opts || {}).then(r => r.psbtHex))),
      pushPsbt:        (psbtHex) => call('bitcoin:push-psbt', psbtHex),
      pushTx:          (raw) => call('bitcoin:push-tx', (raw && raw.rawtx) ? raw.rawtx : raw),
      sendBitcoin:     (to, satoshis) => call('bitcoin:send', to, satoshis),
      on:              () => {},
      removeListener:  () => {},
    };
    if (typeof window.unisat === 'undefined') {
      try { window.unisat = mmUnisat; } catch (_) {}
    }
  } catch(e) { console.error('[MagicMoney] Unisat injection failed:', e); }

  // ── Bitcoin: sats-connect / WBIP provider (window.btc_providers) ──────────
  try {
    const ok = (result) => ({ status: 'success', result });
    const mmBtc = {
      id: 'MagicMoneyProviders.BitcoinProvider',
      name: 'MagicMoney Wallet',
      icon: ${_ICON_JSON},
      isMagicMoney: true,
      // WBIP-001 JSON-RPC entrypoint (sats-connect v2/v3)
      request: function (method, params) {
        params = params || {};
        switch (method) {
          case 'getInfo':
            return Promise.resolve(ok({ version: '1.0.0', methods: ['getAddresses','signMessage','signPsbt','sendTransfer'], supports: [] }));
          case 'wallet_connect':
          case 'getAddresses':
            return call('bitcoin:request-addresses', params.purposes).then(r => ok(r));
          case 'getBalance':
            return call('bitcoin:get-balance').then(b => ok({ confirmed: String(b.confirmed), unconfirmed: String(b.unconfirmed), total: String(b.total) }));
          case 'signMessage':
            return call('bitcoin:sign-message', params.message, params.address).then(sig => ok({ signature: sig, address: params.address }));
          case 'signPsbt':
            return call('bitcoin:sign-psbt', params.psbt, { signInputs: params.signInputs, broadcast: !!params.broadcast, autoFinalized: params.finalize !== false })
              .then(r => ok({ psbt: r.psbtBase64, txid: r.txid }));
          case 'sendTransfer': {
            const recips = params.recipients || [];
            if (!recips.length) return Promise.reject(new Error('No recipients'));
            return call('bitcoin:send', recips[0].address, recips[0].amount).then(txid => ok({ txid }));
          }
          default:
            return Promise.reject(Object.assign(new Error('Method not supported: ' + method), { code: -32601 }));
        }
      },
      // Legacy sats-connect v1 convenience methods
      connect:     function () { return call('bitcoin:request-addresses'); },
      signMessage: function (msg, addr) { return call('bitcoin:sign-message', msg, addr); },
      signPsbt:    function (psbt, opts) { return call('bitcoin:sign-psbt', psbt, opts || {}).then(r => r.psbtBase64); },
    };
    try {
      if (!window.MagicMoneyProviders) Object.defineProperty(window, 'MagicMoneyProviders', { value: {}, writable: true, configurable: true, enumerable: false });
      window.MagicMoneyProviders.BitcoinProvider = mmBtc;
    } catch (_) {}
    try {
      if (!Array.isArray(window.btc_providers)) Object.defineProperty(window, 'btc_providers', { value: [], writable: true, configurable: true, enumerable: true });
      if (!window.btc_providers.some(p => p && p.id === mmBtc.id)) {
        window.btc_providers.push({ id: mmBtc.id, name: mmBtc.name, icon: mmBtc.icon });
      }
    } catch (_) {}
    try { if (typeof window.BitcoinProvider === 'undefined') window.BitcoinProvider = mmBtc; } catch (_) {}
  } catch(e) { console.error('[MagicMoney] Bitcoin WBIP injection failed:', e); }

  // ── Midnight DApp Connector ───────────────────────────────────────────────
  // Both API generations, because the ecosystem is mid-migration: legacy dApps
  // look for a named key on window.midnight with enable()/state(), current ones
  // enumerate window.midnight for objects carrying rdns + connect(networkId).
  //
  // This shim is deliberately THIN — every call is an IPC hop. Nothing here
  // touches @midnightntwrk/*: that graph pulls in ledger WASM, and importing it
  // at page scope would abort this entire script on any site whose CSP lacks
  // wasm-unsafe-eval, taking the Cardano/VESPR announcement above down with it.
  try {
    const MN_RDNS = 'info.chainlens.magicmoney';
    const mnState = { networkId: null };

    const mnApi = () => ({
      // ── Legacy (≤3.x) ────────────────────────────────────────────────
      state: () => call('midnight:state'),
      serviceUriConfig: () => call('midnight:service-uris'),
      submitTransaction: (tx) => call('midnight:submit', tx),

      // ── Current (4.x) ────────────────────────────────────────────────
      getUnshieldedAddress: () => call('midnight:addresses').then(a => ({ unshieldedAddress: a.unshielded })),
      // The two component keys are hex and DISTINCT from the address — a dApp
      // needs them to build a shielded output to this wallet. Fall back to the
      // address only if the split failed, which keeps the older behaviour
      // rather than handing back nothing.
      getShieldedAddresses: () => call('midnight:addresses').then(a => ({
        shieldedAddress: a.shielded,
        shieldedCoinPublicKey: a.shieldedCoinPublicKey || a.shielded,
        shieldedEncryptionPublicKey: a.shieldedEncryptionPublicKey || a.shielded,
      })),
      getDustAddress: () => call('midnight:addresses').then(a => ({ dustAddress: a.dust })),
      getUnshieldedBalances: () => call('midnight:balances'),
      getShieldedBalances: () => Promise.resolve({}),
      getDustBalance: () => call('midnight:dust-balance'),
      getConfiguration: () => call('midnight:service-uris'),
      getConnectionStatus: () => call('midnight:connection-status'),
      // Prove control of the unshielded address (dApp identity registration).
      // Uint8Array does not survive the IPC hop intact, so send plain bytes;
      // main decodes the payload itself and shows the user what it will sign.
      signData: (payload, options) => call(
        'midnight:sign-data',
        (payload instanceof Uint8Array || Array.isArray(payload))
          ? Array.from(payload)
          : payload,
        options || {}
      ),
      makeTransfer: (outputs) => {
        const list = Array.isArray(outputs) ? outputs : [outputs];
        const first = list[0] || {};
        return call('midnight:transfer', first.recipient, String(first.value));
      },
      // Declared so a dApp can batch its permission prompts; we prompt per
      // action anyway, so there is nothing to pre-authorise.
      hintUsage: () => Promise.resolve(),
    });

    const mnWallet = {
      rdns: MN_RDNS,
      name: 'MagicMoney Wallet',
      icon: ${_ICON_JSON},
      apiVersion: '4.0.1',
      isEnabled: () => call('midnight:is-enabled').catch(() => false),
      // Legacy entry point.
      enable: () => call('midnight:enable').then(() => mnApi()),
      // 4.x entry point — the network is validated against the wallet's mode.
      connect: (networkId) => call('midnight:enable', networkId).then(() => {
        mnState.networkId = networkId || null;
        return mnApi();
      }),
    };

    if (!window.midnight || typeof window.midnight !== 'object') {
      // The 4.x spec says the FIRST wallet to define window.midnight must make
      // it non-configurable and non-writable, so later wallets add keys rather
      // than replacing the registry wholesale.
      Object.defineProperty(window, 'midnight', {
        value: {}, writable: false, configurable: false, enumerable: true
      });
    }
    try {
      // 4.x dApps ENUMERATE window.midnight and pick an entry — they do not
      // reach for a hardcoded key — so registration goes under a UUID, per the
      // spec. Ours is stable rather than regenerated per load: the key is the
      // wallet's identity in that registry, and a value that changes on every
      // reload makes a dApp's "reconnect to the wallet you used last" break.
      window.midnight['b7f3c1d2-5a4e-4f8b-9c2d-1e6a3b8d7f04'] = mnWallet;
      // Legacy (≤3.x) dApps DO look up a named key, so keep a readable one too.
      window.midnight.magicmoney = mnWallet;
    } catch (_) {}

    // ── Lace compatibility alias ───────────────────────────────────────────
    // Lace authorized this, on the same terms as the VESPR key above.
    //
    // Enumerating the registry is only HALF of what the spec asked for, and the
    // live Midnight dApps do the other half: they enumerate, then keep whatever
    // matches a HARDCODED rdns allowlist. Pulse Finance is the concrete case —
    //   WALLETS.forEach(w => Object.values(window.midnight)
    //     .some(p => p.rdns === w.rdns) && found.add(w.rdns))
    // over a fixed ['com.midnight.1am','io.lace.wallet','io.pulse.wallet',...].
    // A wallet whose rdns is not on that list cannot appear no matter how
    // correctly it registers, so MagicMoney needs an entry carrying Lace's.
    //
    // It is a SEPARATE object from mnWallet, not a second key pointing at it:
    // rdns is one value per object, and the canonical entries above must keep
    // MagicMoney's own identity. Same shim, same guarded IPC routes, same name
    // and icon — only the rdns differs, and the name/icon are what a spec-
    // compliant dApp renders.
    try {
      const LACE_RDNS = 'io.lace.wallet';
      const laceKey = 'mnLace';
      // Never displace a genuine Lace: not its named key, and not its rdns
      // under any key. Both are checked because either one alone would let us
      // shadow a real Lace that registered the other way.
      const laceAlreadyPresent =
        typeof window.midnight[laceKey] !== 'undefined' ||
        Object.values(window.midnight).some(p => p && p.rdns === LACE_RDNS);
      if (!laceAlreadyPresent) {
        // Registered LAST and under Lace's own key: a dApp that enumerates
        // without an allowlist hits MagicMoney's canonical entry first, and a
        // legacy dApp that hardcodes window.midnight.mnLace still resolves.
        const mnLaceAlias = Object.assign({}, mnWallet, { rdns: LACE_RDNS });
        window.midnight[laceKey] = mnLaceAlias;

        // A dApp that hardcodes the rdns hardcodes the label beside it too, so
        // the row we now light up is drawn from the dApp's own asset bundle and
        // reads "Lace". Correct it to what the click actually opens, exactly as
        // the VESPR key does on its targets — the alias is a discovery
        // workaround, not a claim to be another wallet.
        const laceBrandHosts = ['pulsefinance.org', 'www.pulsefinance.org'];
        if (laceBrandHosts.indexOf(window.location.hostname) !== -1) {
          const applyLaceCompatibilityBranding = function() {
            // Stop touching the page if a genuine Lace claims the key after we
            // were injected.
            if (window.midnight[laceKey] !== mnLaceAlias) return;
            for (const image of document.querySelectorAll('img[alt="Lace"], img[alt="Lace wallet"]')) {
              const source = (image.getAttribute('src') || '') + ' ' + (image.getAttribute('srcset') || '');
              if (!source.toLowerCase().includes('lace')) continue;
              image.alt = 'MagicMoney Wallet';
              image.removeAttribute('srcset');
              image.src = ${_ICON_JSON};
              image.dataset.magicMoneyLaceBrand = 'true';
              const scope = image.closest('button, [role="dialog"]') || image.parentElement;
              if (!scope) continue;
              for (const element of scope.querySelectorAll('span, p, div, h1, h2, h3')) {
                if (element.children.length > 0) continue;
                if ((element.textContent || '').trim() === 'Lace') {
                  element.textContent = 'MagicMoney Wallet';
                }
              }
            }
          };
          applyLaceCompatibilityBranding();
          new MutationObserver(applyLaceCompatibilityBranding).observe(document.documentElement || document, {
            childList: true, subtree: true
          });
        }
      }
    } catch (_) {}
  } catch(e) { console.error('[MagicMoney] Midnight injection failed:', e); }

  // ── Solana Wallet Standard ────────────────────────────────────────────────
  const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  function b58Decode(s) {
    const bytes = [0];
    for (const c of s) {
      let carry = B58.indexOf(c);
      for (let i = 0; i < bytes.length; i++) { carry += bytes[i] * 58; bytes[i] = carry & 0xff; carry >>= 8; }
      while (carry > 0) { bytes.push(carry & 0xff); carry >>= 8; }
    }
    for (const c of s) { if (c === '1') bytes.push(0); else break; }
    return new Uint8Array(bytes.reverse());
  }

  let _wsAddr = null, _wsPubKey = null;
  const _wsListeners = {};
  function _wsEmit(evt, data) {
    for (const cb of _wsListeners[evt] ?? []) { try { cb(data); } catch {} }
  }
  function _wsAccount() {
    return { address: _wsAddr, publicKey: _wsPubKey,
             chains: ['solana:mainnet', 'solana:devnet'],
             features: ['standard:connect','standard:disconnect','standard:events',
                        'solana:signAndSendTransaction','solana:signTransaction','solana:signMessage',
                        'solana:signIn'] };
  }

  const _wsMM = {
    version: '1.0.0', name: 'MagicMoney Wallet', icon: ${_ICON_JSON},
    chains: ['solana:mainnet', 'solana:devnet'],
    features: {
      'standard:connect': {
        version: '1.0.0',
        connect({ silent = false } = {}) {
          if (silent && !_wsAddr) return Promise.resolve({ accounts: [] });
          return call('web3:solana-connect').then(pk => {
            _wsAddr = pk; _wsPubKey = b58Decode(pk);
            const sol = window.solana;
            if (sol) { sol.publicKey = { toBase58: () => pk, toString: () => pk }; sol.isConnected = true; }
            _wsEmit('change', { accounts: [_wsAccount()] });
            return { accounts: [_wsAccount()] };
          });
        }
      },
      'standard:disconnect': {
        version: '1.0.0',
        disconnect() {
          _wsAddr = null; _wsPubKey = null;
          if (window.solana) { window.solana.publicKey = null; window.solana.isConnected = false; }
          _wsEmit('change', { accounts: [] });
          return Promise.resolve();
        }
      },
      'standard:events': {
        version: '1.0.0',
        on(evt, cb) {
          if (!_wsListeners[evt]) _wsListeners[evt] = [];
          _wsListeners[evt].push(cb);
          return () => { _wsListeners[evt] = (_wsListeners[evt] ?? []).filter(l => l !== cb); };
        }
      },
      'solana:signAndSendTransaction': {
        version: '1.0.0', supportedTransactionVersions: ['legacy', 0],
        // Wallet Standard: accept N inputs, return N outputs as an ARRAY of
        // { signature: Uint8Array }. The dApp reads result[0].signature.
        signAndSendTransaction(...inputs) {
          return Promise.all(inputs.map(input =>
            call('web3:solana-sign-and-send', { transaction: Array.from(input.transaction) })
              .then(res => ({ signature: b58Decode(res.signature) }))
          ));
        }
      },
      'solana:signTransaction': {
        version: '1.0.0', supportedTransactionVersions: ['legacy', 0],
        // Sign only — return N outputs as an ARRAY of { signedTransaction: Uint8Array }.
        signTransaction(...inputs) {
          return Promise.all(inputs.map(input =>
            call('web3:solana-sign-tx', Array.from(input.transaction))
              .then(signed => ({ signedTransaction: new Uint8Array(signed) }))
          ));
        }
      },
      'solana:signMessage': {
        version: '1.0.0',
        // Wallet Standard: accept N inputs, return N outputs as an ARRAY.
        // Returning a single object made dApps read result[0] as undefined →
        // "Wallet error occurred" and a retry (the second popup).
        signMessage(...inputs) {
          return Promise.all(inputs.map(input =>
            call('web3:solana-sign-message', Array.from(input.message)).then(sig => ({
              signedMessage: input.message,
              signature: new Uint8Array(sig),
              signatureType: 'ed25519'
            }))
          ));
        }
      },
      // Sign In With Solana. Structured fields let the wallet compare the
      // domain the dApp claims against the origin actually asking — the check
      // that an opaque signMessage payload makes impossible.
      'solana:signIn': {
        version: '1.0.0',
        signIn(...inputs) {
          const list = inputs.length > 0 ? inputs : [{}];
          return Promise.all(list.map(input =>
            call('web3:solana-sign-in', input || {}).then(res => {
              _wsAddr = res.address; _wsPubKey = b58Decode(res.address);
              const sol = window.solana;
              if (sol) {
                sol.publicKey = { toBase58: () => res.address, toString: () => res.address };
                sol.isConnected = true;
              }
              _wsEmit('change', { accounts: [_wsAccount()] });
              return {
                account: _wsAccount(),
                signedMessage: new Uint8Array(res.signedMessage),
                signature: new Uint8Array(res.signature),
                signatureType: res.signatureType || 'ed25519'
              };
            })
          ));
        }
      },
    },
    get accounts() { return _wsAddr ? [_wsAccount()] : []; }
  };

  function _regWS() {
    try {
      // detail receives register as a plain function — NOT { register }
      window.dispatchEvent(new CustomEvent('wallet-standard:register-wallet', {
        detail: register => register(_wsMM)
      }));
    } catch {}
  }
  _regWS();
  // wallet-standard:app-ready: detail may be { register } or registerFn or WalletsWindow
  window.addEventListener('wallet-standard:app-ready', e => {
    try {
      const d = e.detail;
      if (typeof d?.register === 'function') d.register(_wsMM);
      else if (typeof d === 'function') d(_wsMM);
      else _regWS();
    } catch {}
  });
})();`, false)

// ── Saved-login autofill: report "a login form appeared" to main ─────────────
// Runs in the ISOLATED preload world (full DOM access, invisible to page JS) and
// only in the top frame (nodeIntegrationInSubFrames is off), so an embedded
// iframe can never trigger it. The message carries no data — main re-derives the
// host from the tab's own URL, checks the vault, and decides whether to fill
// (exact-host matches only; see browser-manager's autofill handler). Reported at
// most once per document; SPA logins that render later are caught by the
// observer, which disconnects after the first hit.

function _mmHasVisiblePasswordField(): boolean {
  for (const el of Array.from(document.querySelectorAll('input[type="password"]'))) {
    const r = (el as HTMLElement).getBoundingClientRect()
    if (r.width > 0 && r.height > 0) return true
  }
  return false
}

let _mmLoginFormReported = false
let _mmScanQueued = false
let _mmLoginObserver: MutationObserver | null = null

function _mmScanForLoginForm(): void {
  _mmScanQueued = false
  if (_mmLoginFormReported) return
  if (!_mmHasVisiblePasswordField()) return
  _mmLoginFormReported = true
  _mmLoginObserver?.disconnect()
  _mmLoginObserver = null
  ipcRenderer.send('autofill:form-found')
}

// Coalesce mutation bursts into one scan per frame — pages mutate constantly and
// the scan walks the DOM.
function _mmQueueScan(): void {
  if (_mmLoginFormReported || _mmScanQueued) return
  _mmScanQueued = true
  requestAnimationFrame(_mmScanForLoginForm)
}

window.addEventListener('DOMContentLoaded', () => {
  _mmScanForLoginForm()
  if (_mmLoginFormReported) return
  _mmLoginObserver = new MutationObserver(_mmQueueScan)
  _mmLoginObserver.observe(document.documentElement, {
    childList: true, subtree: true,
    attributes: true, attributeFilter: ['type', 'style', 'class', 'hidden'],
  })
})
