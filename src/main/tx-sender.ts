/**
 * tx-sender.ts — MagicMoney Wallet Phase 2
 *
 * Transaction building, signing, and broadcasting for EVM, Solana, Cardano.
 * All private key material is derived here and never returned to the caller.
 */

import {
  createPublicClient,
  createWalletClient,
  http,
  fallback,
  keccak256,
  parseEther,
  parseUnits,
  defineChain,
  type Chain,
  type PublicClient,
  type Transport
} from 'viem'
import {
  mainnet,
  arbitrum,
  optimism,
  base,
  polygon,
  avalanche,
  bitTorrent,
  blast,
  bsc,
  gnosis,
  ronin,
  zora,
  sepolia,
  arbitrumSepolia,
  optimismSepolia,
  baseSepolia,
  polygonAmoy,
  avalancheFuji,
  blastSepolia,
  gnosisChiado,
  zoraSepolia
} from 'viem/chains'
import { privateKeyToAccount } from 'viem/accounts'
import {
  Connection,
  PublicKey,
  SystemProgram,
  Transaction,
  LAMPORTS_PER_SOL
} from '@solana/web3.js'
import { mnemonicToEntropy } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english'
import { getEvmPrivateKey, getSolanaKeypair } from './wallet-core'
import {
  getCardanoSpendingKey,
  buildCardanoTx,
  decodeCardanoAddress,
  minAdaForOutput,
  type CardanoAsset,
  type CardanoUtxo
} from './cardano-pure'
import type { WalletConfig } from './secure-store'
import { alchemyRpcUrl, heliusRpcUrl, blockfrostFetch, ankrRpcUrl, tatumRpcUrl } from './api-proxy'
import {
  MONAD_RPCS, PUBLIC_RPCS, EVM_CHAINS as EVM_CHAIN_DEFS,
  TESTNET_EVM_CHAINS as TESTNET_EVM_CHAIN_DEFS, TESTNET_PUBLIC_RPCS,
  KOIOS_URL, TESTNET_KOIOS_URL, isTestnet
} from './chain-config'
import { koiosAddressUtxos, koiosSubmitTx } from './cardano-koios'
import {
  encodeErc20Transfer, encodeNftTransfer,
  resolveEvmNftStandard, assertEvmNftOwnership,
} from './asset-transfer'
import { buildSplTransferIxs, getSplMintInfo, associatedTokenAddress } from './spl-transfer'

// ─── Shared types ─────────────────────────────────────────────────────────────

export interface SendResult {
  txHash: string
  explorerUrl: string
}

export interface FeeEstimate {
  fee: string          // human-readable, e.g. "0.000021"
  feeSymbol: string    // e.g. "ETH"
  /**
   * Fee in USD. RAW NUMBER — the renderer converts it to the user's display
   * currency and formats it (lib/currency.ts). Fees are routinely worth a
   * fraction of a cent, so the formatter picks the precision; the per-chain
   * `.toFixed(4)`/`.toFixed(6)` guesses that used to live here are gone.
   */
  feeUsd: number | null
}

/**
 * Which transfer semantics a send uses. Omitted by every caller that moves the
 * chain's native coin — that is the default and the pre-existing behaviour.
 *
 * Mirrored in src/renderer/types/wallet.ts; the renderer deliberately doesn't
 * import across the main boundary (tsconfig.web.json scopes it to src/renderer),
 * so the two definitions are kept in step by asset-send.contract.test.ts.
 *
 * 'erc721'/'erc1155' also cover Tron's TRC-721/TRC-1155, which share the ABI.
 */
export type NftStandard = 'erc721' | 'erc1155' | 'spl' | 'cardano'

export type SendAsset =
  | { kind: 'token'; contractAddress: string; decimals: number; symbol?: string }
  | {
      kind: 'nft'
      contractAddress: string
      tokenId: string
      standard: NftStandard
      quantity?: string
    }

// Tron + Dogecoin senders live in their own modules (TRON HTTP API / UTXO signing
// are unlike the viem-centric EVM path here). Re-exported so callers import from one
// place, mirroring how Cardano signing lives in cardano-pure.ts.
export { sendTronTransaction, estimateTronFee } from './tron'
export { sendDogecoinTransaction, estimateDogecoinFee } from './dogecoin'
export { sendBitcoinTransaction, estimateBitcoinFee } from './bitcoin'
// Privacy Mode chains. './monero' lazy-imports the ~10 MB monero-ts WASM
// internally, so these re-exports cost nothing until a Monero call happens.
export { sendMoneroTransaction, estimateMoneroFee } from './monero'
export { sendZcashTransaction, estimateZcashFee } from './zcash'

// ─── EVM ──────────────────────────────────────────────────────────────────────

// Custom chains not yet exported by viem 2.21
const monad = defineChain({ id: 143, name: 'Monad', nativeCurrency: { name: 'Monad', symbol: 'MON', decimals: 18 }, rpcUrls: { default: { http: ['https://rpc.monad.xyz'] } } })
const abstractChain = defineChain({ id: 2741, name: 'Abstract', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: ['https://api.mainnet.abs.xyz'] } } })
const apeChain = defineChain({ id: 33139, name: 'ApeChain', nativeCurrency: { name: 'ApeCoin', symbol: 'APE', decimals: 18 }, rpcUrls: { default: { http: ['https://rpc.apechain.com/http'] } } })
const robinhood = defineChain({ id: 4663, name: 'Robinhood Chain', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: ['https://rpc.mainnet.chain.robinhood.com'] } } })
// Arc's gas token is native USDC, carried with 18 decimals at the protocol level.
const arc = defineChain({ id: 5042, name: 'Arc', nativeCurrency: { name: 'USDC', symbol: 'USDC', decimals: 18 }, rpcUrls: { default: { http: ['https://rpc.mainnet.arc.io'] } } })
const soneium = defineChain({ id: 1868, name: 'Soneium', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: ['https://rpc.soneium.org'] } } })
// Native gas asset is ETH; WLD is an ERC-20 on this chain (verified 2026-09-20).
const worldchain = defineChain({ id: 480, name: 'WorldChain', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: ['https://worldchain-mainnet.g.alchemy.com/public'] } } })
// 999 = HyperEVM mainnet (998 is its testnet) - verified by eth_chainId 2026-09-20.
const hyperEvm = defineChain({ id: 999, name: 'HyperEVM', nativeCurrency: { name: 'Hyperliquid', symbol: 'HYPE', decimals: 18 }, rpcUrls: { default: { http: ['https://rpc.hyperliquid.xyz/evm'] } } })

interface EvmChainEntry {
  chain: Chain
  rpcUrl: (cfg: WalletConfig) => string
  explorer: string
  nativeSymbol: string
}

