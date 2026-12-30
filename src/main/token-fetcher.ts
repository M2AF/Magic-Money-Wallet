import { loadFloorCache, saveFloorCache, loadTokenMetaCache, saveTokenMetaCache, type WalletConfig, type FloorCacheEntry, type CustomToken, type CustomNft, type TokenMetaCacheEntry } from './secure-store'
import { isTestnet, isPrivacy, customChainDefs, activePublicRpcs, EVM_CHAINS, MONAD_RPCS, ARC_USDC_MIRROR, type ChainDef } from './chain-config'
import { fetchDustStatus } from './midnight'
import { isSuspectedSpamToken } from './spam-filter'
import { getNativeUsd } from './native-prices'
import { getTokenBalances, getTokenBalancesResult } from './alchemy-cache'
import { fetchOnchainTokens, batchReadTokenUris, type TokenUriRequest } from './onchain-tokens'
import {
  alchemyRpcUrl, alchemyNftUrl, heliusRpcUrl,
  blockfrostFetch, moralisFetch, canMoralis, openseaFetch, canOpensea,
  ordinalsFetch, canOrdiscan, anvilFetch, canAnvil,
} from './api-proxy'
import { tronAddrParam, tronConstantCall, tronApiPost } from './tron'
import { canonicalNftKey } from '../shared/asset-filter-key'
import { MINSWAP_AGGREGATOR_URL } from './minswap-client'
import { CollectiblesProgress } from './collectibles-progress'
import { nftUriCandidates, nftMetadataImages, nftMetadataText, validNftCid } from '../shared/nft-media'
import { cachedCip113Holdings } from './cardano-programmable'
import type { Cip113ProgrammableDetails } from '../shared/cip113-wire'

export interface WalletToken {
  contractAddress: string
  name: string
  symbol: string
  decimals: number
  /** Whether decimals came from token metadata rather than the display fallback of 0. */
  decimalsKnown?: boolean
  balance: string
  /**
   * Exact holding in base units (no decimal point, no separators), e.g. "2877061234".
   * `balance` above is a DISPLAY string — formatNum rounds it to ~4 significant
   * digits and adds thousands separators — so it must never be used for arithmetic.
   * Sends validate amounts and compute MAX against this field instead.
   *
   * Optional because the read-only asset classes (Bitcoin runes/BRC-20, Midnight
   * DUST) never populate it. The send UI treats a missing rawBalance as
   * "not sendable" and hides the Send action, so an absent value can only ever
   * withhold the button — never produce a wrong amount.
   */
  rawBalance?: string
  /**
   * USD value of the holding. RAW NUMBER — the wallet prices everything in USD
   * but displays it in the user's chosen currency, so both the FX conversion
   * and the `Intl` formatting happen in the renderer (lib/currency.ts).
   */
  usdValue: number | null
  nativeEquivalent: string | null
  nativeSymbol: string
  logoUri: string | null
  chain: string
  chainLabel: string
  chainColor: string
  source?: 'agw' | 'cip113'
  programmable?: Cip113ProgrammableDetails
  // H-1: flagged by spam-filter.ts heuristics (phishing URL / claim-bait in the
  // name or symbol, and no positive USD value). The dashboard buckets these with
  // user-marked spam by default; a Restore whitelists the token.
  suspectedSpam?: boolean
}

export interface TokensResult {
  tokens: WalletToken[]
  fetchedAt: number
  error: string | null
  /** chain id -> why that chain returned nothing. Absent when every chain answered. */
  chainErrors?: Record<string, string>
}

export interface NftTrait {
  trait_type: string
  value: string
}

export interface WalletCollectible {
  id: string
  name: string
  description: string | null
  image: string | null
  /** Provider-sized preview. Full artwork remains in image for details/downloads. */
  thumbnailUrl?: string | null
  imageSources?: string[]
  artworkStatus?: 'missing-metadata'
  animationUrl: string | null
  collectionName: string | null
  chain: string
  chainLabel: string
  chainColor: string
  tokenId: string
  contractAddress: string
  contractType: string
  traits: NftTrait[]
  /**
   * How many of this token the wallet holds. Only meaningful for ERC-1155/TRC-1155,
   * where a holder can own several editions of one id; every other standard is a
   * 1-of-1 and omits it (the send UI defaults to '1'). Base units — 1155 ids have
   * no decimals.
   */
  quantity?: string
  source?: 'agw'   // present when the NFT lives in the Abstract Global Wallet (smart account)
  readOnlyReason?: string
  floorPrice?: number | null   // collection floor in the chain's native unit
  /** floor × native price, in USD. Raw number — see WalletToken.usdValue. */
  usdValue?: number | null
}

export interface CollectiblesResult {
  /** True while other ownership sources are still loading. */
  partial?: boolean
  /** Public owner for rejecting late pushes after an account switch. */
  ownerAddress?: string
  items: WalletCollectible[]
  fetchedAt: number
  error: string | null
  chainResults: Record<string, { count: number; error: string | null }>
}

export interface NftFloorResult {
  floor: string | null
  currency: string
  /** Floor in USD. Raw number — see WalletToken.usdValue. */
  floorUsd: number | null
}

// All EVM chains with Alchemy token support
const TOKEN_CHAINS = [
  { id: 'ethereum',   label: 'Ethereum',   network: 'eth-mainnet',       color: '#627EEA' },
  { id: 'arbitrum',   label: 'Arbitrum',   network: 'arb-mainnet',       color: '#28A0F0' },
  { id: 'base',       label: 'Base',       network: 'base-mainnet',      color: '#0052FF' },
  { id: 'polygon',    label: 'Polygon',    network: 'polygon-mainnet',   color: '#8247E5' },
  { id: 'optimism',   label: 'Optimism',   network: 'opt-mainnet',       color: '#FF0420' },
  { id: 'avalanche',  label: 'Avalanche',  network: 'avax-mainnet',      color: '#E84142' },
  { id: 'blast',      label: 'Blast',      network: 'blast-mainnet',     color: '#FCFC03' },
  { id: 'gnosis',     label: 'Gnosis',     network: 'gnosis-mainnet',    color: '#04795B' },
  { id: 'abstract',   label: 'Abstract',   network: 'abstract-mainnet',  color: '#6B7280' },
  { id: 'apechain',   label: 'ApeChain',   network: 'apechain-mainnet',  color: '#0066FF' },
  { id: 'robinhood',  label: 'Robinhood',  network: 'robinhood-mainnet', color: '#00C805' },
  { id: 'arc',        label: 'Arc',        network: 'arc-mainnet',       color: '#3D6FB6' },
  { id: 'ronin',      label: 'Ronin',      network: 'ronin-mainnet',     color: '#1273EA' },
  { id: 'soneium',    label: 'Soneium',    network: 'soneium-mainnet',   color: '#5B5EA6' },
  { id: 'worldchain', label: 'WorldChain', network: 'worldchain-mainnet',color: '#5A64C8' },
  { id: 'zora',       label: 'Zora',       network: 'zora-mainnet',      color: '#2B5DF0' },
]

// Alchemy NFT API coverage. Keep this explicit instead of relying on array
// positions in TOKEN_CHAINS: token support and NFT support are separate product
// matrices, and positional selection previously left ApeChain out entirely.
const ALCHEMY_NFT_CHAIN_IDS = new Set([
  'ethereum', 'arbitrum', 'base', 'polygon', 'optimism', 'abstract', 'apechain', 'robinhood', 'arc',
])

const NFT_CHAINS = TOKEN_CHAINS.filter(c => ALCHEMY_NFT_CHAIN_IDS.has(c.id))

// Testnet Mode counterparts — same ids as mainnet (labels/colors match the
// TESTNET_EVM_CHAINS in chain-config.ts), Alchemy testnet slugs. Gnosis Chiado is
// omitted (no Alchemy token API); non-EVM sources are gated off in the
// orchestrators below (Helius/Blockfrost/Ordiscan/TronScan are mainnet-scoped).
const TESTNET_TOKEN_CHAINS: typeof TOKEN_CHAINS = [
  { id: 'ethereum',   label: 'Ethereum Sepolia',    network: 'eth-sepolia',        color: '#627EEA' },
  { id: 'arbitrum',   label: 'Arbitrum Sepolia',    network: 'arb-sepolia',        color: '#28A0F0' },
  { id: 'base',       label: 'Base Sepolia',        network: 'base-sepolia',       color: '#0052FF' },
  { id: 'polygon',    label: 'Polygon Amoy',        network: 'polygon-amoy',       color: '#8247E5' },
  { id: 'optimism',   label: 'OP Sepolia',          network: 'opt-sepolia',        color: '#FF0420' },
  { id: 'avalanche',  label: 'Avalanche Fuji',      network: 'avax-fuji',          color: '#E84142' },
  { id: 'blast',      label: 'Blast Sepolia',       network: 'blast-sepolia',      color: '#FCFC03' },
  { id: 'abstract',   label: 'Abstract Testnet',    network: 'abstract-testnet',   color: '#6B7280' },
  { id: 'apechain',   label: 'ApeChain Curtis',     network: 'apechain-curtis',    color: '#0066FF' },
  { id: 'robinhood',  label: 'Robinhood Testnet',   network: 'robinhood-testnet',  color: '#00C805' },
  { id: 'ronin',      label: 'Ronin Saigon',        network: 'ronin-saigon',       color: '#1273EA' },
  { id: 'soneium',    label: 'Soneium Minato',      network: 'soneium-minato',     color: '#5B5EA6' },
  { id: 'worldchain', label: 'World Chain Sepolia', network: 'worldchain-sepolia', color: '#5A64C8' },
  { id: 'zora',       label: 'Zora Sepolia',        network: 'zora-sepolia',       color: '#2B5DF0' },
]

const TESTNET_NFT_CHAINS = TESTNET_TOKEN_CHAINS.filter(c => ALCHEMY_NFT_CHAIN_IDS.has(c.id))

// CoinGecko ID for each chain's native token
const NATIVE_CG: Record<string, string> = {
  ethereum: 'ethereum',    arbitrum: 'ethereum',    optimism: 'ethereum',
  base: 'ethereum',        blast: 'ethereum',       abstract: 'ethereum',
  soneium: 'ethereum',     worldchain: 'ethereum',  zora: 'ethereum',
  robinhood: 'ethereum',   arc: 'usd-coin',
  polygon: 'polygon-ecosystem-token', avalanche: 'avalanche-2',
  gnosis: 'xdai',          apechain: 'apecoin',     ronin: 'ronin',
  monad: 'monad',          bittorrent: 'bittorrent',
  solana: 'solana',        cardano: 'cardano',
  tron: 'tron',
}

// Native token symbol per chain
const NATIVE_SYMBOL: Record<string, string> = {
  ethereum: 'ETH',  arbitrum: 'ETH',  optimism: 'ETH', base: 'ETH',
  blast: 'ETH',     abstract: 'ETH',  soneium: 'ETH',  worldchain: 'ETH', zora: 'ETH',
  robinhood: 'ETH',  arc: 'USDC',
  polygon: 'POL',   avalanche: 'AVAX', gnosis: 'xDAI',
  apechain: 'APE',  ronin: 'RON',     monad: 'MON',    bittorrent: 'BTT',
  solana: 'SOL',    cardano: 'ADA',   tron: 'TRX',
}

// DexScreener chain IDs (Tron tokens are keyed by their base58 T-address, matched
// case-insensitively against our curated list — see enrichWithPrices).
const DS_CHAIN: Record<string, string> = {
  ethereum: 'ethereum', arbitrum: 'arbitrum', optimism: 'optimism', base: 'base',
  polygon: 'polygon',   avalanche: 'avalanche', blast: 'blast',    gnosis: 'gnosis',
  abstract: 'abstract', apechain: 'apechain',   ronin: 'ronin',    soneium: 'soneium',
  worldchain: 'worldchain', zora: 'zora',       monad: 'monad',    solana: 'solana',
  tron: 'tron',             cardano: 'cardano',    arc: 'arc',
  // Robinhood was missing, so its tokens got no DexScreener price or image and
  // its native ETH row no chain icon (nativeChainLogo keys off this map too).
  robinhood: 'robinhood', bittorrent: 'bittorrent',
}

// DefiLlama Coins API chain slugs — free, no key. Used to backfill prices for
// chains where DexScreener coverage is thin (notably Monad, which is new).
const LLAMA_CHAIN: Record<string, string> = {
  monad: 'monad',
  arc: 'arc',
}

const NATIVE_ADDR = '0x0000000000000000000000000000000000000000'

// TrustWallet chain slugs for logo fallback
const TW_CHAIN: Record<string, string> = {
  ethereum: 'ethereum', arbitrum: 'arbitrum', optimism: 'optimism', base: 'base',
  polygon: 'polygon', avalanche: 'avalanche', gnosis: 'xdai', ronin: 'ronin',
  apechain: 'apechain',
}

function rpcUrl(network: string, config: WalletConfig) {
  return alchemyRpcUrl(network, config)
}
function nftUrl(network: string, config: WalletConfig) {
  return (path: string) => alchemyNftUrl(network, path, config)
}

function normalizeImageUrl(url: string | null | undefined): string | null {
  return nftUriCandidates(url)[0] ?? null
}

function trustWalletUrl(chain: string, address: string): string | null {
  const tw = TW_CHAIN[chain]
  if (!tw) return null
  return `https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/${tw}/assets/${address}/logo.png`
}

// Stable native-coin/chain icon. CoinGecko's assets.coingecko.com hotlinks now
// 403 (blocked), so native logos come from DexScreener's chain-icon CDN, which
// serves a PNG for every chain we support. Keyed by the DexScreener chain slug.
function nativeChainLogo(chainId: string): string | null {
  const ds = DS_CHAIN[chainId]
  return ds ? `https://dd.dexscreener.com/ds-data/chains/${ds}.png` : null
}

function humanBalance(hexBalance: string, decimals: number): string {
  const raw = BigInt(hexBalance)
  if (raw === 0n) return '0'
  const d = Math.min(decimals, 18)
  const divisor = 10n ** BigInt(d)
  const intPart = raw / divisor
  const fracPart = raw % divisor
  const frac = Number(fracPart) / 10 ** d
  const total = Number(intPart) + frac
  return formatNum(total)
}

function humanBalanceDecimal(raw: number, decimals: number): string {
  return formatNum(raw / 10 ** decimals)
}

function formatNum(total: number): string {
  if (total === 0) return '0'
  if (total >= 1000) return total.toLocaleString('en-US', { maximumFractionDigits: 2 })
  if (total >= 1)    return total.toFixed(4).replace(/\.?0+$/, '')
  if (total >= 0.0001) return total.toPrecision(4)
  // Sub-0.0001 dust: a readable decimal, not scientific notation (e.g. USDC
  // 0.000038 → "0.000038", not "3.80e-5"). Collapses to "0" below ~1e-8.
  return total.toFixed(8).replace(/\.?0+$/, '') || '0'
}

function parseBalance(s: string): number {
  return parseFloat(s.replace(/,/g, '')) || 0
}

// ─── DexScreener price + image fetch ─────────────────────────────────────────

interface DsResult {
  priceUsd: number
  imageUrl: string | null
}

async function fetchDexScreenerChain(
  chainId: string,
  addresses: string[]
): Promise<Map<string, DsResult>> {
  const dsChain = DS_CHAIN[chainId]
  const out = new Map<string, DsResult>()
  if (!dsChain || addresses.length === 0) return out

  for (let i = 0; i < addresses.length; i += 30) {
    const chunk = addresses.slice(i, i + 30).join(',')
    try {
      const res = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${chunk}`, {
        signal: AbortSignal.timeout(10_000)
      })
      if (!res.ok) continue
      const json = await res.json() as {
        pairs?: Array<{
          chainId: string
          priceUsd?: string
          baseToken: { address: string }
          info?: { imageUrl?: string }
          liquidity?: { usd?: number }
        }>
      }
      for (const pair of json.pairs ?? []) {
        if (pair.chainId !== dsChain) continue
        const addr = pair.baseToken.address.toLowerCase()
        const price = parseFloat(pair.priceUsd ?? '0') || 0
        const liq   = pair.liquidity?.usd ?? 0
        const existing = out.get(addr)
        if (!existing || liq > (existing as DsResult & { liq?: number }).liq!) {
          out.set(addr, { priceUsd: price, imageUrl: normalizeImageUrl(pair.info?.imageUrl ?? null) })
        }
      }
    } catch { /* skip chunk */ }
  }
  return out
}

// ─── DefiLlama price fallback (batched) ──────────────────────────────────────
// Mirrors ChainLens: when DexScreener can't price a token (common on Monad),
// query DefiLlama's free Coins API. One request covers many tokens:
//   https://coins.llama.fi/prices/current/monad:0xabc,monad:0xdef
async function fetchLlamaPrices(chainId: string, addresses: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  const slug = LLAMA_CHAIN[chainId]
  if (!slug || addresses.length === 0) return out

  for (let i = 0; i < addresses.length; i += 50) {
    const ids = addresses.slice(i, i + 50).map(a => `${slug}:${a}`).join(',')
    try {
      const res = await fetch(`https://coins.llama.fi/prices/current/${ids}`, {
        signal: AbortSignal.timeout(8_000)
      })
      if (!res.ok) continue
      const json = await res.json() as { coins?: Record<string, { price?: number }> }
      for (const [k, v] of Object.entries(json.coins ?? {})) {
        const addr = k.split(':')[1]?.toLowerCase()
        if (addr && v?.price) out.set(addr, v.price)
      }
    } catch { /* skip chunk */ }
  }
  return out
}

// ─── Minswap token list (Cardano backfill, batched) ──────────────────────────
// DexScreener has no pair at all for many Cardano native assets (HUNT, WALDO,
// OMNI, USDCx …), and DefiLlama has no Cardano coverage. Minswap's aggregator
// token list prices and logos them — keyed by the same `unit` (policyId +
// hex asset name) Blockfrost gives us — in one POST for the whole wallet.
// Called from this device, not the Worker: see minswap-client.ts on its per-IP
// rate limit. A throttled/failed chunk just leaves those tokens unpriced.
interface MinswapTokenInfo {
  priceUsd: number
  logo: string | null
  decimals: number | null
}

async function fetchMinswapTokens(units: string[]): Promise<Map<string, MinswapTokenInfo>> {
  const out = new Map<string, MinswapTokenInfo>()
  for (let i = 0; i < units.length; i += 50) {
    try {
      const res = await fetch(`${MINSWAP_AGGREGATOR_URL}/tokens`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: '', only_verified: false, assets: units.slice(i, i + 50) }),
        signal: AbortSignal.timeout(8_000),
      })
      if (!res.ok) continue
      const json = await res.json() as {
        tokens?: Array<{ token_id?: string; price_by_usd?: number; logo?: string; decimals?: number }>
      }
      for (const t of json.tokens ?? []) {
        if (!t.token_id) continue
        out.set(t.token_id.toLowerCase(), {
          priceUsd: typeof t.price_by_usd === 'number' && Number.isFinite(t.price_by_usd) ? t.price_by_usd : 0,
          logo: normalizeImageUrl(t.logo ?? null),
          decimals: Number.isInteger(t.decimals) ? t.decimals! : null,
        })
      }
    } catch { /* skip chunk */ }
  }
  return out
}

async function fetchNativePrices(chainIds: string[]): Promise<Record<string, number>> {
  const cgIds = [...new Set(chainIds.map(c => NATIVE_CG[c]).filter(Boolean))]
  if (cgIds.length === 0) return {}
  // Shared, coalesced, cached source — avoids racing the balance/token CoinGecko
  // calls (keyless 429s) which used to null out every NFT's USD value.
  return getNativeUsd(cgIds)
}

// ─── EVM token fetch ──────────────────────────────────────────────────────────

/** One chain's token list, plus why it came back short (throttle/outage). */
interface ChainTokenResult {
  chain: typeof TOKEN_CHAINS[0]
  tokens: WalletToken[]
  error: string | null
}

/**
 * name/symbol/decimals/logo for a set of contracts on one network.
 *
 * ERC-20 metadata is immutable, so each contract is resolved ONCE and then read
 * from disk forever. That matters twice over:
 *
 *  1. Quota. `alchemy_getTokenMetadata` was re-issued for every held token on
 *     every refresh — by far the largest repeat call the wallet made, and pure
 *     waste against a shared key's monthly capacity.
 *  2. Resilience. A throttled batch returns HTTP 200 with a per-entry JSON-RPC
 *     `error` instead of a `result`, which left every token at symbol '???' —
 *     and the caller drops those, so the WHOLE token list blanked even while
 *     alchemy-cache.ts was serving good balances from its own disk cache. Same
 *     doctrine as that module: a throttled provider must never blank the wallet.
 *
 * `error` is non-null only when the live batch failed and left contracts
 * unresolved — a contract that answered with no symbol is a resolved answer.
 */
