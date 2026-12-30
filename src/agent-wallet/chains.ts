/**
 * The agent wallet's chains (revision 4): every mainnet chain of the wallet core
 * except the privacy chains (Monero, Zcash, Midnight).
 *
 * `path` says how a send is signed:
 *   strict    build, sign, decode and verify, save the hash, broadcast once
 *   one-step  the core's own send function; an uncertain outcome is recorded as
 *             unknown and never retried
 *   none      read only (the core has no sender for this chain)
 */
import { isAddress, getAddress, parseUnits } from 'viem'
import * as btc from '@scure/btc-signer'
import { EVM_CHAINS } from '../main/tx-sender'
import { validateAddress } from '../main/address-validate'
import { nativeAddress } from '../main/x402-native-validation'
import { agentText } from '../main/agent-access-core'
import type { WalletAddresses } from '../main/wallet-core'
import { agentConfig } from './seams/secure-store'

export type Family = 'evm' | 'solana' | 'cardano' | 'bitcoin' | 'tron' | 'dogecoin' | 'polkadot'
export type SendPath = 'strict' | 'one-step' | 'none'
export interface AgentChain {
  id: string; name: string; family: Family; symbol: string; decimals: number
  chainId?: number; path: SendPath; tokens: boolean; explorer: string
  /** A custom EVM network the owner added or approved (id "custom-<chainId>"). */
  custom?: boolean
}

/**
 * Chains the agent wallet no longer uses (owner decision 2026-12-01: Blast and
 * Abstract are sunsetting or already shut down). No sends, swaps, balances or
 * page rows. Old journal records on them stay valid and readable; they are
 * never reconciled or resent. The desktop wallet's own chain list is unchanged.
 */
export const RETIRED_CHAINS: readonly string[] = Object.freeze(['blast', 'abstract'])
/**
 * Built-in chains the core can send on but has no balance reader for (BNB Smart
 * Chain is in tx-sender, not in chain-config's balance list). The owner adds them
 * as a custom network instead, which gets balances, tokens, sends and swaps.
 */
export const CUSTOM_ONLY_CHAINS: readonly string[] = Object.freeze(['bsc'])

/** EVM chain ids on the strict path (revision 4: Ethereum and Monad). */
export const STRICT_EVM = new Set([1, 143])

const EVM_NAMES: Record<string, string> = {
  ethereum: 'Ethereum', arbitrum: 'Arbitrum', optimism: 'Optimism', base: 'Base', polygon: 'Polygon', avalanche: 'Avalanche C-Chain', blast: 'Blast',
  bsc: 'BNB Smart Chain', gnosis: 'Gnosis', monad: 'Monad', abstract: 'Abstract', apechain: 'ApeChain', robinhood: 'Robinhood Chain', arc: 'Arc',
  ronin: 'Ronin', soneium: 'Soneium', worldchain: 'World Chain', zora: 'Zora', hyperevm: 'HyperEVM', bittorrent: 'BitTorrent Chain',
}

export const AGENT_CHAINS: readonly AgentChain[] = Object.freeze([
  ...Object.entries(EVM_CHAINS).filter(([id]) => !RETIRED_CHAINS.includes(id) && !CUSTOM_ONLY_CHAINS.includes(id)).map(([id, e]): AgentChain => ({
    id, name: EVM_NAMES[id] ?? e.chain.name, family: 'evm', symbol: e.nativeSymbol, decimals: e.chain.nativeCurrency.decimals,
    chainId: e.chain.id, path: STRICT_EVM.has(e.chain.id) ? 'strict' : 'one-step', tokens: true, explorer: e.explorer,
  })),
  ...([
  { id: 'solana', name: 'Solana', family: 'solana', symbol: 'SOL', decimals: 9, path: 'strict', tokens: true, explorer: 'https://solscan.io/tx' },
  { id: 'cardano', name: 'Cardano', family: 'cardano', symbol: 'ADA', decimals: 6, path: 'strict', tokens: false, explorer: 'https://cardanoscan.io/transaction' },
  { id: 'bitcoin', name: 'Bitcoin', family: 'bitcoin', symbol: 'BTC', decimals: 8, path: 'strict', tokens: false, explorer: 'https://mempool.space/tx' },
  { id: 'tron', name: 'Tron', family: 'tron', symbol: 'TRX', decimals: 6, path: 'one-step', tokens: false, explorer: 'https://tronscan.org/#/transaction' },
  { id: 'dogecoin', name: 'Dogecoin', family: 'dogecoin', symbol: 'DOGE', decimals: 8, path: 'one-step', tokens: false, explorer: 'https://blockchair.com/dogecoin/transaction' },
  { id: 'polkadot', name: 'Polkadot', family: 'polkadot', symbol: 'DOT', decimals: 10, path: 'none', tokens: false, explorer: 'https://polkadot.subscan.io/extrinsic' },
  ] satisfies AgentChain[]),
].map(c => Object.freeze(c)))

