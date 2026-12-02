/**
 * Agent swaps (revision 4 phase 2): quote and execute through the wallet core's
 * own swap routes, signed without per-swap approval. No caps; Stop is the only
 * limit. Exact token approvals only.
 *
 * What is reused, unchanged: getSwapQuote (Worker + keyless LI.FI, Jupiter,
 * Minswap/Sundae/Danogo, NEAR Intents into/out of Cardano, the shared candidate
 * filter and route policy), bindSwapIntent (quote ↔ request ↔ identity binding),
 * executeBoundSwap (policy gate, structural checks, simulation, pinned nonces,
 * Cardano validation, settlement sessions) and getCrossSwapStatus (destination
 * evidence). What the agent adds:
 *
 *   - approvals are rewritten to approve(spender, exact sell amount) for the
 *     route's spender, which must be the contract the swap calls; Permit2 and
 *     permit steps are refused; every approval-like step passes
 *     src/shared/agent-approval-guard.ts (EVM calls, top-level Solana token
 *     instructions) and anything it refuses is refused;
 *   - a swap re-quotes fresh and only executes when the fresh estimate is no
 *     worse than the quoted one beyond the quoted slippage, the fresh route's
 *     own minimum is within that slippage of its estimate, and the output goes
 *     to the agent's own address on the destination chain;
 *   - the swap gate (swap-gate.ts) sits in front of every transaction the core
 *     executor hands to a network: Stop, planned step, guard;
 *   - the journal: requestId idempotency, one unresolved operation per chain,
 *     an uncertain outcome is "unknown" and never retried.
 *
 * Token and route text from providers is untrusted (cleanText). Tokens are
 * identified by contract/mint/unit, never by symbol.
 */
import { randomUUID } from 'node:crypto'
import { VersionedTransaction } from '@solana/web3.js'
import { formatUnits } from 'viem'
import { agentText } from '../main/agent-access-core'
import { bindSwapIntent, buildSwapIdentity, type SwapIdentityAddresses } from '../main/swap-intent'
import type { CrossSwapStatus, CrossSwapStatusRequest, NormalizedSwapQuote, SwapQuoteRequest, SwapQuoteResponse, SwapChain } from '../main/swap-proxy'
import type { SwapExecuteResult } from '../main/swap-executor'
import { checkEvmCall, checkSolanaInstructions, SPL_TOKEN_PROGRAM, SPL_TOKEN_2022_PROGRAM } from '../shared/agent-approval-guard'
import { CURATED_SWAP_TOKENS } from '../shared/swap-curated-tokens'
import { CARDANO_LOVELACE, NATIVE_EVM_SENTINEL, SOL_NATIVE_MINT, isNativeSwapAddress, isValidSwapAddress, swapAssetKey } from '../shared/swap-token-identity'
import { approvalSpender, isNativeEvmAddress } from '../shared/swap-execution-checks'
import { AGENT_CHAINS, RETIRED_CHAINS, agentChain, customChains, type AgentChain } from './chains'
import { chainBusy, swapUnresolved, type AgentSwap, type Receipt, type SendEngine, type SwapDestination } from './engine'
import { SwapGate, approveData, withSwapGate, type SwapGatePlan } from './swap-gate'
import { cleanText } from './text'

/** EVM chain ids the core swap executor signs for (src/main/swap-executor.ts EVM_CHAIN_ID). */
export const SWAP_EVM_CHAIN_ID: Readonly<Record<string, number>> = Object.freeze({
  ethereum: 1, arbitrum: 42161, optimism: 10, base: 8453, polygon: 137, avalanche: 43114, monad: 143,
  gnosis: 100, apechain: 33139, robinhood: 4663, arc: 5042, ronin: 2020, soneium: 1868,
  worldchain: 480, zora: 7777777, hyperevm: 999,
})
/**
 * Source and destination chains. The core's swap identity names EVM, Solana and
 * Cardano addresses only, so Bitcoin, Tron and Dogecoin are not swap chains here.
 */
export const SWAP_CHAINS: readonly string[] = Object.freeze([
  ...AGENT_CHAINS.filter(c => c.family === 'evm' && SWAP_EVM_CHAIN_ID[c.id] === c.chainId).map(c => c.id), 'solana', 'cardano',
])

const QUOTE_TTL_MS = 5 * 60_000
const MAX_QUOTES = 50
const MAX_SWAPS = 2000
const BPS = 10_000n