async function fetchTokenMetadata(
  network: string,
  contracts: string[],
  url: string
): Promise<{ meta: Map<string, TokenMetaCacheEntry>; error: string | null }> {
  const key = (c: string) => `${network}:${c.toLowerCase()}`
  // The cache is an optimisation and a safety net — never a failure mode. An
  // unreadable store degrades to "resolve everything live", not to a lost chain.
  let disk: Record<string, TokenMetaCacheEntry> = {}
  try { disk = await loadTokenMetaCache() } catch { disk = {} }
  const meta = new Map<string, TokenMetaCacheEntry>()
  const missing: string[] = []
  for (const c of contracts) {
    const hit = disk[key(c)]
    if (hit) meta.set(c.toLowerCase(), hit)
    else missing.push(c)
  }
  if (missing.length === 0) return { meta, error: null }

  let error: string | null = null
  try {
    const payload = missing.map((c, i) => ({
      jsonrpc: '2.0', id: i + 1,
      method: 'alchemy_getTokenMetadata',
      params: [c]
    }))
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000)
    })
    if (!res.ok) {
      error = `HTTP ${res.status}`
    } else {
      const json = await res.json() as Array<{
        id?: number
        result?: { name: string | null; symbol: string | null; decimals: number | null; logo: string | null } | null
        error?: { message?: string }
      }>
      const rows = Array.isArray(json) ? json : []
      if (rows.length === 0) error = 'empty metadata response'
      let changed = false
      const at = Date.now()
      for (const row of rows) {
        // JSON-RPC batch responses may arrive in any order. Match on the request
        // id so balances never inherit another contract's symbol/decimals/logo.
        if (typeof row.id !== 'number') continue
        const contract = missing[row.id - 1]
        if (!contract) continue
        if (row.error || !row.result) {
          error ??= row.error?.message ?? 'metadata unavailable'
          continue
        }
        const entry: TokenMetaCacheEntry = {
          name: row.result.name ?? 'Unknown Token',
          // '' is a RESOLVED answer meaning "this contract exposes no symbol".
          // Cached like any other so the dead lookup is never repeated.
          symbol: row.result.symbol ?? '',
          decimals: row.result.decimals ?? 18,
          logo: row.result.logo ?? null,
          at,
        }
        disk[key(contract)] = entry
        meta.set(contract.toLowerCase(), entry)
        changed = true
      }
      if (changed) try { saveTokenMetaCache(pruneTokenMeta(disk)) } catch { /* cache write is best-effort */ }
    }
  } catch (e) {
    error = String(e)
  }
  return { meta, error }
}

// Immutable entries never expire, so bound the file by count instead: keep the
// most recently resolved. Well past any real wallet's holdings.
const TOKEN_META_MAX = 5_000

function pruneTokenMeta(map: Record<string, TokenMetaCacheEntry>): Record<string, TokenMetaCacheEntry> {
  const keys = Object.keys(map)
  if (keys.length <= TOKEN_META_MAX) return map
  const keep = keys
    .sort((a, b) => (map[b]?.at ?? 0) - (map[a]?.at ?? 0))
    .slice(0, TOKEN_META_MAX)
  return Object.fromEntries(keep.map(k => [k, map[k]]))
}

/**
 * Moralis chain hex for the built-in chains Moralis actually indexes.
 *
 * This is the SECOND source for tokens and NFTs, and the reason Monad's assets
 * survived the Alchemy outage that emptied every other EVM chain: Monad's NFTs
 * were already coming from Moralis, on a separate key and a separate quota.
 *
 * Note what this is NOT: reading holdings "directly on-chain". Monad's TOKEN
 * list is a plain RPC `balanceOf` sweep, but only over KNOWN_MONAD_TOKENS — a
 * hand-maintained list. A stock RPC node cannot answer "which ERC-20s does this
 * address hold", so that approach can never discover an unknown holding and is
 * useless as a general fallback. An indexer is the only thing that can.
 *
 * Deliberately partial: Moralis rejects blast/zora/worldchain/soneium/apechain/
 * abstract/robinhood ("chain must be a valid enum value"), so those chains have
 * no second source and still surface the outage in the UI.
 */
const MORALIS_CHAIN_HEX: Record<string, string> = {
  ethereum: '0x1', base: '0x2105', polygon: '0x89', arbitrum: '0xa4b1',
  optimism: '0xa', avalanche: '0xa86a', gnosis: '0x64', ronin: '0x7e4',
}

interface MoralisErc20Row {
  token_address: string
  symbol: string | null
  name: string | null
  logo: string | null
  decimals: number | null
  balance: string
  possible_spam?: boolean
}

/**
 * Whole token list for one chain from Moralis — balances AND metadata in a
 * single call, so it replaces both halves of the Alchemy path at once (which is
 * what makes it a usable fallback: the metadata batch is the step that fails).
 * `undefined` = the fallback itself failed; the caller keeps the Alchemy error.
 */
async function fetchMoralisTokensForChain(
  address: string,
  chain: typeof TOKEN_CHAINS[0],
  config: WalletConfig
): Promise<WalletToken[] | undefined> {
  // Testnet chains reuse their mainnet chain id, so an unguarded lookup here
  // would answer a Sepolia request with MAINNET holdings. Same landmine the
  // asset-import path has to dodge — no fallback on testnets.
  const hex = isTestnet(config) ? undefined : MORALIS_CHAIN_HEX[chain.id]
  if (!hex || !canMoralis(config)) return undefined
  try {
    const res = await moralisFetch(`${address}/erc20?chain=${hex}`, config, 15_000)
    if (!res.ok) {
      console.warn(`[TOKEN] ${chain.label} Moralis fallback HTTP ${res.status}`)
      return undefined
    }
    const rows = await res.json() as MoralisErc20Row[]
    if (!Array.isArray(rows)) return undefined
    const tokens = rows
      // Moralis flags known airdrop spam itself. Our own spam-filter still runs
      // downstream; this just avoids importing a pile of junk on the way in.
      .filter(r => !r.possible_spam && r.symbol && r.balance && r.balance !== '0')
      .map(r => {
        const decimals = r.decimals ?? 18
        return {
          contractAddress: r.token_address,
          name: r.name || 'Unknown Token',
          symbol: r.symbol as string,
          decimals,
          balance: humanBalance(r.balance, decimals),
          rawBalance: BigInt(r.balance).toString(),
          usdValue: null,
          nativeEquivalent: null,
          nativeSymbol: NATIVE_SYMBOL[chain.id] ?? 'ETH',
          logoUri: normalizeImageUrl(r.logo),
          chain: chain.id,
          chainLabel: chain.label,
          chainColor: chain.color,
        }
      })
    console.log(`[TOKEN] ${chain.label} Moralis fallback recovered ${tokens.length} tokens`)
    return tokens
  } catch (e) {
    console.warn(`[TOKEN] ${chain.label} Moralis fallback failed: ${String(e)}`)
    return undefined
  }
}

/**
 * Tier 3: read the chain directly (onchain-tokens.ts) — keyless public RPC plus
 * Multicall3, so it has no quota to exhaust. Covers what Moralis will not,
 * notably Abstract/Robinhood/Soneium/ApeChain/Zora/Blast, whose RPCs happen to
 * allow the Transfer-log sweep that discovery needs.
 */
async function fetchOnchainTokensForChain(
  address: string,
  chain: typeof TOKEN_CHAINS[0],
  config: WalletConfig
): Promise<WalletToken[] | undefined> {
  // PUBLIC_RPCS are mainnet endpoints and the on-disk candidate caches are keyed
  // by a chain id that testnets reuse — same collision the Moralis tier dodges.
  if (isTestnet(config)) return undefined
  const rows = await fetchOnchainTokens(chain.id, address, config)
  if (!rows) return undefined
  return rows.map(r => ({
    contractAddress: r.contractAddress,
    name: r.name,
    symbol: r.symbol,
    decimals: r.decimals,
    balance: humanBalance(r.rawBalance, r.decimals),
    rawBalance: r.rawBalance,
    usdValue: null,
    nativeEquivalent: null,
    nativeSymbol: NATIVE_SYMBOL[chain.id] ?? 'ETH',
    logoUri: null,   // enrichWithPrices fills this from DexScreener
    chain: chain.id,
    chainLabel: chain.label,
    chainColor: chain.color,
  }))
}

async function fetchTokensForChain(
  address: string,
  chain: typeof TOKEN_CHAINS[0],
  config: WalletConfig
): Promise<ChainTokenResult> {
  const url = rpcUrl(chain.network, config)
  // Alchemy could not answer — walk down the tiers: Moralis (indexer, keyed but
  // a separate quota), then the chain itself (keyless, no quota at all).
  const viaFallbacks = async (why: string): Promise<ChainTokenResult> => {
    const recovered = await fetchMoralisTokensForChain(address, chain, config)
      ?? await fetchOnchainTokensForChain(address, chain, config)
    return recovered
      ? { chain, tokens: recovered, error: null }
      : { chain, tokens: [], error: why }
  }
  try {
    // Shared, coalesced alchemy_getTokenBalances (alchemy-cache.ts) — reuses the
    // same call the balance fetcher makes for its token count on mount.
    const balances = await getTokenBalancesResult(chain.network, address, config)
    const nonZero = balances.balances.slice(0, 100)
    // An empty list is only trustworthy when the provider actually answered.
    if (nonZero.length === 0) {
      return balances.failed ? viaFallbacks('balance lookup unavailable') : { chain, tokens: [], error: null }
    }

    const { meta, error } = await fetchTokenMetadata(chain.network, nonZero.map(t => t.contractAddress), url)

    const tokens = nonZero.map(t => {
      const m = meta.get(t.contractAddress.toLowerCase()) ?? null
      const decimals = m?.decimals ?? 18
      const balance  = humanBalance(t.tokenBalance, decimals)
      // Only the REAL metadata logo here. The TrustWallet fallback is a guessed
      // URL that 404s for most tokens, so it's applied LAST in enrichWithPrices —
      // after the DexScreener image — otherwise it preempts a real logo (this is
      // what hid PIXL, which has no Alchemy logo but does have a DexScreener one).
      const alchemyLogo = normalizeImageUrl(m?.logo ?? null)
      return {
        contractAddress: t.contractAddress,
        name:     m?.name || 'Unknown Token',
        symbol:   m?.symbol || '???',
        decimals,
        balance,
        rawBalance: BigInt(t.tokenBalance).toString(),
        usdValue: null,
        nativeEquivalent: null,
        nativeSymbol: NATIVE_SYMBOL[chain.id] ?? 'ETH',
        logoUri: alchemyLogo,
        chain:      chain.id,
        chainLabel: chain.label,
        chainColor: chain.color
      }
    }).filter(t => t.symbol !== '???')

    // Only report an error when it actually cost the user holdings — a partial
    // batch that still resolved every token the wallet holds is not a failure.
    const dropped = nonZero.length - tokens.length
    if (error && dropped > 0) {
      // Balances survived (cache or live) but they cannot be NAMED, so the list
      // would render short or empty. Moralis carries metadata inline, and the
      // on-chain tier reads symbol/name/decimals off the contract itself, so
      // either can rebuild the whole chain.
      const recovered = await fetchMoralisTokensForChain(address, chain, config)
        ?? await fetchOnchainTokensForChain(address, chain, config)
      if (recovered) return { chain, tokens: recovered, error: null }
      return { chain, tokens, error }
    }
    return { chain, tokens, error: null }
  } catch (e) {
    return viaFallbacks(String(e))
  }
}

// ─── Solana SPL tokens via Helius DAS API ─────────────────────────────────────

interface HeliusFungibleItem {
  id: string
  interface: string
  content?: { metadata?: { name?: string; symbol?: string }; links?: { image?: string } }
  token_info?: { balance?: number; decimals?: number; symbol?: string }
}

async function fetchSolanaTokens(address: string, config: WalletConfig): Promise<WalletToken[]> {
  try {
    const res = await fetch(heliusRpcUrl(config), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 'spl-tokens', method: 'getAssetsByOwner',
        params: { ownerAddress: address, page: 1, limit: 200, displayOptions: { showFungible: true, showNativeBalance: false } }
      }),
      signal: AbortSignal.timeout(15_000)
    })
    if (!res.ok) return []

    const json = await res.json() as { result?: { items?: HeliusFungibleItem[] } }
    return (json.result?.items ?? [])
      .filter(item => (item.interface === 'FungibleToken' || item.interface === 'FungibleAsset') && (item.token_info?.balance ?? 0) > 0)
      .map(item => {
        const decimals = item.token_info?.decimals ?? 0
        const balance  = item.token_info?.balance ?? 0
        const symbol   = item.token_info?.symbol ?? item.content?.metadata?.symbol ?? '???'
        const name     = item.content?.metadata?.name ?? symbol
        return {
          contractAddress: item.id,
          name, symbol, decimals,
          balance: humanBalanceDecimal(balance, decimals),
          // DAS reports token_info.balance already in base units.
          rawBalance: BigInt(Math.round(balance)).toString(),
          usdValue: null,
          nativeEquivalent: null,
          nativeSymbol: 'SOL',
          logoUri: normalizeImageUrl(item.content?.links?.image ?? null),
          chain: 'solana', chainLabel: 'Solana', chainColor: '#9945FF'
        }
      })
      .filter(t => t.symbol !== '???')
  } catch { return [] }
}

// ─── Solana NFTs via Helius DAS API ───────────────────────────────────────────

interface HeliusNftItem {
  id: string
  interface: string
  content?: {
    metadata?: { name?: string; description?: string; attributes?: Array<{ trait_type?: string; value?: unknown }> }
    links?: { image?: string; animation_url?: string }
    files?: Array<{ uri?: string; cdn_uri?: string; mime?: string }>
  }
  grouping?: Array<{ group_key: string; group_value: string; collection_metadata?: { name?: string } }>
  compression?: { compressed?: boolean }
}

async function fetchSolanaNFTs(address: string, config: WalletConfig): Promise<WalletCollectible[]> {
  if (!address) return []
  try {
    const res = await fetch(heliusRpcUrl(config), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 'sol-nfts', method: 'getAssetsByOwner',
        params: {
          ownerAddress: address, page: 1, limit: 1000,
          displayOptions: { showFungible: false, showCollectionMetadata: true }
        }
      }),
      signal: AbortSignal.timeout(15_000)
    })
    if (!res.ok) {
      console.error(`[NFT] Solana Helius HTTP ${res.status}`)
      return []
    }

    const json = await res.json() as { result?: { items?: HeliusNftItem[] } }
    const items = (json.result?.items ?? [])
      .filter(item => item.interface !== 'FungibleToken' && item.interface !== 'FungibleAsset')

    console.log(`[NFT] Solana: found ${items.length} NFTs via Helius`)

    return items.map(item => {
      const meta = item.content?.metadata ?? {}
      const collection = item.grouping?.find(g => g.group_key === 'collection')
      const imageFile = item.content?.files?.find(f => f.mime?.startsWith('image/'))
      const animFile  = item.content?.files?.find(f => f.mime?.startsWith('video/') || f.mime?.startsWith('model/'))
      const image = normalizeImageUrl(
        item.content?.links?.image ?? imageFile?.cdn_uri ?? imageFile?.uri ?? null
      )
      const animationUrl = normalizeImageUrl(
        item.content?.links?.animation_url ?? animFile?.cdn_uri ?? animFile?.uri ?? null
      )
      return {
        id: `solana:${item.id}`,
        name: meta.name ?? 'Unnamed',
        description: meta.description ?? null,
        image,
        thumbnailUrl: normalizeImageUrl(imageFile?.cdn_uri ?? null),
        imageSources: [...new Set([item.content?.links?.image,...(item.content?.files ?? []).filter(f=>f.mime?.startsWith('image/')).flatMap(f=>[f.cdn_uri,f.uri])].flatMap(value=>nftUriCandidates(value)))],
        animationUrl,
        collectionName: collection?.collection_metadata?.name ?? null,
        chain: 'solana', chainLabel: 'Solana', chainColor: '#9945FF',
        tokenId: item.id,
        contractAddress: collection?.group_value ?? item.id,
        contractType: item.compression?.compressed ? 'cNFT' : 'NFT',
        traits: (Array.isArray(meta.attributes) ? meta.attributes : [])
          .filter(a => a?.trait_type != null && a?.value != null)
          .map(a => ({ trait_type: String(a.trait_type), value: String(a.value) }))
      } satisfies WalletCollectible
    })
  } catch (e) {
    console.error('[NFT] Solana Helius fetch failed:', e)
    return []
  }
}

// ─── Cardano native assets via Blockfrost ────────────────────────────────────

interface CardanoAssetMetadata {
  asset_name?: string | null
  quantity?: string
  onchain_metadata?: ({ name?: string; image?: string } & Record<string, unknown>) | null
  metadata?: { name?: string; ticker?: string; logo?: string; decimals?: number } | null
}

function isCardanoNft(meta: CardanoAssetMetadata | null): boolean {
  const label = meta?.asset_name?.slice(0,8).toLowerCase()
  if (['000643b0','0014df10','001bc280'].includes(label ?? '')) return false
  if (label === '000de140') return true
  // A registry decimal value is an explicit fungible-token signal, including 0.
  if (Number.isInteger(meta?.metadata?.decimals) && (meta?.metadata?.decimals ?? -1) >= 0) return false
  if (meta?.quantity === '1') return true
  // Name/description alone are common on fungible assets too. Require media
  // or trait fields before treating a multi-edition CIP-25 asset as an NFT.
  const onchain = meta?.onchain_metadata
  return !!(onchain && (onchain.image || onchain.attributes || onchain.traits || onchain.files))
}

async function mapCardanoAssets<T>(
  assets: Array<{ unit: string; quantity: string }>,
  mapper: (asset: { unit: string; quantity: string }, meta: CardanoAssetMetadata | null) => Promise<T | null>,
  config: WalletConfig
): Promise<T[]> {
  const results: Array<T | null> = new Array(assets.length).fill(null)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(6, assets.length) }, async () => {
    while (next < assets.length) {
      const index = next++
      const asset = assets[index]
      try {
        const response = await blockfrostFetch(`assets/${asset.unit}`, config, 8_000)
        const meta = response.ok ? await response.json() as CardanoAssetMetadata : null
        results[index] = await mapper(asset, meta)
      } catch {
        // A metadata outage must not erase a holding; classify it as a token
        // with unknown decimals until metadata becomes available again.
        try { results[index] = await mapper(asset, null) } catch { /* malformed asset */ }
      }
    }
  }))
  return results.filter((result): result is T => result !== null)
}

export async function fetchCardanoTokens(address: string, config: WalletConfig): Promise<WalletToken[]> {
  if (!address) return []
  try {
    const addrRes = await blockfrostFetch(`addresses/${address}`, config, 12_000)
    if (!addrRes.ok) return []

    const addrJson = await addrRes.json() as { amount?: Array<{ unit: string; quantity: string }> }
    const nativeAssets = (addrJson.amount ?? []).filter(a => a.unit !== 'lovelace')
    if (nativeAssets.length === 0) return []

    return mapCardanoAssets(nativeAssets, async (a, mj) => {
          if (isCardanoNft(mj)) return null

          // Decimals live in the off-chain token registry (Blockfrost `metadata`).
          // Cardano native assets are raw integers on-chain, so WITHOUT this a
          // 6-decimal token like USDCx shows its raw quantity (2,877,060 vs 2.877)
          // and every USD/price calc is off by 10^decimals. Default 0 (most NFTs
          // / unregistered tokens are genuinely 0-decimal).
          const decimalsKnown = Number.isInteger(mj?.metadata?.decimals) && (mj?.metadata?.decimals ?? -1) >= 0
          const decimals = decimalsKnown ? mj!.metadata!.decimals! : 0
          const rawName = mj?.onchain_metadata?.name ?? mj?.metadata?.name ?? mj?.asset_name ?? null
          const name    = rawName ? decodeAssetName(rawName) : a.unit.slice(0, 8) + '…'
          // Prefer the registry ticker (e.g. "USDCx") for the symbol; fall back to
          // the (possibly truncated) name.
          const ticker  = mj?.metadata?.ticker?.trim()
          const symbol  = ticker || (name.length <= 10 ? name : name.slice(0, 8) + '…')
          const logo    = mj?.onchain_metadata?.image
            ? normalizeImageUrl(mj.onchain_metadata.image as string)
            : mj?.metadata?.logo
              ? `data:image/png;base64,${mj.metadata.logo}`
              : null

          return {
            contractAddress: a.unit,
            name, symbol,
            decimals, decimalsKnown,
            balance: humanBalance(a.quantity, decimals),
            // Blockfrost quantities are already base units (decimal string).
            rawBalance: a.quantity,
            usdValue: null, nativeEquivalent: null, nativeSymbol: 'ADA',
            logoUri: logo,
            chain: 'cardano', chainLabel: 'Cardano', chainColor: '#2A7DEA'
          }
    }, config)
  } catch { return [] }
}

