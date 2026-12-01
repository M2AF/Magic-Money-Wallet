/**
 * Payout engine (phase 2): native Sepolia ETH, only to owner-allowlisted
 * payout addresses, signed by the add-on without per-transaction approval and
 * only inside the owner's limits. Follows the safety pattern of
 * src/main/agent-execution-core.ts:
 *   - budget is reserved durably BEFORE signing and stays charged on any failure;
 *   - the precomputed hash is recorded BEFORE broadcast; nothing is ever resent;
 *   - one unresolved transaction blocks the next; requestId makes retries idempotent;
 *   - Stop is applied in memory before any disk write and persists across restarts.
 * The prepare/sign checks mirror src/main/agent-execution-desktop.ts.
 */
import { randomUUID } from 'node:crypto'
import { getAddress, isAddress, keccak256, parseTransaction, recoverTransactionAddress, type Hex, type PublicClient, type TransactionSerialized } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { agentWei } from '../main/agent-execution-core'
import { agentText } from '../main/agent-access-core'
import type { AgentWalletVault } from './vault'

export const SEPOLIA = 11155111
const DAY = 24 * 60 * 60_000
const MAX_TX = 1000
export type Rpc = Pick<PublicClient, 'getChainId' | 'getCode' | 'getTransactionCount' | 'getBalance' | 'getGasPrice' | 'estimateGas' | 'call' | 'request'
  | 'getTransactionReceipt' | 'getTransaction' | 'getBlockNumber' | 'getBlock'>

export interface PayoutAddress { id: string; label: string; address: string }
export interface WalletConfig {
  chainId: number
  configured: boolean
  payouts: PayoutAddress[]
  perSendRaw: string; dailyRaw: string; totalRaw: string; maxFeeRaw: string
  stopped: boolean; stoppedReason: string | null
}
export interface PayoutPlan { nonce: number; gas: string; gasPriceRaw: string; maxFeeRaw: string; totalRaw: string }
export interface PayoutTx {
  id: string; requestId: string; payoutId: string; to: string; valueRaw: string; chainId: number
  state: 'preparing' | 'signing' | 'submitted' | 'unknown' | 'confirmed' | 'reverted' | 'failed'
  createdAt: number; updatedAt: number; reservedAt: number | null; plan: PayoutPlan | null
  txHash: string | null; explorerUrl: string | null; confirmations: number; finalized: boolean; error: string | null
}
export interface WalletState { version: 1; config: WalletConfig; transactions: PayoutTx[] }

export function initialState(): WalletState {
  return { version: 1, config: { chainId: SEPOLIA, configured: false, payouts: [], perSendRaw: '0', dailyRaw: '0', totalRaw: '0', maxFeeRaw: '0', stopped: false, stoppedReason: null }, transactions: [] }
}
const copy = <T>(v: T): T => structuredClone(v)
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const rawAmount = (v: unknown) => typeof v === 'string' && /^[0-9]{1,78}$/.test(v)
const UNRESOLVED = ['signing', 'submitted', 'unknown']

export function validateState(raw: unknown): asserts raw is WalletState {
  const s = raw as WalletState
  if (!s || s.version !== 1 || !s.config || !Array.isArray(s.transactions) || s.transactions.length > MAX_TX) throw new Error('Invalid agent wallet state.')
  const c = s.config
  if (c.chainId !== SEPOLIA || typeof c.configured !== 'boolean' || typeof c.stopped !== 'boolean' || !Array.isArray(c.payouts) || c.payouts.length > 5
    || c.payouts.some(p => !p || typeof p.id !== 'string' || typeof p.label !== 'string' || !isAddress(p.address))
    || ![c.perSendRaw, c.dailyRaw, c.totalRaw, c.maxFeeRaw].every(rawAmount)) throw new Error('Invalid agent wallet config.')
  const ids = new Set<string>()
  for (const t of s.transactions) {
    if (!t || typeof t.id !== 'string' || ids.has(t.id) || typeof t.requestId !== 'string' || !isAddress(t.to) || !rawAmount(t.valueRaw) || t.chainId !== SEPOLIA
      || !['preparing', 'signing', 'submitted', 'unknown', 'confirmed', 'reverted', 'failed'].includes(t.state)
      || (t.txHash !== null && !/^0x[0-9a-f]{64}$/i.test(t.txHash))
      || (t.plan && (![t.plan.gas, t.plan.gasPriceRaw, t.plan.maxFeeRaw, t.plan.totalRaw].every(rawAmount) || !Number.isSafeInteger(t.plan.nonce)))) throw new Error('Invalid payout record.')
    ids.add(t.id)
  }
}

