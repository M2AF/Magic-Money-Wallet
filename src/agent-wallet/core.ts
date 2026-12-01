/**
 * Agent wallet add-on service: tool registry, argument checks, rate limit and
 * display-only events. See docs/AGENT-WALLET.md.
 *
 * Phase 2: the agent can pay out Sepolia ETH to owner-allowlisted addresses,
 * signed without per-transaction approval and only inside the owner's limits
 * (enforced in payout.ts). Owner actions (create, limits, resume, seed reveal)
 * are NOT tools: they exist only in the page's owner controls behind the
 * owner passphrase.
 *
 * Isolation: this module must never import Electron or the Magic Money vault
 * (src/main/secure-store, crypto-vault). scripts/build-agent-wallet.mjs fails
 * the build if any such module reaches the bundle.
 */
import { formatEther } from 'viem'
import { agentArgs, agentText } from '../main/agent-access-core'
import type { PayoutTx, WalletConfig } from './payout'

export const ADDON_VERSION = '0.2.0'

/** What the service can see of the agent's wallet. Implemented in runtime.ts. */
export interface WalletAccess {
  exists(): boolean
  /** Set when a wallet exists but cannot be opened (key protection or state failure): fail closed. */
  openError(): string | null
  address(): string
  stopped(): boolean
  config(): WalletConfig
  remaining(): { dailyRaw: string; totalRaw: string }
  balance(): Promise<string>
  history(): PayoutTx[]
  payout(args: Record<string, unknown>): Promise<PayoutTx>
  action(args: Record<string, unknown>): Promise<PayoutTx>
}
/** No wallet configured for this process (phase 1 behaviour and tests). */
export const NO_WALLET: WalletAccess = {
  exists: () => false, openError: () => null, address: () => { throw new Error('No agent wallet.') }, stopped: () => false,
  config: () => { throw new Error('No agent wallet.') }, remaining: () => ({ dailyRaw: '0', totalRaw: '0' }),
  balance: async () => { throw new Error('No agent wallet.') }, history: () => [],
  payout: async () => { throw new Error('No agent wallet.') }, action: async () => { throw new Error('No agent wallet.') },
}

export type AgentWalletEvent =
  | { type: 'tool-start'; id: number; tool: string; target: string; at: number }
  | { type: 'tool-end'; id: number; tool: string; target: string; outcome: 'ok' | 'failed'; at: number }
  | { type: 'state'; at: number }

export interface AgentWalletTool {
  name: string
  description: string
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required: string[]; additionalProperties: false }
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint?: boolean }
}

const objectSchema = (properties: Record<string, unknown> = {}, required: string[] = []) =>
  ({ type: 'object' as const, properties, required, additionalProperties: false as const })
const str = { type: 'string', minLength: 1, maxLength: 256 }
const read = { readOnlyHint: true, destructiveHint: false }
const QUOTE_KEYS = ['fromChain', 'toChain', 'fromToken', 'toToken', 'sellAmountRaw', 'slippageBps']
const PAYOUT_KEYS = ['requestId', 'chain', 'payoutId', 'amount']

export const AGENT_WALLET_TOOLS: readonly AgentWalletTool[] = [
  { name: 'agent_wallet_status', description: 'Read whether your agent wallet exists, its address, network, whether the owner stopped it and whether payouts can sign. No signing.', inputSchema: objectSchema(), annotations: read },
  { name: 'agent_wallet_addresses', description: 'Read your agent wallet addresses. This wallet is separate from the owner\'s wallets. No signing.', inputSchema: objectSchema(), annotations: read },
  { name: 'agent_wallet_balances', description: 'Read your agent wallet balances (Sepolia ETH in this version). No signing.', inputSchema: objectSchema(), annotations: read },
  { name: 'agent_wallet_history', description: 'Read your payout records. Incoming transfers are not listed in this version. No signing.', inputSchema: objectSchema(), annotations: read },
  { name: 'agent_wallet_quote', description: 'Estimate a swap on an allowlisted route. Not available until swaps are added; returns available:false. Cannot execute.',
    inputSchema: objectSchema({ fromChain: str, toChain: str, fromToken: str, toToken: str,
      sellAmountRaw: { type: 'string', pattern: '^[1-9][0-9]{0,77}$' }, slippageBps: { type: 'integer', minimum: 1, maximum: 500 } }, QUOTE_KEYS),
    annotations: read },
  { name: 'agent_wallet_limits', description: 'Read the owner\'s limits, remaining budget and payout addresses (with their payoutId). You cannot change them. No signing.', inputSchema: objectSchema(), annotations: read },
  { name: 'agent_wallet_payout', description: 'SEND Sepolia ETH from your agent wallet to one of the owner\'s payout addresses, chosen by payoutId from agent_wallet_limits. amount is a decimal ETH string. Signed automatically only within the owner\'s limits (amount plus maximum fee). Retrying the same requestId returns the same record and never sends twice. If a record is "failed" with no txHash, nothing was sent; only then use a new requestId. Never retry an "unknown" payout.',
    inputSchema: objectSchema({ requestId: { type: 'string', minLength: 1, maxLength: 80 }, chain: { const: 'sepolia' }, payoutId: { type: 'string', minLength: 1, maxLength: 8 },
      amount: { type: 'string', pattern: '^(0|[1-9][0-9]{0,40})(\\.[0-9]{1,18})?$' } }, PAYOUT_KEYS),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true } },
  { name: 'agent_wallet_action', description: 'Read a payout by requestId and reconcile its receipt (submitted is not confirmed). Never resends.', inputSchema: objectSchema({ requestId: { type: 'string', minLength: 1, maxLength: 80 } }, ['requestId']), annotations: read },
]