export async function fetchCardanoProgrammableTokens(address: string, config: WalletConfig): Promise<{ tokens: WalletToken[]; error: string | null }> {
  const discovery = await cachedCip113Holdings(address)
  if (discovery.error) return { tokens: [], error: `Programmable tokens: ${discovery.error}` }
  const byUnit = new Map(discovery.holdings.map(h => [h.unit, h]))
  const tokens = await mapCardanoAssets(discovery.holdings.map(h => ({ unit: h.unit, quantity: h.rawBalance })), async (a, metadata) => {
    const decimalsKnown = Number.isInteger(metadata?.metadata?.decimals) && (metadata?.metadata?.decimals ?? -1) >= 0
    const decimals = decimalsKnown ? metadata!.metadata!.decimals! : 0
    const rawName = metadata?.onchain_metadata?.name ?? metadata?.metadata?.name ?? metadata?.asset_name ?? null
    const name = rawName ? decodeAssetName(rawName) : a.unit.slice(0, 8) + '…'
    const symbol = metadata?.metadata?.ticker?.trim() || (name.length <= 10 ? name : name.slice(0, 8) + '…')
    return {
      contractAddress: a.unit, name, symbol, decimals, decimalsKnown, balance: humanBalance(a.quantity, decimals), rawBalance: a.quantity,
      usdValue: null, nativeEquivalent: null, nativeSymbol: 'ADA', chain: 'cardano', chainLabel: 'Cardano', chainColor: '#2A7DEA',
      logoUri: metadata?.onchain_metadata?.image ? normalizeImageUrl(metadata.onchain_metadata.image as string)
        : metadata?.metadata?.logo ? `data:image/png;base64,${metadata.metadata.logo}` : null,
      source: 'cip113' as const, programmable: byUnit.get(a.unit)!.details,
    }
  }, config)
  return { tokens, error: null }
}

function decodeAssetName(raw: string): string {
  if (/^[0-9a-f]+$/i.test(raw) && raw.length % 2 === 0) {
    try {
      const decoded = Buffer.from(raw, 'hex').toString('utf8')
      if (/^[\x20-\x7E]+$/.test(decoded)) return decoded
    } catch { /* fallback */ }
  }
  return raw
}

// ─── Price enrichment ─────────────────────────────────────────────────────────

async function enrichWithPrices(tokens: WalletToken[]): Promise<WalletToken[]> {
  if (tokens.length === 0) return tokens

  const chains = [...new Set(tokens.map(t => t.chain))]

  // CoinGecko native prices via the shared cache (coalesced with the NFT-floor and
  // balance calls so the keyless endpoint isn't hit several times concurrently).
  const cgIds = [...new Set(chains.map(c => NATIVE_CG[c]).filter(Boolean))]
  const cgPrices = await getNativeUsd(cgIds)

  const getNativePrice = (chainId: string) => {
    const cgId = NATIVE_CG[chainId]
    return cgId ? (cgPrices[cgId] ?? 0) : 0
  }

  // DexScreener per chain (parallel)
  const dsPrices = new Map<string, DsResult>() // key: `chainId:address`
  await Promise.all(
    chains.map(async chainId => {
      const chainTokens = tokens.filter(t => t.chain === chainId)
      const addrs = chainTokens.map(t => t.contractAddress)
      const results = await fetchDexScreenerChain(chainId, addrs)
      for (const [addr, res] of results) {
        dsPrices.set(`${chainId}:${addr}`, res)
      }
    })
  )

  // DefiLlama backfill for chains with thin DexScreener coverage (Monad).
  // Only query ERC-20s (skip the native placeholder) still missing a price.
  await Promise.all(
    chains.filter(c => LLAMA_CHAIN[c]).map(async chainId => {
      const missing = tokens
        .filter(t => t.chain === chainId
          && t.contractAddress.toLowerCase() !== NATIVE_ADDR
          && !(dsPrices.get(`${chainId}:${t.contractAddress.toLowerCase()}`)?.priceUsd))
        .map(t => t.contractAddress)
      const llama = await fetchLlamaPrices(chainId, missing)
      for (const [addr, price] of llama) {
        const k = `${chainId}:${addr}`
        const existing = dsPrices.get(k)
        dsPrices.set(k, { priceUsd: price, imageUrl: existing?.imageUrl ?? null })
      }
    })
  )

  // Minswap backfill for Cardano assets DexScreener left without a price or image.
  const cardanoMissing = tokens.filter(t => {
    if (t.chain !== 'cardano') return false
    const ds = dsPrices.get(`cardano:${t.contractAddress.toLowerCase()}`)
    return !ds?.priceUsd || !ds.imageUrl
  })
  if (cardanoMissing.length > 0) {
    const minswap = await fetchMinswapTokens(cardanoMissing.map(t => t.contractAddress))
    for (const t of cardanoMissing) {
      const k = `cardano:${t.contractAddress.toLowerCase()}`
      const m = minswap.get(t.contractAddress.toLowerCase())
      if (!m) continue
      const existing = dsPrices.get(k)
      // Minswap prices a WHOLE token. When the registry had no decimals the
      // balance is the raw integer (decimals 0), so a token Minswap says is
      // divisible would be overvalued by 10^decimals — leave it unpriced.
      const priceUsable = t.decimalsKnown !== false || !m.decimals
      dsPrices.set(k, {
        priceUsd: existing?.priceUsd || (priceUsable ? m.priceUsd : 0),
        imageUrl: existing?.imageUrl ?? m.logo,
      })
    }
  }

  return tokens.map(t => {
    const key = `${t.chain}:${t.contractAddress.toLowerCase()}`
    const ds = dsPrices.get(key)
    const nativePriceUsd = getNativePrice(t.chain)
    // Native coins (0x0 placeholder) aren't on DexScreener — price them off the
    // chain's native CoinGecko price instead.
    const isNative = t.contractAddress.toLowerCase() === NATIVE_ADDR
    const tokenPriceUsd = isNative ? nativePriceUsd : (ds?.priceUsd ?? 0)

    const balNum  = parseBalance(t.balance)
    const totalUsd  = balNum * tokenPriceUsd
    const nativeEq  = nativePriceUsd > 0 ? totalUsd / nativePriceUsd : 0
    const sym = NATIVE_SYMBOL[t.chain] ?? ''

    // Custom (user-added) chains have NO price source — no CoinGecko native id
    // and no DexScreener slug — so a rendered zero there would read as
    // "worthless" instead of "unknown", and nativeEquivalent would render a
    // bare number with no symbol. Leave both null for those chains (the token
    // list and the portfolio total already handle null — that's what Testnet
    // Mode produces). Supported chains keep their existing zero-when-unpriced
    // behaviour.
    const hasPriceSource = (!!NATIVE_CG[t.chain] || !!DS_CHAIN[t.chain])
      && (t.source !== 'cip113' || (tokenPriceUsd > 0 && t.decimalsKnown !== false))

    return {
      ...t,
      usdValue: hasPriceSource ? totalUsd : null,
      nativeEquivalent: hasPriceSource ? `${nativeEq.toFixed(4)} ${sym}` : null,
      // Logo priority: real metadata logo (Alchemy/Cardano registry) → DexScreener
      // image (verified to exist) → TrustWallet (a guessed path that 404s for most
      // tokens, so it's the last resort). Preferring the guess over DexScreener is
      // what hid PIXL's icon.
      logoUri: t.logoUri ?? normalizeImageUrl(ds?.imageUrl ?? null) ?? trustWalletUrl(t.chain, t.contractAddress),
    }
  })
}

// ─── Monad tokens via direct RPC ─────────────────────────────────────────────

const MONAD_RPC = 'https://rpc.monad.xyz'
const MONAD_CHAIN = { id: 'monad', label: 'Monad', color: '#836EF9' }

const KNOWN_MONAD_TOKENS = [
  { address: '0x3bd359c1119da7da1d913d1c4d2b7c461115433a', name: 'Wrapped MON',  symbol: 'WMON',  decimals: 18 },
  { address: '0xee8c0e9f1bffb4eb878d8f15f368a02a35481242', name: 'Wrapped ETH',  symbol: 'WETH',  decimals: 18 },
  { address: '0xe7cd86e13ac4309349f30b3435a9d337750fc82d', name: 'USDT0',         symbol: 'USDT0', decimals: 6  },
  { address: '0x81a224f8a62f52bde942dbf23a56df77a10b7777', name: 'emonad',        symbol: 'EMO',   decimals: 18 },
  { address: '0xcf5a6076cfa32686c0df13abada2b40dec133f1d', name: 'shMON',         symbol: 'shMON', decimals: 18 },
  { address: '0x6131b5fae19ea4f9d964eac0408e4408b66337b5', name: 'Staked MON',    symbol: 'sMON',  decimals: 18 },
  { address: '0x01bff41798a0bcf287b996046ca68b395dbc1071', name: 'Tether Gold',   symbol: 'XAUt0', decimals: 6  },
] as const

async function monadRpcCall(method: string, params: unknown[]): Promise<unknown> {
  const res = await fetch(MONAD_RPC, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(10_000)
  })
  const json = await res.json() as { result?: unknown }
  return json.result
}

async function fetchMonadTokens(address: string): Promise<WalletToken[]> {
  const tokens: WalletToken[] = []
  try {
    // Native MON
    const balHex = await monadRpcCall('eth_getBalance', [address, 'latest']) as string | null
    if (balHex && balHex !== '0x0') {
      const mon = Number(BigInt(balHex)) / 1e18
      if (mon > 0) {
        tokens.push({
          contractAddress: '0x0000000000000000000000000000000000000000',
          name: 'Monad', symbol: 'MON', decimals: 18,
          balance: mon.toFixed(4),
          usdValue: null, nativeEquivalent: null, nativeSymbol: 'MON',
          logoUri: nativeChainLogo('monad'),
          chain: 'monad', chainLabel: 'Monad', chainColor: '#836EF9'
        })
      }
    }

    // Known ERC-20 tokens — balanceOf selector 0x70a08231
    const paddedAddr = address.toLowerCase().replace('0x', '').padStart(64, '0')
    const balOfData = `0x70a08231${paddedAddr}`

    const results = await Promise.all(
      KNOWN_MONAD_TOKENS.map(t =>
        monadRpcCall('eth_call', [{ to: t.address, data: balOfData }, 'latest'])
          .then(hex => ({ t, hex: hex as string | null }))
          .catch(() => ({ t, hex: null }))
      )
    )

    for (const { t, hex } of results) {
      if (!hex || hex === '0x' || hex === '0x' + '0'.repeat(64)) continue
      const raw = BigInt(hex)
      if (raw === 0n) continue
      const bal = Number(raw) / Math.pow(10, t.decimals)
      if (bal < 0.000001) continue
      tokens.push({
        contractAddress: t.address,
        name: t.name, symbol: t.symbol, decimals: t.decimals,
        balance: bal.toLocaleString('en-US', { maximumFractionDigits: 6 }),
        rawBalance: raw.toString(),
        usdValue: null, nativeEquivalent: null, nativeSymbol: 'MON',
        // Leave null — TrustWallet has no Monad assets. enrichWithPrices fills
        // this from the token's DexScreener image (same source ChainLens uses).
        logoUri: null,
        chain: 'monad', chainLabel: 'Monad', chainColor: '#836EF9'
      })
    }
  } catch (e) {
    console.error('[Monad] token fetch error:', e)
  }
  return tokens
}

// ─── Custom (user-added) chains ───────────────────────────────────────────────
// Two complementary sources, because arbitrary chains have no Alchemy/Moralis
// coverage:
//   1. Blockscout auto-detect — most new-chain explorers are Blockscout, and its
//      /api/v2 token-balances + nft endpoints need no key. Probed optimistically;
//      a non-Blockscout explorer just fails the fetch and yields nothing.
//   2. Manual ERC-20 imports (config.customTokens) — the universal fallback,
//      read with balanceOf against the chain's own RPC.
// The native coin is deliberately NOT listed as a token row: it already shows on
// the Networks tab, and the portfolio total sums networks + tokens + NFTs.

const ERC20_BALANCE_OF = '0x70a08231'

async function customRpcCall(rpcUrl: string, method: string, params: unknown[], timeoutMs = 10_000): Promise<unknown> {
  const res = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(timeoutMs)
  })
  if (!res.ok) throw new Error(`RPC HTTP ${res.status}`)
  const json = await res.json() as { result?: unknown; error?: { message?: string } }
  if (json.error) throw new Error(json.error.message ?? 'RPC error')
  return json.result
}

/** ERC-20 balanceOf via eth_call — the one call each imported token needs. */
async function erc20Balance(rpcUrl: string, contract: string, holder: string): Promise<bigint> {
  const padded = holder.toLowerCase().replace('0x', '').padStart(64, '0')
  const hex = await customRpcCall(rpcUrl, 'eth_call', [{ to: contract, data: `${ERC20_BALANCE_OF}${padded}` }, 'latest']) as string | null
  if (!hex || hex === '0x') return 0n
  return BigInt(hex)
}

interface BlockscoutTokenBalance {
  value: string
  token?: {
    address?: string
    name?: string | null
    symbol?: string | null
    decimals?: string | null
    type?: string | null
    icon_url?: string | null
  }
}

/** Blockscout ERC-20 balances. Returns [] for any non-Blockscout explorer. */
async function fetchBlockscoutTokens(chain: ChainDef, address: string): Promise<WalletToken[]> {
  if (!chain.blockscoutUrl) return []
  try {
    const res = await fetch(`${chain.blockscoutUrl}/api/v2/addresses/${address}/token-balances`, {
      signal: AbortSignal.timeout(12_000)
    })
    if (!res.ok) return []
    const json = await res.json() as BlockscoutTokenBalance[]
    if (!Array.isArray(json)) return []
    return json.flatMap(entry => {
      const t = entry.token
      // ERC-20 only — 721/1155 holdings surface on the Collectibles tab instead.
      if (!t?.address || (t.type && t.type !== 'ERC-20')) return []
      const decimals = Number(t.decimals ?? 18)
      if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) return []
      let raw: bigint
      try { raw = BigInt(entry.value) } catch { return [] }
      if (raw === 0n) return []
      const symbol = (t.symbol ?? '').trim()
      if (!symbol) return []
      return [{
        contractAddress: t.address.toLowerCase(),
        name: (t.name ?? '').trim() || symbol,
        symbol,
        decimals,
        balance: humanBalance(`0x${raw.toString(16)}`, decimals),
        rawBalance: raw.toString(),
        usdValue: null,
        nativeEquivalent: null,
        nativeSymbol: chain.nativeSymbol,
        logoUri: normalizeImageUrl(t.icon_url ?? null),
        chain: chain.id,
        chainLabel: chain.name,
        chainColor: chain.color
      } satisfies WalletToken]
    })
  } catch {
    return []
  }
}

/**
 * Every EVM network an asset can be imported on — the built-ins plus the
 * user-added ones. Mirrors custom-chains.ts's importableChainIds(), but returns
 * the ChainDefs because the resolve/fetch paths need an RPC URL, not just an id.
 *
 * Deliberately the MAINNET set even in Testnet Mode: a stored import records
 * only the chain id, and the testnet defs reuse mainnet ids, so reading it
 * against a testnet RPC would attribute a Sepolia holding to Ethereum. Imports
 * are blocked in Testnet Mode for the same reason (see assertImportableChain).
 */
function importableChains(config: WalletConfig): ChainDef[] {
  return [...EVM_CHAINS, ...customChainDefs(config)]
}

/** Group imported assets by chain id — one RPC pass per chain, not per asset. */
function byChainId<T extends { chain: string }>(imports: T[]): Map<string, T[]> {
  const map = new Map<string, T[]>()
  for (const item of imports) {
    const list = map.get(item.chain)
    if (list) list.push(item)
    else map.set(item.chain, [item])
  }
  return map
}

/** Manually imported ERC-20s for one custom chain (metadata already persisted). */
async function fetchImportedTokens(
  chain: ChainDef,
  address: string,
  imports: CustomToken[],
  config: WalletConfig
): Promise<WalletToken[]> {
  if (imports.length === 0) return []
  const url = chain.rpcUrl(config)
  const results = await Promise.all(imports.map(async (t): Promise<WalletToken | null> => {
    try {
      const raw = await erc20Balance(url, t.contractAddress, address)
      if (raw === 0n) return null
      return {
        contractAddress: t.contractAddress,
        name: t.name,
        symbol: t.symbol,
        decimals: t.decimals,
        balance: humanBalance(`0x${raw.toString(16)}`, t.decimals),
        rawBalance: raw.toString(),
        usdValue: null,
        nativeEquivalent: null,
        nativeSymbol: chain.nativeSymbol,
        logoUri: null,
        chain: chain.id,
        chainLabel: chain.name,
        chainColor: chain.color
      } satisfies WalletToken
    } catch {
      return null
    }
  }))
  return results.filter((t): t is WalletToken => t !== null)
}

/**
 * Manually imported ERC-20s that live on a BUILT-IN chain.
 *
 * Those chains already have an auto-detect source (Alchemy / Moralis), so this
 * is purely the fallback for what the indexer missed — a fresh deploy, a
 * thin-liquidity pair, anything Alchemy hasn't picked up yet. The caller dedupes
 * against the auto-detected rows before merging, so a token both sources return
 * still renders once.
 */
async function fetchImportedBuiltinTokens(address: string, config: WalletConfig): Promise<WalletToken[]> {
  const imports = config.customTokens ?? []
  if (imports.length === 0 || !address) return []
  const mine = byChainId(imports)
  const perChain = await Promise.all(
    EVM_CHAINS.filter(c => mine.has(c.id))
      .map(chain => fetchImportedTokens(chain, address, mine.get(chain.id)!, config))
  )
  return perChain.flat()
}

/** Manually imported NFTs that live on a BUILT-IN chain. Deduped by the caller. */
async function fetchImportedBuiltinNfts(address: string, config: WalletConfig): Promise<WalletCollectible[]> {
  const imports = config.customNfts ?? []
  if (imports.length === 0 || !address) return []
  const mine = byChainId(imports)
  const perChain = await Promise.all(
    EVM_CHAINS.filter(c => mine.has(c.id))
      .map(chain => fetchImportedNfts(chain, address, mine.get(chain.id)!, config))
  )
  return perChain.flat()
}

/** All tokens across every custom chain — auto-detected plus manually imported. */
async function fetchCustomChainTokens(address: string, config: WalletConfig): Promise<WalletToken[]> {
  const chains = customChainDefs(config)
  if (chains.length === 0 || !address) return []
  const imports = config.customTokens ?? []

  const perChain = await Promise.all(chains.map(async chain => {
    const mine = imports.filter(t => t.chain === chain.id)
    const [auto, manual] = await Promise.all([
      fetchBlockscoutTokens(chain, address),
      fetchImportedTokens(chain, address, mine, config)
    ])
    // A manual import of a token Blockscout already found would render twice.
    const seen = new Set(auto.map(t => t.contractAddress.toLowerCase()))
    return [...auto, ...manual.filter(t => !seen.has(t.contractAddress.toLowerCase()))]
  }))
  return perChain.flat()
}

interface BlockscoutNftItem {
  id?: string | null
  token_type?: string | null
  /** ERC-1155 editions held of this id; absent for ERC-721. */
  value?: string | null
  image_url?: string | null
  animation_url?: string | null
  metadata?: { name?: string; description?: string; image?: string; animation_url?: string; attributes?: unknown[] } | null
  token?: { address?: string; name?: string | null; type?: string | null } | null
}