export const SOLANA_MAINNET = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' as const
export const CARDANO_MAINNET = 'cardano:mainnet' as const

/** A chain id a journal record may carry: a current agent chain or a retired one. */
export const CUSTOM_ID = /^custom-[1-9][0-9]{0,15}$/
/** A chain id a journal record may carry: a current, retired or custom chain (a removed custom network's records stay valid). */
export function knownChainId(id: unknown): boolean {
  return typeof id === 'string' && (AGENT_CHAINS.some(c => c.id === id) || RETIRED_CHAINS.includes(id) || CUSTOM_ONLY_CHAINS.includes(id) || CUSTOM_ID.test(id))
}

/** The owner's custom EVM networks, as agent chains (one-step path, 18-decimal native coin, ERC-20 tokens). */
export function customChains(): AgentChain[] {
  return agentConfig().customChains.map(c => ({
    id: c.id, name: c.name, family: 'evm' as const, symbol: c.nativeSymbol, decimals: 18, chainId: c.chainId,
    path: 'one-step' as const, tokens: true, explorer: c.explorerUrl ? `${c.explorerUrl}/tx` : '', custom: true,
  }))
}
/** Built-in agent chains plus the owner's custom networks. */
export function allChains(): AgentChain[] { return [...AGENT_CHAINS, ...customChains()] }

export function agentChain(raw: unknown): AgentChain {
  const id = agentText(raw, 'chain', 32).toLowerCase()
  const chains = allChains()
  const chain = chains.find(c => c.id === id)
  if (!chain) throw new Error(`Unknown chain. Use one of: ${chains.map(c => c.id).join(', ')}.`)
  return chain
}

/** The agent's own address on a chain family. */
export function ownAddress(addresses: WalletAddresses, family: Family): string {
  return family === 'evm' ? addresses.evm : family === 'bitcoin' ? addresses.bitcoin : addresses[family]
}

/** Validate a destination for a chain; returns its canonical form. Throws a fixed message. */
export function recipientFor(chain: AgentChain, raw: unknown, own: string): string {
  const to = agentText(raw, 'to', 128)
  let canonical: string
  switch (chain.family) {
    case 'evm':
      if (!isAddress(to, { strict: false }) || /^0x0{40}$/i.test(to)) throw new Error('Use a valid, nonzero EVM address.')
      canonical = getAddress(to); break
    case 'solana': canonical = nativeAddress(to, SOLANA_MAINNET); break
    case 'cardano': canonical = nativeAddress(to, CARDANO_MAINNET); break
    case 'bitcoin':
      try { btc.Address(btc.NETWORK).decode(to) } catch { throw new Error('Use a valid mainnet Bitcoin address.') }
      canonical = to; break
    default: {
      const check = validateAddress(chain.id, to, false)
      if (!check.valid) throw new Error(`Use a valid ${chain.name} address.`)
      canonical = to
    }
  }
  if (canonical.toLowerCase() === own.toLowerCase()) throw new Error('That is the agent wallet\'s own address.')
  return canonical
}

/** Decimal amount string to base units. Positive, at most `decimals` places. */
export function toRaw(raw: unknown, decimals: number): string {
  if (typeof raw !== 'string' || !/^(0|[1-9][0-9]{0,40})(\.[0-9]{1,36})?$/.test(raw)) throw new Error('amount must be a positive decimal string, for example "0.05".')
  const fraction = raw.split('.')[1] ?? ''
  if (fraction.length > decimals) throw new Error(`amount has more than ${decimals} decimal places.`)
  const value = parseUnits(raw, decimals)
  if (value <= 0n) throw new Error('amount must be greater than zero.')
  return value.toString()
}