// Exported for chain-parity tests (M-8): every chain advertised elsewhere
// (chain-config, swap layer) must have a sender entry here, or users can see
// balances/quotes for a chain they can't actually transact on (the BSC bug).
export const EVM_CHAINS: Record<string, EvmChainEntry> = {
  ethereum:   { chain: mainnet,       rpcUrl: cfg => alchemyRpcUrl('eth-mainnet', cfg),     explorer: 'https://etherscan.io/tx',                               nativeSymbol: 'ETH'  },
  arbitrum:   { chain: arbitrum,      rpcUrl: cfg => alchemyRpcUrl('arb-mainnet', cfg),     explorer: 'https://arbiscan.io/tx',                                nativeSymbol: 'ETH'  },
  optimism:   { chain: optimism,      rpcUrl: cfg => alchemyRpcUrl('opt-mainnet', cfg),     explorer: 'https://optimistic.etherscan.io/tx',                    nativeSymbol: 'ETH'  },
  base:       { chain: base,          rpcUrl: cfg => alchemyRpcUrl('base-mainnet', cfg),    explorer: 'https://basescan.org/tx',                               nativeSymbol: 'ETH'  },
  polygon:    { chain: polygon,       rpcUrl: cfg => alchemyRpcUrl('polygon-mainnet', cfg), explorer: 'https://polygonscan.com/tx',                            nativeSymbol: 'POL'  },
  avalanche:  { chain: avalanche,     rpcUrl: cfg => alchemyRpcUrl('avax-mainnet', cfg),    explorer: 'https://snowtrace.io/tx',                               nativeSymbol: 'AVAX' },
  blast:      { chain: blast,         rpcUrl: cfg => alchemyRpcUrl('blast-mainnet', cfg),   explorer: 'https://blastscan.io/tx',                               nativeSymbol: 'ETH'  },
  // BSC: advertised by the swap layer (swap-proxy/executor + UI token lists) but
  // had no sender entry, so BSC swaps quoted then threw (M-1). Public RPC for
  // broadcast, matching the other non-Alchemy chains here.
  bsc:        { chain: bsc,           rpcUrl: () => 'https://bsc-dataseed.binance.org',                            explorer: 'https://bscscan.com/tx',                                nativeSymbol: 'BNB'  },
  gnosis:     { chain: gnosis,        rpcUrl: () => 'https://rpc.gnosischain.com',                                  explorer: 'https://gnosisscan.io/tx',                              nativeSymbol: 'XDAI' },
  monad:      { chain: monad,         rpcUrl: () => 'https://rpc.monad.xyz',                                        explorer: 'https://monadexplorer.com/tx',                          nativeSymbol: 'MON'  },
  abstract:   { chain: abstractChain, rpcUrl: () => 'https://api.mainnet.abs.xyz',                                  explorer: 'https://abscan.org/tx',                                 nativeSymbol: 'ETH'  },
  apechain:   { chain: apeChain,      rpcUrl: () => 'https://rpc.apechain.com/http',                                explorer: 'https://apescan.io/tx',                                 nativeSymbol: 'APE'  },
  robinhood:  { chain: robinhood,     rpcUrl: cfg => alchemyRpcUrl('robinhood-mainnet', cfg), explorer: 'https://robinhoodchain.blockscout.com/tx',              nativeSymbol: 'ETH'  },
  arc:        { chain: arc,           rpcUrl: cfg => alchemyRpcUrl('arc-mainnet', cfg),     explorer: 'https://explorer.arc.io/tx',                            nativeSymbol: 'USDC' },
  ronin:      { chain: ronin,         rpcUrl: () => 'https://api.roninchain.com/rpc',                               explorer: 'https://app.roninchain.com/tx',                         nativeSymbol: 'RON'  },
  soneium:    { chain: soneium,       rpcUrl: () => 'https://rpc.soneium.org',                                      explorer: 'https://soneium.blockscout.com/tx',                     nativeSymbol: 'ETH'  },
  worldchain: { chain: worldchain,    rpcUrl: () => 'https://worldchain-mainnet.g.alchemy.com/public',              explorer: 'https://worldchain-mainnet.explorer.alchemy.com/tx',    nativeSymbol: 'ETH'  },
  zora:       { chain: zora,          rpcUrl: () => 'https://rpc.zora.energy',                                      explorer: 'https://explorer.zora.energy/tx',                       nativeSymbol: 'ETH'  },
  hyperevm:   { chain: hyperEvm,      rpcUrl: () => 'https://rpc.hyperliquid.xyz/evm',                              explorer: 'https://purrsec.com/tx',                                nativeSymbol: 'HYPE' },
  bittorrent: { chain: bitTorrent,    rpcUrl: () => 'https://rpc.bt.io',                                            explorer: 'https://bttcscan.com/tx',                               nativeSymbol: 'BTT'  }
}

// ─── Testnet Mode sender entries (same string ids as mainnet) ─────────────────
// viem ships the Sepolia-family chains; the rest are defined inline (matching
// chain-config TESTNET_EVM_CHAINS chainIds/RPCs).
const monadTestnet = defineChain({ id: 10143, name: 'Monad Testnet', nativeCurrency: { name: 'Monad', symbol: 'MON', decimals: 18 }, rpcUrls: { default: { http: ['https://testnet-rpc.monad.xyz'] } }, testnet: true })
const abstractTestnet = defineChain({ id: 11124, name: 'Abstract Testnet', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: ['https://api.testnet.abs.xyz'] } }, testnet: true })
const apeChainCurtis = defineChain({ id: 33111, name: 'ApeChain Curtis', nativeCurrency: { name: 'ApeCoin', symbol: 'APE', decimals: 18 }, rpcUrls: { default: { http: ['https://curtis.rpc.caldera.xyz/http'] } }, testnet: true })
const robinhoodTestnet = defineChain({ id: 46630, name: 'Robinhood Chain Testnet', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: ['https://rpc.testnet.chain.robinhood.com'] } }, testnet: true })
const roninSaigon = defineChain({ id: 2021, name: 'Ronin Saigon', nativeCurrency: { name: 'Ronin', symbol: 'RON', decimals: 18 }, rpcUrls: { default: { http: ['https://saigon-testnet.roninchain.com/rpc'] } }, testnet: true })
const soneiumMinato = defineChain({ id: 1946, name: 'Soneium Minato', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: ['https://rpc.minato.soneium.org'] } }, testnet: true })
const worldchainSepolia = defineChain({ id: 4801, name: 'World Chain Sepolia', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: ['https://worldchain-sepolia.g.alchemy.com/public'] } }, testnet: true })
const hyperEvmTestnet = defineChain({ id: 998, name: 'HyperEVM Testnet', nativeCurrency: { name: 'Hyperliquid', symbol: 'HYPE', decimals: 18 }, rpcUrls: { default: { http: ['https://rpc.hyperliquid-testnet.xyz/evm'] } }, testnet: true })
// viem's bitTorrentTestnet is chainId 1028 (legacy); live Donau testnet is 1029 (0x405).
const bitTorrentDonau = defineChain({ id: 1029, name: 'BitTorrent Chain Donau', nativeCurrency: { name: 'BitTorrent', symbol: 'BTT', decimals: 18 }, rpcUrls: { default: { http: ['https://pre-rpc.bt.io'] } }, testnet: true })

export const TESTNET_EVM_SENDERS: Record<string, EvmChainEntry> = {
  ethereum:   { chain: sepolia,           rpcUrl: cfg => alchemyRpcUrl('eth-sepolia', cfg),        explorer: 'https://sepolia.etherscan.io/tx',                       nativeSymbol: 'ETH'  },
  arbitrum:   { chain: arbitrumSepolia,   rpcUrl: cfg => alchemyRpcUrl('arb-sepolia', cfg),        explorer: 'https://sepolia.arbiscan.io/tx',                        nativeSymbol: 'ETH'  },
  optimism:   { chain: optimismSepolia,   rpcUrl: cfg => alchemyRpcUrl('opt-sepolia', cfg),        explorer: 'https://sepolia-optimism.etherscan.io/tx',              nativeSymbol: 'ETH'  },
  base:       { chain: baseSepolia,       rpcUrl: cfg => alchemyRpcUrl('base-sepolia', cfg),       explorer: 'https://sepolia.basescan.org/tx',                       nativeSymbol: 'ETH'  },
  polygon:    { chain: polygonAmoy,       rpcUrl: cfg => alchemyRpcUrl('polygon-amoy', cfg),       explorer: 'https://amoy.polygonscan.com/tx',                       nativeSymbol: 'POL'  },
  avalanche:  { chain: avalancheFuji,     rpcUrl: () => 'https://api.avax-test.network/ext/bc/C/rpc', explorer: 'https://testnet.snowtrace.io/tx',                    nativeSymbol: 'AVAX' },
  blast:      { chain: blastSepolia,      rpcUrl: cfg => alchemyRpcUrl('blast-sepolia', cfg),      explorer: 'https://sepolia.blastscan.io/tx',                       nativeSymbol: 'ETH'  },
  gnosis:     { chain: gnosisChiado,      rpcUrl: () => 'https://rpc.chiadochain.net',             explorer: 'https://gnosis-chiado.blockscout.com/tx',               nativeSymbol: 'XDAI' },
  monad:      { chain: monadTestnet,      rpcUrl: () => 'https://testnet-rpc.monad.xyz',           explorer: 'https://testnet.monadexplorer.com/tx',                  nativeSymbol: 'MON'  },
  abstract:   { chain: abstractTestnet,   rpcUrl: () => 'https://api.testnet.abs.xyz',             explorer: 'https://sepolia.abscan.org/tx',                         nativeSymbol: 'ETH'  },
  apechain:   { chain: apeChainCurtis,    rpcUrl: () => 'https://curtis.rpc.caldera.xyz/http',     explorer: 'https://curtis.explorer.caldera.xyz/tx',                nativeSymbol: 'APE'  },
  robinhood:  { chain: robinhoodTestnet,  rpcUrl: cfg => alchemyRpcUrl('robinhood-testnet', cfg),  explorer: 'https://explorer.testnet.chain.robinhood.com/tx',       nativeSymbol: 'ETH'  },
  ronin:      { chain: roninSaigon,       rpcUrl: () => 'https://saigon-testnet.roninchain.com/rpc', explorer: 'https://saigon-app.roninchain.com/tx',                nativeSymbol: 'RON'  },
  soneium:    { chain: soneiumMinato,     rpcUrl: () => 'https://rpc.minato.soneium.org',          explorer: 'https://soneium-minato.blockscout.com/tx',              nativeSymbol: 'ETH'  },
  worldchain: { chain: worldchainSepolia, rpcUrl: () => 'https://worldchain-sepolia.g.alchemy.com/public', explorer: 'https://worldchain-sepolia.explorer.alchemy.com/tx', nativeSymbol: 'ETH' },
  zora:       { chain: zoraSepolia,       rpcUrl: () => 'https://sepolia.rpc.zora.energy',         explorer: 'https://sepolia.explorer.zora.energy/tx',               nativeSymbol: 'ETH'  },
  hyperevm:   { chain: hyperEvmTestnet,   rpcUrl: () => 'https://rpc.hyperliquid-testnet.xyz/evm', explorer: 'https://testnet.purrsec.com/tx',                        nativeSymbol: 'HYPE' },
  bittorrent: { chain: bitTorrentDonau,   rpcUrl: () => 'https://pre-rpc.bt.io',                   explorer: 'https://testnet.bttcscan.com/tx',                       nativeSymbol: 'BTT'  }
}