/** Blockscout NFT holdings for one custom chain. [] for non-Blockscout explorers. */
async function fetchCustomChainNftsFor(chain: ChainDef, address: string): Promise<WalletCollectible[]> {
  if (!chain.blockscoutUrl) return []
  try {
    const res = await fetch(
      `${chain.blockscoutUrl}/api/v2/addresses/${address}/nft?type=ERC-721%2CERC-1155`,
      { signal: AbortSignal.timeout(15_000) }
    )
    if (!res.ok) return []
    const json = await res.json() as { items?: BlockscoutNftItem[] }
    const items = Array.isArray(json.items) ? json.items : []
    return items.flatMap(nft => {
      const contract = nft.token?.address
      const tokenId = nft.id
      if (!contract || tokenId == null) return []
      const meta = nft.metadata ?? {}
      const attrs = Array.isArray(meta.attributes) ? meta.attributes : []
      return [{
        id: `${chain.id}:${contract.toLowerCase()}:${tokenId}`,
        name: meta.name ?? `#${tokenId}`,
        description: meta.description ?? null,
        image: normalizeImageUrl(nft.image_url ?? meta.image ?? null),
        animationUrl: normalizeImageUrl(nft.animation_url ?? meta.animation_url ?? null),
        collectionName: nft.token?.name ?? null,
        chain: chain.id,
        chainLabel: chain.name,
        chainColor: chain.color,
        tokenId: String(tokenId),
        contractAddress: contract.toLowerCase(),
        contractType: nft.token_type ?? nft.token?.type ?? 'ERC-721',
        quantity: nft.value ?? undefined,
        traits: attrs
          .filter((a): a is Record<string, unknown> => a != null && typeof a === 'object')
          .filter(a => a['trait_type'] != null && a['value'] != null)
          .map(a => ({ trait_type: String(a['trait_type']), value: String(a['value']) }))
      } satisfies WalletCollectible]
    })
  } catch {
    return []
  }
}

// ─── Manually imported NFTs on custom chains ──────────────────────────────────
// The ERC-721/1155 equivalent of fetchImportedTokens: for explorers with no
// usable API, the user pastes a contract (+ token id) and we read ownership and
// metadata straight off the chain's RPC. Only the identity is persisted, so
// metadata is re-resolved every fetch (reveals show up) and ownership is
// re-checked (a sold NFT disappears).

const SEL = {
  supportsInterface:   '0x01ffc9a7',
  ownerOf:             '0x6352211e',
  tokenURI:            '0xc87b56dd',
  uri:                 '0x0e89341c',
  balanceOf1155:       '0x00fdd58e',  // balanceOf(address,uint256)
  balanceOf721:        '0x70a08231',  // balanceOf(address)
  tokenOfOwnerByIndex: '0x2f745c59',
  name:                '0x06fdde03',
} as const

const IFACE_ERC721  = '80ac58cd'
const IFACE_ERC1155 = 'd9b67a26'

/** uint256 → a bare 32-byte hex word (no 0x), for hand-built calldata. */
function hexWord(v: bigint): string {
  return v.toString(16).padStart(64, '0')
}

/** address → a bare 32-byte hex word (no 0x). */
function addrWord(a: string): string {
  return a.toLowerCase().replace('0x', '').padStart(64, '0')
}

async function ethCall(rpcUrl: string, to: string, data: string, timeoutMs = 10_000): Promise<string> {
  try {
    const r = await customRpcCall(rpcUrl, 'eth_call', [{ to, data }, 'latest'], timeoutMs)
    return typeof r === 'string' ? r : '0x'
  } catch {
    return '0x'
  }
}

/** ERC-165 probe. Contracts predating it simply return '0x' → false. */
async function supportsInterface(rpcUrl: string, contract: string, iface: string): Promise<boolean> {
  const hex = await ethCall(rpcUrl, contract, `${SEL.supportsInterface}${iface.padEnd(64, '0')}`)
  if (!hex || hex === '0x') return false
  try { return BigInt(hex) === 1n } catch { return false }
}

/** Resolve a metadata URI to something fetchable (ipfs/ar/data/https). */
function resolveMetadataUri(uri: string): string | null {
  const u = uri.trim()
  if (!u) return null
  if (u.startsWith('data:'))   return u
  return nftUriCandidates(u)[0] ?? null
}

interface NftMetadata {
  [key: string]: unknown
  name?: string
  description?: string
  image?: string
  image_url?: string
  animation_url?: string
  attributes?: unknown[]
}

/** Fetch + parse a token's metadata JSON. Handles data: URIs (incl. base64). */
async function fetchNftMetadata(uri: string): Promise<NftMetadata | null> {
  const resolved = resolveMetadataUri(uri)
  if (!resolved) return null
  try {
    if (resolved.startsWith('data:')) {
      const comma = resolved.indexOf(',')
      if (comma < 0) return null
      const payload = resolved.slice(comma + 1)
      const isB64 = /;base64/i.test(resolved.slice(0, comma))
      const text = isB64 ? Buffer.from(payload, 'base64').toString('utf8') : decodeURIComponent(payload)
      return JSON.parse(text) as NftMetadata
    }
    // Retry alternate gateways for the SAME document; never guess token paths.
    for (const url of nftUriCandidates(uri).slice(0,3)) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(3_500) })
        if (!res.ok) { await res.body?.cancel(); continue }
        if (Number(res.headers.get('content-length')) > 1_048_576) { await res.body?.cancel(); continue }
        const reader=res.body?.getReader(); if (!reader) continue
        let size=0; const parts: Uint8Array[]=[]
        try {
          for (;;) { const {done,value}=await reader.read(); if (done) break; size+=value.length; if (size>1_048_576) throw new Error('Metadata too large'); parts.push(value) }
        } finally { await reader.cancel().catch(()=>{}) }
        const bytes=new Uint8Array(size); let offset=0; for (const part of parts) { bytes.set(part,offset); offset+=part.length }
        const meta: unknown=JSON.parse(new TextDecoder().decode(bytes))
        if (meta && typeof meta==='object' && !Array.isArray(meta)) return meta as NftMetadata
      } catch { /* try next exact-content gateway */ }
    }
    return null
  } catch {
    return null
  }
}

/** Read a token's metadata URI (721 tokenURI / 1155 uri, with {id} expansion). */
async function nftTokenUri(
  rpcUrl: string, contract: string, tokenId: bigint, type: 'ERC-721' | 'ERC-1155'
): Promise<string> {
  const sel = type === 'ERC-1155' ? SEL.uri : SEL.tokenURI
  const raw = decodeAbiString(await ethCall(rpcUrl, contract, `${sel}${hexWord(tokenId)}`))
  // ERC-1155 URIs may embed the {id} placeholder — spec says 64-char lowercase hex.
  return raw.replace(/\{id\}/g, hexWord(tokenId))
}

/** How many editions of an ERC-1155 id `holder` owns. null when unreadable. */
async function erc1155Balance(
  rpcUrl: string, contract: string, tokenId: bigint, holder: string
): Promise<bigint | null> {
  const hex = await ethCall(rpcUrl, contract, `${SEL.balanceOf1155}${addrWord(holder)}${hexWord(tokenId)}`)
  if (!hex || hex === '0x') return null
  try { return BigInt(hex) } catch { return null }
}

/** True when `holder` currently owns this token. */
async function ownsNft(
  rpcUrl: string, contract: string, tokenId: bigint, type: 'ERC-721' | 'ERC-1155', holder: string
): Promise<boolean> {
  if (type === 'ERC-1155') {
    const hex = await ethCall(rpcUrl, contract, `${SEL.balanceOf1155}${addrWord(holder)}${hexWord(tokenId)}`)
    if (!hex || hex === '0x') return false
    try { return BigInt(hex) > 0n } catch { return false }
  }
  const hex = await ethCall(rpcUrl, contract, `${SEL.ownerOf}${hexWord(tokenId)}`)
  if (!hex || hex === '0x') return false
  try {
    // ownerOf returns an address right-aligned in a 32-byte word.
    return BigInt(hex) === BigInt(holder.toLowerCase())
  } catch { return false }
}

/** Turn on-chain metadata into the shape the Collectibles tab renders. */
function toCollectible(
  chain: ChainDef, contract: string, tokenId: string,
  type: 'ERC-721' | 'ERC-1155', meta: NftMetadata | null, collectionName: string | null,
  quantity?: string
): WalletCollectible {
  const attrs = Array.isArray(meta?.attributes) ? meta!.attributes : []
  return {
    id: `${chain.id}:${contract.toLowerCase()}:${tokenId}`,
    name: meta?.name ?? `#${tokenId}`,
    description: meta?.description ?? null,
    image: meta ? nftMetadataImages(meta)[0] ?? null : null,
    imageSources: meta ? nftMetadataImages(meta) : [],
    animationUrl: normalizeImageUrl(meta?.animation_url ?? null),
    collectionName,
    chain: chain.id,
    chainLabel: chain.name,
    chainColor: chain.color,
    tokenId,
    contractAddress: contract.toLowerCase(),
    contractType: type,
    quantity,
    traits: attrs
      .filter((a): a is Record<string, unknown> => a != null && typeof a === 'object')
      .filter(a => a['trait_type'] != null && a['value'] != null)
      .map(a => ({ trait_type: String(a['trait_type']), value: String(a['value']) }))
  }
}

/** Imported NFTs for one custom chain — ownership re-checked, metadata refreshed. */
async function fetchImportedNfts(
  chain: ChainDef, address: string, imports: CustomNft[], config: WalletConfig
): Promise<WalletCollectible[]> {
  if (imports.length === 0) return []
  const url = chain.rpcUrl(config)
  const results = await Promise.all(imports.map(async (n): Promise<WalletCollectible | null> => {
    try {
      const tokenId = BigInt(n.tokenId)
      if (!(await ownsNft(url, n.contractAddress, tokenId, n.type, address))) return null
      const [uri, collectionName, quantity] = await Promise.all([
        nftTokenUri(url, n.contractAddress, tokenId, n.type),
        ethCall(url, n.contractAddress, SEL.name).then(decodeAbiString).catch(() => ''),
        // 1155s can hold several editions of one id. Rides the same Promise.all
        // as the metadata reads, so it costs no extra latency.
        n.type === 'ERC-1155' ? erc1155Balance(url, n.contractAddress, tokenId, address) : Promise.resolve(null),
      ])
      const meta = uri ? await fetchNftMetadata(uri) : null
      return toCollectible(
        chain, n.contractAddress, n.tokenId, n.type, meta, collectionName || null,
        quantity != null ? quantity.toString() : undefined
      )
    } catch {
      return null
    }
  }))
  return results.filter((n): n is WalletCollectible => n !== null)
}

/**
 * Preview an NFT for the import form WITHOUT saving: detect 721 vs 1155, verify
 * this wallet owns it, and resolve the image so the user sees the actual artwork
 * before committing. Throws with a readable reason when it can't.
 *
 * `tokenId` may be omitted for ERC-721 collections implementing the (optional)
 * Enumerable extension — then the wallet's own tokens are listed for picking.
 */
export async function resolveCustomNft(
  chainId: string, contractAddress: string, tokenId: string | undefined,
  holder: string, config: WalletConfig
): Promise<{
  type: 'ERC-721' | 'ERC-1155'
  collectionName: string | null
  owned: Array<{ tokenId: string; name: string; image: string | null }>
}> {
  const chain = importableChains(config).find(c => c.id === chainId)
  if (!chain) throw new Error('Unknown network')
  const url = chain.rpcUrl(config)
  const contract = contractAddress.toLowerCase()

  const [is721, is1155] = await Promise.all([
    supportsInterface(url, contract, IFACE_ERC721),
    supportsInterface(url, contract, IFACE_ERC1155),
  ])
  // ERC-165 is optional on older 721s: fall back to probing tokenURI/ownerOf.
  let type: 'ERC-721' | 'ERC-1155' | null = is1155 ? 'ERC-1155' : is721 ? 'ERC-721' : null
  if (!type) {
    const probe = await ethCall(url, contract, `${SEL.ownerOf}${hexWord(BigInt(tokenId ?? '1'))}`)
    if (probe && probe !== '0x') type = 'ERC-721'
  }
  if (!type) throw new Error('That address does not look like an NFT collection on this network')

  const collectionName = (await ethCall(url, contract, SEL.name).then(decodeAbiString).catch(() => '')) || null

  const previewFor = async (id: string) => {
    const uri = await nftTokenUri(url, contract, BigInt(id), type!)
    const meta = uri ? await fetchNftMetadata(uri) : null
    return {
      tokenId: id,
      name: meta?.name ?? `#${id}`,
      image: normalizeImageUrl(meta?.image ?? meta?.image_url ?? null),
    }
  }

  // Explicit token id — verify ownership and preview just that one.
  if (tokenId != null && tokenId !== '') {
    if (!/^[0-9]{1,78}$/.test(tokenId)) throw new Error('Token ID must be a whole number')
    if (!(await ownsNft(url, contract, BigInt(tokenId), type, holder))) {
      throw new Error('This wallet does not own that token ID')
    }
    return { type, collectionName, owned: [await previewFor(tokenId)] }
  }

  // No token id: ERC-1155 has no way to enumerate a holder's ids on-chain.
  if (type === 'ERC-1155') throw new Error('Enter the token ID for an ERC-1155 NFT')

  // ERC-721 Enumerable — list the wallet's own tokens so the user can pick.
  const balHex = await ethCall(url, contract, `${SEL.balanceOf721}${addrWord(holder)}`)
  let balance = 0n
  try { balance = balHex && balHex !== '0x' ? BigInt(balHex) : 0n } catch { balance = 0n }
  if (balance === 0n) throw new Error('This wallet holds nothing from that collection')

  // Cap the scan — a whale wallet shouldn't fire hundreds of calls into the form.
  const take = Number(balance > 20n ? 20n : balance)
  const ids = await Promise.all(
    Array.from({ length: take }, (_, i) =>
      ethCall(url, contract, `${SEL.tokenOfOwnerByIndex}${addrWord(holder)}${hexWord(BigInt(i))}`)
    )
  )
  const found = ids
    .filter(h => h && h !== '0x')
    .map(h => { try { return BigInt(h).toString() } catch { return null } })
    .filter((s): s is string => s !== null)

  if (found.length === 0) {
    throw new Error('That collection can’t list your tokens — enter a token ID instead')
  }
  return { type, collectionName, owned: await Promise.all(found.map(previewFor)) }
}

/** NFTs across every custom chain — Blockscout auto-detect plus manual imports. */
async function fetchCustomChainNfts(address: string, config: WalletConfig): Promise<WalletCollectible[]> {
  const chains = customChainDefs(config)
  if (chains.length === 0 || !address) return []
  const imports = config.customNfts ?? []

  const perChain = await Promise.all(chains.map(async chain => {
    const mine = imports.filter(n => n.chain === chain.id)
    const [auto, manual] = await Promise.all([
      fetchCustomChainNftsFor(chain, address),
      fetchImportedNfts(chain, address, mine, config)
    ])
    // Blockscout may already list an imported NFT — don't render it twice.
    const seen = new Set(auto.map(n => n.id))
    return [...auto, ...manual.filter(n => !seen.has(n.id))]
  }))
  return perChain.flat()
}

/**
 * Resolve an ERC-20's metadata for the import form: name/symbol/decimals via
 * eth_call, plus the holder's balance so the user can confirm it's the right
 * contract before saving. Throws when the address isn't an ERC-20 on this chain.
 */
export async function resolveCustomToken(
  chainId: string,
  contractAddress: string,
  holder: string,
  config: WalletConfig
): Promise<{ name: string; symbol: string; decimals: number; balance: string }> {
  const chain = importableChains(config).find(c => c.id === chainId)
  if (!chain) throw new Error('Unknown network')
  const url = chain.rpcUrl(config)
  const contract = contractAddress.toLowerCase()

  // name() / symbol() / decimals() selectors
  const call = (data: string) => customRpcCall(url, 'eth_call', [{ to: contract, data }, 'latest'])
    .then(r => (typeof r === 'string' ? r : '0x'))
    .catch(() => '0x')
  const [nameHex, symbolHex, decimalsHex] = await Promise.all([
    call('0x06fdde03'), call('0x95d89b41'), call('0x313ce567')
  ])

  const decimals = decimalsHex && decimalsHex !== '0x' ? Number(BigInt(decimalsHex)) : NaN
  const symbol = decodeAbiString(symbolHex)
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36 || !symbol) {
    throw new Error('That address does not look like an ERC-20 token on this network')
  }
  const raw = await erc20Balance(url, contract, holder).catch(() => 0n)
  return {
    name: decodeAbiString(nameHex) || symbol,
    symbol,
    decimals,
    balance: humanBalance(`0x${raw.toString(16)}`, decimals)
  }
}

/**
 * Decode an eth_call string return. Handles both the ABI-encoded dynamic string
 * (offset + length + data) and the legacy fixed bytes32 some older tokens use.
 */
function decodeAbiString(hex: string): string {
  if (!hex || hex === '0x') return ''
  const body = hex.slice(2)
  const toUtf8 = (h: string) => {
    const bytes = h.match(/.{1,2}/g) ?? []
    return Buffer.from(bytes.map(b => parseInt(b, 16))).toString('utf8')
  }
  // Trailing NULs are bytes32 padding; any OTHER control byte means the decode
  // was wrong (e.g. we read length bytes as text), so reject the whole string.
  const clean = (s: string) => {
    const t = s.replace(/\u0000+$/, '').trim()
    return [...t].some(ch => ch.charCodeAt(0) < 0x20) ? '' : t
  }
  // Dynamic string: [32-byte offset][32-byte length][data...]
  if (body.length >= 128) {
    try {
      const len = Number(BigInt(`0x${body.slice(64, 128)}`))
      // The real bound is the response itself (the body.length check below); this
      // cap only rejects a bogus/hostile length field. It must stay generous:
      // tokenURI often returns a long IPFS path or a fully on-chain base64 SVG
      // of many KB, and a small cap silently drops the metadata.
      if (len > 0 && len <= 2_000_000 && body.length >= 128 + len * 2) {
        const s = clean(toUtf8(body.slice(128, 128 + len * 2)))
        if (s) return s
      }
    } catch { /* fall through to bytes32 */ }
  }
  return clean(toUtf8(body.slice(0, 64)))
}

// ─── Tron TRC-20 tokens via the TRON HTTP API ─────────────────────────────────

const TRON_CHAIN = { id: 'tron', label: 'Tron', color: '#EB0029' }

