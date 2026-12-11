/**
 * dapp-page-channels.ts — the ONLY IPC channels untrusted web content may use.
 *
 * Pages in the built-in browser (dApp tabs and the auth/connect popups they
 * open) run arbitrary third-party JavaScript. The web3-inject preload hands
 * them `window.__mmBridge__.call(channel, args)` so the injected providers can
 * reach the main process, and a page's own scripts can call that bridge too.
 * So the bridge must never be a generic `ipcRenderer.invoke`: every wallet,
 * send, swap, password, settings and delete handler would be one call away.
 *
 * These are the provider channels the injected code actually uses. Each of
 * their handlers derives the ORIGIN from the sender's real URL and runs it
 * through the per-site connection grant and the approval window, the same
 * model as the extension's PAGE_RPC_TYPES. Nothing else is reachable.
 *
 * Enforced twice (keep both in step with this list):
 *   - preload: src/preload/web3-inject.ts refuses any other channel;
 *   - main:    src/main/ipc-sender-guard.ts rejects any other channel from a
 *              sender in the dApp browser session, whatever the preload did.
 */

/** `ipcRenderer.invoke` channels a page may reach through `__mmBridge__`. */
export const DAPP_PAGE_INVOKE_CHANNELS: ReadonlySet<string> = new Set([
  // EVM (EIP-1193) + Solana
  'web3:request',
  'web3:solana-connect',
  'web3:solana-sign-and-send',
  'web3:solana-sign-in',
  'web3:solana-sign-message',
  'web3:solana-sign-tx',
  // Cardano (CIP-30)
  'cardano:enable',
  'cardano:is-enabled',
  'cardano:get-balance',
  'cardano:get-change-address',
  'cardano:get-collateral',
  'cardano:get-network-id',
  'cardano:get-reward-addresses',
  'cardano:get-unused-addresses',
  'cardano:get-used-addresses',
  'cardano:get-utxos',
  'cardano:sign-data',
  'cardano:sign-tx',
  'cardano:submit-tx',
  // Bitcoin
  'bitcoin:get-accounts',
  'bitcoin:get-balance',
  'bitcoin:get-public-key',
  'bitcoin:push-psbt',
  'bitcoin:push-tx',
  'bitcoin:request-accounts',
  'bitcoin:request-addresses',
  'bitcoin:send',
  'bitcoin:sign-message',
  'bitcoin:sign-psbt',
  // Midnight
  'midnight:addresses',
  'midnight:balances',
  'midnight:connection-status',
  'midnight:dust-balance',
  'midnight:enable',
  'midnight:is-enabled',
  'midnight:service-uris',
  'midnight:sign-data',
  'midnight:state',
  'midnight:submit',
  'midnight:transfer',
  // navigator.credentials passkey shim
  'passkey:create',
  'passkey:get',
  'passkey:probe',
])

/**
 * `ipcRenderer.send` / `sendSync` channels the dApp preloads themselves use.
 * Not exposed to the page, but a compromised renderer could send them, so the
 * main-process guard allows exactly these and nothing else.
 */
export const DAPP_PAGE_SEND_CHANNELS: ReadonlySet<string> = new Set([
  'passkey:shim-source', // web3-inject: sync fetch of the passkey shim source
  'autofill:form-found', // web3-inject: "this page has a login form"
  'window:close',        // popup-chrome: the auth popup's own close button
])

export function isDappPageInvokeChannel(channel: unknown): channel is string {
  return typeof channel === 'string' && DAPP_PAGE_INVOKE_CHANNELS.has(channel)
}