// User-added networks (config.customChains) get a sender entry built on the fly,
// so estimate/send resolve them instead of silently falling back to the
// `entries.ethereum` default (which would broadcast on the wrong chain).
export function customEvmSenders(config: WalletConfig): Record<string, EvmChainEntry> {
  const out: Record<string, EvmChainEntry> = {}
  for (const c of config.customChains ?? []) {
    out[c.id] = {
      chain: defineChain({
        id: c.chainId,
        name: c.name,
        nativeCurrency: { name: c.nativeSymbol, symbol: c.nativeSymbol, decimals: 18 },
        rpcUrls: { default: { http: [c.rpcUrl] } }
      }),
      rpcUrl: () => c.rpcUrl,
      // Stored value is the explorer origin; transactions live under /tx/<hash>.
      explorer: c.explorerUrl ? `${c.explorerUrl}/tx` : '',
      nativeSymbol: c.nativeSymbol
    }
  }
  return out
}

/** Sender entries for the active mode — every lookup below goes through this. */
function evmEntries(config: WalletConfig): Record<string, EvmChainEntry> {
  if (isTestnet(config)) return TESTNET_EVM_SENDERS
  const custom = customEvmSenders(config)
  // Built-ins spread last so a custom entry can never shadow a supported chain.
  return Object.keys(custom).length === 0 ? EVM_CHAINS : { ...custom, ...EVM_CHAINS }
}

// Keyless public fallbacks keyed by numeric EVM chain id (derived from chain-config
// so the string-keyed PUBLIC_RPCS doesn't have to be duplicated here).
const PUBLIC_RPCS_BY_CHAIN_ID: Record<number, string[]> = Object.fromEntries(
  EVM_CHAIN_DEFS
    .filter(c => c.chainId != null)
    .map(c => [c.chainId as number, PUBLIC_RPCS[c.id] ?? []])
)
const TESTNET_PUBLIC_RPCS_BY_CHAIN_ID: Record<number, string[]> = Object.fromEntries(
  TESTNET_EVM_CHAIN_DEFS
    .filter(c => c.chainId != null)
    .map(c => [c.chainId as number, TESTNET_PUBLIC_RPCS[c.id] ?? []])
)
// numeric chainId → our string chain id, so we can resolve the keyed Ankr fallback.
const ID_BY_CHAIN_ID: Record<number, string> = Object.fromEntries(
  EVM_CHAIN_DEFS.filter(c => c.chainId != null).map(c => [c.chainId as number, c.id])
)

// Build the transport for estimates/sends. Monad rotates its whole public set
// (each endpoint has a tiny rate limit). Every other chain tries its primary
// (proxy/Alchemy or own public node) FIRST and only fails over to the keyless
// PUBLIC_RPCS on a transport error (timeout/connection/5xx) — a normal broadcast
// still goes to the proxy; public nodes are the safety net when it's unreachable.
function evmTransport(entry: EvmChainEntry, config: WalletConfig): Transport {
  if (entry.chain.id === 143) return fallback(MONAD_RPCS.map(u => http(u, { timeout: 8_000 })))
  const publicByChainId = isTestnet(config) ? TESTNET_PUBLIC_RPCS_BY_CHAIN_ID : PUBLIC_RPCS_BY_CHAIN_ID
  const urls = [entry.rpcUrl(config), ...(publicByChainId[entry.chain.id] ?? [])]
  // Ankr slugs are mainnet-only — never appended in testnet mode (it would
  // silently broadcast to MAINNET for a same-id testnet chain).
  const sid = isTestnet(config) ? undefined : ID_BY_CHAIN_ID[entry.chain.id]
  const ankr = sid ? ankrRpcUrl(sid, config) : undefined
  if (ankr) urls.push(ankr)   // keyed Ankr as the reliable last-resort fallback
  const tatum = sid ? tatumRpcUrl(sid, config) : undefined
  if (tatum) urls.push(tatum) // keyed Tatum gateway (Abstract/HyperEVM thin nodes)
  return urls.length > 1
    ? fallback(urls.map(u => http(u, { timeout: 10_000 })))
    : http(urls[0])
}

/**
 * Turn a send request into the actual EVM call to make.
 *
 * Native sends pass value straight to the recipient. Token and NFT sends instead
 * call the asset's own contract with encoded calldata and zero value — so `to`
 * becomes the contract and the recipient moves into the arguments.
 *
 * Both estimateEvmFee and sendEvmTransaction go through here. That is the point:
 * the fee the user is shown is measured against byte-for-byte the same calldata
 * that later gets broadcast, and the on-chain standard/ownership checks happen
 * once, at estimate time, rather than surfacing as a revert after they've paid.
 */
async function buildEvmAssetTx(
  client: PublicClient,
  from: string,
  to: string,
  amount: string,
  asset?: SendAsset
): Promise<{ to: `0x${string}`; data?: `0x${string}`; value: bigint }> {
  if (!asset) {
    return { to: to as `0x${string}`, value: parseEther(amount) }
  }

  if (asset.kind === 'token') {
    return {
      to: asset.contractAddress as `0x${string}`,
      data: encodeErc20Transfer(to, amount, asset.decimals),
      value: 0n
    }
  }

  if (asset.standard !== 'erc721' && asset.standard !== 'erc1155') {
    throw new Error(`Cannot send a ${asset.standard} asset on an EVM chain`)
  }

  // Never encode from the renderer's hint alone — re-derive it on-chain.
  const standard = await resolveEvmNftStandard(client, asset.contractAddress, asset.standard)
  await assertEvmNftOwnership({
    client, standard, contract: asset.contractAddress,
    tokenId: asset.tokenId, owner: from, quantity: asset.quantity
  })

  return {
    to: asset.contractAddress as `0x${string}`,
    data: encodeNftTransfer({
      standard, from, to, tokenId: asset.tokenId, quantity: asset.quantity
    }),
    value: 0n
  }
}