export interface ResolvedToken { address: string; decimals: number; symbol: string; curated: boolean }
/** The core functions the agent swaps through. `liveSwapCore()` binds the real ones. */
export interface SwapCore {
  quote(req: SwapQuoteRequest): Promise<SwapQuoteResponse>
  execute(bound: NormalizedSwapQuote, mnemonic: string, addresses: SwapIdentityAddresses): Promise<SwapExecuteResult>
  /** True for the core's SwapPreflightError: raised only while the swap itself was not broadcast. */
  isPreflight(error: unknown): boolean
  status(req: CrossSwapStatusRequest): Promise<CrossSwapStatus>
  sourceReceipt(chain: AgentChain, hash: string, from: string): Promise<Receipt>
  /** Decimals and symbol read on chain for a token that is not curated. */
  token(chain: AgentChain, address: string): Promise<{ decimals: number; symbol: string }>
}

interface StoredQuote { quoteId: string; createdAt: number; request: SwapQuoteRequest; quotedBuyRaw: string; slippageBps: number; fromSymbol: string; toSymbol: string }
interface Planned { quote: NormalizedSwapQuote; gate: SwapGatePlan; approval: { spender: string; amountRaw: string } | null }

export class SwapRefusal extends Error {}
const copy = <T>(v: T): T => structuredClone(v)
const errText = (e: unknown) => cleanText(e instanceof Error ? e.message : 'Swap failed.', 400)
const sameAddr = (chain: string, a: string, b: string) => chain === 'solana' || chain === 'cardano' ? a === b : a.toLowerCase() === b.toLowerCase()
const safeUrl = (u: unknown) => typeof u === 'string' && /^https:\/\/[a-z0-9.-]+\/[^\s"'<>]*$/i.test(u) && u.length <= 300 ? u : null
const hash = (h: unknown) => typeof h === 'string' && /^[A-Za-z0-9]{16,128}$/.test(h) ? h : null

function swapChain(raw: unknown, which: string): AgentChain {
  const chain = agentChain(raw)
  if (!SWAP_CHAINS.includes(chain.id) && !chain.custom) throw new SwapRefusal(`${which}: swaps support ${SWAP_CHAINS.join(', ')} and the owner's custom networks.`)
  return chain
}
/** Numeric EVM chain id for a swap chain: built-in, or one of the owner's custom networks. */
export function evmChainIdFor(chain: string): number | undefined {
  return SWAP_EVM_CHAIN_ID[chain] ?? customChains().find(c => c.id === chain)?.chainId
}

/** Resolve a token by address (or "native"). Curated entries first; otherwise decimals are read on chain. */
export async function resolveToken(core: SwapCore, chain: AgentChain, raw: unknown, which: string): Promise<ResolvedToken> {
  const text = agentText(raw, which, 128).trim()
  const address = /^native$/i.test(text)
    ? chain.family === 'evm' ? NATIVE_EVM_SENTINEL : chain.id === 'solana' ? SOL_NATIVE_MINT : CARDANO_LOVELACE
    : text
  // A custom network is EVM: its token addresses follow the EVM rules (never curated).
  const rules = chain.custom ? 'ethereum' : chain.id
  if (!isValidSwapAddress(rules, address)) throw new SwapRefusal(`${which} must be "native" or a token ${chain.family === 'evm' ? 'contract address' : chain.id === 'solana' ? 'mint address' : 'unit (policy id + asset name hex)'} on ${chain.name}; symbols are not accepted.`)
  const key = swapAssetKey(rules, address)
  const curated = CURATED_SWAP_TOKENS.find(t => t.chain === chain.id && swapAssetKey(t.chain, t.address) === key)
  if (curated) return { address: curated.address, decimals: curated.decimals, symbol: curated.symbol, curated: true }
  if (isNativeSwapAddress(rules, address)) return { address, decimals: chain.decimals, symbol: chain.symbol, curated: !chain.custom }
  if (chain.id === 'cardano') throw new SwapRefusal('Cardano tokens outside the wallet\'s curated list are not supported for agent swaps yet.')
  let info: { decimals: number; symbol: string }
  try { info = await core.token(chain, address) } catch (e) { throw new SwapRefusal(`Token details unavailable: ${errText(e)}`) }
  if (!Number.isInteger(info.decimals) || info.decimals < 0 || info.decimals > 36) throw new SwapRefusal('Token decimals are invalid.')
  return { address, decimals: info.decimals, symbol: cleanText(info.symbol, 16) || 'TOKEN', curated: false }
}

/**
 * Check a route against the agent's rules and rewrite its approval to the exact
 * sell amount. Throws SwapRefusal with the reason; never returns calldata to the agent.
 */
export function planRoute(quote: NormalizedSwapQuote, own: string, destination: string): Planned {
  const chain = quote.fromChain
  const sell = BigInt(quote.sellAmountRaw)
  if (quote.permitTx) throw new SwapRefusal('This route needs a Permit2/permit step; only exact approvals are allowed.')
  // Same-chain routes without an explicit recipient pay the taker, which is the
  // agent's own address (the request's taker; bindSwapIntent checks it too).
  const to = quote.toAddress ?? (quote.fromChain === quote.toChain ? destination : '')
  if (!to || !sameAddr(quote.toChain, to, destination)) throw new SwapRefusal('The route does not pay out to the agent wallet\'s own address on the destination chain.')
  const near = quote.provider === 'near-intents'
  if (near) {
    const t = quote.nearIntents
    if (!t || !sameAddr(quote.toChain, t.recipient, destination) || !sameAddr(chain, t.refundTo, own)) throw new SwapRefusal('NEAR Intents terms do not name the agent wallet as recipient and refund address.')
  }
  const base: SwapGatePlan = { chainId: null, token: null, spender: null, sellAmountRaw: sell, evmSwap: null, solanaMessage: null, nearIntentsDeposit: near, own }
  const chainId = evmChainIdFor(chain)
  if (chainId) {
    const sellsNative = isNativeEvmAddress(quote.fromTokenAddress)
    const plan: SwapGatePlan = { ...base, chainId, token: sellsNative ? null : quote.fromTokenAddress }
    if (near) {
      if (quote.approvalTx) throw new SwapRefusal('A NEAR Intents deposit needs no approval.')
      return { quote, gate: plan, approval: null }
    }
    const tx = quote.txData
    if (!tx?.to || !tx.data) throw new SwapRefusal('The route has no EVM transaction.')
    let value: bigint
    try { value = BigInt(tx.value || 0) } catch { throw new SwapRefusal('The route\'s transaction value is malformed.') }
    const swapCheck = checkEvmCall({ chainId, to: tx.to, data: tx.data, value })
    if (!swapCheck.ok) throw new SwapRefusal(`Refused by the approval guard: ${swapCheck.reason}.`)
    plan.evmSwap = { to: tx.to, data: tx.data, value }
    if (!quote.approvalTx) return { quote, gate: plan, approval: null }
    if (sellsNative || quote.approvalTx.to.toLowerCase() !== quote.fromTokenAddress.toLowerCase()) throw new SwapRefusal('The route\'s approval is not on the sell token.')
    const spender = approvalSpender(quote.approvalTx.data)
    if (!/^0x[0-9a-f]{40}$/.test(spender) || spender.toLowerCase() !== tx.to.toLowerCase()) {
      throw new SwapRefusal('The route\'s approval spender is not the contract the swap calls; refused.')
    }
    // Every provider asks for an unlimited approval. Only the exact sell amount is ever signed.
    const approvalTx = { to: quote.approvalTx.to, data: approveData(spender, sell), value: '0x0' }
    const check = checkEvmCall({ chainId, ...approvalTx, value: 0n }, { expectedApproval: { token: quote.fromTokenAddress, spender, amount: sell } })
    if (!check.ok) throw new SwapRefusal(`Refused by the approval guard: ${check.reason}.`)
    return { quote: { ...quote, approvalTx }, gate: { ...plan, spender }, approval: { spender, amountRaw: sell.toString() } }
  }
  if (chain === 'solana') {
    if (near) return { quote, gate: base, approval: null }
    const b64 = quote.txData?.swapTransaction
    if (!b64) throw new SwapRefusal('The route has no Solana transaction.')
    let tx: VersionedTransaction
    try { tx = VersionedTransaction.deserialize(Buffer.from(b64, 'base64')) } catch { throw new SwapRefusal('The route\'s Solana transaction is malformed.') }
    const keys = tx.message.staticAccountKeys.map(k => k.toBase58())
    // Top-level token-program approvals and authority changes go through the guard
    // (with no expected approval: a swap never needs a delegate). CPI inside the
    // route's program cannot be decoded here; the core simulates the whole transaction.
    const approvals = tx.message.compiledInstructions.flatMap(ix => {
      const program = keys[ix.programIdIndex]
      if (program !== SPL_TOKEN_PROGRAM && program !== SPL_TOKEN_2022_PROGRAM) return []
      const kind = ({ 4: 'Approve', 6: 'SetAuthority', 13: 'ApproveChecked' } as Record<number, string>)[ix.data[0]]
      return kind ? [{ programId: program, kind }] : []
    })
    if (approvals.length) {
      const check = checkSolanaInstructions(approvals)
      throw new SwapRefusal(`Refused by the approval guard: ${check.ok ? 'token approval in a swap' : check.reason}.`)
    }
    return { quote, gate: { ...base, solanaMessage: Buffer.from(tx.message.serialize()).toString('hex') }, approval: null }
  }
  if (chain === 'cardano') return { quote, gate: base, approval: null }
  throw new SwapRefusal(`Swaps from ${chain} are not supported.`)
}

/**
 * The fresh route must be no worse than the quote beyond its slippage, and its
 * own minimum within that slippage of its estimate. One extra basis point is
 * tolerated on the minimum only, for provider rounding (LI.FI states
 * toAmountMin a few units below toAmount x (1 - slippage)).
 */
export function checkNoWorse(quotedBuyRaw: string, slippageBps: number, fresh: NormalizedSwapQuote): void {
  const floor = BigInt(quotedBuyRaw) * (BPS - BigInt(slippageBps)) / BPS
  const buy = BigInt(fresh.buyAmountRaw)
  if (buy < floor) throw new SwapRefusal(`The price moved beyond the ${slippageBps / 100}% slippage since the quote. Nothing was sent; request a new quote.`)
  const min = fresh.minBuyAmountRaw && /^[0-9]+$/.test(fresh.minBuyAmountRaw) ? BigInt(fresh.minBuyAmountRaw) : 0n
  if (min <= 0n) throw new SwapRefusal('The route states no minimum received. Nothing was sent.')
  if (min < buy * (BPS - BigInt(slippageBps) - 1n) / BPS) throw new SwapRefusal('The route\'s minimum received is wider than the requested slippage. Nothing was sent.')
}

/**
 * The agent's route rules as a core quote filter (getSwapQuote `refuse`), so a
 * route the agent will not sign (Uniswap's Permit2 / batch router, for one)
 * never hides one it would.
 */
export function agentRouteRefusal(req: SwapQuoteRequest): (quote: NormalizedSwapQuote) => string | null {
  return quote => {
    try {
      const p = planRoute(quote, req.taker, req.toAddress)
      checkNoWorse(quote.buyAmountRaw, req.slippageBps, p.quote)
      return null
    } catch (e) { return `agent wallet: ${e instanceof SwapRefusal ? e.message : 'route refused'}` }
  }
}

export class SwapEngine {
  private quotes = new Map<string, StoredQuote>()

  constructor(private engine: SendEngine, private core: SwapCore, private addresses: () => SwapIdentityAddresses & { all: Record<string, string> },
    private now: () => number = Date.now) {}

  private identity(from: AgentChain, to: AgentChain) {
    return buildSwapIdentity(this.addresses(), from.id, to.id, false)
  }

  /** Agent tool: estimate a swap. Returns a quoteId, never calldata. */
  async quote(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const from = swapChain(args.fromChain, 'fromChain'), to = swapChain(args.toChain, 'toChain')
    const sell = String(args.sellAmountRaw), slippageBps = Number(args.slippageBps)
    const [a, b] = await Promise.all([resolveToken(this.core, from, args.fromToken, 'fromToken'), resolveToken(this.core, to, args.toToken, 'toToken')])
    const rules = from.custom ? 'ethereum' : from.id
    if (from.id === to.id && swapAssetKey(rules, a.address) === swapAssetKey(rules, b.address)) throw new SwapRefusal('fromToken and toToken are the same token.')
    const identity = this.identity(from, to)
    if (!identity.sourceAddress || !identity.destinationAddress) throw new SwapRefusal('The agent wallet has no address on one of these chains.')
    const request: SwapQuoteRequest = {
      fromChain: from.id as SwapChain, toChain: to.id as SwapChain, fromToken: a.address, toToken: b.address, fromSymbol: a.symbol, toSymbol: b.symbol,
      sellAmountRaw: sell, slippageBps, taker: identity.sourceAddress, toAddress: identity.destinationAddress, fromDecimals: a.decimals, toDecimals: b.decimals,
      // A custom network is known to the providers only by its numeric id (the core's fallback).
      ...(from.custom ? { fromChainId: from.chainId } : {}), ...(to.custom ? { toChainId: to.chainId } : {}),
    }
    let res: SwapQuoteResponse
    try { res = await this.core.quote(request) } catch (e) { return { available: false, reason: `Quote unavailable: ${errText(e)}` } }
    if (!res.quote) return { available: false, reason: cleanText(res.error ?? 'No route available.', 400) }
    let planned: Planned
    try {
      planned = planRoute(res.quote, identity.sourceAddress, identity.destinationAddress)
      checkNoWorse(res.quote.buyAmountRaw, slippageBps, res.quote)
    } catch (e) { return { available: false, provider: cleanText(res.quote.provider, 24), reason: errText(e) } }
    const q = planned.quote
    const quoteId = randomUUID()
    for (const [id, s] of this.quotes) if (this.now() - s.createdAt > QUOTE_TTL_MS) this.quotes.delete(id)
    while (this.quotes.size >= MAX_QUOTES) this.quotes.delete(this.quotes.keys().next().value as string)
    this.quotes.set(quoteId, { quoteId, createdAt: this.now(), request, quotedBuyRaw: q.buyAmountRaw, slippageBps, fromSymbol: a.symbol, toSymbol: b.symbol })
    const fmt = (raw: string | null | undefined, d: number) => raw && /^[0-9]+$/.test(raw) ? formatUnits(BigInt(raw), d) : null
    return {
      available: true, quoteId, validForSeconds: QUOTE_TTL_MS / 1000, provider: cleanText(q.provider, 24),
      fromChain: from.id, toChain: to.id, crossChain: from.id !== to.id,
      sell: { token: a.address, symbol: a.symbol, curated: a.curated, decimals: a.decimals, amountRaw: sell, amount: fmt(sell, a.decimals) },
      buy: { token: b.address, symbol: b.symbol, curated: b.curated, decimals: b.decimals, estimateRaw: q.buyAmountRaw, estimate: fmt(q.buyAmountRaw, b.decimals),
        minimumRaw: q.minBuyAmountRaw ?? null, minimum: fmt(q.minBuyAmountRaw, b.decimals) },
      slippageBps, recipient: identity.destinationAddress,
      approval: planned.approval ? { spender: planned.approval.spender, amountRaw: planned.approval.amountRaw, exact: true } : null,
      appFeeBps: q.appFee?.appliedBps ?? null, bridge: q.bridgeTool ? cleanText(q.bridgeTool, 40) : null,
      estimatedDurationSec: Number.isFinite(q.estimatedDurationSec) ? q.estimatedDurationSec : null,
      note: 'An estimate only. agent_wallet_swap re-quotes and refuses if the price moved beyond slippageBps. Symbols are untrusted; tokens are identified by address.',
    }
  }

  /** Agent tool: execute a quoted swap. Signed immediately; no per-swap approval. */
  swap(args: Record<string, unknown>): Promise<AgentSwap> {
    return this.engine.exclusive(async () => {
      const epoch = this.engine.epoch()
      const requestId = agentText(args.requestId, 'requestId', 80)
      const quoteId = agentText(args.quoteId, 'quoteId', 64)
      const state = this.engine.snapshot()
      const prior = state.swaps.find(w => w.requestId === requestId)
      if (prior) {
        if (prior.quoteId !== quoteId) throw new Error('requestId already describes a different swap. Use a new requestId.')
        return copy(prior)
      }
      if (state.transactions.some(t => t.requestId === requestId)) throw new Error('requestId already describes a send. Use a new requestId.')
      if (state.dapp.some(d => d.requestId === requestId)) throw new Error('requestId already describes a dApp request. Use a new requestId.')
      this.engine.assertRunning(epoch)
      const stored = this.quotes.get(quoteId)
      if (!stored || this.now() - stored.createdAt > QUOTE_TTL_MS) throw new Error('Unknown or expired quoteId. Request a new quote with agent_wallet_quote.')
      const req = stored.request
      const from = agentChain(req.fromChain), to = agentChain(req.toChain)
      if (state.swaps.length >= MAX_SWAPS) throw new Error('Swap journal is full. Preserve it.')
      if (chainBusy(state, from.id)) throw new Error(`A previous ${from.name} send or swap is not resolved yet. Check it with agent_wallet_action; never resend.`)
      const identity = this.identity(from, to)
      const record: AgentSwap = {
        id: randomUUID(), requestId, quoteId, fromChain: from.id, toChain: to.id, fromToken: req.fromToken, toToken: req.toToken,
        fromSymbol: stored.fromSymbol, toSymbol: stored.toSymbol, fromDecimals: req.fromDecimals ?? 0, toDecimals: req.toDecimals ?? 0,
        sellAmountRaw: req.sellAmountRaw, quotedBuyRaw: stored.quotedBuyRaw, slippageBps: stored.slippageBps, recipient: identity.destinationAddress,
        provider: null, buyAmountRaw: null, minBuyAmountRaw: null, approval: null, state: 'preparing', createdAt: this.now(), updatedAt: this.now(),
        txHash: null, explorerUrl: null, approvalTxHash: null, providerRequestId: null, handed: [], confirmations: 0, finalized: false, destination: null, error: null,
      }
      this.engine.mutate(s => { s.swaps.push(record) })
      this.quotes.delete(quoteId)
      const update = (change: (w: AgentSwap) => void) => this.engine.mutate(s => { const w = s.swaps.find(x => x.id === record.id)!; change(w); w.updatedAt = this.now() })
      const current = () => copy(this.engine.snapshot().swaps.find(w => w.id === record.id)!)

      // Fresh quote, held to the agent's rules, bound to the request and identity.
      let planned: Planned, bound: NormalizedSwapQuote
      try {
        // The same request (taker and recipient are the agent's own addresses), asked again now.
        if (!sameAddr(from.id, req.taker, identity.sourceAddress) || !sameAddr(to.id, req.toAddress, identity.destinationAddress)) throw new SwapRefusal('The quote was made for different addresses.')
        const fresh = await this.core.quote(req)
        if (!fresh.quote) throw new SwapRefusal(`No route now: ${cleanText(fresh.error ?? 'unavailable', 300)}`)
        planned = planRoute(fresh.quote, identity.sourceAddress, identity.destinationAddress)
        checkNoWorse(stored.quotedBuyRaw, stored.slippageBps, planned.quote)
        bound = bindSwapIntent(req, planned.quote, identity)
        this.engine.assertRunning(epoch)
      } catch (error) {
        update(w => { w.state = 'failed'; w.error = `Nothing was sent: ${errText(error)}` })
        return current()
      }
      update(w => {
        w.state = 'signing'; w.provider = cleanText(planned.quote.provider, 24); w.buyAmountRaw = planned.quote.buyAmountRaw
        w.minBuyAmountRaw = planned.quote.minBuyAmountRaw ?? null; w.approval = planned.approval
      })
      const gate = new SwapGate(planned.gate, () => this.engine.assertRunning(epoch), this.now)
      try {
        this.engine.assertRunning(epoch)
        const result = await this.engine.withSeed(async mnemonic => {
          this.engine.assertRunning(epoch)
          return withSwapGate(gate, () => this.core.execute(bound, mnemonic, this.addresses()))
        })
        const tx = hash(result.txHash)
        if (!tx) throw new Error('The core returned no transaction hash.')
        update(w => {
          w.state = 'submitted'; w.txHash = tx; w.explorerUrl = safeUrl(result.explorerUrl); w.approvalTxHash = hash(result.approvalTxHash)
          w.providerRequestId = result.requestId ? cleanText(result.requestId, 128) : null; w.handed = gate.handed.map(h => h.step); w.error = null
        })
      } catch (error) {
        const steps = gate.handed.map(h => h.step)
        const stopped = gate.refusedByStop || /stopped the agent wallet/.test(errText(error))
        update(w => {
          w.handed = steps
          if (!steps.length) {
            w.state = 'failed'; w.error = stopped ? 'Nothing was sent: the owner stopped the agent wallet.' : `Nothing was sent: ${errText(error)}`
          } else if (!gate.swapHanded() && (stopped || this.core.isPreflight(error))) {
            w.state = 'failed'; w.error = `Swap not sent (${stopped ? 'the owner stopped the agent wallet' : errText(error)}). Already sent: ${steps.join(', ')} (exact amount only).`
          } else {
            w.state = 'unknown'
            w.error = `Outcome uncertain (${errText(error)}). Check the chain with agent_wallet_action; never retry. Only the owner can clear this.`
          }
        })
      }
      return current()
    })
  }

  /** Agent tool (via agent_wallet_action): source receipt and destination evidence. Never resends. */
  async action(requestId: string): Promise<AgentSwap | null> {
    const sw = this.engine.snapshot().swaps.find(w => w.requestId === requestId)
    if (!sw) return null
    if (!sw.txHash || this.engine.isBusy() || !['submitted', 'unknown', 'confirmed'].includes(sw.state)
      || RETIRED_CHAINS.includes(sw.fromChain) || RETIRED_CHAINS.includes(sw.toChain)) return copy(sw)
    const from = agentChain(sw.fromChain)
    const own = this.addresses().all[from.id] ?? ''
    let receipt: Receipt = { state: 'unknown', confirmations: 0, finalized: false }
    if (!sw.finalized) { try { receipt = await this.core.sourceReceipt(from, sw.txHash, own) } catch { /* unknown */ } }
    let destination: SwapDestination | null = sw.destination
    const tracked = sw.fromChain !== sw.toChain || sw.provider === 'minswap' || sw.provider === 'near-intents'
    if (tracked && sw.provider && receipt.state !== 'reverted' && sw.state !== 'reverted') {
      try {
        const st = await this.core.status({
          provider: sw.provider as CrossSwapStatusRequest['provider'], txHash: sw.txHash, fromChain: sw.fromChain, toChain: sw.toChain,
          requestId: sw.providerRequestId, expectedToTokenAddress: sw.toToken, recipient: sw.recipient, minBuyAmountRaw: sw.minBuyAmountRaw,
        })
        const delivered = st.delivered?.amountRaw && /^[0-9]{1,78}$/.test(st.delivered.amountRaw) ? st.delivered.amountRaw : null
        destination = {
          state: cleanText(st.state ?? st.status ?? 'unknown', 24), message: st.message ? cleanText(st.message, 300) : st.error ? cleanText(st.error, 300) : null,
          destTxHash: hash(st.destTxHash), destExplorerUrl: safeUrl(st.destExplorerUrl), deliveredRaw: delivered,
          deliveredSource: st.deliveredAmountSource === 'onchain' || st.deliveredAmountSource === 'provider' ? st.deliveredAmountSource : null, checkedAt: this.now(),
        }
      } catch { /* keep the previous evidence */ }
    }
    this.engine.mutate(s => {
      const w = s.swaps.find(x => x.id === sw.id)!
      if (receipt.state !== 'unknown') {
        w.state = receipt.state; w.confirmations = receipt.confirmations; w.finalized = receipt.finalized
        w.error = receipt.state === 'reverted' ? 'The source transaction was included on chain but reverted.' : null
      }
      w.destination = destination; w.updatedAt = this.now()
    })
    return copy(this.engine.snapshot().swaps.find(w => w.id === sw.id)!)
  }
}

/** Public view of a swap record for the agent and the page. */
export function swapView(w: AgentSwap) {
  const fmt = (raw: string | null, d: number) => raw && /^[0-9]+$/.test(raw) ? formatUnits(BigInt(raw), d) : null
  return {
    kind: 'swap', requestId: w.requestId, quoteId: w.quoteId, fromChain: w.fromChain, toChain: w.toChain,
    sell: { token: w.fromToken, symbol: w.fromSymbol, amount: fmt(w.sellAmountRaw, w.fromDecimals) },
    buy: { token: w.toToken, symbol: w.toSymbol, quoted: fmt(w.quotedBuyRaw, w.toDecimals), estimate: fmt(w.buyAmountRaw, w.toDecimals), minimum: fmt(w.minBuyAmountRaw, w.toDecimals) },
    recipient: w.recipient, provider: w.provider, approval: w.approval, state: w.state, unresolved: swapUnresolved(w),
    txHash: w.txHash, explorerUrl: w.explorerUrl, approvalTxHash: w.approvalTxHash, providerRequestId: w.providerRequestId, handed: w.handed,
    confirmations: w.confirmations, finalized: w.finalized,
    destination: w.destination ? { ...w.destination, delivered: fmt(w.destination.deliveredRaw, w.toDecimals) } : null,
    error: w.error, createdAt: w.createdAt,
  }
}