// Curated major TRC-20 tokens — like KNOWN_MONAD_TOKENS, balances are read via
// balanceOf since the TRON node has no "all token balances" call. USDT-TRC20 is by
// far the most-held; the rest cover the common DeFi/utility set.
const KNOWN_TRC20_TOKENS = [
  { address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', name: 'Tether USD',  symbol: 'USDT', decimals: 6  },
  { address: 'TEkxiTehnzSmSe2XqrBj4w32RUN966rdz8', name: 'USD Coin',    symbol: 'USDC', decimals: 6  },
  { address: 'TPYmHEhy5n8TCEfYGqW2rPxsghSfzghPDn', name: 'Decentralized USD', symbol: 'USDD', decimals: 18 },
  { address: 'TCFLL5dx5ZJdKnWuesXxi1VPwjLVmWZZy9', name: 'JUST',        symbol: 'JST',  decimals: 18 },
  { address: 'TLa2f6VPqDgRE67v1736s7bJ8Ray5wYjU7', name: 'WINkLink',    symbol: 'WIN',  decimals: 6  },
  { address: 'TSSMHYeV2uE9qYH95DqyoCuNCzEL1NvU3S', name: 'SUN',         symbol: 'SUN',  decimals: 18 },
  { address: 'TAFjULxiVgT4qWk6UZwjqwZXTSaGaqnVp4', name: 'BitTorrent',  symbol: 'BTT',  decimals: 18 },
] as const

async function fetchTronTokens(address: string, config: WalletConfig): Promise<WalletToken[]> {
  const tokens: WalletToken[] = []
  try {
    // Native TRX (proxy/Alchemy → keyless TronGrid fallback)
    const acc = await tronApiPost<{ balance?: number }>('wallet/getaccount', { address, visible: true }, config, 10_000).catch(() => null)
    if (acc) {
      const trx = (acc?.balance ?? 0) / 1e6
      if (trx > 0) {
        tokens.push({
          contractAddress: NATIVE_ADDR,
          name: 'Tron', symbol: 'TRX', decimals: 6,
          balance: trx.toLocaleString('en-US', { maximumFractionDigits: 6 }),
          usdValue: null, nativeEquivalent: null, nativeSymbol: 'TRX',
          logoUri: nativeChainLogo('tron'),
          chain: TRON_CHAIN.id, chainLabel: TRON_CHAIN.label, chainColor: TRON_CHAIN.color
        })
      }
    }

    // Known TRC-20 tokens — balanceOf(address)
    const param = tronAddrParam(address)
    const results = await Promise.all(
      KNOWN_TRC20_TOKENS.map(t =>
        tronConstantCall(t.address, address, 'balanceOf(address)', param, config)
          .then(hex => ({ t, hex }))
          .catch(() => ({ t, hex: null as string | null }))
      )
    )
    for (const { t, hex } of results) {
      if (!hex) continue
      let raw: bigint
      try { raw = BigInt('0x' + hex.slice(-64)) } catch { continue }
      if (raw === 0n) continue
      const bal = Number(raw) / Math.pow(10, t.decimals)
      if (bal < 0.000001) continue
      tokens.push({
        contractAddress: t.address,
        name: t.name, symbol: t.symbol, decimals: t.decimals,
        balance: bal.toLocaleString('en-US', { maximumFractionDigits: 6 }),
        rawBalance: raw.toString(),
        usdValue: null, nativeEquivalent: null, nativeSymbol: 'TRX',
        logoUri: null,   // enrichWithPrices backfills from DexScreener
        chain: TRON_CHAIN.id, chainLabel: TRON_CHAIN.label, chainColor: TRON_CHAIN.color
      })
    }
  } catch (e) {
    console.error('[Tron] token fetch error:', e)
  }
  return tokens
}

// ─── Public API ──────────────────────────────────────────────────────────────

export interface AllAddresses {
  evm: string
  solana?: string
  cardano?: string
  cardanoStake?: string     // stake1… — keys the Midnight DUST-generation status lookup
  tron?: string
  agw?: string   // resolved Abstract Global Wallet (override ?? auto-derive); null/absent = derive
  bitcoinTaproot?: string   // Ordinals/Runes/BRC-20 live on the Taproot (bc1p) address
}

// ─── Bitcoin fungible tokens (Runes + BRC-20) via Ordiscan ────────────────────
// Runes/BRC-20 live on the Taproot (bc1p) address (same as inscriptions). The
// address/runes endpoint returns only {name, balance(raw)}, so each rune's
// decimals/symbol come from a per-rune detail call (capped). BRC-20 amounts are
// already human-decimal strings per the standard (no divisibility applied).
async function fetchBitcoinTokens(taprootAddress: string | undefined, config: WalletConfig): Promise<WalletToken[]> {
  if (!taprootAddress || !canOrdiscan(config)) return []
  const btcMeta = { chain: 'bitcoin', chainLabel: 'Bitcoin', chainColor: '#F7931A', nativeSymbol: 'BTC' } as const
  const out: WalletToken[] = []

  // ── Runes ──
  try {
    const res = await ordinalsFetch(`address/${taprootAddress}/runes`, config, 12_000)
    if (res.ok) {
      const json = await res.json() as { data?: Array<{ name: string; balance: string }> }
      const runes = (json.data ?? []).slice(0, 30)
      const details = await Promise.all(runes.map(async r => {
        try {
          const d = await ordinalsFetch(`rune/${encodeURIComponent(r.name)}`, config, 10_000)
          if (!d.ok) return null
          const j = await d.json() as { data?: { decimals?: number; symbol?: string; formatted_name?: string } }
          return j.data ?? null
        } catch { return null }
      }))
      runes.forEach((r, i) => {
        const d = details[i]
        const decimals = d?.decimals ?? 0
        out.push({
          ...btcMeta,
          contractAddress: `rune:${r.name}`,
          name: d?.formatted_name || r.name,
          symbol: d?.symbol || r.name,
          decimals,
          balance: humanBalance(r.balance, decimals),
          usdValue: null, nativeEquivalent: null, logoUri: null,
        })
      })
    } else {
      console.error(`[TOKEN] Runes HTTP ${res.status}`)
    }
  } catch (e) {
    console.error('[TOKEN] Runes fetch failed:', e instanceof Error ? e.message : e)
  }

  // ── BRC-20 (amounts already human-decimal; degrade gracefully on field drift) ──
  try {
    const res = await ordinalsFetch(`address/${taprootAddress}/brc20`, config, 12_000)
    if (res.ok) {
      const json = await res.json() as { data?: Array<Record<string, unknown>> }
      for (const b of (json.data ?? [])) {
        const tick = (b.tick ?? b.ticker ?? b.name) as string | undefined
        if (!tick) continue
        const bal = String(b.overall_balance ?? b.balance ?? b.available_balance ?? '0')
        out.push({
          ...btcMeta,
          contractAddress: `brc20:${tick}`,
          name: tick.toUpperCase(),
          symbol: tick.toUpperCase(),
          decimals: 0,
          balance: bal,
          usdValue: null, nativeEquivalent: null, logoUri: null,
        })
      }
    } else {
      console.error(`[TOKEN] BRC-20 HTTP ${res.status}`)
    }
  } catch (e) {
    console.error('[TOKEN] BRC-20 fetch failed:', e instanceof Error ? e.message : e)
  }

  console.log(`[TOKEN] Bitcoin: ${out.length} runes/BRC-20 tokens`)
  return out
}

export async function fetchAllTokens(
  addresses: AllAddresses,
  config: WalletConfig
): Promise<TokensResult> {
  try {
    // Privacy Mode: the hidden mainnet chains' tokens must not leak into the
    // filtered view. The one asset shown is the wallet's Midnight DUST — the
    // fee resource accruing to its mn_dust identity (non-transferable, so no
    // USD value; balance mirrors the official DUST dashboard's currentCapacity).
    if (isPrivacy(config)) {
      const dust = await fetchDustStatus(addresses.cardanoStake).catch(() => null)
      const tokens: WalletToken[] = dust ? [{
        contractAddress: 'midnight-dust',
        name: 'DUST · Midnight fee resource',
        symbol: 'DUST',
        decimals: 15,
        balance: dust.dust.toLocaleString('en-US', { maximumFractionDigits: 3 }),
        usdValue: null,             // non-transferable — has no market price
        nativeEquivalent: null,
        nativeSymbol: 'NIGHT',
        // Official DUST mark (from the Midnight DUST dashboard), inlined as a
        // data URI — the source URL is a hashed Next.js asset that churns on
        // their deploys, and inlining works offline on every target.
        logoUri: 'data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iNDIiIGhlaWdodD0iNDMiIHZpZXdCb3g9IjAgMCA0MiA0MyIgZmlsbD0ibm9uZSIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj4KPHBhdGggZD0iTTIwLjk5OTcgNDJDOS42Nzc4NiA0MiAwLjUgMzIuODIyMyAwLjUgMjEuNUMwLjUgMTAuMTc3NyA5LjY3Nzg2IDEgMjAuOTk5NyAxQzMyLjMyMTQgMSA0MS41IDEwLjE3ODQgNDEuNSAyMS41QzQxLjUgMzIuODIxNiAzMi4zMjE0IDQyIDIwLjk5OTcgNDJaTTIwLjk5OTcgNC43ODAzMUMxMS43OCA0Ljc4MDMxIDQuMjc5NzMgMTIuMjgwNSA0LjI3OTczIDIxLjVDNC4yNzk3MyAzMC43MTk1IDExLjc4IDM4LjIxOTYgMjAuOTk5NyAzOC4yMTk2QzMwLjIxOTMgMzguMjE5NiAzNy43MTk2IDMwLjcxOTUgMzcuNzE5NiAyMS41QzM3LjcxOTYgMTIuMjgwNSAzMC4yMTkzIDQuNzgwMzEgMjAuOTk5NyA0Ljc4MDMxWiIgZmlsbD0id2hpdGUiLz4KPHBhdGggZD0iTTI5LjIyOTIgMjQuODg5QzI4Ljc5NjkgMjUuODc2OCAyOC4xOTA4IDI2LjczNjkgMjcuNDExNCAyNy40N0MyNi42MzIxIDI4LjIwMzEgMjUuNzIxNCAyOC43NjY1IDI0LjY3OTUgMjkuMTU5NkMyMy42Mzc2IDI5LjU1MzUgMjIuNDk5MSAyOS43NSAyMS4yNjQ4IDI5Ljc1SDIwLjg5NjVWMjUuODE5M0gyMS44MjkxQzIyLjY1NzMgMjUuODE5MyAyMy4zODQxIDI1LjY1MTggMjQuMDA4OCAyNS4zMTYxQzI0LjYzMzQgMjQuOTgwNSAyNS4xMjAzIDI0LjQ5NDQgMjUuNDY4OCAyMy44NTY1QzI1LjgxNzMgMjMuMjE4NSAyNS45OTE5IDIyLjQ2NjMgMjUuOTkxOSAyMS41OTgzQzI1Ljk5MTkgMjAuNzMwNSAyNS44MjA5IDE5Ljk1NzYgMjUuNDc4OCAxOS4zMjA0QzI1LjEzNjYgMTguNjgyNCAyNC42NTMzIDE4LjE5MjcgMjQuMDI4NiAxNy44NTA3QzIzLjQwNDEgMTcuNTA4NiAyMi42NzA5IDE3LjMzNzYgMjEuODI5MSAxNy4zMzc2SDIwLjg5NjVWMTMuNDA2OUgyMS4zMTA5QzIyLjUzMDQgMTMuNDA2OSAyMy42NjEgMTMuNjA3MSAyNC43MDI5IDE0LjAwODZDMjUuNzQ0OSAxNC40MDk2IDI2LjY1MTMgMTQuOTc3NCAyNy40MjM1IDE1LjcxMDRDMjguMTk1IDE2LjQ0MzUgMjguNzk2OSAxNy4zMDc4IDI5LjIyOTIgMTguMzAyOEMyOS42NjE1IDE5LjI5ODQgMjkuODc3MiAyMC4zODk4IDI5Ljg3NzIgMjEuNTc4NEMyOS44NzcyIDIyLjc2NzEgMjkuNjYwNyAyMy45MDEyIDI5LjIyOTIgMjQuODg5WiIgZmlsbD0id2hpdGUiLz4KPHBhdGggZD0iTTE4LjYyMSAxNy4zMzg5SDE0LjY4OTVWMTMuNDA4MUgxOC42MjFWMTcuMzM4OVoiIGZpbGw9IndoaXRlIi8+CjxwYXRoIGQ9Ik0xOC42MjEgMjMuNTQ0OUgxNC42ODk1VjE5LjYxNDJIMTguNjIxVjIzLjU0NDlaIiBmaWxsPSJ3aGl0ZSIvPgo8cGF0aCBkPSJNMjAuOTk4IDI5Ljc1MkgxNC42ODk1VjI1LjgyMTNIMjAuOTk4VjI5Ljc1MloiIGZpbGw9IndoaXRlIi8+Cjwvc3ZnPgo=',
        chain: 'midnight',
        chainLabel: 'Midnight',
        chainColor: '#7C3AED',
      }] : []
      return { tokens, fetchedAt: Date.now(), error: null }
    }
    const testnet = isTestnet(config)
    // The AGW address is resolved by the caller (override ?? on-chain link). We
    // never derive a counterfactual address here — only fetch what was resolved.
    const agwAddress = testnet ? null : (addresses.agw ?? null)
    const tokenChains = testnet ? TESTNET_TOKEN_CHAINS : TOKEN_CHAINS

    // Testnet Mode gates: Helius (Solana), Blockfrost (Cardano), MONAD_RPCS
    // (Monad), and Ordiscan (runes/BRC-20) are mainnet-scoped, so those sources
    // are skipped. TRC-20s keep working — tronApiPost targets Shasta itself.
    // Per-source timing — the slowest source here gates the portfolio header
    // (see the matching instrumentation in balance-fetcher.fetchAllBalances).
    const timings: Array<[string, number]> = []
    const timed = <T,>(label: string, p: Promise<T>): Promise<T> => {
      const start = Date.now()
      return p.finally(() => { timings.push([label, Date.now() - start]) })
    }
    const tTokens = Date.now()
    const [evmResults, solanaTokens, cardanoTokens, monadTokens, tronTokens, bitcoinTokens, customTokens, importedTokens, programmableResult] = await Promise.all([
      Promise.all(tokenChains.map(chain => timed(chain.id, fetchTokensForChain(addresses.evm, chain, config)))),
      (addresses.solana && !testnet)  ? timed('solana', fetchSolanaTokens(addresses.solana,   config)) : Promise.resolve([] as WalletToken[]),
      (addresses.cardano && !testnet) ? timed('cardano', fetchCardanoTokens(addresses.cardano, config)) : Promise.resolve([] as WalletToken[]),
      testnet ? Promise.resolve([] as WalletToken[]) : timed('monad', fetchMonadTokens(addresses.evm)),
      addresses.tron    ? timed('tron', fetchTronTokens(addresses.tron, config))        : Promise.resolve([] as WalletToken[]),
      testnet ? Promise.resolve([] as WalletToken[]) : timed('bitcoin', fetchBitcoinTokens(addresses.bitcoinTaproot, config)),
      // User-added networks: Blockscout auto-detect + manual ERC-20 imports.
      testnet ? Promise.resolve([] as WalletToken[]) : timed('custom', fetchCustomChainTokens(addresses.evm, config)),
      // Manual imports on a BUILT-IN chain — the fallback for what Alchemy missed.
      testnet ? Promise.resolve([] as WalletToken[]) : timed('imported', fetchImportedBuiltinTokens(addresses.evm, config)),
      (addresses.cardano && !testnet) ? timed('cardano-programmable', fetchCardanoProgrammableTokens(addresses.cardano, config))
        : Promise.resolve({ tokens: [] as WalletToken[], error: null }),
    ])
    timings.sort((a, b) => b[1] - a[1])
    console.log(`[TOKEN] all sources in ${Date.now() - tTokens}ms — slowest: ${timings.slice(0, 6).map(([l, ms]) => `${l} ${ms}ms`).join(', ')}`)

    // Fetch Abstract tokens from the AGW smart account if it differs from the EOA,
    // tagging each so the UI can badge it as living in the smart wallet.
    const abstractChainCfg = tokenChains.find(c => c.id === 'abstract')!
    const agwTokens = (agwAddress && agwAddress.toLowerCase() !== addresses.evm.toLowerCase() && abstractChainCfg)
      ? (await fetchTokensForChain(agwAddress, abstractChainCfg, config)).tokens.map(t => ({ ...t, source: 'agw' as const }))
      : []

    const auto = [...evmResults.flatMap(r => r.tokens), ...agwTokens, ...solanaTokens, ...cardanoTokens, ...programmableResult.tokens, ...monadTokens, ...tronTokens, ...bitcoinTokens, ...customTokens]
    // A built-in chain's indexer usually DOES list an imported token — appending
    // it again would render the holding twice and double it in the portfolio
    // total. Only what auto-detect actually missed gets added.
    const tokenKeyOf = (t: WalletToken) => `${t.chain}:${t.contractAddress.toLowerCase()}`
    const autoTokenKeys = new Set(auto.map(tokenKeyOf))
    // Arc's system USDC ERC-20 is the native balance seen through a second
    // interface — the native row already carries it, so listing it would double
    // the holding in the portfolio total.
    const raw = [...auto, ...importedTokens.filter(t => !autoTokenKeys.has(tokenKeyOf(t)))]
      .filter(t => !(t.chain === 'arc' && t.contractAddress.toLowerCase() === ARC_USDC_MIRROR))
    // No price enrichment on testnets — DexScreener/DefiLlama/CoinGecko index
    // mainnet contracts, so a testnet address could collide with an unrelated
    // mainnet token and show a bogus USD value.
    const tEnrich = Date.now()
    const enriched = testnet ? raw : await enrichWithPrices(raw)
    if (!testnet) console.log(`[TOKEN] price enrichment in ${Date.now() - tEnrich}ms (${raw.length} tokens)`)
    // Spam flagging runs AFTER price enrichment — a positive USD value is the
    // false-positive guardrail (see spam-filter.ts). Tokens the user imported by
    // hand are exempt: they asked for them, and custom chains have no price
    // source, so the guardrail can't save them from a false positive.
    const imported = new Set((config.customTokens ?? []).map(t => `${t.chain}:${t.contractAddress.toLowerCase()}`))
    const tokens = enriched.map(t =>
      (!imported.has(`${t.chain}:${t.contractAddress.toLowerCase()}`) && isSuspectedSpamToken(t))
        ? { ...t, suspectedSpam: true }
        : t
    )
    tokens.sort((a, b) => (b.usdValue ?? 0) - (a.usdValue ?? 0) || a.symbol.localeCompare(b.symbol))
    // A chain that failed must not read as "you hold nothing there". Report it
    // so the empty state can say why instead of the flatly wrong "No tokens
    // found across all chains" (which is what a spent Alchemy quota looked like).
    const chainErrors: Record<string, string> = {}
    if (programmableResult.error) chainErrors.cardano = programmableResult.error
    for (const r of evmResults) if (r.error) chainErrors[r.chain.id] = r.error
    const failed = Object.keys(chainErrors)
    if (failed.length) console.warn(`[TOKEN] ${failed.length} chain(s) failed: ${failed.join(', ')}`)
    return {
      tokens,
      fetchedAt: Date.now(),
      error: failed.length ? `${failed.length} network${failed.length > 1 ? 's' : ''} unavailable` : null,
      chainErrors: failed.length ? chainErrors : undefined,
    }
  } catch (e) {
    return { tokens: [], fetchedAt: Date.now(), error: String(e) }
  }
}

// ─── Cardano NFT fetch ───────────────────────────────────────────────────────

function resolveCardanoImage(meta: Record<string, unknown>): string | null {
  return nftMetadataImages((meta.onchain_metadata ?? {}) as Record<string, unknown>)[0] ?? null
}

export async function fetchCardanoNFTs(
  address: string,
  config: WalletConfig
): Promise<WalletCollectible[]> {
  if (!address) return []
  try {
    const addrRes = await blockfrostFetch(`addresses/${address}`, config, 12_000)
    if (!addrRes.ok) return []

    const addrData = await addrRes.json() as {
      stake_address?: string
      amount?: Array<{ unit: string; quantity: string }>
    }

    // Collect assets from stake account (more complete) + direct address amount
    let assets: Array<{ unit: string; quantity: string }> = []

    if (addrData.stake_address) {
      try {
        for (let page = 1; ; page++) {
          const stakeRes = await blockfrostFetch(
            `accounts/${addrData.stake_address}/addresses/assets?count=100&page=${page}`,
            config, 12_000
          )
          if (!stakeRes.ok) break
          const batch = await stakeRes.json() as Array<{ unit: string; quantity: string }>
          assets.push(...batch)
          if (batch.length < 100) break
        }
      } catch { /* fall through to direct */ }
    }

    // Merge direct address assets not already in stake list
    const stakeUnits = new Set(assets.map(a => a.unit))
    for (const a of addrData.amount ?? []) {
      if (a.unit !== 'lovelace' && !stakeUnits.has(a.unit)) {
        assets.push(a)
      }
    }

    let nativeAssets = assets.filter(a => a.unit !== 'lovelace')
    const directUnits = new Set((addrData.amount ?? []).map(a => a.unit))
    const directAmounts = new Map((addrData.amount ?? []).map(a => [a.unit, a.quantity]))
    let programmablePolicies = new Set<string>()
    let ownershipUnverified = false
    if (nativeAssets.some(a => !directUnits.has(a.unit))) {
      const programmable = await cachedCip113Holdings(address)
      if (programmable.error) ownershipUnverified = true
      else {
        // Programmable assets belong in Tokens for now, not in the generic NFT send path.
        const programmableUnits = new Set(programmable.holdings.map(h => h.unit))
        programmablePolicies = new Set(programmable.registryPolicies ?? programmable.holdings.map(h => h.unit.slice(0, 56)))
        nativeAssets = nativeAssets.flatMap(a => !programmableUnits.has(a.unit) ? [a]
          : directAmounts.has(a.unit) ? [{ ...a, quantity: directAmounts.get(a.unit)! }] : [])
      }
    }
    if (nativeAssets.length === 0) return []

    const nfts = await mapCardanoAssets(nativeAssets, async (a, assetMeta): Promise<WalletCollectible | null> => {
          if (!isCardanoNft(assetMeta)) return null
          const meta = assetMeta as Record<string, unknown>

          const onchain = (meta.onchain_metadata ?? {}) as Record<string, unknown>
          const registry = (meta.metadata ?? {}) as Record<string, unknown>

          let name = nftMetadataText(onchain.name ?? registry.name) || null
          if (Array.isArray(name)) name = name.join('')
          if (typeof name !== 'string' || !name) {
            // Decode hex asset_name
            const hexName = (meta.asset_name as string | null) ?? ''
            try {
              const decoded = Buffer.from(hexName, 'hex').toString('utf8')
              name = /^[\x20-\x7E]+$/.test(decoded) ? decoded : hexName.slice(0, 16)
            } catch {
              name = hexName.slice(0, 16) || a.unit.slice(56, 72)
            }
          }

          const collection = (onchain.collection ?? onchain.project ?? registry.name ?? null) as string | null
          const image = resolveCardanoImage(meta)

          // Traits from CIP-25 attributes or top-level keys
          const rawAttrs = onchain.attributes ?? onchain.traits ?? null
          const traits: Array<{ trait_type: string; value: string }> = []
          if (rawAttrs && typeof rawAttrs === 'object' && !Array.isArray(rawAttrs)) {
            for (const [k, v] of Object.entries(rawAttrs as Record<string, unknown>)) {
              if (v != null) traits.push({ trait_type: k, value: String(v) })
            }
          } else if (Array.isArray(rawAttrs)) {
            for (const a of rawAttrs) {
              if (a && typeof a === 'object' && 'trait_type' in a && 'value' in a) {
                traits.push({ trait_type: String(a.trait_type), value: String(a.value) })
              }
            }
          }

          return {
            id: `cardano:${a.unit}`,
            name: String(name),
            description: (onchain.description as string | null) ?? null,
            image,
            imageSources: nftMetadataImages(onchain),
            animationUrl: null,
            collectionName: collection ? String(collection) : null,
            chain: 'cardano',
            chainLabel: 'Cardano',
            chainColor: '#2A7DEA',
            tokenId: a.unit.slice(56),
            contractAddress: a.unit.slice(0, 56),
            contractType: 'CIP25',
            traits,
            ...(ownershipUnverified && !directUnits.has(a.unit)
              ? { readOnlyReason: 'Ownership could not be checked for this stake-account holding. Refresh before sending.' }
              : programmablePolicies.has(a.unit.slice(0, 56)) && !directUnits.has(a.unit)
                ? { readOnlyReason: 'This programmable-policy holding is not supported by the ordinary NFT send flow.' } : {}),
          }
    }, config)
    console.log(`[NFT] Cardano: returning ${nfts.length} NFTs`)
    return nfts
  } catch { return [] }
}

// ─── Bitcoin Ordinals (inscriptions) via Ordiscan ─────────────────────────────
// Inscriptions live on the Taproot (bc1p) address. Ordiscan serves the content at
// ordiscan.com/content/{id}; image/* inscriptions render directly.
async function fetchBitcoinOrdinals(taprootAddress: string | undefined, config: WalletConfig): Promise<WalletCollectible[]> {
  if (!taprootAddress || !canOrdiscan(config)) return []
  try {
    const res = await ordinalsFetch(`address/${taprootAddress}/inscriptions`, config, 12_000)
    if (!res.ok) { console.error(`[NFT] Ordinals HTTP ${res.status}`); return [] }
    const json = await res.json() as {
      data?: Array<{ inscription_id: string; inscription_number: number; content_type?: string; content_url?: string; collection_slug?: string | null }>
    }
    const items = (json.data ?? []).map(o => {
      const content = o.content_url ?? `https://ordiscan.com/content/${o.inscription_id}`
      const isImage = (o.content_type ?? '').startsWith('image/')
      return {
        id: `bitcoin:ordinal:${o.inscription_id}`,
        name: `Inscription #${o.inscription_number}`,
        description: null,
        image: isImage ? content : null,
        animationUrl: null,
        collectionName: o.collection_slug ?? null,
        chain: 'bitcoin', chainLabel: 'Bitcoin', chainColor: '#F7931A',
        tokenId: String(o.inscription_number),
        contractAddress: o.inscription_id,
        contractType: 'inscription',
        traits: [],
      } satisfies WalletCollectible
    })
    console.log(`[NFT] Bitcoin: found ${items.length} inscriptions via Ordiscan`)
    return items
  } catch (e) {
    console.error('[NFT] Ordinals fetch failed:', e instanceof Error ? e.message : e)
    return []
  }
}

// ─── NFT fetch ────────────────────────────────────────────────────────────────

interface ChainNftResult {
  chain: typeof NFT_CHAINS[0]
  items: WalletCollectible[]
  error: string | null
}

interface AlchemyOwnedNft {
  tokenId: string
  /** ERC-1155 editions held of this id. Alchemy returns "1" for ERC-721. */
  balance?: string
  /** Alchemy's cached view of the token's metadata pointer. Compared against the
   *  chain in verifyNftMetadata() — when they disagree, Alchemy is stale. */
  tokenUri?: string
  contract: {
    address: string
    name: string | null
    tokenType: string
    openSeaMetadata?: { floorPrice?: number | null }
  }
  name: string | null
  description: string | null
  image?: {
    cachedUrl: string | null
    thumbnailUrl: string | null
    originalUrl: string | null
    pngUrl: string | null
  }
  animation?: {
    cachedUrl?: string | null
    originalUrl?: string | null
  }
  collection?: { name: string | null }
  raw?: {
    metadata?: {
      name?: string
      description?: string
      image?: string
      animation_url?: string
      attributes?: Array<{ trait_type?: string; value?: unknown }>
    }
  }
}

interface AlchemyOwnedNftsPage {
  ownedNfts?: AlchemyOwnedNft[]
  pageKey?: string
  error?: string
}

const ALCHEMY_NFT_PAGE_SIZE = 100
const ALCHEMY_NFT_MAX_PAGES = 10

function mapAlchemyNft(nft: AlchemyOwnedNft, chain: typeof NFT_CHAINS[0]): WalletCollectible {
  const raw = nft.raw?.metadata
  return {
    id: `${chain.id}:${nft.contract.address}:${nft.tokenId}`,
    name: nft.name ?? raw?.name ?? `#${nft.tokenId}`,
    description: nft.description ?? raw?.description ?? null,
    image: normalizeImageUrl(
      nft.image?.cachedUrl || nft.image?.pngUrl || nft.image?.originalUrl ||
      raw?.image || nft.image?.thumbnailUrl || null
    ),
    thumbnailUrl: normalizeImageUrl(nft.image?.thumbnailUrl || null),
    imageSources: [...new Set([
      nft.image?.cachedUrl,nft.image?.pngUrl,nft.image?.originalUrl,nft.image?.thumbnailUrl,
    ].flatMap(value=>nftUriCandidates(value)).concat(nftMetadataImages(raw ?? {},nft.tokenUri)))],
    animationUrl: normalizeImageUrl(
      nft.animation?.cachedUrl ?? nft.animation?.originalUrl ?? raw?.animation_url ?? null
    ),
    collectionName: nft.collection?.name ?? nft.contract.name ?? null,
    chain: chain.id, chainLabel: chain.label, chainColor: chain.color,
    tokenId: nft.tokenId,
    contractAddress: nft.contract.address,
    contractType: nft.contract.tokenType,
    // Only ERC-1155 can hold more than one edition of an id; anything else is a
    // 1-of-1 and leaves this undefined so the send UI defaults to 1.
    quantity: /1155/.test(nft.contract.tokenType) ? (nft.balance ?? '1') : undefined,
    // Spam/malformed NFTs sometimes return `attributes` as an object or string
    // instead of an array. Guard with Array.isArray — without it, .filter throws
    // and the whole chain's .map aborts, dropping every NFT on that chain.
    traits: (Array.isArray(raw?.attributes) ? raw.attributes : [])
      .filter(a => a?.trait_type != null && a?.value != null)
      .map(a => ({ trait_type: String(a.trait_type), value: String(a.value) })),
    // Alchemy returns collection floor (native unit) inline — free, no extra call.
    floorPrice: nft.contract.openSeaMetadata?.floorPrice ?? null
  }
}

/**
 * Repairs at most this many NFTs per chain per refresh. A wallet holding a whole
 * stale collection would otherwise fire hundreds of gateway fetches on a free
 * tier; the cap keeps the cost bounded and the rest correct themselves on the
 * next refresh.
 */
const NFT_REPAIR_LIMIT = 25
/** Matches the concurrency gate alchemy-cache.ts uses for balance batches. */
const NFT_REPAIR_CONCURRENCY = 4

/**
 * Repaired metadata, keyed by the on-chain URI it came from.
 *
 * Collectibles are refetched every 5 minutes, and while an indexer stays stale
 * the same mismatch is detected every time — without this the wallet would
 * re-fetch the same gateway documents all day. Keying on the URI makes the entry
 * self-invalidating: a `baseURI` change produces a different key, so a genuine
 * reveal is picked up on the next pass rather than being served from here.
 */
const nftRepairCache = new Map<string, { meta: NftMetadata | null; exp: number }>()
const NFT_REPAIR_TTL = 30 * 60_000
/** A 404 is cached too, briefly — a dead gateway shouldn't be retried every pass,
 *  but a fresh Arweave upload that 404s now may well resolve in a few minutes. */
const NFT_REPAIR_MISS_TTL = 5 * 60_000
/** Bounds the map in a long-lived session; oldest inserts go first (Map is ordered). */
const NFT_REPAIR_CACHE_MAX = 500

function rememberRepair(uri: string, meta: NftMetadata | null): void {
  if (nftRepairCache.size >= NFT_REPAIR_CACHE_MAX) {
    for (const k of nftRepairCache.keys()) {
      nftRepairCache.delete(k)
      if (nftRepairCache.size < NFT_REPAIR_CACHE_MAX) break
    }
  }
  nftRepairCache.set(uri, { meta, exp: Date.now() + (meta ? NFT_REPAIR_TTL : NFT_REPAIR_MISS_TTL) })
}

/** Shared across every chain in one refresh, so the cap is global, not per-chain. */
interface RepairBudget { left: number }

/** ar://, ipfs:// and data: URIs name their content; any https host can log who asked. */
function isContentAddressed(uri: string): boolean {
  const value=uri.trim()
  if (/^(ar|ipfs|data):/i.test(value)) return true
  // Public gateway forms name the same content as ipfs:// or ar://. Only
  // recognize real CIDs / Arweave transaction IDs, not arbitrary HTTPS paths.
  try {
    const url=new URL(value)
    if (url.protocol!=='https:') return false
    const cid=url.hostname.includes('.ipfs.') ? url.hostname.split('.ipfs.')[0] : url.pathname.match(/\/ipfs\/([^/]+)/)?.[1]
    const gateways=['ipfs.blockfrost.dev','gateway.pinata.cloud','ipfs.filebase.io','cloudflare-ipfs.com','ipfs.io','dweb.link','w3s.link']
    const publicGateway=gateways.some(host=>url.hostname===host || url.hostname.endsWith('.'+host))
    return publicGateway && !!cid && validNftCid(cid) || url.hostname==='arweave.net' && /^\/[A-Za-z0-9_-]{43}(?:\/|$)/.test(url.pathname)
  } catch { return false }
}

function applyNftMetadata(it: WalletCollectible, meta: NftMetadata, uri: string): void {
  const sources=nftMetadataImages(meta,uri)
  if (sources.length) { it.image=sources[0]; it.imageSources=sources; it.thumbnailUrl=null; delete it.artworkStatus }
  const anim=normalizeImageUrl(meta.animation_url ?? null)
  if (anim) it.animationUrl=anim
  if (typeof meta.name==='string') it.name=meta.name
  if (typeof meta.description==='string') it.description=meta.description
  if (Array.isArray(meta.attributes)) it.traits=(meta.attributes as Array<{trait_type?:unknown;value?:unknown}>)
    .filter(a=>a?.trait_type!=null && a?.value!=null).map(a=>({trait_type:String(a.trait_type),value:String(a.value)}))
}

/**
 * Cross-check the indexer's metadata pointer against the chain, and repair the
 * items where it lied.
 *
 * Alchemy caches `tokenURI` and can serve a stale one indefinitely: a collection
 * whose `baseURI` changed during launch kept a four-day-old pointer through both
 * `refreshCache=true` and the contract's own ERC-4906 events, so every token in
 * it rendered the wrong artwork. Reordering the image fallbacks cannot fix that —
 * `raw.metadata` is Alchemy's copy of the same wrong document.
 *
 * The chain is the authority and reading it is free (keyless RPC + Multicall3),
 * so the happy path is ONE `eth_call` per chain and zero gateway fetches. Only a
 * genuine mismatch costs a metadata fetch.
 *
 * Mutates `items` in place. Every failure path leaves the indexer's data intact —
 * a flaky RPC or a 404 on a fresh Arweave upload must never blank an NFT.
 */
async function verifyNftMetadata(
  items: WalletCollectible[],
  indexerUris: Map<string, string>,
  chain: typeof NFT_CHAINS[0],
  config: WalletConfig,
  budget: RepairBudget,
): Promise<void> {
  if (!items.length) return

  // Testnet chain ids collide with mainnet ones, so the endpoint list has to come
  // from the active mode — otherwise a testnet NFT is checked against mainnet.
  const endpoints = activePublicRpcs(config)[chain.id] ?? (chain.id==='monad' && !isTestnet(config) ? MONAD_RPCS : [])
  if (!endpoints.length) return

  const requests: TokenUriRequest[] = items.map(it => ({
    contract: it.contractAddress,
    tokenId: it.tokenId,
    isErc1155: /1155/.test(it.contractType ?? ''),
  }))

  const onchain = await batchReadTokenUris(chain.id, requests, endpoints)
  if (!onchain.size) return  // no Multicall3, or every RPC down — keep Alchemy's

  for (const it of items) {
    const uri=onchain.get(`${it.contractAddress.toLowerCase()}:${it.tokenId}`)
    if (uri!==undefined && !uri.trim() && !it.image && !it.thumbnailUrl && !it.animationUrl && !it.imageSources?.length) it.artworkStatus='missing-metadata'
  }

  // A pointer differs only if BOTH sides resolved to something and they disagree.
  // Compare post-resolution so ipfs:// vs gateway form isn't a false positive.
  const stale = items.filter(it => {
    const chainUri = onchain.get(`${it.contractAddress.toLowerCase()}:${it.tokenId}`)
    if (!chainUri) return false

    // The indexer can have the RIGHT pointer and still show nothing: it indexes a
    // fresh mint's tokenURI immediately but fetches the document later, sometimes
    // much later. Those items arrive with no image at all and the pointers agree,
    // so the mismatch test below would never catch them.
    //
    // Only content-addressed pointers qualify here. Imageless NFTs are mostly spam
    // airdrops, and following their arbitrary https metadata servers from the
    // user's device would hand a stranger the user's IP on every refresh.
    if (!it.image && !it.animationUrl) return isContentAddressed(chainUri)

    const said = indexerUris.get(it.id)
    if (!said) return false
    const a = resolveMetadataUri(chainUri)
    const b = resolveMetadataUri(said)
    return !!a && !!b && a !== b
  })
  if (!stale.length) return

  // Cached repairs cost no gateway requests. Apply them before spending the
  // budget so a large collection progresses beyond its first 25 every refresh.
  const uncached=stale.filter(it=>{
    const uri=onchain.get(`${it.contractAddress.toLowerCase()}:${it.tokenId}`)!
    const hit=nftRepairCache.get(uri)
    if (!hit || hit.exp<=Date.now()) return true
    if (hit.meta) applyNftMetadata(it,hit.meta,uri)
    return false
  })
  const batch = uncached.slice(0, Math.min(NFT_REPAIR_LIMIT, budget.left))
  if (!batch.length) return
  // Charged up front so one chain's dead gateway cannot eat the other chains'
  // allowance by failing fast and looping.
  budget.left -= batch.length
  if (stale.length > batch.length) {
    console.warn(`[NFT] ${chain.label}: ${stale.length} stale, repairing first ${batch.length} this pass`)
  } else {
    console.log(`[NFT] ${chain.label}: ${batch.length} stale metadata pointer(s), repairing from chain`)
  }

  let cursor = 0
  const worker = async () => {
    while (cursor < batch.length) {
      const it = batch[cursor++]
      const uri = onchain.get(`${it.contractAddress.toLowerCase()}:${it.tokenId}`)
      if (!uri) continue
      const now = Date.now()
      const hit = nftRepairCache.get(uri)
      const fresh = hit && hit.exp > now
      const meta = fresh ? hit.meta : await fetchNftMetadata(uri)
      if (!fresh) rememberRepair(uri, meta)
      if (!meta) continue  // gateway down or 404 — Alchemy's copy stays
      applyNftMetadata(it,meta,uri)
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(NFT_REPAIR_CONCURRENCY, batch.length) }, worker)
  )
}