export async function estimateEvmFee(
  from: string,
  to: string,
  amountEth: string,
  config: WalletConfig,
  chainId = 'ethereum',
  asset?: SendAsset
): Promise<FeeEstimate> {
  const entries = evmEntries(config)
  const entry = entries[chainId] ?? entries.ethereum
  const transport = evmTransport(entry, config)
  const client = createPublicClient({ chain: entry.chain, transport })

  const call = await buildEvmAssetTx(client as PublicClient, from, to, amountEth, asset)

  const [gasEstimate, feeData] = await Promise.all([
    client.estimateGas({
      account: from as `0x${string}`,
      to: call.to,
      value: call.value,
      ...(call.data ? { data: call.data } : {})
    }),
    client.estimateFeesPerGas().catch(() => null)
  ])

  // Use EIP-1559 maxFeePerGas when available, fall back to legacy gasPrice
  const gasPrice = feeData?.maxFeePerGas ?? await client.getGasPrice()
  const feeWei = gasEstimate * gasPrice
  const feeNative = Number(feeWei) / 1e18
  const feeSymbol = entry.nativeSymbol

  let feeUsd: number | null = null
  // Custom chains have no known CoinGecko id — the 'ethereum' fallback in
  // getCoingeckoId would price their native token as ETH, so skip USD entirely.
  if (!isTestnet(config) && !chainId.startsWith('custom-')) {
    try {
      const priceRes = await fetch(
        `https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(getCoingeckoId(chainId))}&vs_currencies=usd`,
        { signal: AbortSignal.timeout(5_000) }
      )
      const priceJson = await priceRes.json() as Record<string, { usd?: number }>
      const price = Object.values(priceJson)[0]?.usd ?? 0
      if (price > 0) feeUsd = feeNative * price
    } catch { /* price optional */ }
  }

  return { fee: feeNative.toFixed(8), feeSymbol, feeUsd }
}

function getCoingeckoId(chainId: string): string {
  const map: Record<string, string> = {
    ethereum: 'ethereum', arbitrum: 'ethereum', optimism: 'ethereum',
    base: 'ethereum', blast: 'ethereum', soneium: 'ethereum', zora: 'ethereum', abstract: 'ethereum',
    robinhood: 'ethereum', arc: 'usd-coin',
    polygon: 'matic-network', avalanche: 'avalanche-2', gnosis: 'xdai',
    monad: 'monad-token', apechain: 'apecoin', ronin: 'ronin',
    worldchain: 'ethereum', hyperevm: 'hyperliquid', bittorrent: 'bittorrent'
  }
  return map[chainId] ?? 'ethereum'
}

export async function sendEvmTransaction(
  mnemonic: string,
  to: string,
  amountEth: string,
  config: WalletConfig,
  chainId = 'ethereum',
  accountIndex = 0,
  asset?: SendAsset
): Promise<SendResult> {
  const entries = evmEntries(config)
  const entry = entries[chainId] ?? entries.ethereum
  const pk = await getEvmPrivateKey(mnemonic, accountIndex)
  const account = privateKeyToAccount(pk)
  const transport = evmTransport(entry, config)
  const walletClient = createWalletClient({ chain: entry.chain, transport, account })
  const publicClient = createPublicClient({ chain: entry.chain, transport })

  const call = await buildEvmAssetTx(
    publicClient as PublicClient, account.address, to, amountEth, asset
  )

  const hash = await walletClient.sendTransaction({
    to: call.to,
    value: call.value,
    ...(call.data ? { data: call.data } : {})
  })

  // Custom chains may have no explorer — '' hides the link (SendModal guards on
  // truthiness, and '/0xhash' would otherwise be a broken relative link).
  return { txHash: hash, explorerUrl: entry.explorer ? `${entry.explorer}/${hash}` : '' }
}

// Reverse lookup: numeric EVM chain id → chain entry (for raw/swap txs)
function evmEntryByChainId(chainId: number, config: WalletConfig): EvmChainEntry | null {
  for (const entry of Object.values(evmEntries(config))) {
    if (entry.chain.id === chainId) return entry
  }
  return null
}

export interface RawEvmTx {
  to: string
  data?: string
  value?: string   // hex ("0x..") or decimal string of wei
  gas?: string     // hex or decimal gas limit
  chainId: number
  /**
   * Pin the nonce instead of letting viem pick one.
   *
   * Used by the swap executor to make an ambiguous broadcast recoverable: if a
   * send times out, the same nonce is re-checked and re-used rather than a fresh
   * one being taken, so a transaction that actually landed cannot be sent twice
   * as two different transactions.
   */
  nonce?: number
}

export type EvmSimulationOutcome =
  /** The node executed the call and it did not revert. */
  | { status: 'pass' }
  /** The node executed the call and it REVERTED — the transaction would fail. */
  | { status: 'revert'; reason: string }
  /** Could not get an answer (RPC down, method unsupported, timeout). Not a verdict. */
  | { status: 'unavailable'; reason: string }

/**
 * Dry-run an EVM transaction with `eth_call` from the address that would sign it.
 *
 * The three outcomes are kept apart on purpose. "Reverted" is evidence the
 * transaction fails; "unavailable" is the absence of evidence. Collapsing them
 * into a boolean would either block every swap whenever an RPC hiccups, or wave
 * through a transaction that is known to fail. The swap policy decides which
 * outcomes are acceptable for which tier.
 */
export async function simulateRawEvmTransaction(
  from: string,
  tx: RawEvmTx,
  config: WalletConfig,
): Promise<EvmSimulationOutcome> {
  const entry = evmEntryByChainId(tx.chainId, config)
  if (!entry) return { status: 'unavailable', reason: `Unsupported EVM network (chainId ${tx.chainId})` }
  try {
    const client = createPublicClient({ chain: entry.chain, transport: evmTransport(entry, config) })
    await client.call({
      account: from as `0x${string}`,
      to: tx.to as `0x${string}`,
      data: (tx.data && tx.data !== '0x' ? tx.data : undefined) as `0x${string}` | undefined,
      value: toBig(tx.value) ?? 0n,
      ...(toBig(tx.gas) != null ? { gas: toBig(tx.gas) } : {}),
    })
    return { status: 'pass' }
  } catch (err) {
    const e = err as { name?: string; shortMessage?: string; message?: string; details?: string }
    const text = `${e.name ?? ''} ${e.shortMessage ?? ''} ${e.details ?? ''} ${e.message ?? ''}`.toLowerCase()
    // viem raises the same error class for "the contract reverted" and for "the
    // node refused to answer", so the distinction has to come from the text.
    const reverted =
      text.includes('revert') || text.includes('execution reverted') ||
      e.name === 'ContractFunctionExecutionError' || e.name === 'CallExecutionError' && text.includes('revert')
    const reason = e.shortMessage || e.details || e.message || 'unknown error'
    if (reverted) return { status: 'revert', reason }
    return { status: 'unavailable', reason }
  }
}

const ALLOWANCE_SELECTOR = '0xdd62ed3e'   // allowance(address,address)

/**
 * Current ERC-20 allowance, or null when it cannot be read.
 *
 * Lets the executor skip an approval that is already in place — which is not
 * just a gas saving: some tokens (USDT is the classic) revert on a non-zero to
 * non-zero approve, so blindly re-approving can fail a swap that would have
 * worked.
 */
/**
 * A read-only client for an EVM network over the wallet's own transport (the
 * primary node first, then the public fallbacks) — the same nodes a send uses.
 */
export function evmReadClient(chainId: number, config: WalletConfig): PublicClient | null {
  const entry = evmEntryByChainId(chainId, config)
  return entry ? createPublicClient({ chain: entry.chain, transport: evmTransport(entry, config) }) as PublicClient : null
}

export async function readErc20Allowance(
  token: string, owner: string, spender: string, chainId: number, config: WalletConfig,
): Promise<bigint | null> {
  const entry = evmEntryByChainId(chainId, config)
  if (!entry) return null
  try {
    const client = createPublicClient({ chain: entry.chain, transport: evmTransport(entry, config) })
    const pad = (a: string) => a.toLowerCase().replace(/^0x/, '').padStart(64, '0')
    const result = await client.call({
      to: token as `0x${string}`,
      data: `${ALLOWANCE_SELECTOR}${pad(owner)}${pad(spender)}` as `0x${string}`,
    })
    if (!result.data || result.data === '0x') return null
    return BigInt(result.data)
  } catch {
    return null
  }
}