/** Fixed page control each tool points the display cursor at. Display only: never a click target. */
export const TOOL_TARGETS: Readonly<Record<string, string>> = {
  agent_wallet_status: 'status',
  agent_wallet_addresses: 'addresses',
  agent_wallet_balances: 'balances',
  agent_wallet_history: 'activity',
  agent_wallet_quote: 'swap-panel',
  agent_wallet_limits: 'limits',
  agent_wallet_payout: 'payout-button',
  agent_wallet_action: 'activity',
}

/** Proposed defaults (decision D3), shown until the owner sets real limits. */
export const PROPOSED_LIMITS = Object.freeze({
  perTradePercentOfFunded: 10,
  dailyPercentOfFunded: 30,
  drawdownStopPercent: 20,
  chains: Object.freeze(['sepolia', 'solana-devnet', 'cardano-preprod']),
  mainnet: false,
  routes: Object.freeze([] as string[]),
  payoutAddresses: Object.freeze([] as string[]),
})

const ABSENT = 'No agent wallet exists yet. Only the owner can create one, in the Agent Wallet tab.'
const RATE_PER_MINUTE = 60
const RECENT_EVENTS = 50
const eth = (raw: string) => formatEther(BigInt(raw))

/** Public view of a payout record for the agent and the page. */
export function payoutView(t: PayoutTx) {
  return { requestId: t.requestId, payoutId: t.payoutId, to: t.to, amountEth: eth(t.valueRaw), state: t.state, txHash: t.txHash, explorerUrl: t.explorerUrl,
    maxFeeEth: t.plan ? eth(t.plan.maxFeeRaw) : null, confirmations: t.confirmations, finalized: t.finalized, error: t.error, createdAt: t.createdAt }
}

export class AgentWalletService {
  private listeners = new Set<(event: AgentWalletEvent) => void>()
  private events: AgentWalletEvent[] = []
  private nextId = 1
  private window = 0
  private calls = 0

  constructor(private wallet: WalletAccess = NO_WALLET, private now: () => number = Date.now) {}

  tools(): AgentWalletTool[] { return structuredClone([...AGENT_WALLET_TOOLS]) }