export interface LimitsInput { payouts: unknown; perSend: unknown; daily: unknown; total: unknown; maxFee: unknown }

export class PayoutEngine {
  private state: WalletState | null = null
  private busy = false
  private stopFlag = false
  private stopEpoch = 0

  constructor(private vault: AgentWalletVault, private rpc: () => Rpc, private now: () => number = Date.now) {}

  /** Load after the vault is open. Interrupted operations become failed/unknown; nothing resumes signing. */
  load(): WalletState {
    if (this.state) return this.state
    const loaded = this.vault.readState()
    validateState(loaded)
    let changed = false
    for (const t of loaded.transactions) {
      if (t.state === 'preparing') { t.state = 'failed'; t.error = 'Interrupted before signing.'; changed = true }
      if (t.state === 'signing') { t.state = t.txHash ? 'unknown' : 'failed'; t.error = 'Interrupted; check the recorded hash. Never resend.'; changed = true }
    }
    this.state = loaded
    this.stopFlag = loaded.config.stopped
    if (changed) this.save(loaded)
    return this.state
  }
  private save(next: WalletState): void { validateState(next); this.vault.writeState(next); this.state = next }
  private commit(change: (s: WalletState) => void): void { const next = copy(this.load()); change(next); this.save(next) }

  snapshot(): WalletState { return copy(this.load()) }
  stopped(): boolean { return this.stopFlag || this.load().config.stopped }

  /** Kill switch: in memory first, so even a failed disk write stops signing. Persists across restarts. */
  stop(reason = 'Stopped by the owner.'): void {
    this.stopFlag = true
    this.stopEpoch++
    this.commit(s => { s.config.stopped = true; s.config.stoppedReason = reason })
  }
  /** Owner-only (passphrase checked by the caller). */
  resume(): void {
    this.commit(s => { s.config.stopped = false; s.config.stoppedReason = null })
    this.stopFlag = false
  }

  /** Owner-only (passphrase checked by the caller). */
  configure(input: LimitsInput): WalletConfig {
    if (!Array.isArray(input.payouts) || input.payouts.length < 1 || input.payouts.length > 5) throw new Error('Allow 1 to 5 payout addresses (your own wallets).')
    const agent = this.vault.address()
    const payouts: PayoutAddress[] = input.payouts.map((p, i) => {
      const item = p as { label?: unknown; address?: unknown }
      const label = agentText(typeof item.label === 'string' && item.label.trim() ? item.label.trim() : `Payout ${i + 1}`, 'payout label', 40)
      if (typeof item.address !== 'string' || !isAddress(item.address, { strict: false }) || /^0x0{40}$/i.test(item.address)) throw new Error(`Payout address ${i + 1} is not a valid EVM address.`)
      const address = getAddress(item.address)
      if (address === agent) throw new Error('A payout address must be one of your own wallets, not the agent wallet.')
      return { id: `p${i + 1}`, label, address }
    })
    if (new Set(payouts.map(p => p.address)).size !== payouts.length) throw new Error('Payout addresses must be different.')
    const perSendRaw = agentWei(input.perSend), dailyRaw = agentWei(input.daily), totalRaw = agentWei(input.total), maxFeeRaw = agentWei(input.maxFee)
    if (BigInt(maxFeeRaw) >= BigInt(perSendRaw) || BigInt(perSendRaw) > BigInt(dailyRaw) || BigInt(dailyRaw) > BigInt(totalRaw)) throw new Error('Limits must satisfy max fee < per payout <= per day <= total.')
    this.commit(s => { Object.assign(s.config, { configured: true, payouts, perSendRaw, dailyRaw, totalRaw, maxFeeRaw }) })
    return copy(this.load().config)
  }