/** Next nonce for an address, counting transactions already in the mempool. */
/**
 * What `owner` actually holds of the asset a swap sells: an ERC-20 balance, or
 * the native balance when `token` is null. Null when it could not be read — an
 * RPC failure is not evidence of a zero balance, so callers must not treat it as
 * one.
 */
export async function readEvmSellBalance(
  token: string | null, owner: string, chainId: number, config: WalletConfig,
): Promise<bigint | null> {
  const entry = evmEntryByChainId(chainId, config)
  if (!entry) return null
  try {
    const client = createPublicClient({ chain: entry.chain, transport: evmTransport(entry, config) })
    if (!token) return await client.getBalance({ address: owner as `0x${string}` })
    const pad = (a: string) => a.toLowerCase().replace(/^0x/, '').padStart(64, '0')
    const result = await client.call({
      to: token as `0x${string}`,
      data: `0x70a08231${pad(owner)}` as `0x${string}`,   // balanceOf(address)
    })
    if (!result.data || result.data === '0x') return null
    return BigInt(result.data)
  } catch {
    return null
  }
}

/**
 * How much of `token` a CONFIRMED transaction credited to `recipient`: the sum
 * of that token's Transfer events to the recipient in the receipt. Null when it
 * cannot be determined (no receipt yet, reverted, RPC failure) — never 0 for
 * "unknown". Native coin moved by a contract leaves no event, so it is not
 * measurable here and callers must not pass a native sentinel.
 */
export async function readEvmTokenCredit(
  chainId: number, txHash: string, token: string, recipient: string, config: WalletConfig,
): Promise<bigint | null> {
  const entry = evmEntryByChainId(chainId, config)
  if (!entry) return null
  try {
    const client = createPublicClient({ chain: entry.chain, transport: evmTransport(entry, config) })
    const receipt = await client.getTransactionReceipt({ hash: txHash as `0x${string}` })
    if (receipt.status !== 'success') return null
    const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
    const to = recipient.toLowerCase().replace(/^0x/, '').padStart(64, '0')
    let total = 0n
    for (const log of receipt.logs) {
      if (log.address.toLowerCase() !== token.toLowerCase()) continue
      if ((log.topics[0] ?? '').toLowerCase() !== TRANSFER) continue
      if ((log.topics[2] ?? '').toLowerCase().replace(/^0x/, '') !== to) continue
      total += BigInt(log.data)
    }
    return total
  } catch {
    return null
  }
}

export async function getEvmPendingNonce(
  address: string,
  chainId: number,
  config: WalletConfig,
): Promise<number | null> {
  const entry = evmEntryByChainId(chainId, config)
  if (!entry) return null
  try {
    const client = createPublicClient({ chain: entry.chain, transport: evmTransport(entry, config) })
    return await client.getTransactionCount({ address: address as `0x${string}`, blockTag: 'pending' })
  } catch {
    return null
  }
}

const toBig = (v?: string): bigint | undefined =>
  (v == null || v === '' || v === '0x') ? undefined : BigInt(v)

/**
 * Sign + broadcast an arbitrary EVM transaction (to/data/value) on the chain
 * identified by numeric chainId. Used for swap routes (SwapKit returns calldata).
 * viem fills nonce + fees; gas limit is taken from the caller when provided.
 */
export async function sendRawEvmTransaction(
  mnemonic: string,
  tx: RawEvmTx,
  config: WalletConfig,
  accountIndex = 0
): Promise<SendResult> {
  const entry = evmEntryByChainId(tx.chainId, config)
  if (!entry) throw new Error(`Unsupported EVM network (chainId ${tx.chainId}) — can't sign here yet.`)

  const pk = await getEvmPrivateKey(mnemonic, accountIndex)
  const account = privateKeyToAccount(pk)
  const walletClient = createWalletClient({ chain: entry.chain, transport: evmTransport(entry, config), account })

  let hash: `0x${string}`
  try {
    hash = await walletClient.sendTransaction({
      to: tx.to as `0x${string}`,
      data: (tx.data && tx.data !== '0x' ? tx.data : undefined) as `0x${string}` | undefined,
      value: toBig(tx.value) ?? 0n,
      gas: toBig(tx.gas),
      ...(tx.nonce != null ? { nonce: tx.nonce } : {}),
    })
  } catch (err) {
    // viem wraps RPC failures as a generic "unknown RPC error". Log the full chain
    // so the real reason (fees / nonce / revert) is visible in the terminal.
    const e = err as { shortMessage?: string; details?: string; cause?: { message?: string; details?: string } }
    console.error(`[tx-sender] broadcast failed on chainId ${tx.chainId} — full error:`, err)
    console.error('[tx-sender] shortMessage:', e.shortMessage, '| details:', e.details, '| cause:', e.cause)
    throw new Error(e.cause?.details || e.cause?.message || e.shortMessage || (err as Error).message || 'Transaction failed')
  }

  return { txHash: hash, explorerUrl: `${entry.explorer}/${hash}` }
}

/** A transaction signed locally and NOT yet broadcast, with the hash it will have on chain. */
export interface SignedEvmTransaction {
  /** The signed, serialized transaction (never persisted by callers). */
  serialized: `0x${string}`
  /** keccak256 of `serialized` — the hash the network will report for it. */
  txHash: string
}

/**
 * Sign `tx` with `pk` for `chain` over `transport`, WITHOUT broadcasting it.
 * Fees and gas are filled by viem; the nonce must be pinned by the caller, so
 * the result is the only transaction this account can ever land at that nonce.
 * Exported for tests (a `custom` transport stands in for the RPC).
 */
export async function signPreparedEvmTransaction(
  pk: `0x${string}`, chain: Chain, transport: Transport, tx: RawEvmTx & { nonce: number },
): Promise<SignedEvmTransaction> {
  if (!Number.isSafeInteger(tx.nonce) || tx.nonce < 0) throw new Error('A pinned nonce is required to sign without sending.')
  if (tx.chainId !== chain.id) throw new Error(`Refusing to sign for chainId ${tx.chainId} on ${chain.name}.`)
  const account = privateKeyToAccount(pk)
  const walletClient = createWalletClient({ chain, transport, account })
  const request = await walletClient.prepareTransactionRequest({
    to: tx.to as `0x${string}`,
    data: (tx.data && tx.data !== '0x' ? tx.data : undefined) as `0x${string}` | undefined,
    value: toBig(tx.value) ?? 0n,
    gas: toBig(tx.gas),
    nonce: tx.nonce,
    chain,
    account,
  })
  const serialized = await walletClient.signTransaction(request as Parameters<typeof walletClient.signTransaction>[0])
  return { serialized, txHash: keccak256(serialized) }
}

/**
 * Sign an EVM transaction locally WITHOUT broadcasting it (see
 * `signPreparedEvmTransaction`). Lets a caller record the transaction's hash
 * durably BEFORE it can reach the network, then broadcast the exact bytes with
 * `broadcastSignedEvmTransaction`. Same network registry as `sendRawEvmTransaction`
 * (Testnet Mode resolves only testnet chains).
 */
export async function signRawEvmTransaction(
  mnemonic: string, tx: RawEvmTx & { nonce: number }, config: WalletConfig, accountIndex = 0,
): Promise<SignedEvmTransaction> {
  const entry = evmEntryByChainId(tx.chainId, config)
  if (!entry) throw new Error(`Unsupported EVM network (chainId ${tx.chainId}) — can't sign here yet.`)
  const pk = await getEvmPrivateKey(mnemonic, accountIndex)
  return signPreparedEvmTransaction(pk, entry.chain, evmTransport(entry, config), tx)
}