async function fetchAlchemyNftsForChain(
  address: string,
  chain: typeof NFT_CHAINS[0],
  config: WalletConfig,
  budget?: RepairBudget
): Promise<ChainNftResult> {
  console.log(`[NFT] Fetching ${chain.label} for ${address.slice(0, 10)}…`)
  const items: WalletCollectible[] = []
  const indexerUris = new Map<string, string>()
  let pageKey: string | undefined
  try {
    for (let page = 0; page < ALCHEMY_NFT_MAX_PAGES; page++) {
      const params = new URLSearchParams({
        owner: address,
        withMetadata: 'true',
        pageSize: String(ALCHEMY_NFT_PAGE_SIZE),
      })
      if (pageKey) params.set('pageKey', pageKey)
      const url = nftUrl(chain.network, config)(`getNFTsForOwner?${params.toString()}`)
      const res = await fetch(url, { signal: AbortSignal.timeout(15_000) })
      if (!res.ok) {
        const body = await res.text().catch(() => '')
        const msg = `HTTP ${res.status}: ${body.slice(0, 200)}`
        console.error(`[NFT] ${chain.label} error: ${msg}`)
        // Preserve already fetched pages if a later page is temporarily
        // throttled; a partial wallet is preferable to blanking the chain.
        return { chain, items, error: msg }
      }

      const json = await res.json() as AlchemyOwnedNftsPage
      if (json.error) {
        console.error(`[NFT] ${chain.label} API error: ${json.error}`)
        return { chain, items, error: json.error }
      }

      for (const nft of json.ownedNfts ?? []) {
        const item = mapAlchemyNft(nft, chain)
        // Kept beside the item rather than on it: this is the indexer's claim
        // about the pointer, not part of the collectible the UI renders.
        if (nft.tokenUri) indexerUris.set(item.id, nft.tokenUri)
        items.push(item)
      }
      pageKey = json.pageKey || undefined
      if (!pageKey) break
    }

    console.log(`[NFT] ${chain.label}: found ${items.length} NFTs`)
    // Verification is best-effort and must never turn a successful fetch into an
    // error, so its own failures are swallowed inside verifyNftMetadata.
    if (budget) await verifyNftMetadata(items, indexerUris, chain, config, budget)
    return { chain, items, error: null }
  } catch (e) {
    const msg = String(e)
    console.error(`[NFT] ${chain.label} exception: ${msg}`)
    return { chain, items: [], error: msg }
  }
}

/**
 * Alchemy first, Moralis second — the same two-provider split that kept Monad's
 * collectibles on screen while every Alchemy chain went blank on a spent quota.
 * Only chains Moralis actually indexes get a second chance (MORALIS_CHAIN_HEX);
 * the rest still report the outage rather than silently showing an empty tab.
 */
async function fetchNftsForChain(
  address: string,
  chain: typeof NFT_CHAINS[0],
  config: WalletConfig,
  budget?: RepairBudget
): Promise<ChainNftResult> {
  // The Moralis fallback below is deliberately left unverified: it only runs when
  // Alchemy returned nothing at all, and piling RPC work onto the degraded path
  // is the wrong trade.
  const primary = await fetchAlchemyNftsForChain(address, chain, config, budget)
  // Partial pages are kept by the Alchemy path on a late failure; only fall back
  // when it recovered nothing at all, so a good partial is never thrown away.
  if (!primary.error || primary.items.length > 0) return primary

  // See fetchMoralisTokensForChain: testnet ids collide with mainnet ones.
  const hex = isTestnet(config) ? undefined : MORALIS_CHAIN_HEX[chain.id]
  if (!hex) return primary
  const recovered = await fetchMoralisNfts(address, chain, hex, config)
  if (recovered && budget) await verifyNftMetadata(recovered,new Map(),chain,config,budget)
  return recovered
    ? { chain, items: recovered, error: null }
    : primary
}

// ─── Monad NFTs via Moralis ──────────────────────────────────────────────────

interface MoralisNftRow {
  token_address: string
  token_id: string
  contract_type?: string | null
  amount?: string | null
  name: string | null
  normalized_metadata?: { name?: string; description?: string; image?: string; animation_url?: string; attributes?: unknown[] } | null
  media?: { media_collection?: { medium?: { url?: string } }; original_media_url?: string } | null
}

const MORALIS_NFT_MAX_PAGES = 5

/**
 * NFTs for one chain from Moralis. `undefined` = the call failed, as opposed to
 * `[]` which means the wallet genuinely holds nothing here.
 *
 * Shared by Monad (its only NFT source) and by the Alchemy chains as a fallback
 * — the same provider split that kept Monad's collectibles visible through the
 * Alchemy capacity outage.
 */