  private async exclusive<T>(op: () => Promise<T>): Promise<T> {
    if (this.busy) throw new Error('A payout is already in progress. Retry the same requestId shortly.')
    this.busy = true
    try { return await op() } finally { this.busy = false }
  }
  private assertRunning(epoch: number): void {
    if (this.stopped() || epoch !== this.stopEpoch) throw new Error('The owner stopped the agent wallet.')
  }
  private charged(recent: boolean): bigint {
    return this.load().transactions.filter(t => t.reservedAt !== null && t.plan && (!recent || t.reservedAt > this.now() - DAY))
      .reduce((sum, t) => sum + BigInt(t.plan!.totalRaw), 0n)
  }

  /** Agent tool: pay out to an allowlisted owner address. */
  payout(raw: Record<string, unknown>): Promise<PayoutTx> {
    return this.exclusive(async () => {
      const epoch = this.stopEpoch
      const requestId = agentText(raw.requestId, 'requestId', 80)
      if (raw.chain !== 'sepolia') throw new Error('Payouts support chain "sepolia" only in this version.')
      const payoutId = agentText(raw.payoutId, 'payoutId', 8)
      const valueRaw = agentWei(raw.amount)
      const prior = this.load().transactions.find(t => t.requestId === requestId)
      if (prior) {
        if (prior.payoutId !== payoutId || prior.valueRaw !== valueRaw) throw new Error('requestId already describes a different payout.')
        return copy(prior)
      }
      this.assertRunning(epoch)
      const config = this.load().config
      if (!config.configured) throw new Error('The owner has not set limits and payout addresses yet.')
      const target = config.payouts.find(p => p.id === payoutId)
      if (!target) throw new Error('Unknown payoutId. Use an id from agent_wallet_limits; raw addresses are not accepted.')
      if (this.load().transactions.length >= MAX_TX) throw new Error('Payout journal is full. Preserve it.')
      if (this.load().transactions.some(t => UNRESOLVED.includes(t.state))) throw new Error('A previous payout needs confirmation first. Check it with agent_wallet_action.')
      const tx: PayoutTx = { id: randomUUID(), requestId, payoutId, to: target.address, valueRaw, chainId: SEPOLIA, state: 'preparing', createdAt: this.now(), updatedAt: this.now(),
        reservedAt: null, plan: null, txHash: null, explorerUrl: null, confirmations: 0, finalized: false, error: null }
      this.commit(s => { s.transactions.push(tx) })
      const update = (change: (t: PayoutTx) => void) => this.commit(s => { const t = s.transactions.find(x => x.id === tx.id)!; change(t); t.updatedAt = this.now() })
      let plan: PayoutPlan
      try {
        plan = await this.prepare(tx)
        this.assertRunning(epoch)
        const cost = BigInt(plan.totalRaw), c = this.load().config
        if (BigInt(plan.maxFeeRaw) > BigInt(c.maxFeeRaw)) throw new Error('Network fee is above the owner\'s maximum fee per payout.')
        if (cost > BigInt(c.perSendRaw)) throw new Error('Payout plus maximum fee is above the per-payout limit.')
        if (cost + this.charged(true) > BigInt(c.dailyRaw)) throw new Error('Payout would exceed the 24-hour limit.')
        if (cost + this.charged(false) > BigInt(c.totalRaw)) throw new Error('Payout would exceed the total limit.')
      } catch (error) {
        update(t => { t.state = 'failed'; t.error = message(error) })
        throw error
      }
      // Durable reservation BEFORE signing; it stays charged whatever happens next.
      update(t => { t.state = 'signing'; t.plan = plan; t.reservedAt = this.now() })
      try {
        this.assertRunning(epoch)
        const signed = await this.vault.withSigningKey(async (privateKey, from) => this.sign(tx, plan, privateKey, from))
        this.assertRunning(epoch)
        if (this.load().transactions.some(t => t.id !== tx.id && same(t.txHash ?? '', signed.hash))) throw new Error('Another record already owns this hash.')
        update(t => { t.txHash = signed.hash; t.state = 'unknown'; t.explorerUrl = `https://sepolia.etherscan.io/tx/${signed.hash}` })
        this.assertRunning(epoch)
        const returned = await this.rpc().request({ method: 'eth_sendRawTransaction', params: [signed.raw as Hex] }, { retryCount: 0 })
        if (!same(returned, signed.hash)) throw new Error('Broadcast hash mismatch.')
        update(t => { t.state = 'submitted'; t.error = null })
      } catch (error) {
        update(t => { t.state = t.txHash ? 'unknown' : 'failed'
          t.error = t.txHash ? 'Submission uncertain. Check this hash; never resend.' : `Stopped before broadcast (${message(error)}). Reserved budget remains charged.` })
      }
      return copy(this.load().transactions.find(t => t.id === tx.id)!)
    })
  }