/** Broadcast an already-signed transaction (from `signRawEvmTransaction`). */
export async function broadcastSignedEvmTransaction(
  chainId: number, serialized: `0x${string}`, config: WalletConfig,
): Promise<SendResult> {
  const entry = evmEntryByChainId(chainId, config)
  if (!entry) throw new Error(`Unsupported EVM network (chainId ${chainId}).`)
  const client = createPublicClient({ chain: entry.chain, transport: evmTransport(entry, config) })
  try {
    const hash = await client.sendRawTransaction({ serializedTransaction: serialized })
    return { txHash: hash, explorerUrl: `${entry.explorer}/${hash}` }
  } catch (err) {
    const e = err as { shortMessage?: string; details?: string; cause?: { message?: string; details?: string } }
    throw new Error(e.cause?.details || e.cause?.message || e.shortMessage || (err as Error).message || 'Broadcast failed')
  }
}

// ─── Abstract Global Wallet (smart account) send ──────────────────────────────

/**
 * Send native ETH, an ERC-20, or an NFT FROM the Abstract Global Wallet (smart
 * account) on Abstract. The signer is this wallet's EOA, or `opts.signerKey` when
 * the user imported the AGW's own signer key from the Abstract portal — either way
 * it must be a K1 owner of the account, so callers MUST gate on `agwOwned`.
 * @abstract-foundation/agw-client builds + signs the zkSync EIP-712 (type-113)
 * account-abstraction transaction and auto-deploys the smart account on its first
 * send. The AGW pays its own gas, so it must hold a little ETH (no paymaster
 * sponsorship wired up here).
 */
export async function sendAgwTransaction(
  mnemonic: string,
  to: string,
  amount: string,
  config: WalletConfig,
  accountIndex = 0,
  opts?: { asset?: SendAsset; agwAddress?: string; signerKey?: string }
): Promise<SendResult> {
  // AGW is hidden in Testnet Mode (renderer gates it too) — hard-stop here so a
  // stale renderer can't accidentally fire a MAINNET Abstract transaction.
  if (isTestnet(config)) throw new Error('AGW sends are unavailable in Testnet Mode')

  const pk = opts?.signerKey
    ? opts.signerKey as `0x${string}`
    : await getEvmPrivateKey(mnemonic, accountIndex)
  const signer = privateKeyToAccount(pk)

  // Lazy-load the heavy SDK + zkSync-configured chain only when actually sending.
  const { createAbstractClient } = await import('@abstract-foundation/agw-client')
  const { abstract } = await import('viem/chains')

  const agwClient = await createAbstractClient({
    signer,
    chain: abstract,
    transport: http(EVM_CHAINS.abstract.rpcUrl(config)),
    ...(opts?.agwAddress ? { address: opts.agwAddress as `0x${string}` } : {})
  })

  const explorer = EVM_CHAINS.abstract.explorer

  // The smart account is the token holder, so `from` in an NFT transfer is the
  // AGW address — not the EOA that signs for it.
  const holder = agwClient.account.address
  const publicClient = createPublicClient({
    chain: EVM_CHAINS.abstract.chain,
    transport: evmTransport(EVM_CHAINS.abstract, config)
  })
  const call = await buildEvmAssetTx(
    publicClient as PublicClient, holder, to, amount, opts?.asset
  )

  const hash = await agwClient.sendTransaction({
    to: call.to,
    value: call.value,
    ...(call.data ? { data: call.data } : {})
  })

  return { txHash: hash, explorerUrl: `${explorer}/${hash}` }
}

/**
 * Block until an EVM tx is mined, and THROW if it reverted.
 *
 * This used to discard the receipt. A mined-but-reverted transaction has a
 * receipt just like a successful one, so an ERC-20 approval that reverted was
 * read as "approved" and the swap was fired against an allowance that was never
 * granted — which then failed on-chain, at the user's expense, one step later.
 * The caller sequences an approval before a swap precisely because the second
 * step depends on the first, so the status has to be checked.
 */
export async function waitForEvmReceipt(chainId: number, hash: string, config: WalletConfig): Promise<void> {
  const entry = evmEntryByChainId(chainId, config)
  if (!entry) return
  const client = createPublicClient({ chain: entry.chain, transport: evmTransport(entry, config) })
  const receipt = await client.waitForTransactionReceipt({ hash: hash as `0x${string}`, timeout: 120_000 })
  if (receipt.status === 'reverted') {
    throw new Error(`Transaction ${hash} reverted on-chain.`)
  }
}

// ─── Solana ───────────────────────────────────────────────────────────────────

export async function estimateSolanaFee(
  config: WalletConfig,
  opts?: { asset?: SendAsset; to?: string }
): Promise<FeeEstimate> {
  // Simple transfers on Solana cost 5000 lamports (0.000005 SOL)
  let feeLamports = 5000

  /**
   * An SPL transfer to someone who has never held this token has to create their
   * associated token account first, and the sender funds its rent — ~0.002 SOL,
   * four hundred times the signature fee. Quoting the bare 5000 here would be
   * flatly wrong, so probe whether the account already exists.
   */
  if (opts?.asset && opts.to) {
    try {
      const connection = new Connection(
        isTestnet(config) ? 'https://api.devnet.solana.com' : heliusRpcUrl(config),
        'confirmed'
      )
      const mint = new PublicKey(opts.asset.contractAddress)
      const { programId } = await getSplMintInfo(connection, mint)
      const destAta = associatedTokenAddress(mint, new PublicKey(opts.to), programId)
      const exists = await connection.getAccountInfo(destAta)
      if (!exists) {
        // Rent-exempt minimum for a 165-byte token account.
        feeLamports += await connection.getMinimumBalanceForRentExemption(165)
      }
    } catch {
      // Probe is best-effort — an unreachable RPC shouldn't block the estimate.
    }
  }

  const feeSol = feeLamports / LAMPORTS_PER_SOL

  let feeUsd: number | null = null
  if (!isTestnet(config)) {
    try {
      const priceRes = await fetch(
        'https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd'
      )
      const priceJson = await priceRes.json() as { solana?: { usd: number } }
      const price = priceJson.solana?.usd ?? 0
      if (price > 0) feeUsd = feeSol * price
    } catch { /* price optional */ }
  }

  return { fee: feeSol.toFixed(9), feeSymbol: 'SOL', feeUsd }
}

export async function sendSolanaTransaction(
  mnemonic: string,
  to: string,
  amountSol: string,
  config: WalletConfig,
  accountIndex = 0,
  asset?: SendAsset
): Promise<SendResult> {
  const keypair = await getSolanaKeypair(mnemonic, accountIndex)
  // Testnet Mode: devnet — same address, keyless canonical RPC.
  const connection = new Connection(
    isTestnet(config) ? 'https://api.devnet.solana.com' : heliusRpcUrl(config),
    'confirmed'
  )

  const tx = new Transaction()

  if (asset) {
    // Both an SPL token and an uncompressed NFT are the same instruction — an
    // NFT is just a mint with 0 decimals and supply 1, so it moves as a
    // transferChecked of exactly 1 base unit.
    if (asset.kind === 'nft' && asset.standard !== 'spl') {
      throw new Error(`Cannot send a ${asset.standard} asset on Solana`)
    }
    const mint = new PublicKey(asset.contractAddress)
    const mintInfo = await getSplMintInfo(connection, mint)
    // parseUnits is string-based, so an 18-decimal amount keeps every digit —
    // parseFloat would silently drop the low-order ones.
    const rawAmount = asset.kind === 'nft' ? 1n : parseUnits(amountSol, mintInfo.decimals)

    const ixs = await buildSplTransferIxs({
      connection, mint,
      from: keypair.publicKey,
      to: new PublicKey(to),
      rawAmount,
      mintInfo,
    })
    for (const ix of ixs) tx.add(ix)
  } else {
    const lamports = Math.round(parseFloat(amountSol) * LAMPORTS_PER_SOL)
    if (lamports <= 0) throw new Error('Amount must be greater than 0')

    tx.add(
      SystemProgram.transfer({
        fromPubkey: keypair.publicKey,
        toPubkey: new PublicKey(to),
        lamports
      })
    )
  }

  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash()
  tx.recentBlockhash = blockhash
  tx.feePayer = keypair.publicKey
  tx.sign(keypair)

  const sig = await connection.sendRawTransaction(tx.serialize(), {
    skipPreflight: false,
    preflightCommitment: 'confirmed'
  })

  await connection.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight })

  const cluster = isTestnet(config) ? '?cluster=devnet' : ''
  return { txHash: sig, explorerUrl: `https://solscan.io/tx/${sig}${cluster}` }
}