async function fetchMoralisNfts(
  address: string,
  chain: { id: string; label: string; color: string },
  hex: string,
  config: WalletConfig
): Promise<WalletCollectible[] | undefined> {
  if (!address || !canMoralis(config)) return undefined
  const items: WalletCollectible[] = []
  let cursor: string | undefined
  try {
    for (let page = 0; page < MORALIS_NFT_MAX_PAGES; page++) {
      const q = `${address}/nft?chain=${hex}&format=decimal&media_items=true&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
      // One retry on throttling (429 from the Worker's shared rate bucket or
      // Moralis itself, 5xx transients). The dashboard-mount burst — especially
      // with a second wallet instance open — can trip the per-minute limit, and
      // without a retry this silently returned [] until the next full refresh.
      let res = await moralisFetch(q, config, 15_000)
      if (res.status === 429 || res.status >= 500) {
        console.warn(`[NFT] ${chain.label} Moralis HTTP ${res.status} — retrying once in 1.5s`)
        await new Promise(r => setTimeout(r, 1_500))
        res = await moralisFetch(q, config, 15_000)
      }
      if (!res.ok) {
        const body = await res.text().catch(() => '')
        console.error(`[NFT] ${chain.label} Moralis error: ${body.slice(0, 200)}`)
        // Keep whatever earlier pages returned rather than losing the lot.
        return items.length ? items : undefined
      }

      const data = await res.json() as { result?: MoralisNftRow[]; cursor?: string | null }
      for (const nft of data.result ?? []) {
        const meta = nft.normalized_metadata ?? {}
        const rawImage = nft.media?.media_collection?.medium?.url
          ?? nft.media?.original_media_url
          ?? meta.image
          ?? null
        // Spam/malformed NFTs sometimes return `attributes` as an object or
        // string instead of an array — guard before iterating (see mapAlchemyNft).
        const attrs = Array.isArray(meta.attributes) ? meta.attributes : []
        const type = nft.contract_type ?? 'ERC-721'
        items.push({
          id: `${chain.id}:${nft.token_address}:${nft.token_id}`,
          name: meta.name ?? nft.name ?? `#${nft.token_id}`,
          description: meta.description ?? null,
          image: normalizeImageUrl(nft.media?.original_media_url || meta.image || rawImage || null),
          thumbnailUrl: normalizeImageUrl(nft.media?.media_collection?.medium?.url || null),
          imageSources: [...new Set(nftUriCandidates(nft.media?.original_media_url).concat(nftMetadataImages(meta)))],
          animationUrl: normalizeImageUrl(meta.animation_url ?? null),
          collectionName: nft.name ?? null,
          chain: chain.id,
          chainLabel: chain.label,
          chainColor: chain.color,
          tokenId: nft.token_id,
          contractAddress: nft.token_address,
          contractType: type,
          quantity: /1155/.test(type) ? (nft.amount ?? '1') : undefined,
          traits: attrs
            .filter((a): a is Record<string, unknown> => a != null && typeof a === 'object')
            .filter(a => a['trait_type'] != null && a['value'] != null)
            .map(a => ({ trait_type: String(a['trait_type']), value: String(a['value']) }))
        })
      }
      cursor = data.cursor || undefined
      if (!cursor) break
    }
    console.log(`[NFT] ${chain.label}: ${items.length} NFTs via Moralis`)
    return items
  } catch (e) {
    console.error(`[NFT] ${chain.label} Moralis fetch failed:`, e)
    return items.length ? items : undefined
  }
}

/** Monad's only NFT source. Moralis chain 0x8f = Monad mainnet (chainId 143). */
// Alchemy's NFT API now serves Monad (monad-mainnet); Moralis was the only source
// before, so a paused/exhausted Moralis plan blanked every Monad NFT. Monad stays
// out of NFT_CHAINS because TOKEN_CHAINS drives token fetching too, and Monad
// tokens have their own RPC path (fetchMonadTokens).
const MONAD_NFT_CHAIN = { id: 'monad', label: 'Monad', network: 'monad-mainnet', color: '#836EF9' }

async function fetchMonadNFTs(address: string, config: WalletConfig, budget?: RepairBudget): Promise<WalletCollectible[]> {
  const primary = await fetchAlchemyNftsForChain(address, MONAD_NFT_CHAIN, config, budget)
  // Same rule as fetchNftsForChain: keep a good partial, fall back only on nothing.
  if (!primary.error || primary.items.length > 0) return primary.items
  const recovered=(await fetchMoralisNfts(address, MONAD_NFT_CHAIN, '0x8f', config)) ?? []
  if (budget) await verifyNftMetadata(recovered,new Map(),MONAD_NFT_CHAIN,config,budget)
  return recovered
}

// ─── Tron TRC-721 NFTs via TronScan (best-effort, keyless) ───────────────────
// No Alchemy/Moralis/OpenSea coverage for TRON, so this uses the public TronScan
// API. It is rate-limited and unkeyed — any failure degrades silently to []. NFTs
// here are not floor-valued (no provider), so they show without a USD figure.

async function fetchTronNFTs(address: string): Promise<WalletCollectible[]> {
  if (!address) return []
  try {
    const res = await fetch(
      `https://apilist.tronscanapi.com/api/account/nfts?address=${address}&limit=50&start=0`,
      { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(12_000) }
    )
    if (!res.ok) return []
    const json = await res.json() as {
      data?: Array<{
        contract_address?: string
        token_id?: string | number
        name?: string
        collection_name?: string
        image_url?: string
        metadata?: { name?: string; description?: string; image?: string } | null
        nft_type?: string
      }>
    }
    const items = json.data ?? []
    return items.map(nft => {
      const meta = nft.metadata ?? {}
      const tokenId = String(nft.token_id ?? '')
      const contract = nft.contract_address ?? ''
      return {
        id: `tron:${contract}:${tokenId}`,
        name: meta.name ?? nft.name ?? (tokenId ? `#${tokenId}` : 'Tron NFT'),
        description: meta.description ?? null,
        image: normalizeImageUrl(nft.image_url ?? meta.image ?? null),
        animationUrl: null,
        collectionName: nft.collection_name ?? null,
        chain: 'tron',
        chainLabel: 'Tron',
        chainColor: '#EB0029',
        tokenId,
        contractAddress: contract,
        contractType: nft.nft_type === 'trc1155' ? 'TRC-1155' : 'TRC-721',
        traits: []
      } satisfies WalletCollectible
    }).filter(n => n.contractAddress)
  } catch {
    return []
  }
}

// ─── NFT floor-price valuation (OpenSea) ─────────────────────────────────────

// Wallet chain id → OpenSea v2 chain slug. Floors are priced via OpenSea for
// every chain it supports (all major EVMs + Solana). Cardano is priced separately
// via Anvil (see anvilCollectionFloor); chains absent from both stay unvalued.
const OPENSEA_NFT_CHAIN: Record<string, string> = {
  ethereum: 'ethereum', arbitrum: 'arbitrum', optimism: 'optimism', base: 'base',
  polygon: 'matic', abstract: 'abstract', blast: 'blast', avalanche: 'avalanche',
  zora: 'zora', apechain: 'ape_chain', ronin: 'ronin', soneium: 'soneium',
  gnosis: 'gnosis', monad: 'monad', solana: 'solana',
  // Robinhood is an Alchemy NFT chain (ALCHEMY_NFT_CHAIN_IDS) and OpenSea lists
  // it in GET /chains, but it was never mapped here — so every Robinhood NFT
  // took the `!osChain` branch in enrichNftFloors, got no floor task, and could
  // never show a price. Alchemy's inline openSeaMetadata.floorPrice does not
  // cover the chain either, so this map WAS the only route to a floor.
  robinhood: 'robinhood',
}

// Floor-price currency symbol → CoinGecko id, for converting a floor to USD.
const FLOOR_SYMBOL_CG: Record<string, string> = {
  ETH: 'ethereum', WETH: 'ethereum', POL: 'polygon-ecosystem-token', MATIC: 'polygon-ecosystem-token',
  APE: 'apecoin', RON: 'ronin', AVAX: 'avalanche-2', SOL: 'solana', XDAI: 'xdai',
  MON: 'monad',
}

// Floor cache shared across fetches (NFTs are now fetched eagerly on load, so
// this avoids re-hitting OpenSea for the same collection every refresh).
interface FloorEntry { floor: number; symbol: string }
const floorCache = new Map<string, { value: FloorEntry | null; exp: number }>()
const FLOOR_TTL = 10 * 60_000

// ── Last-known-good floor disk cache ──────────────────────────────────────────
// Keyed by a canonical per-collection key derivable from an item ALONE (no slug
// sweep needed): EVM `chain:contract`, Solana `solmint:{mint}`, Cardano
// `policy:{policyId}`. Loaded once per process, written through (debounced)
// whenever the live pass resolves a floor. This gives a cold process the same
// warm floor knowledge a long-running dev process holds in memory — the reason
// packaged (fresh-process) launches kept losing values that dev always showed.
const FLOOR_DISK_MAX_AGE = 7 * 24 * 60 * 60_000

function floorKeyOf(i: WalletCollectible): string {
  if (i.chain === 'solana') return `solmint:${i.tokenId}`
  if (i.chain === 'cardano') return `policy:${i.contractAddress}`
  return `${i.chain}:${i.contractAddress.toLowerCase()}`
}

let _lastGood: Record<string, FloorCacheEntry> | null = null
let _lastGoodLoading: Promise<Record<string, FloorCacheEntry>> | null = null
function lastGoodFloors(): Promise<Record<string, FloorCacheEntry>> {
  if (_lastGood) return Promise.resolve(_lastGood)
  if (!_lastGoodLoading) {
    _lastGoodLoading = loadFloorCache().then(m => (_lastGood = m)).catch(() => (_lastGood = {}))
  }
  return _lastGoodLoading
}

let _floorSaveTimer: ReturnType<typeof setTimeout> | null = null
function scheduleFloorSave(): void {
  if (_floorSaveTimer) return
  _floorSaveTimer = setTimeout(() => {
    _floorSaveTimer = null
    if (_lastGood) saveFloorCache(_lastGood)
  }, 2_000)
}

// Items whose floorPrice came from the DISK cache (display value) rather than a
// live source — the enrichment pass must still fetch their real floor, and must
// not mistake them for Alchemy inline floors.
const _diskFloored = new WeakSet<WalletCollectible>()

/**
 * How an NFT is named in the renderer's hidden/spam list.
 *
 * The exclude list arrives from the dashboard, which keys on the canonical asset
 * id it shares with ChainLens — NOT on `WalletCollectible.id`. Matching on `.id`
 * here would silently stop excluding anything, and the wallet would spend its
 * OpenSea rate-limit valuing the scam airdrops the user has already hidden.
 */
function nftExcludeKey(n: WalletCollectible): string {
  return canonicalNftKey(n.chain, n.contractAddress, n.tokenId)
}

/**
 * Apply last-known-good floors to freshly-fetched items so the Collectibles tab
 * shows values IMMEDIATELY; the live enrichment pass then refreshes them in the
 * background and pushes the corrected list to the UI. Also USD-izes Alchemy
 * inline floors so those don't wait for the live pass either.
 */
async function applyCachedFloors(items: WalletCollectible[], exclude?: Set<string>): Promise<void> {
  const lastGood = await lastGoodFloors()
  const now = Date.now()
  const withEntry: Array<[WalletCollectible, { floor: number; symbol: string }]> = []
  for (const i of items) {
    if (exclude?.has(nftExcludeKey(i))) continue
    if (i.floorPrice != null) {
      // Alchemy inline floor (native units) — just needs a USD conversion.
      withEntry.push([i, { floor: i.floorPrice, symbol: NATIVE_SYMBOL[i.chain] ?? 'ETH' }])
      continue
    }
    const e = lastGood[floorKeyOf(i)]
    if (e && e.floor > 0 && now - e.at < FLOOR_DISK_MAX_AGE) {
      _diskFloored.add(i)
      i.floorPrice = e.floor
      withEntry.push([i, e])
    }
  }
  if (withEntry.length === 0) return
  const prices = await fetchNativePrices([...new Set(withEntry.map(([i]) => i.chain))])
  for (const [i, e] of withEntry) {
    const cg = FLOOR_SYMBOL_CG[e.symbol.toUpperCase()] ?? NATIVE_CG[i.chain]
    const price = prices[cg] ?? 0
    if (price > 0) i.usdValue = e.floor * price
  }
  items.sort((a, b) => (b.usdValue ?? 0) - (a.usdValue ?? 0))
}

// ── OpenSea pacing ────────────────────────────────────────────────────────────
// One shared limiter for EVERY OpenSea call (owner sweeps + floor lookups): a
// slot every 350ms ≈ 3 req/s, safely under OpenSea's ~4 req/s key limit. The
// old loop fired 4 calls per 250ms (16/s) — a COLD process's full floor burst
// self-inflicted mass 429s. Dev's warm in-memory cache hid this; every packaged
// launch is a cold process, which is why only installed builds lost floors.
let _osNextSlot = 0
function osPace(): Promise<void> {
  const now = Date.now()
  const slot = Math.max(now, _osNextSlot)
  _osNextSlot = slot + 350
  return slot > now ? new Promise(r => setTimeout(r, slot - now)) : Promise.resolve()
}

/**
 * OpenSea GET. `undefined` = transport/throttle FAILURE (truth unknown — callers
 * must NOT cache a negative); a parsed body = success (missing fields = a real
 * "no floor" negative). One retry on 429 — the pacer usually clears the burst.
 */
async function osGet<T>(path: string, config: WalletConfig): Promise<T | undefined> {
  for (let attempt = 0; attempt < 2; attempt++) {
    await osPace()
    try {
      const res = await openseaFetch(path, config, 8_000)
      if (res.status === 429 && attempt === 0) {
        console.warn(`[NFT] OpenSea 429 on ${path.split('?')[0]} — retrying`)
        await new Promise(r => setTimeout(r, 1_500))
        continue
      }
      if (!res.ok) {
        if (res.status === 429 || res.status >= 500) console.warn(`[NFT] OpenSea ${res.status} on ${path.split('?')[0]}`)
        return undefined
      }
      return await res.json() as T
    } catch { return undefined }
  }
  return undefined
}

async function osCollectionFloor(slug: string, config: WalletConfig): Promise<FloorEntry | null> {
  const cacheKey = `slug:${slug}`
  const hit = floorCache.get(cacheKey)
  if (hit && hit.exp > Date.now()) return hit.value
  const json = await osGet<{ total?: { floor_price?: number; floor_price_symbol?: string } }>(`collections/${slug}/stats`, config)
  if (json === undefined) return null   // throttled/unreachable — don't cache a false negative
  const total = json?.total
  const value: FloorEntry | null = (total?.floor_price != null && total.floor_price > 0)
    ? { floor: total.floor_price, symbol: total.floor_price_symbol ?? 'ETH' } : null
  floorCache.set(cacheKey, { value, exp: Date.now() + FLOOR_TTL })
  return value
}

/** EVM: contract address → OpenSea collection slug (reliable for EVM chains). */
async function osEvmContractFloor(osChain: string, contract: string, config: WalletConfig): Promise<FloorEntry | null> {
  const cacheKey = `${osChain}:${contract.toLowerCase()}`
  const hit = floorCache.get(cacheKey)
  if (hit && hit.exp > Date.now()) return hit.value
  const json = await osGet<{ collection?: string }>(`chain/${osChain}/contract/${contract}`, config)
  if (json === undefined) return null   // throttled/unreachable — don't cache a false negative
  const value = json?.collection ? await osCollectionFloor(json.collection, config) : null
  floorCache.set(cacheKey, { value, exp: Date.now() + FLOOR_TTL })
  return value
}

/**
 * Per-collection fallback used by every app shell when an NFT was opened before
 * the background enrichment pass completed. This intentionally shares the same
 * OpenSea chain map, cache, and native-USD conversion as eager portfolio pricing
 * so Electron, extension, and Android cannot drift from one another.
 */
export async function fetchNftFloor(
  chain: string,
  contractAddress: string,
  config: WalletConfig
): Promise<NftFloorResult> {
  const defaultCurrency = NATIVE_SYMBOL[chain] ?? 'ETH'
  const osChain = OPENSEA_NFT_CHAIN[chain]
  if (!osChain || !contractAddress || !canOpensea(config)) {
    return { floor: null, currency: defaultCurrency, floorUsd: null }
  }

  const entry = await osEvmContractFloor(osChain, contractAddress, config)
  if (!entry || entry.floor <= 0) {
    return { floor: null, currency: defaultCurrency, floorUsd: null }
  }

  const cg = FLOOR_SYMBOL_CG[entry.symbol.toUpperCase()] ?? NATIVE_CG[chain]
  const prices = cg ? await fetchNativePrices([chain]) : {}
  const usd = cg ? prices[cg] ?? 0 : 0
  return {
    floor: entry.floor.toFixed(4),
    currency: entry.symbol,
    floorUsd: usd > 0 ? entry.floor * usd : null,
  }
}

/** Solana: contract→slug is unreliable, so map each owned NFT's mint → slug via account/nfts. */
async function osSolanaMintSlugs(address: string, config: WalletConfig): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  let next: string | undefined
  for (let page = 0; page < 5; page++) {  // cap pagination
    const json = await osGet<{ nfts?: Array<{ identifier?: string; collection?: string }>; next?: string }>(
      `chain/solana/account/${address}/nfts?limit=50${next ? `&next=${next}` : ''}`, config)
    if (!json?.nfts?.length) break
    for (const n of json.nfts) if (n.identifier && n.collection) out.set(n.identifier, n.collection)
    if (!json.next) break
    next = json.next
  }
  return out
}

/**
 * EVM: bulk contract → OpenSea collection slug for one owner on one chain, via a
 * single paginated account/nfts sweep. This replaces a per-collection contract→slug
 * call with one call per chain — far fewer requests, so big wallets don't trip
 * OpenSea's rate limit and lose floors on later-listed chains (Monad especially).
 */
async function osAccountSlugs(osChain: string, owner: string, config: WalletConfig): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  let next: string | undefined
  for (let page = 0; page < 4; page++) {  // up to 200 NFTs/owner/chain
    const json = await osGet<{ nfts?: Array<{ contract?: string; collection?: string }>; next?: string }>(
      `chain/${osChain}/account/${owner}/nfts?limit=50${next ? `&next=${next}` : ''}`, config)
    if (!json?.nfts?.length) break
    for (const n of json.nfts) if (n.contract && n.collection) out.set(n.contract.toLowerCase(), n.collection)
    if (!json.next) break
    next = json.next
  }
  return out
}

// ─── Magic Eden (primary Solana floor source — far better coverage than OpenSea) ─

const ME_BASE = 'https://api-mainnet.magiceden.dev/v2'