  private async network(): Promise<Rpc> {
    const rpc = this.rpc()
    let id: number
    try { id = await rpc.getChainId() } catch { throw new Error('Network unavailable. Check the connection.') }
    if (id !== SEPOLIA) throw new Error('RPC network is not Sepolia.')
    return rpc
  }

  private async prepare(tx: PayoutTx): Promise<PayoutPlan> {
    const rpc = await this.network()
    const from = getAddress(this.vault.address()), to = getAddress(tx.to), value = BigInt(tx.valueRaw)
    const [fromCode, toCode, nonce, balance, gasPrice, gas] = await Promise.all([
      rpc.getCode({ address: from }), rpc.getCode({ address: to }), rpc.getTransactionCount({ address: from, blockTag: 'pending' }),
      rpc.getBalance({ address: from, blockTag: 'pending' }), rpc.getGasPrice(), rpc.estimateGas({ account: from, to, value }),
    ]).catch(() => { throw new Error('Payout checks unavailable or simulation failed.') })
    if (fromCode && fromCode !== '0x') throw new Error('The agent wallet address has contract code; refusing to sign.')
    if ((toCode && toCode !== '0x') || gas > 21000n) throw new Error('Payouts go only to plain wallet addresses, not contracts.')
    if (gasPrice <= 0n || !Number.isSafeInteger(nonce) || nonce < 0) throw new Error('Invalid fee or nonce from the network.')
    if (this.load().transactions.some(t => t.id !== tx.id && t.txHash && t.plan && t.plan.nonce >= nonce)) throw new Error('Network nonce is behind recorded history. Wait and retry the same requestId.')
    const maxFee = 21000n * gasPrice
    if (balance < value + maxFee) throw new Error('Not enough Sepolia ETH for the amount plus the maximum network fee.')
    try { await rpc.call({ account: from, to, value, gas: 21000n, gasPrice }) } catch { throw new Error('Payout simulation failed. Nothing was sent.') }
    return { nonce, gas: '21000', gasPriceRaw: gasPrice.toString(), maxFeeRaw: maxFee.toString(), totalRaw: (value + maxFee).toString() }
  }

