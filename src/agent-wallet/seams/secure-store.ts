/**
 * Agent store: the add-on's replacement for src/main/secure-store.ts.
 *
 * The add-on build aliases every `./secure-store` import in the chain code to
 * this module, so the owner's Magic Money vault, config and caches are never
 * bundled or reachable. What it provides:
 *   - a fixed MAINNET config (no testnet, no privacy mode, no user keys) that a
 *     file edit cannot change, plus the custom EVM networks the owner approved
 *     (authenticated state; see setAgentCustomChains);
 *   - small in-memory read caches (token metadata, NFT floors);
 *   - NO seed. `loadMnemonic` always throws: the agent's own seed is unsealed by
 *     the vault (vault.ts) and passed explicitly to the signer for one call.
 */
import type { WalletConfig, CustomChain, FloorCacheEntry, TokenMetaCacheEntry, TokenBalanceCacheEntry, OnchainScanCacheEntry } from '../../main/secure-store'
import { CLIENT_TAG, WORKER_URL } from '../../main/worker-endpoint'

export type { WalletConfig, CustomChain, CustomToken, CustomNft, FloorCacheEntry, TokenMetaCacheEntry, TokenBalanceCacheEntry, OnchainScanCacheEntry } from '../../main/secure-store'

/** Mainnet, keyless, through the public Magic Money Worker (the same defaults every wallet build ships). */
export const AGENT_CONFIG: Readonly<WalletConfig> = Object.freeze({
  alchemyKey: '', ankrKey: '', heliusKey: '', blockfrostKey: '', tatumKey: '', moralisKey: '', openseaKey: '', ordiscanKey: '', anvilKey: '',
  supabaseUrl: '', supabaseKey: '', walletConnectProjectId: '',
  swapProxyUrl: WORKER_URL, clientToken: CLIENT_TAG, simpleSwapApiKey: '',
  testnetMode: false, privacyMode: false, torBrowserEnabled: false, torBrowserPort: 9050, moneroRestoreHeight: 0, magicGuardEnabled: false,
  customChains: Object.freeze([]) as unknown as WalletConfig['customChains'],
  customTokens: Object.freeze([]) as unknown as WalletConfig['customTokens'],
  customNfts: Object.freeze([]) as unknown as WalletConfig['customNfts'],
})

/**
 * Custom EVM networks the OWNER added (or approved) in the add-on page; they live
 * in the authenticated state and are installed here by the send engine. Never
 * set from tool input directly. `agentConfig()` is AGENT_CONFIG plus these.
 */
let customChains: readonly CustomChain[] = Object.freeze([])
let current: Readonly<WalletConfig> | null = null
export function setAgentCustomChains(list: readonly CustomChain[]): void {
  customChains = Object.freeze(list.map(c => Object.freeze({ ...c })))
  current = null
}
/** The config every core call uses: the fixed mainnet config plus the owner's custom networks. */
export function agentConfig(): Readonly<WalletConfig> {
  current ??= Object.freeze({ ...AGENT_CONFIG, customChains: customChains as unknown as WalletConfig['customChains'] })
  return current
}

export function loadConfig(): WalletConfig { return agentConfig() as WalletConfig }
export function saveConfig(_config: Partial<WalletConfig>): void { throw new Error('The agent wallet config is fixed.') }

/** The agent store never holds or returns a seed (see the module comment). */
export function loadMnemonic(): string { throw new Error('The agent store holds no seed.') }
export function walletExists(): boolean { return false }
export function isUnlocked(): boolean { return false }

const MAX_ENTRIES = 2000
function memoryCache<T>() {
  let map: Record<string, T> = {}
  return {
    load: async (): Promise<Record<string, T>> => ({ ...map }),
    save: (next: Record<string, T>): void => {
      const keys = Object.keys(next)
      map = Object.fromEntries(keys.slice(Math.max(0, keys.length - MAX_ENTRIES)).map(k => [k, next[k]]))
    },
  }
}
const floor = memoryCache<FloorCacheEntry>()
const tokenMeta = memoryCache<TokenMetaCacheEntry>()
const tokenBalance = memoryCache<TokenBalanceCacheEntry>()
const onchainScan = memoryCache<OnchainScanCacheEntry>()
export const loadFloorCache = floor.load
export const saveFloorCache = floor.save
export const loadTokenMetaCache = tokenMeta.load
export const saveTokenMetaCache = tokenMeta.save
export const loadTokenBalanceCache = tokenBalance.load
export const saveTokenBalanceCache = tokenBalance.save
export const loadOnchainScanCache = onchainScan.load
export const saveOnchainScanCache = onchainScan.save