// ─── Cardano ──────────────────────────────────────────────────────────────────

export async function fetchUtxos(address: string, config: WalletConfig): Promise<CardanoUtxo[]> {
  // Testnet Mode: Blockfrost keys are network-scoped (mainnet key 403s on
  // preprod), so preprod UTXOs come from keyless Koios preprod directly.
  if (isTestnet(config)) {
    const koiosPreprod = await koiosAddressUtxos(address, TESTNET_KOIOS_URL)
    if (koiosPreprod) return koiosPreprod
    throw new Error('Could not fetch Cardano preprod UTXOs (Koios unavailable)')
  }

  try {
    const res = await blockfrostFetch(`addresses/${address}/utxos`, config)
    if (res.status === 404) return []   // address has no funds on-chain (definitive)
    if (res.ok) {
      const utxos = await res.json() as Array<{
        tx_hash: string
        tx_index: number
        amount: Array<{ unit: string; quantity: string }>
      }>
      return utxos.map(u => ({
        txHash: u.tx_hash,
        txIndex: u.tx_index,
        lovelace: BigInt(u.amount.find(a => a.unit === 'lovelace')?.quantity ?? '0'),
        // Native tokens MUST be carried through — dropping them here is what
        // burned NFTs on plain ADA sends (they vanish from the change output).
        assets: u.amount
          .filter(a => a.unit !== 'lovelace')
          .map(a => ({ unit: a.unit, quantity: BigInt(a.quantity) })),
      }))
    }
    // Non-404 error — fall through to the keyless Koios fallback below.
  } catch { /* Blockfrost unreachable — fall through to Koios */ }

  const koios = await koiosAddressUtxos(address)
  if (koios) return koios
  throw new Error('Could not fetch Cardano UTXOs (Blockfrost and Koios both unavailable)')
}

// ── Protocol parameters + chain tip ──────────────────────────────────────────
// The fee was a hardcoded 170000 lovelace, which is both wrong when the network
// raises min_fee and silently overpaid on small transfers. These fetch the real
// values, cached briefly, with the old constant kept only as an offline floor.

interface CardanoParams {
  minFeeA: bigint
  minFeeB: bigint
  coinsPerUtxoByte: bigint
}

const FALLBACK_PARAMS: CardanoParams = { minFeeA: 44n, minFeeB: 155381n, coinsPerUtxoByte: 4310n }
const PARAMS_TTL_MS = 10 * 60_000

let paramsCache: { at: number; testnet: boolean; params: CardanoParams } | null = null

async function fetchCardanoParams(config: WalletConfig): Promise<CardanoParams> {
  const testnet = isTestnet(config)
  if (paramsCache && paramsCache.testnet === testnet && Date.now() - paramsCache.at < PARAMS_TTL_MS) {
    return paramsCache.params
  }

  const remember = (params: CardanoParams): CardanoParams => {
    paramsCache = { at: Date.now(), testnet, params }
    return params
  }

  if (!testnet) {
    try {
      const res = await blockfrostFetch('epochs/latest/parameters', config, 10_000)
      if (res.ok) {
        const p = await res.json() as { min_fee_a?: number; min_fee_b?: number; coins_per_utxo_size?: string }
        if (p.min_fee_a && p.min_fee_b) {
          return remember({
            minFeeA: BigInt(p.min_fee_a),
            minFeeB: BigInt(p.min_fee_b),
            coinsPerUtxoByte: BigInt(p.coins_per_utxo_size ?? '4310'),
          })
        }
      }
    } catch { /* fall through to Koios */ }
  }

  try {
    const base = testnet ? TESTNET_KOIOS_URL : KOIOS_URL
    const res = await fetch(`${base}/epoch_params`, { signal: AbortSignal.timeout(10_000) })
    if (res.ok) {
      const rows = await res.json() as Array<{ min_fee_a?: number; min_fee_b?: number; coins_per_utxo_size?: number }>
      const p = rows?.[0]
      if (p?.min_fee_a && p?.min_fee_b) {
        return remember({
          minFeeA: BigInt(p.min_fee_a),
          minFeeB: BigInt(p.min_fee_b),
          coinsPerUtxoByte: BigInt(p.coins_per_utxo_size ?? 4310),
        })
      }
    }
  } catch { /* offline — use the floor below */ }

  return FALLBACK_PARAMS   // deliberately NOT cached, so we retry next time
}

/** Current absolute slot, or null when neither backend answers. */
export async function fetchCardanoTip(config: WalletConfig): Promise<bigint | null> {
  if (!isTestnet(config)) {
    try {
      const res = await blockfrostFetch('blocks/latest', config, 10_000)
      if (res.ok) {
        const block = await res.json() as { slot?: number }
        if (typeof block.slot === 'number') return BigInt(block.slot)
      }
    } catch { /* fall through to Koios */ }
  }
  try {
    const base = isTestnet(config) ? TESTNET_KOIOS_URL : KOIOS_URL
    const res = await fetch(`${base}/tip`, { signal: AbortSignal.timeout(10_000) })
    if (res.ok) {
      const rows = await res.json() as Array<{ abs_slot?: number }>
      const slot = rows?.[0]?.abs_slot
      if (typeof slot === 'number') return BigInt(slot)
    }
  } catch { /* no tip — the caller omits the TTL rather than guessing one */ }
  return null
}

/** Two hours of slots (1 slot ≈ 1 s) — long enough to survive a slow relay. */
const TTL_SLOTS = 7200n

/** Minimum fee for a transaction of `size` bytes: min_fee_a * size + min_fee_b. */
function feeForSize(size: number, params: CardanoParams): bigint {
  return params.minFeeA * BigInt(size) + params.minFeeB
}

export async function estimateCardanoFee(
  _address: string,
  config: WalletConfig
): Promise<FeeEstimate> {
  // Same protocol parameters the send path uses, sized for a typical 1-in/2-out
  // transfer, so the quoted fee matches what actually gets paid.
  const params = await fetchCardanoParams(config)
  const feeLovelace = feeForSize(TYPICAL_TX_SIZE, params)
  const feeAda = Number(feeLovelace) / 1e6

  let feeUsd: number | null = null
  try {
    const priceRes = await fetch(
      'https://api.coingecko.com/api/v3/simple/price?ids=cardano&vs_currencies=usd'
    )
    const priceJson = await priceRes.json() as { cardano?: { usd: number } }
    const price = priceJson.cardano?.usd ?? 0
    if (price > 0) feeUsd = feeAda * price
  } catch { /* price optional */ }

  return { fee: feeAda.toFixed(6), feeSymbol: 'ADA', feeUsd }
}

/** ~1 input, 2 outputs, 1 witness. Only used for the pre-send estimate. */
const TYPICAL_TX_SIZE = 300

/**
 * SendAsset → the ledger's `unit` + quantity.
 *
 * The collectibles fetcher SPLITS a CNFT's unit for display — policy id into
 * contractAddress, hex asset name into tokenId — because that's what the UI
 * shows. Fungible tokens keep the whole unit in contractAddress. Rejoining the
 * two halves here is what keeps that display decision out of the send path.
 */
export function cardanoAssetFor(asset: SendAsset, amount: string): CardanoAsset {
  if (asset.kind === 'nft') {
    if (asset.standard !== 'cardano') {
      throw new Error(`Cannot send a ${asset.standard} asset on Cardano`)
    }
    return { unit: `${asset.contractAddress}${asset.tokenId}`, quantity: 1n }
  }
  const quantity = parseUnits(amount, asset.decimals)
  if (quantity <= 0n) throw new Error('Amount must be greater than 0')
  return { unit: asset.contractAddress, quantity }
}

export async function sendCardanoTransaction(
  mnemonic: string,
  fromAddress: string,
  toAddress: string,
  amountAda: string,
  config: WalletConfig,
  accountIndex = 0,
  asset?: SendAsset
): Promise<SendResult> {
  const built = await prepareCardanoTransfer({ mnemonic, fromAddress, toAddress, amountAda, config, accountIndex, asset })
  return submitSignedCardanoTx(built.txCbor, built.txHash, config)
}