/** Magic Eden GET. `undefined` = failure (don't cache negatives); body = success. */
async function meGet<T>(path: string): Promise<T | undefined> {
  try {
    const res = await fetch(`${ME_BASE}/${path}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(9_000) })
    if (!res.ok) return undefined
    return await res.json() as T
  } catch { return undefined }
}

/** Owned Solana NFT mint → Magic Eden collection symbol (one paginated sweep, no key). */
async function meWalletSymbols(address: string): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  for (let page = 0; page < 6; page++) {  // up to 600 NFTs
    const tokens = await meGet<Array<{ mintAddress?: string; collection?: string }>>(`wallets/${address}/tokens?offset=${page * 100}&limit=100`)
    if (!tokens?.length) break
    for (const t of tokens) if (t.mintAddress && t.collection) out.set(t.mintAddress, t.collection)
    if (tokens.length < 100) break
  }
  return out
}

/** Magic Eden collection floor (lamports → SOL). Cached alongside the OpenSea floors. */
async function meCollectionFloor(symbol: string): Promise<FloorEntry | null> {
  const cacheKey = `me:${symbol}`
  const hit = floorCache.get(cacheKey)
  if (hit && hit.exp > Date.now()) return hit.value
  const stats = await meGet<{ floorPrice?: number }>(`collections/${symbol}/stats`)
  if (stats === undefined) return null   // throttled/unreachable — don't cache a false negative
  const value: FloorEntry | null = (stats?.floorPrice && stats.floorPrice > 0)
    ? { floor: stats.floorPrice / 1e9, symbol: 'SOL' } : null
  floorCache.set(cacheKey, { value, exp: Date.now() + FLOOR_TTL })
  return value
}

/**
 * Anvil (Cardano) collection floor — the cheapest currently-listed asset in the
 * collection (policyId). Listing price is in lovelace → ADA. Cached alongside the
 * OpenSea/Magic Eden floors.
 */
async function anvilCollectionFloor(policyId: string, config: WalletConfig): Promise<FloorEntry | null> {
  const cacheKey = `anvil:${policyId}`
  const hit = floorCache.get(cacheKey)
  if (hit && hit.exp > Date.now()) return hit.value
  let value: FloorEntry | null = null
  try {
    const res = await anvilFetch(
      `marketplace/collections/${policyId}/assets?orderBy=priceAsc&saleType=listedOnly&limit=1`,
      config, 9_000
    )
    if (!res.ok) return null   // throttled/unreachable — don't cache a false negative
    const json = await res.json() as { results?: Array<{ listing?: { price?: number } }> }
    const lovelace = json.results?.[0]?.listing?.price
    if (typeof lovelace === 'number' && lovelace > 0) value = { floor: lovelace / 1e6, symbol: 'ADA' }
  } catch { return null }     // ditto — truth unknown, leave uncached
  floorCache.set(cacheKey, { value, exp: Date.now() + FLOOR_TTL })
  return value
}

interface FloorOpts { solanaAddress?: string; evmAddress?: string; agw?: string; exclude?: Set<string> }

/**
 * Attach a USD value to each NFT from its collection floor, then sort the list by
 * USD value (highest first) — matching how tokens/networks are ordered.
 *
 * Slugs are resolved in BULK up front: one OpenSea account/nfts sweep per chain
 * builds a stable on-chain `contractAddress → collection slug` map (contracts
 * persist and are identical across data sources). Floors are then one call per
 * unique collection, throttled to respect OpenSea's rate limit — so big wallets
 * no longer lose floors on later-listed chains (Monad especially). Solana uses
 * Magic Eden (mint→symbol→floor) with OpenSea as a fallback.
 */
async function enrichNftFloors(items: WalletCollectible[], config: WalletConfig, opts: FloorOpts = {}): Promise<WalletCollectible[]> {
  // OpenSea is available via the proxy even when no client key is set.
  const osOk = canOpensea(config)
  // Anvil (Cardano marketplace floors) — proxy or a user-supplied key.
  const anvilOk = canAnvil(config)
  const { solanaAddress, evmAddress, agw, exclude } = opts
  // Only value what the user actually sees. Spam airdrops are often 1-off NFTs from
  // hundreds of distinct junk collections; valuing them wastes the rate-limit budget.
  const visible = exclude && exclude.size ? items.filter(i => !exclude.has(nftExcludeKey(i))) : items
  // Resolve UNVALUED collections FIRST. applyCachedFloors sorts `items` by USD
  // before this pass runs, so anything the disk cache couldn't price sinks to the
  // bottom of the array — and since the OpenSea lane is serialized at ~3 req/s,
  // the tail is what gets starved when a pass is cut short. That made the starving
  // self-reinforcing: unpriced → queued last → starved → still unpriced next pass.
  // Monad is the worst hit (Moralis NFTs carry no inline floor, so nothing there is
  // ever pre-valued). Items already showing a cached value can afford to wait.
  const priced = [...visible].sort((a, b) => (a.usdValue == null ? 0 : 1) - (b.usdValue == null ? 0 : 1))

  const hasSolana = priced.some(i => i.chain === 'solana')
  const evmChains = new Set(priced.filter(i => i.chain !== 'solana' && OPENSEA_NFT_CHAIN[i.chain]).map(i => OPENSEA_NFT_CHAIN[i.chain]))
  // One bulk slug sweep per EVM chain/owner (the EOA everywhere; the AGW on Abstract).
  const sweeps: Array<[string, string]> = []
  if (osOk) for (const osc of evmChains) {
    if (evmAddress) sweeps.push([osc, evmAddress])
    if (agw && osc === 'abstract') sweeps.push([osc, agw])
  }

  const meSymbolsP = (hasSolana && solanaAddress) ? meWalletSymbols(solanaAddress) : Promise.resolve(new Map<string, string>())
  const solSlugsP  = (hasSolana && solanaAddress && osOk) ? osSolanaMintSlugs(solanaAddress, config) : Promise.resolve(new Map<string, string>())
  const evmMapsP   = Promise.all(sweeps.map(async ([osc, ow]) => [osc, await osAccountSlugs(osc, ow, config)] as const))
  const [meSymbols, solSlugs, evmMaps] = await Promise.all([meSymbolsP, solSlugsP, evmMapsP])

  // `${osChain}:${contractLower}` → OpenSea collection slug
  const evmSlug = new Map<string, string>()
  for (const [osc, m] of evmMaps) for (const [c, s] of m) evmSlug.set(`${osc}:${c}`, s)

  // Collapse items to ONE floor task per collection (deduped).
  const taskKeyOf = new Map<WalletCollectible, string | null>()
  const tasks = new Map<string, () => Promise<FloorEntry | null>>()
  for (const i of priced) {
    // Alchemy inline floors need no task; disk-cached display floors DO — the
    // live pass must still refresh them.
    if (i.floorPrice != null && !_diskFloored.has(i)) { taskKeyOf.set(i, null); continue }
    // Cardano floors come from Anvil (keyed by policyId = the NFT's contractAddress).
    if (i.chain === 'cardano') {
      const policy = i.contractAddress
      if (anvilOk && /^[0-9a-f]{56}$/i.test(policy)) {
        const tk = `anvil:${policy}`
        if (!tasks.has(tk)) tasks.set(tk, () => anvilCollectionFloor(policy, config))
        taskKeyOf.set(i, tk)
      } else taskKeyOf.set(i, null)
      continue
    }
    const osChain = OPENSEA_NFT_CHAIN[i.chain]
    if (!osChain || !osOk) { taskKeyOf.set(i, null); continue }
    let tk: string | null = null
    if (i.chain === 'solana') {
      const meSym = meSymbols.get(i.tokenId)
      const osSlug = solSlugs.get(i.tokenId)
      if (meSym) { tk = `me:${meSym}`; if (!tasks.has(tk)) tasks.set(tk, () => meCollectionFloor(meSym)) }
      else if (osSlug) { tk = `slug:${osSlug}`; if (!tasks.has(tk)) tasks.set(tk, () => osCollectionFloor(osSlug, config)) }
    } else {
      const contract = i.contractAddress.toLowerCase()
      const slug = evmSlug.get(`${osChain}:${contract}`)
      if (slug) { tk = `slug:${slug}`; if (!tasks.has(tk)) tasks.set(tk, () => osCollectionFloor(slug, config)) }
      else { tk = `${osChain}:${contract}`; if (!tasks.has(tk)) tasks.set(tk, () => osEvmContractFloor(osChain, i.contractAddress, config)) }
    }
    taskKeyOf.set(i, tk)
  }

  // Resolve unique collection floors in three provider LANES running in
  // parallel, each paced for its own provider. OpenSea calls are additionally
  // serialized by osPace() (~3 req/s) inside osGet, so its lane needs no extra
  // gap; Magic Eden and Anvil have separate budgets and no longer queue behind
  // a long OpenSea run (Cardano/Solana floors used to starve there).
  const resolved = new Map<string, FloorEntry | null>()
  const entries = [...tasks.entries()].slice(0, 500)
  const laneOf = (k: string) => k.startsWith('me:') ? 'me' : k.startsWith('anvil:') ? 'anvil' : 'os'
  const LANES: Record<string, { batch: number; gapMs: number }> = {
    os:    { batch: 3, gapMs: 0 },     // osPace() meters the actual request rate
    me:    { batch: 2, gapMs: 500 },
    anvil: { batch: 4, gapMs: 250 },
  }
  // Task key → the items it prices, so each batch can bank its result to the disk
  // cache as it lands (below) instead of only at the end of the whole pass.
  const itemsByTask = new Map<string, WalletCollectible[]>()
  for (const [i, tk] of taskKeyOf) {
    if (!tk) continue
    const arr = itemsByTask.get(tk)
    if (arr) arr.push(i); else itemsByTask.set(tk, [i])
  }
  // Loaded up front (already warm from applyCachedFloors) so partial progress can
  // be written through mid-pass. A pass that never reaches its final loop — the
  // normal case on Android, where backgrounding the app suspends the WebView and
  // freezes osPace()'s timers — used to bank NOTHING, so every launch restarted
  // the same starved queue from zero. That's why it took several restarts to
  // settle: nothing was cumulative. Now each completed batch survives the close.
  const lastGood = await lastGoodFloors()
  await Promise.all(Object.entries(LANES).map(async ([lane, { batch, gapMs }]) => {
    const laneEntries = entries.filter(([k]) => laneOf(k) === lane)
    for (let s = 0; s < laneEntries.length; s += batch) {
      const part = await Promise.all(laneEntries.slice(s, s + batch).map(async ([k, run]) => [k, await run()] as const))
      const at = Date.now()
      for (const [k, r] of part) {
        resolved.set(k, r)
        if (!r || r.floor <= 0) continue
        for (const i of itemsByTask.get(k) ?? []) lastGood[floorKeyOf(i)] = { floor: r.floor, symbol: r.symbol, at }
      }
      scheduleFloorSave()
      if (gapMs && s + batch < laneEntries.length) await new Promise(r => setTimeout(r, gapMs))
    }
  }))

  // Native USD prices are fetched AFTER the (slow, paced) floor resolution on
  // purpose: on a cold start the dashboard-mount burst can 429 CoinGecko, and this
  // path used to lose that race with an EMPTY cache — floors resolved fine but
  // every USD value silently nulled. By now the balance fetcher's coins/markets
  // seed has landed (or the burst has cleared), so the cache answers reliably.
  const prices = await fetchNativePrices([...priced.map(i => i.chain), 'solana'])

  const now = Date.now()
  for (const i of items) {
    const tk = taskKeyOf.get(i)
    const inline = i.floorPrice != null && !_diskFloored.has(i)
    const f: FloorEntry | null = inline
      ? { floor: i.floorPrice as number, symbol: NATIVE_SYMBOL[i.chain] ?? 'ETH' }   // Alchemy inline floor
      : (tk ? resolved.get(tk) ?? null : null)
    // No fresh truth for this item (throttled provider or unlisted collection):
    // KEEP whatever applyCachedFloors already displayed instead of nulling it.
    if (!f || f.floor <= 0) continue
    const cg = FLOOR_SYMBOL_CG[f.symbol.toUpperCase()] ?? NATIVE_CG[i.chain]
    const price = prices[cg] ?? 0
    i.floorPrice = f.floor
    if (price > 0) i.usdValue = f.floor * price
    lastGood[floorKeyOf(i)] = { floor: f.floor, symbol: f.symbol, at: now }
  }
  scheduleFloorSave()

  // One-line health summary so a silent valuation failure is diagnosable from the
  // log: distinguishes "no floors found" (provider throttled) from "no prices"
  // (CoinGecko down) at a glance.
  const floorsFound = [...resolved.values()].filter(Boolean).length
  const valued = items.filter(i => i.usdValue != null).length
  console.log(`[NFT] floors: ${tasks.size} collections → ${floorsFound} floors, prices for ${Object.keys(prices).length} ids → ${valued}/${items.length} NFTs valued`)

  items.sort((a, b) => (b.usdValue ?? 0) - (a.usdValue ?? 0))
  return items
}

// Background floor pass: one at a time. A refresh that lands while a pass is
// running just serves cached-applied values; the running pass's push follows.
//
// The in-flight guard is a TIMESTAMP, not a boolean, because a pass is not
// guaranteed to finish. On Android the whole fetcher runs inside the WebView, and
// backgrounding the app suspends it — osPace()'s setTimeout chain (and even
// AbortSignal.timeout) freezes mid-pass. A boolean latched `true` there stayed
// latched for the life of the process, so every later refresh silently skipped
// enrichment and only a cold start restored floor values. A pass that hasn't
// finished within ENRICH_STALE_MS is treated as dead and may be superseded.
const ENRICH_STALE_MS = 90_000
let _enrichSeq = 0
let _enrichingSince = 0

function scheduleFloorEnrichment(
  result: CollectiblesResult,
  config: WalletConfig,
  opts: FloorOpts,
  onEnriched?: (r: CollectiblesResult) => void
): void {
  const startedAt = Date.now()
  if (_enrichingSince && startedAt - _enrichingSince < ENRICH_STALE_MS) return
  const seq = ++_enrichSeq
  _enrichingSince = startedAt
  void enrichNftFloors(result.items, config, opts)
    // A superseded (stalled, then resumed) pass must not push its stale list over
    // the newer one — the UI applies collectibles:updated unconditionally.
    .then(() => { if (seq === _enrichSeq) onEnriched?.({ ...result }) })
    .catch(e => console.error('[NFT] floor enrichment failed:', e))
    // Only the CURRENT pass may clear the guard; a resurrected zombie must not
    // release the mutex its successor is holding.
    .finally(() => { if (seq === _enrichSeq) _enrichingSince = 0 })
}

let collectiblesSequence = 0
let collectiblesStartedAt = 0

export async function fetchAllCollectibles(
  evmAddress: string,
  cardanoAddress: string | undefined,
  config: WalletConfig,
  solanaAddress?: string,
  agw?: string,
  tronAddress?: string,
  excludeIds?: string[],
  bitcoinTaproot?: string,
  onEnriched?: (r: CollectiblesResult) => void
): Promise<CollectiblesResult> {
  const sequence = ++collectiblesSequence
  const fetchedAt = collectiblesStartedAt = Math.max(Date.now(), collectiblesStartedAt + 1)
  // A newer refresh/account/mode invalidates every older progress and floor push.
  const publish = (r: CollectiblesResult) => {
    if (sequence === collectiblesSequence) {
      try { onEnriched?.({ ...r, ownerAddress: evmAddress }) } catch (e) { console.error('[NFT] update delivery failed:', e) }
    }
  }
  const progress = new CollectiblesProgress(fetchedAt)
  const report = <T,>(source: string, promise: Promise<T>, unpack: (value: T) => { items: WalletCollectible[]; reports?: Record<string, string | null> }): Promise<T> => promise.then(value => {
    const { items, reports } = unpack(value)
    if (onEnriched && sequence === collectiblesSequence) publish(progress.add(source, items, reports))
    return value
  })
  const reportItems = (source: string, promise: Promise<WalletCollectible[]>, chain?: string) =>
    report(source, promise, items => ({ items, reports: chain ? { [chain]: null } : undefined }))
  console.log(`[NFT] fetchAllCollectibles — EVM: ${evmAddress}, Solana: ${solanaAddress ?? 'none'}, Cardano: ${cardanoAddress ?? 'none'}`)
  try {
    // Privacy Mode: no NFT support on the privacy chains; hidden chains' NFTs
    // must not leak into the filtered view.
    if (isPrivacy(config)) return { items: [], fetchedAt, ownerAddress: evmAddress, error: null, chainResults: {} }
    const testnet = isTestnet(config)
    // AGW resolved by the caller (override ?? on-chain link); no counterfactual derive.
    const agwAddress = testnet ? null : (agw ?? null)
    const nftChains = testnet ? TESTNET_NFT_CHAINS : NFT_CHAINS
    const abstractChainCfg = nftChains.find(c => c.id === 'abstract')!
    // One budget object shared by the whole fan-out, so the repair cap is global
    // per refresh rather than per chain.
    const repairBudget: RepairBudget = { left: NFT_REPAIR_LIMIT }

    // Testnet Mode gates: Helius DAS (Solana), Blockfrost (Cardano), Moralis
    // Monad route, TronScan, and Ordiscan are mainnet-scoped — skipped. EVM NFTs
    // keep working via the Alchemy testnet slugs.
    const [evmResults, solanaNfts, cardanoNfts, agwAbstractNfts, monadNfts, tronNfts, bitcoinOrdinals, customNfts, importedNfts] = await Promise.all([
      Promise.all(nftChains.map(chain => report(chain.id, fetchNftsForChain(evmAddress, chain, config, repairBudget), r => ({ items: r.items, reports: { [chain.id]: r.error } })))),
      (solanaAddress && !testnet)  ? reportItems('solana', fetchSolanaNFTs(solanaAddress, config), 'solana')   : Promise.resolve([] as WalletCollectible[]),
      (cardanoAddress && !testnet) ? reportItems('cardano', fetchCardanoNFTs(cardanoAddress, config), 'cardano') : Promise.resolve([] as WalletCollectible[]),
      (agwAddress && agwAddress.toLowerCase() !== evmAddress.toLowerCase() && abstractChainCfg)
        ? reportItems('agw', fetchNftsForChain(agwAddress, abstractChainCfg, config, repairBudget).then(r => r.items.map(n => ({ ...n, source: 'agw' as const }))))
        : Promise.resolve([] as WalletCollectible[]),
      testnet ? Promise.resolve([] as WalletCollectible[]) : reportItems('monad', fetchMonadNFTs(evmAddress, config, repairBudget), 'monad'),
      (tronAddress && !testnet) ? reportItems('tron', fetchTronNFTs(tronAddress), 'tron') : Promise.resolve([] as WalletCollectible[]),
      testnet ? Promise.resolve([] as WalletCollectible[]) : reportItems('bitcoin', fetchBitcoinOrdinals(bitcoinTaproot, config), 'bitcoin'),
      // User-added networks — Blockscout explorers only; no floor pricing exists
      // for arbitrary chains, so these render without a USD value.
      testnet ? Promise.resolve([] as WalletCollectible[]) : reportItems('custom', fetchCustomChainNfts(evmAddress, config)),
      // Manual imports on a BUILT-IN chain — the fallback for what Alchemy missed.
      testnet ? Promise.resolve([] as WalletCollectible[]) : reportItems('imports', fetchImportedBuiltinNfts(evmAddress, config)),
    ])

    const auto = [...evmResults.flatMap(r => r.items), ...agwAbstractNfts, ...monadNfts, ...solanaNfts, ...cardanoNfts, ...tronNfts, ...bitcoinOrdinals, ...customNfts]
    // Same dedupe rule as the token merge: keep only imports the chain's own
    // indexer didn't already return, or the NFT renders twice.
    const nftKeyOf = (n: WalletCollectible) => `${n.chain}:${n.contractAddress.toLowerCase()}:${n.tokenId}`
    const autoNftKeys = new Set(auto.map(nftKeyOf))
    const extraImportedNfts = importedNfts.filter(n => !autoNftKeys.has(nftKeyOf(n)))
    const items = [...auto, ...extraImportedNfts]
    const chainResults: Record<string, { count: number; error: string | null }> = {}
    for (const r of evmResults) {
      chainResults[r.chain.id] = { count: r.items.length, error: r.error }
    }
    chainResults['monad']   = { count: monadNfts.length,  error: null }
    for (const chain of customChainDefs(config)) {
      chainResults[chain.id] = { count: customNfts.filter(n => n.chain === chain.id).length, error: null }
    }
    // Built-in-chain imports land after their chain's count is already set (and
    // after monad's), so fold them in here rather than letting the tab under-report.
    for (const n of extraImportedNfts) {
      const entry = chainResults[n.chain]
      if (entry) entry.count += 1
      else chainResults[n.chain] = { count: 1, error: null }
    }
    if (solanaAddress) {
      chainResults['solana'] = { count: solanaNfts.length, error: null }
    }
    if (cardanoAddress) {
      chainResults['cardano'] = { count: cardanoNfts.length, error: null }
    }
    if (tronAddress) {
      chainResults['tron'] = { count: tronNfts.length, error: null }
    }
    if (bitcoinTaproot) {
      chainResults['bitcoin'] = { count: bitcoinOrdinals.length, error: null }
    }

    // Value instantly from the last-known-good disk cache, then refresh the real
    // floors in the BACKGROUND: the Collectibles tab renders as soon as items are
    // fetched instead of blocking on the rate-limit-paced floor providers, and
    // the corrected list is pushed to the UI (collectibles:updated) when the live
    // pass finishes. Skipped on testnets — floor providers are mainnet-only.
    const result: CollectiblesResult = { items, fetchedAt, ownerAddress: evmAddress, error: null, chainResults, partial: false }
    if (!testnet) {
      const exclude = excludeIds ? new Set(excludeIds) : undefined
      await applyCachedFloors(items, exclude)
      if (sequence === collectiblesSequence) scheduleFloorEnrichment(result, config, {
        solanaAddress, evmAddress, agw: agwAddress ?? undefined, exclude,
      }, publish)
    }

    console.log(`[NFT] Total NFTs found: ${items.length}`)
    return result
  } catch (e) {
    return { items: [], fetchedAt, ownerAddress: evmAddress, error: String(e), chainResults: {} }
  }
}