  private async sign(tx: PayoutTx, plan: PayoutPlan, privateKey: Hex, from: string): Promise<{ hash: string; raw: string }> {
    // Revalidate immediately before signing: nonce, fee ceiling and simulation.
    const fresh = await this.prepare(tx)
    if (fresh.nonce !== plan.nonce || BigInt(fresh.gasPriceRaw) > BigInt(plan.gasPriceRaw)) throw new Error('Nonce or fee changed. Retry with the same requestId.')
    const account = privateKeyToAccount(privateKey)
    if (!same(account.address, from)) throw new Error('Signing identity mismatch.')
    const raw = await account.signTransaction({ chainId: SEPOLIA, type: 'legacy', to: getAddress(tx.to), value: BigInt(tx.valueRaw), nonce: plan.nonce, gas: 21000n, gasPrice: BigInt(plan.gasPriceRaw) })
    const decoded = parseTransaction(raw)
    const sender = await recoverTransactionAddress({ serializedTransaction: raw as TransactionSerialized })
    if (!same(sender, from) || decoded.chainId !== SEPOLIA || decoded.nonce !== plan.nonce || !same(decoded.to ?? '', tx.to) || (decoded.value ?? 0n) !== BigInt(tx.valueRaw)
      || decoded.gas !== 21000n || decoded.gasPrice !== BigInt(plan.gasPriceRaw) || (decoded.data ?? '0x') !== '0x') throw new Error('Signed transaction failed verification.')
    return { hash: keccak256(raw), raw }
  }

  /** Agent tool: status of a payout; reconciles the receipt, never resends. */
  async action(raw: Record<string, unknown>): Promise<PayoutTx> {
    const requestId = agentText(raw.requestId, 'requestId', 80)
    const tx = this.load().transactions.find(t => t.requestId === requestId)
    if (!tx) throw new Error('No payout with that requestId.')
    if (!tx.txHash || !tx.plan || this.busy || !['submitted', 'unknown', 'confirmed'].includes(tx.state)) return copy(tx)
    const outcome = await this.receipt(tx)
    this.commit(s => { const t = s.transactions.find(x => x.id === tx.id)!; t.state = outcome.state; t.confirmations = outcome.confirmations; t.finalized = outcome.finalized
      t.updatedAt = this.now(); t.error = outcome.state === 'unknown' ? 'No verified receipt yet. Do not resend.' : null })
    return copy(this.load().transactions.find(t => t.id === tx.id)!)
  }

  private async receipt(tx: PayoutTx): Promise<{ state: 'confirmed' | 'reverted' | 'unknown'; confirmations: number; finalized: boolean }> {
    const unknown = { state: 'unknown' as const, confirmations: 0, finalized: false }
    try {
      const rpc = await this.network(), hash = tx.txHash as Hex
      const [receipt, transaction, height] = await Promise.all([rpc.getTransactionReceipt({ hash }), rpc.getTransaction({ hash }), rpc.getBlockNumber()])
      const canonical = await rpc.getBlock({ blockNumber: receipt.blockNumber })
      if (!same(transaction.from, this.vault.address()) || !same(transaction.to ?? '', tx.to) || transaction.value !== BigInt(tx.valueRaw) || transaction.nonce !== tx.plan!.nonce
        || transaction.chainId !== SEPOLIA || !same(receipt.transactionHash, hash) || canonical.hash !== receipt.blockHash || height < receipt.blockNumber
        || receipt.gasUsed > 21000n || (transaction.input ?? '0x') !== '0x' || receipt.effectiveGasPrice > BigInt(tx.plan!.gasPriceRaw)) return unknown
      let finalized = false
      try { finalized = (await rpc.getBlock({ blockTag: 'finalized' })).number! >= receipt.blockNumber } catch { /* inclusion is not finality */ }
      return { state: receipt.status === 'success' ? 'confirmed' : 'reverted', confirmations: Number(height - receipt.blockNumber + 1n), finalized }
    } catch { return unknown }
  }

  /** Read-only: agent wallet balance on Sepolia. */
  async balance(): Promise<string> {
    const rpc = await this.network()
    return (await rpc.getBalance({ address: getAddress(this.vault.address()) })).toString()
  }

  remaining(): { dailyRaw: string; totalRaw: string } {
    const c = this.load().config
    const left = (cap: string, used: bigint) => (BigInt(cap) > used ? BigInt(cap) - used : 0n).toString()
    return { dailyRaw: left(c.dailyRaw, this.charged(true)), totalRaw: left(c.totalRaw, this.charged(false)) }
  }
}

function message(error: unknown): string { return error instanceof Error && error.message.length <= 200 ? error.message : 'Payout failed.' }