export interface PreparedCardanoTransfer {
  txCbor: Uint8Array
  txHash: string
  fee: bigint
  /** "txHash#index" of every spent input. */
  inputs: string[]
}

/**
 * Build and SIGN a Cardano transfer without submitting it, so a caller can save
 * the hash before the first network action. `amountLovelace` (exact) wins over
 * `amountAda`; `ttlSlots` overrides the default validity window.
 */
export async function prepareCardanoTransfer(opts: {
  mnemonic: string; fromAddress: string; toAddress: string; config: WalletConfig; accountIndex?: number
  amountAda?: string; amountLovelace?: bigint; asset?: SendAsset; ttlSlots?: bigint
}): Promise<PreparedCardanoTransfer> {
  const { mnemonic, fromAddress, toAddress, config, accountIndex = 0, asset } = opts
  const amountAda = opts.amountAda ?? '0'
  const cleaned = mnemonic.trim().toLowerCase().replace(/\s+/g, ' ')
  const entropy = mnemonicToEntropy(cleaned, wordlist)
  const spendKey = getCardanoSpendingKey(entropy, accountIndex)

  // Fetch UTXOs and select enough to cover amount + fee
  const allUtxos = await fetchUtxos(fromAddress, config)
  if (allUtxos.length === 0) throw new Error('No UTXOs found — address has no funds on-chain')

  const [params, tip] = await Promise.all([fetchCardanoParams(config), fetchCardanoTip(config)])
  if (opts.ttlSlots !== undefined && tip === null) throw new Error('The current Cardano slot could not be read, so the transfer cannot be given a safe expiry.')
  const ttl = tip === null ? undefined : tip + (opts.ttlSlots ?? TTL_SLOTS)

  const toAddrBytes = decodeCardanoAddress(toAddress)
  const fromAddrBytes = decodeCardanoAddress(fromAddress)

  /**
   * Native assets never travel alone on Cardano: every output must carry enough
   * ADA to cover its own size (the min-ADA / "token dust" rule). So for a token
   * or CNFT send the user names no ADA amount at all — we compute the minimum
   * the output needs and attach exactly that, and buildCardanoTx returns the
   * rest as change. `amountAda` is ignored on this path.
   */
  const sendAssets = asset ? [cardanoAssetFor(asset, amountAda)] : undefined

  const amountLovelace = sendAssets
    ? minAdaForOutput(toAddrBytes, sendAssets, params.coinsPerUtxoByte)
    : opts.amountLovelace ?? BigInt(Math.round(parseFloat(amountAda) * 1_000_000))
  if (amountLovelace <= 0n) throw new Error('Amount must be greater than 0')

  // Prefer pure-ADA UTxOs. Every asset on a selected input has to be returned in
  // the change output, and an asset-bearing change output needs extra min-ADA —
  // so pulling in tokens we aren't sending only makes the transaction harder to
  // balance. Larger first within each group, to keep the input count down.
  const byValueDesc = (a: CardanoUtxo, b: CardanoUtxo): number =>
    a.lovelace === b.lovelace ? 0 : a.lovelace < b.lovelace ? 1 : -1

  // When we're sending a native asset, that preference inverts for the UTxOs
  // actually carrying it: the transaction cannot balance until they're in, so
  // selecting them first avoids pulling in unrelated inputs (and their own
  // min-ADA change burden) on the way there.
  const sendUnits = new Set((sendAssets ?? []).map(a => a.unit))
  const carriesSendAsset = (u: CardanoUtxo): boolean =>
    (u.assets ?? []).some(a => sendUnits.has(a.unit))

  const ordered = [
    ...allUtxos.filter(carriesSendAsset).sort(byValueDesc),
    ...allUtxos.filter(u => !carriesSendAsset(u) && (u.assets?.length ?? 0) === 0).sort(byValueDesc),
    ...allUtxos.filter(u => !carriesSendAsset(u) && (u.assets?.length ?? 0) > 0).sort(byValueDesc),
  ]

  /**
   * Select inputs, then converge on the real fee: the fee depends on the signed
   * size, and the size depends on the fee's own CBOR width, so we build, measure,
   * re-fee and rebuild. Two passes is enough in practice; the loop guards the
   * case where a wider fee integer tips the size over a byte boundary.
   */
  const build = (selected: CardanoUtxo[], fee: bigint) => buildCardanoTx({
    utxos: selected,
    toAddress: toAddrBytes,
    changeAddress: fromAddrBytes,
    amountLovelace,
    sendAssets,
    fee,
    ttl,
    coinsPerUtxoByte: params.coinsPerUtxoByte,
    spendKey,
  })

  const selected: CardanoUtxo[] = []
  let sum = 0n
  let built: ReturnType<typeof build> | null = null
  let lastError: Error | null = null

  for (const utxo of ordered) {
    selected.push(utxo)
    sum += utxo.lovelace
    // A first guess big enough to cover a typical transaction; refined below.
    if (sum < amountLovelace + feeForSize(TYPICAL_TX_SIZE, params)) continue

    try {
      let fee = feeForSize(TYPICAL_TX_SIZE, params)
      let candidate = build(selected, fee)
      for (let pass = 0; pass < 3; pass++) {
        const needed = feeForSize(candidate.txCbor.length, params)
        if (needed <= fee) break
        fee = needed
        candidate = build(selected, fee)
      }
      built = candidate
      break
    } catch (err) {
      // Not enough left for min-ADA change (usually because this input carried
      // tokens that must be returned). Add another input and try again.
      lastError = err instanceof Error ? err : new Error(String(err))
    }
  }

  if (!built) {
    if (sum < amountLovelace + feeForSize(TYPICAL_TX_SIZE, params)) {
      const needed = amountLovelace + feeForSize(TYPICAL_TX_SIZE, params)
      throw new Error(
        `Insufficient funds: have ${(Number(sum) / 1e6).toFixed(6)} ADA, need ${(Number(needed) / 1e6).toFixed(6)} ADA`
      )
    }
    throw lastError ?? new Error('Could not build a balanced Cardano transaction')
  }

  return {
    txCbor: built.txCbor, txHash: built.txHash, fee: built.fee,
    inputs: selected.map(u => `${u.txHash}#${u.txIndex}`),
  }
}

/** Submit an already-signed Cardano transaction (Blockfrost, then keyless Koios). */
export async function submitSignedCardanoTx(txCbor: Uint8Array, txHash: string, config: WalletConfig): Promise<SendResult> {
  // Testnet Mode: broadcast via keyless Koios preprod (Blockfrost keys are
  // network-scoped, so the mainnet proxy route can't submit preprod txs).
  if (isTestnet(config)) {
    await koiosSubmitTx(txCbor, TESTNET_KOIOS_URL)
    return { txHash, explorerUrl: `https://preprod.cardanoscan.io/transaction/${txHash}` }
  }

  // Submit via Blockfrost (proxy injects project_id; CBOR body passed through).
  // If Blockfrost is unreachable or rejects on transport grounds, fall back to the
  // keyless Koios /submittx so a down primary doesn't block the broadcast. (An
  // INVALID tx will be rejected by both — we then surface the Blockfrost reason.)
  let submitRes: Response | null = null
  try {
    submitRes = await blockfrostFetch('tx/submit', config, 20_000, {
      method: 'POST',
      headers: { 'Content-Type': 'application/cbor' },
      body: new Uint8Array(txCbor)   // fresh ArrayBuffer-backed copy → valid BodyInit
    })
  } catch { submitRes = null }

  if (submitRes && submitRes.ok) {
    return { txHash, explorerUrl: `https://cardanoscan.io/transaction/${txHash}` }
  }

  try {
    await koiosSubmitTx(txCbor)
    return { txHash, explorerUrl: `https://cardanoscan.io/transaction/${txHash}` }
  } catch (koiosErr) {
    if (submitRes) {
      const body = await submitRes.json().catch(() => ({})) as { message?: string }
      throw new Error(`Submit failed (${submitRes.status}): ${body.message ?? submitRes.statusText}`)
    }
    throw koiosErr instanceof Error ? koiosErr : new Error('Cardano submit failed')
  }
}