  /** Subscribe to display events. Returns an unsubscribe function. */
  on(listener: (event: AgentWalletEvent) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  recent(): AgentWalletEvent[] { return structuredClone(this.events.filter(e => e.type !== 'state')) }
  /** Tell open pages to refresh (owner changes). */
  changed(): void { this.emit({ type: 'state', at: this.now() }) }

  status(): Record<string, unknown> {
    const w = this.wallet
    if (!w.exists()) return { exists: false, version: ADDON_VERSION, environment: 'testnet', stopped: false, signing: 'unavailable', message: ABSENT }
    const error = w.openError()
    if (error) return { exists: true, version: ADDON_VERSION, environment: 'testnet', stopped: true, signing: 'unavailable', message: error }
    const config = w.config()
    const signing = w.stopped() ? 'stopped' : config.configured ? 'payouts-within-limits' : 'not-configured'
    return { exists: true, version: ADDON_VERSION, environment: 'testnet', address: w.address(), chain: 'sepolia', stopped: w.stopped(),
      stoppedReason: w.stopped() ? config.stoppedReason : null, signing }
  }

  async call(tool: unknown, raw: unknown): Promise<unknown> {
    const name = agentText(tool, 'tool', 64)
    const target = TOOL_TARGETS[name]
    if (!target || !AGENT_WALLET_TOOLS.some(t => t.name === name)) throw new Error('Unknown tool.')
    if (this.now() - this.window >= 60_000) { this.window = this.now(); this.calls = 0 }
    if (++this.calls > RATE_PER_MINUTE) throw new Error('Rate limit reached; retry in one minute.')
    const id = this.nextId++
    this.emit({ type: 'tool-start', id, tool: name, target, at: this.now() })
    try {
      const result = await this.perform(name, raw)
      this.emit({ type: 'tool-end', id, tool: name, target, outcome: 'ok', at: this.now() })
      return structuredClone(result)
    } catch (error) {
      this.emit({ type: 'tool-end', id, tool: name, target, outcome: 'failed', at: this.now() })
      throw error
    }
  }

  private async perform(name: string, raw: unknown): Promise<unknown> {
    const args = name === 'agent_wallet_quote' ? agentArgs(raw, QUOTE_KEYS, QUOTE_KEYS)
      : name === 'agent_wallet_payout' ? agentArgs(raw, PAYOUT_KEYS, PAYOUT_KEYS)
      : name === 'agent_wallet_action' ? agentArgs(raw, ['requestId'], ['requestId'])
      : agentArgs(raw, [])
    if (name === 'agent_wallet_quote') validateQuote(args)
    if (name === 'agent_wallet_status') return this.status()
    const w = this.wallet
    if (name === 'agent_wallet_limits' && (!w.exists() || w.openError() || !w.config().configured)) {
      return { exists: w.exists(), active: false, proposedDefaults: PROPOSED_LIMITS,
        note: 'Proposed defaults only. The owner sets real limits and payout addresses in the Agent Wallet tab.' }
    }
    if (!w.exists()) return { exists: false, message: ABSENT }
    const error = w.openError()
    if (error) throw new Error(error)
    if (name === 'agent_wallet_addresses') return { exists: true, addresses: { sepolia: w.address() } }
    if (name === 'agent_wallet_balances') {
      let raw: string
      try { raw = await w.balance() } catch { throw new Error('Balance unavailable right now. This is not a zero balance.') }
      return { exists: true, balances: [{ chain: 'sepolia', symbol: 'ETH', decimals: 18, raw, amount: eth(raw) }] }
    }
    if (name === 'agent_wallet_history') return { exists: true, payouts: w.history().map(payoutView).reverse(), note: 'Incoming transfers are not listed in this version.' }
    if (name === 'agent_wallet_quote') return { exists: true, available: false, message: 'Swaps are not available in this version.' }
    if (name === 'agent_wallet_limits') {
      const c = w.config(), left = w.remaining()
      return { exists: true, active: true, chain: 'sepolia', stopped: w.stopped(), payouts: c.payouts.map(p => ({ payoutId: p.id, label: p.label, address: p.address })),
        perPayoutEth: eth(c.perSendRaw), perDayEth: eth(c.dailyRaw), totalEth: eth(c.totalRaw), maxFeeEth: eth(c.maxFeeRaw),
        remainingTodayEth: eth(left.dailyRaw), remainingTotalEth: eth(left.totalRaw), note: 'Limits include the maximum network fee.' }
    }
    if (name === 'agent_wallet_payout') return payoutView(await w.payout(args))
    return payoutView(await w.action(args))
  }

  private emit(event: AgentWalletEvent): void {
    if (event.type !== 'state') this.events = [...this.events, event].slice(-RECENT_EVENTS)
    for (const listener of this.listeners) {
      try { listener(structuredClone(event)) } catch { /* a broken display must never affect tools */ }
    }
  }
}

function validateQuote(args: Record<string, unknown>): void {
  for (const key of ['fromChain', 'toChain', 'fromToken', 'toToken']) agentText(args[key], key, 256)
  if (typeof args.sellAmountRaw !== 'string' || !/^[1-9][0-9]{0,77}$/.test(args.sellAmountRaw)) throw new Error('Invalid sellAmountRaw.')
  if (!Number.isInteger(args.slippageBps) || (args.slippageBps as number) < 1 || (args.slippageBps as number) > 500) throw new Error('Invalid slippageBps.')
}
