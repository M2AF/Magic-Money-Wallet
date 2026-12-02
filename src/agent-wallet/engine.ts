/**
 * Send engine (revision 4): mainnet sends on every agent chain, signed without
 * per-transaction approval. No spending caps: Stop is the only limit.
 *
 * Safety rules, on every chain:
 *   - Stop is applied in memory first, persists across restarts and is checked
 *     before unsealing, after signing and immediately before broadcast;
 *   - requestId is idempotent: a retry returns the stored record, never a second send;
 *   - one unresolved transaction per chain blocks the next one on that chain;
 *   - strict path: the hash is saved BEFORE broadcast, broadcast happens once,
 *     nothing is ever resent;
 *   - one-step path: the record is persisted as "signing" before the core's send
 *     function runs, and any uncertain outcome is recorded as "unknown", never
 *     retried automatically. Only the owner can clear an unknown record.
 *   - the journal never holds the seed, keys or signed transactions.
 */
import { randomUUID } from 'node:crypto'
import { isAddress } from 'viem'
import { agentText } from '../main/agent-access-core'
import { RETIRED_CHAINS, agentChain, knownChainId, ownAddress, recipientFor, toRaw, type AgentChain, type Family } from './chains'
import type { AgentWalletVault } from './vault'
import type { CustomChain } from '../main/secure-store'
import { setAgentCustomChains } from './seams/secure-store'
import { MAX_NETWORKS, MAX_REQUESTS, checkNetwork, newRequest, validNetwork, type ChainIdReader, type NetworkRequest } from './networks'

export type TxState = 'preparing' | 'signing' | 'submitted' | 'unknown' | 'confirmed' | 'reverted' | 'failed'
export type Plan = Record<string, string | number | string[]>
export interface AgentTx {
  id: string; requestId: string; chain: string; path: 'strict' | 'one-step'; to: string; payoutId: string | null
  asset: string | null; symbol: string; decimals: number; amount: string; amountRaw: string
  state: TxState; createdAt: number; updatedAt: number; plan: Plan | null
  txHash: string | null; explorerUrl: string | null; confirmations: number; finalized: boolean; error: string | null
}
export interface PayoutAddress { id: string; label: string; family: Family; address: string }
export interface WalletConfig {
  payouts: PayoutAddress[]; stopped: boolean; stoppedReason: string | null
  /** Custom EVM networks the owner added or approved. */
  networks: CustomChain[]
  /** Networks Gemma asked for; nothing happens until the owner approves one. */
  networkRequests: NetworkRequest[]
}
/** Sepolia payout records from revision 3, kept read-only for the audit trail. */
export interface LegacyRecord { requestId: string; to: string; valueRaw: string; state: string; txHash: string | null; createdAt: number }
/** Destination-side evidence for a swap, exactly as the core's status reader reported it. Never inferred from a quote. */
export interface SwapDestination {
  state: string; message: string | null; destTxHash: string | null; destExplorerUrl: string | null
  deliveredRaw: string | null; deliveredSource: 'onchain' | 'provider' | null; checkedAt: number
}
/** One agent swap (revision 4 phase 2). `state` is the SOURCE transaction's state, as for sends. */
export interface AgentSwap {
  id: string; requestId: string; quoteId: string
  fromChain: string; toChain: string; fromToken: string; toToken: string; fromSymbol: string; toSymbol: string
  fromDecimals: number; toDecimals: number; sellAmountRaw: string; quotedBuyRaw: string; slippageBps: number
  /** The agent's own address on the destination chain: the only allowed recipient. */
  recipient: string
  provider: string | null; buyAmountRaw: string | null; minBuyAmountRaw: string | null
  approval: { spender: string; amountRaw: string } | null
  state: TxState; createdAt: number; updatedAt: number
  txHash: string | null; explorerUrl: string | null; approvalTxHash: string | null; providerRequestId: string | null
  /** Steps handed to a network, in order (reset, approval, swap, deposit). */
  handed: string[]
  confirmations: number; finalized: boolean; destination: SwapDestination | null; error: string | null
}
/**
 * One dApp request that signs (revision 4 phase 3). Message signatures and released
 * transactions (signed for the dApp to submit) never block a chain; a transaction the
 * wallet broadcasts follows the send rules: "signing" before the seed is unsealed,
 * the hash saved before broadcast, one broadcast, uncertain = unknown, never retried.
 * Never holds keys or a signed EVM transaction.
 */
export type DappState = 'signing' | 'signed' | 'released' | 'submitted' | 'unknown' | 'failed'
export interface DappRecord {
  id: string; requestId: string; digest: string; origin: string; trusted: boolean; approvedByOwner: boolean
  family: 'evm' | 'solana' | 'cardano'; method: string
  /** Agent chain id ("ethereum", "solana", "cardano", "custom-…"). */
  chain: string
  /** 'tx' when the wallet itself broadcasts (blocks the chain while unresolved). */
  kind: 'message' | 'released' | 'tx'
  to: string | null; valueRaw: string | null
  state: DappState; createdAt: number; updatedAt: number
  txHash: string | null; explorerUrl: string | null
  /** The JSON result returned to the dApp (signatures, hashes), for an idempotent replay. */
  result: unknown; error: string | null
}
export interface WalletState { version: 2; config: WalletConfig; transactions: AgentTx[]; legacy: LegacyRecord[]; swaps: AgentSwap[]; dapp: DappRecord[] }

/** Token details resolved on chain, never taken from the agent. */
export interface TokenInfo { address: string; decimals: number; symbol: string }
export interface Receipt { state: 'confirmed' | 'reverted' | 'unknown'; confirmations: number; finalized: boolean }
export interface StrictAdapter {
  kind: 'strict'
  prepare(tx: AgentTx, from: string): Promise<Plan>
  /** Revalidate, sign, decode and verify. Calls `assertRunning` before and after signing. */
  sign(tx: AgentTx, plan: Plan, from: string, mnemonic: string, assertRunning: () => void): Promise<{ hash: string; raw: string }>
  broadcast(tx: AgentTx, raw: string): Promise<string>
  receipt(tx: AgentTx, from: string): Promise<Receipt>
}
export interface OneStepAdapter {
  kind: 'one-step'
  /** Read-only checks (fee estimate, balance). An error here means nothing was sent. */
  prepare(tx: AgentTx, from: string): Promise<Plan>
  send(tx: AgentTx, from: string, mnemonic: string): Promise<{ hash: string; explorerUrl: string }>
  receipt?(tx: AgentTx, from: string): Promise<Receipt>
}
export type Adapter = StrictAdapter | OneStepAdapter
export interface Adapters {
  /** Adapter for a chain and asset (null asset = the native coin), or null if unsupported. */
  for(chain: AgentChain, asset: TokenInfo | null): Adapter | null
  token(chain: AgentChain, asset: string): Promise<TokenInfo>
}

const MAX_TX = 2000
const MAX_PAYOUTS = 10
const STATES: TxState[] = ['preparing', 'signing', 'submitted', 'unknown', 'confirmed', 'reverted', 'failed']
const DAPP_STATES: DappState[] = ['signing', 'signed', 'released', 'submitted', 'unknown', 'failed']
const FAMILIES: Family[] = ['evm', 'solana', 'cardano', 'bitcoin', 'tron', 'dogecoin', 'polkadot']
const copy = <T>(v: T): T => structuredClone(v)
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const raw = (v: unknown) => typeof v === 'string' && /^[0-9]{1,78}$/.test(v)
/** Records that block the next send on the same chain. */
export const unresolved = (t: AgentTx) => t.state === 'signing' || t.state === 'unknown' || (t.state === 'submitted' && t.path === 'strict')
/** Swaps that block the next send or swap on their source chain. */
export const swapUnresolved = (s: AgentSwap) => s.state === 'signing' || s.state === 'unknown'
/** dApp transactions the wallet broadcast that block the next operation on their chain. */
export const dappUnresolved = (d: DappRecord) => d.kind === 'tx' && (d.state === 'signing' || d.state === 'unknown')
/** One unresolved operation (send or swap) per chain blocks the next one on that chain. */
export function chainBusy(s: WalletState, chain: string): boolean {
  return s.transactions.some(t => t.chain === chain && unresolved(t)) || s.swaps.some(w => w.fromChain === chain && swapUnresolved(w))
    || (s.dapp ?? []).some(d => d.chain === chain && dappUnresolved(d))
}

export function initialState(): WalletState {
  return { version: 2, config: { payouts: [], stopped: false, stoppedReason: null, networks: [], networkRequests: [] }, transactions: [], legacy: [], swaps: [], dapp: [] }
}

/** Revision 3 state (Sepolia payouts with caps) → revision 4. Payout addresses stay as EVM shortcuts; caps are dropped. */
export function migrateState(loaded: Record<string, unknown>): { state: WalletState; migrated: boolean } {
  if (loaded.version === 2) {
    // Older state has no swap journal or custom networks; absent lists are empty ones.
    const st = loaded as unknown as WalletState
    const config = st.config as Partial<WalletConfig> | undefined
    if (loaded.swaps !== undefined && loaded.dapp !== undefined && config && config.networks !== undefined && config.networkRequests !== undefined) return { state: st, migrated: false }
    return { state: { ...st, swaps: st.swaps ?? [], dapp: st.dapp ?? [], config: { ...(st.config ?? {}), networks: config?.networks ?? [], networkRequests: config?.networkRequests ?? [] } as WalletConfig }, migrated: true }
  }
  const old = loaded as { version?: number; config?: { payouts?: Array<{ id: string; label: string; address: string }>; stopped?: boolean; stoppedReason?: string | null }; transactions?: Array<Record<string, unknown>> }
  if (old.version !== 1 || !old.config || !Array.isArray(old.transactions)) throw new Error('Invalid agent wallet state.')
  const payouts = (old.config.payouts ?? []).map(p => ({ id: p.id, label: p.label, family: 'evm' as const, address: p.address }))
  const legacy = old.transactions.map(t => ({ requestId: String(t.requestId), to: String(t.to), valueRaw: String(t.valueRaw), state: String(t.state),
    txHash: typeof t.txHash === 'string' ? t.txHash : null, createdAt: Number(t.createdAt) || 0 }))
  return { state: { version: 2, config: { payouts, stopped: old.config.stopped === true, stoppedReason: old.config.stoppedReason ?? null, networks: [], networkRequests: [] }, transactions: [], legacy, swaps: [], dapp: [] }, migrated: true }
}

export function validateState(s: WalletState): void {
  if (!s || s.version !== 2 || !s.config || !Array.isArray(s.transactions) || s.transactions.length > MAX_TX || !Array.isArray(s.legacy)
    || !Array.isArray(s.swaps) || s.swaps.length > MAX_TX || !Array.isArray(s.dapp) || s.dapp.length > MAX_TX) throw new Error('Invalid agent wallet state.')
  const c = s.config
  if (typeof c.stopped !== 'boolean' || !Array.isArray(c.payouts) || c.payouts.length > MAX_PAYOUTS
    || c.payouts.some(p => !p || typeof p.id !== 'string' || typeof p.label !== 'string' || !FAMILIES.includes(p.family) || typeof p.address !== 'string')
    || !Array.isArray(c.networks) || c.networks.length > MAX_NETWORKS || !c.networks.every(validNetwork) || new Set(c.networks.map(n => n.chainId)).size !== c.networks.length
    || !Array.isArray(c.networkRequests) || c.networkRequests.length > MAX_REQUESTS || !c.networkRequests.every(r => validNetwork(r) && typeof r.requestId === 'string')) throw new Error('Invalid agent wallet config.')
  const ids = new Set<string>(), requests = new Set<string>()
  for (const t of s.transactions) {
    if (!t || typeof t.id !== 'string' || ids.has(t.id) || typeof t.requestId !== 'string' || requests.has(t.requestId) || !knownChainId(t.chain)
      || !STATES.includes(t.state) || !raw(t.amountRaw) || typeof t.to !== 'string' || (t.txHash !== null && typeof t.txHash !== 'string')
      || !['strict', 'one-step'].includes(t.path)) throw new Error('Invalid transaction record.')
    ids.add(t.id); requests.add(t.requestId)
  }
  for (const w of s.swaps) {
    if (!w || typeof w.id !== 'string' || ids.has(w.id) || typeof w.requestId !== 'string' || requests.has(w.requestId) || typeof w.quoteId !== 'string'
      || !knownChainId(w.fromChain) || !knownChainId(w.toChain) || !STATES.includes(w.state)
      || !raw(w.sellAmountRaw) || !raw(w.quotedBuyRaw) || typeof w.recipient !== 'string' || (w.txHash !== null && typeof w.txHash !== 'string')
      || !Array.isArray(w.handed)) throw new Error('Invalid swap record.')
    ids.add(w.id); requests.add(w.requestId)
  }
  for (const d of s.dapp) {
    if (!d || typeof d.id !== 'string' || ids.has(d.id) || typeof d.requestId !== 'string' || requests.has(d.requestId) || typeof d.digest !== 'string'
      || typeof d.origin !== 'string' || !['evm', 'solana', 'cardano'].includes(d.family) || typeof d.method !== 'string' || typeof d.chain !== 'string'
      || !['message', 'released', 'tx'].includes(d.kind) || !DAPP_STATES.includes(d.state) || (d.txHash !== null && typeof d.txHash !== 'string')) throw new Error('Invalid dApp record.')
    ids.add(d.id); requests.add(d.requestId)
  }
}

export class SendEngine {
  private state: WalletState | null = null
  private busy = false
  private stopFlag = false
  private stopEpoch = 0

  constructor(private vault: AgentWalletVault, private adapters: Adapters, private now: () => number = Date.now) {}

  /** Load after the vault is open. Interrupted operations become failed/unknown; nothing resumes signing. */
  load(): WalletState {
    if (this.state) return this.state
    const { state: loaded, migrated } = migrateState(this.vault.readState())
    validateState(loaded)
    let changed = migrated
    for (const t of [...loaded.transactions, ...loaded.swaps]) {
      if (t.state === 'preparing') { t.state = 'failed'; t.error = 'Interrupted before signing. Nothing was sent.'; changed = true }
      if (t.state === 'signing') { t.state = 'unknown'; t.error = 'Interrupted while signing or sending. Check the chain; never resend.'; changed = true }
    }
    for (const d of loaded.dapp) {
      if (d.state !== 'signing') continue
      // A wallet broadcast may have left; a message or released signature never reached the dApp.
      if (d.kind === 'tx') { d.state = 'unknown'; d.error = 'Interrupted while signing or sending. Check the chain; never resend.' }
      else { d.state = 'failed'; d.error = 'Interrupted before the signature was returned.' }
      changed = true
    }
    this.state = loaded
    setAgentCustomChains(loaded.config.networks)
    this.stopFlag = loaded.config.stopped
    if (changed) this.save(loaded)
    return this.state
  }
  private save(next: WalletState): void { validateState(next); this.vault.writeState(next); this.state = next; setAgentCustomChains(next.config.networks) }
  private commit(change: (s: WalletState) => void): void { const next = copy(this.load()); change(next); this.save(next) }

  snapshot(): WalletState { return copy(this.load()) }
  /** Forget the loaded state (the wallet files were replaced by a restore). Refused mid-operation. */
  reset(): void {
    if (this.busy) throw new Error('A send or swap is in progress.')
    this.state = null; this.stopFlag = false; this.stopEpoch++
  }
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

  // ── Custom networks (user initiated: Gemma requests, the owner approves) ──
  /** Agent tool: ask the owner to add a network. Checked now (shape, reserved ids, live chain id); does nothing until approved. */
  async requestNetwork(input: Record<string, unknown>, read?: ChainIdReader): Promise<NetworkRequest> {
    const s = this.load()
    if (s.config.networkRequests.length >= MAX_REQUESTS) throw new Error(`${MAX_REQUESTS} network requests are already waiting for the owner.`)
    const net = await checkNetwork(input, s.config.networks, read)
    const pending = this.load().config.networkRequests.find(r => r.chainId === net.chainId)
    if (pending) return copy(pending)
    const request = newRequest(net, this.now())
    this.commit(st => { st.config.networkRequests.push(request) })
    return copy(request)
  }
  /** Owner-only: add a network directly. */
  async addNetwork(input: Record<string, unknown>, read?: ChainIdReader): Promise<CustomChain> {
    const net = await checkNetwork(input, this.load().config.networks, read)
    this.commit(st => { st.config.networks.push(net); st.config.networkRequests = st.config.networkRequests.filter(r => r.chainId !== net.chainId) })
    return copy(net)
  }
  /** Owner-only: approve one of Gemma's requests. The chain id is read live again first. */
  async approveNetwork(requestId: unknown, read?: ChainIdReader): Promise<CustomChain> {
    const id = agentText(requestId, 'requestId', 16)
    const request = this.load().config.networkRequests.find(r => r.requestId === id)
    if (!request) throw new Error('No pending network request with that id.')
    const { requestId: _r, requestedAt: _t, ...fields } = request
    return this.addNetwork({ ...fields, chainId: fields.chainId }, read)
  }
  /** Owner-only: decline one of Gemma's requests. */
  declineNetwork(requestId: unknown): void {
    const id = agentText(requestId, 'requestId', 16)
    if (!this.load().config.networkRequests.some(r => r.requestId === id)) throw new Error('No pending network request with that id.')
    this.commit(st => { st.config.networkRequests = st.config.networkRequests.filter(r => r.requestId !== id) })
  }
  /** Owner-only: remove a network. Refused while a send or swap on it is unresolved; its records stay in the journal. */
  removeNetwork(networkId: unknown): void {
    const id = agentText(networkId, 'network', 32)
    const s = this.load()
    if (!s.config.networks.some(n => n.id === id)) throw new Error('No custom network with that id.')
    if (this.busy) throw new Error('A send or swap is in progress. Try again in a moment.')
    if (chainBusy(s, id)) throw new Error('A send or swap on that network is not resolved yet. Resolve it first.')
    this.commit(st => { st.config.networks = st.config.networks.filter(n => n.id !== id) })
  }

  /** Owner-only: named payout shortcuts ("pay the owner"). Not a restriction: sends may go to any address. */
  setPayouts(input: unknown): PayoutAddress[] {
    if (!Array.isArray(input) || input.length > MAX_PAYOUTS) throw new Error(`Add up to ${MAX_PAYOUTS} payout addresses.`)
    const addresses = this.vault.addresses()
    const payouts = input.map((p, i): PayoutAddress => {
      const item = p as { label?: unknown; chain?: unknown; address?: unknown }
      const label = agentText(typeof item.label === 'string' && item.label.trim() ? item.label.trim() : `Payout ${i + 1}`, 'payout label', 40)
      const chain = agentChain(item.chain ?? 'ethereum')
      if (chain.path === 'none') throw new Error(`${chain.name} has no send support yet.`)
      const address = recipientFor(chain, item.address, ownAddress(addresses, chain.family))
      return { id: `p${i + 1}`, label, family: chain.family, address }
    })
    if (new Set(payouts.map(p => `${p.family}:${p.address.toLowerCase()}`)).size !== payouts.length) throw new Error('Payout addresses must be different.')
    this.commit(s => { s.config.payouts = payouts })
    return copy(payouts)
  }

  /** One signing operation (send or swap) at a time. */
  async exclusive<T>(op: () => Promise<T>): Promise<T> {
    if (this.busy) throw new Error('A send or swap is already in progress. Retry the same requestId shortly.')
    this.busy = true
    try { return await op() } finally { this.busy = false }
  }
  isBusy(): boolean { return this.busy }
  /** Stop epoch at the start of an operation; a Stop during it changes the epoch. */
  epoch(): number { return this.stopEpoch }
  assertRunning(epoch: number): void {
    if (this.stopped() || epoch !== this.stopEpoch) throw new Error('The owner stopped the agent wallet.')
  }
  /** Persist one change to the authenticated state (used by the swap engine). */
  mutate(change: (s: WalletState) => void): void { this.commit(change) }
  /** The vault's single path to the seed, for the swap engine. */
  withSeed<T>(use: (mnemonic: string) => Promise<T>): Promise<T> { return this.vault.withSeed(use) }

  /** Agent tool: send native coin or a token on any agent chain. */
  send(input: Record<string, unknown>): Promise<AgentTx> {
    return this.exclusive(async () => {
      const epoch = this.stopEpoch
      const requestId = agentText(input.requestId, 'requestId', 80)
      const chain = agentChain(input.chain)
      if ((input.to === undefined) === (input.payoutId === undefined)) throw new Error('Give exactly one of "to" or "payoutId".')
      const assetArg = input.asset === undefined || input.asset === null || input.asset === '' || input.asset === 'native' ? null : agentText(input.asset, 'asset', 128)
      const amount = typeof input.amount === 'string' ? input.amount : ''
      const prior = this.load().transactions.find(t => t.requestId === requestId)
      if (this.load().swaps.some(w => w.requestId === requestId)) throw new Error('requestId already describes a swap. Use a new requestId.')
      if (this.load().dapp.some(d => d.requestId === requestId)) throw new Error('requestId already describes a dApp request. Use a new requestId.')
      if (prior) {
        const sameIntent = prior.chain === chain.id && prior.amount === amount && same(prior.asset ?? '', assetArg ?? '')
          && (input.payoutId !== undefined ? prior.payoutId === input.payoutId : same(prior.to, String(input.to)))
        if (!sameIntent) throw new Error('requestId already describes a different send. Use a new requestId.')
        return copy(prior)
      }
      this.assertRunning(epoch)
      if (chain.path === 'none') throw new Error(`Sending on ${chain.name} is not supported yet.`)
      const addresses = this.vault.addresses(), from = ownAddress(addresses, chain.family)
      let to: string, payoutId: string | null = null
      if (input.payoutId !== undefined) {
        payoutId = agentText(input.payoutId, 'payoutId', 8)
        const p = this.load().config.payouts.find(x => x.id === payoutId)
        if (!p) throw new Error('Unknown payoutId. Read the shortcuts with agent_wallet_settings.')
        if (p.family !== chain.family) throw new Error(`Payout ${payoutId} is not a ${chain.name} address.`)
        to = p.address
      } else to = recipientFor(chain, input.to, from)
      if (assetArg && !chain.tokens) throw new Error(`Token sends on ${chain.name} are not supported yet; send the native coin.`)
      if (assetArg && chain.family === 'evm' && !isAddress(assetArg, { strict: false })) throw new Error('asset must be the token contract address.')
      const s = this.load()
      if (s.transactions.length >= MAX_TX) throw new Error('Transaction journal is full. Preserve it.')
      if (chainBusy(s, chain.id)) throw new Error(`A previous ${chain.name} send or swap is not resolved yet. Check it with agent_wallet_action; never resend.`)
      let token: TokenInfo | null = null
      if (assetArg) {
        try { token = await this.adapters.token(chain, assetArg) } catch (e) { throw new Error(`Token details unavailable: ${message(e)}`) }
      }
      const adapter = this.adapters.for(chain, token)
      if (!adapter) throw new Error(`Sending this asset on ${chain.name} is not supported yet.`)
      const decimals = token ? token.decimals : chain.decimals
      const amountRaw = toRaw(amount, decimals)
      this.assertRunning(epoch)
      const tx: AgentTx = { id: randomUUID(), requestId, chain: chain.id, path: adapter.kind, to, payoutId, asset: token ? token.address : null,
        symbol: token ? token.symbol : chain.symbol, decimals, amount, amountRaw, state: 'preparing', createdAt: this.now(), updatedAt: this.now(),
        plan: null, txHash: null, explorerUrl: null, confirmations: 0, finalized: false, error: null }
      this.commit(st => { st.transactions.push(tx) })
      const update = (change: (t: AgentTx) => void) => this.commit(st => { const t = st.transactions.find(x => x.id === tx.id)!; change(t); t.updatedAt = this.now() })
      const current = () => copy(this.load().transactions.find(t => t.id === tx.id)!)
      let plan: Plan
      try {
        plan = await adapter.prepare(current(), from)
        this.assertRunning(epoch)
      } catch (error) {
        update(t => { t.state = 'failed'; t.error = `Nothing was sent: ${message(error)}` })
        return current()
      }
      update(t => { t.state = 'signing'; t.plan = plan })
      const explorer = (hash: string) => `${chain.explorer}/${hash}`
      if (adapter.kind === 'strict') {
        try {
          this.assertRunning(epoch)
          const signed = await this.vault.withSeed(mnemonic => adapter.sign(current(), plan, from, mnemonic, () => this.assertRunning(epoch)))
          this.assertRunning(epoch)
          if (this.load().transactions.some(t => t.id !== tx.id && same(t.txHash ?? '', signed.hash))) throw new Error('Another record already owns this hash.')
          update(t => { t.txHash = signed.hash; t.state = 'unknown'; t.explorerUrl = explorer(signed.hash) })
          this.assertRunning(epoch)
          const returned = await adapter.broadcast(current(), signed.raw)
          if (!same(returned, signed.hash)) throw new Error('Broadcast hash mismatch.')
          update(t => { t.state = 'submitted'; t.error = null })
        } catch (error) {
          update(t => {
            t.state = t.txHash ? 'unknown' : 'failed'
            t.error = t.txHash ? 'Submission uncertain. Check this hash with agent_wallet_action; never resend.' : `Nothing was sent: ${message(error)}`
          })
        }
        return current()
      }
      // One-step: the core builds, signs and broadcasts in one call, so once it starts
      // any failure is uncertain. It was persisted as "signing" above.
      try {
        this.assertRunning(epoch)
        const result = await this.vault.withSeed(async mnemonic => { this.assertRunning(epoch); return adapter.send(current(), from, mnemonic) })
        update(t => { t.txHash = agentText(result.hash, 'hash', 128); t.explorerUrl = result.explorerUrl || explorer(result.hash); t.state = 'submitted'; t.error = null })
      } catch (error) {
        const stoppedFirst = this.stopped() && /stopped/.test(message(error))
        update(t => {
          t.state = stoppedFirst ? 'failed' : 'unknown'
          t.error = stoppedFirst ? 'Nothing was sent: the owner stopped the agent wallet.'
            : `Outcome uncertain (${message(error)}). Check the chain before anything else; never resend. Only the owner can clear this.`
        })
      }
      return current()
    })
  }

  /** Agent tool: status of a send; reconciles the receipt where the chain supports it, never resends. */
  async action(input: Record<string, unknown>): Promise<AgentTx> {
    const requestId = agentText(input.requestId, 'requestId', 80)
    const tx = this.load().transactions.find(t => t.requestId === requestId)
    if (!tx) throw new Error('No send with that requestId.')
    if (!tx.txHash || this.busy || !['submitted', 'unknown', 'confirmed'].includes(tx.state) || tx.finalized || RETIRED_CHAINS.includes(tx.chain)) return copy(tx)
    const chain = agentChain(tx.chain)
    const token = tx.asset ? { address: tx.asset, decimals: tx.decimals, symbol: tx.symbol } : null
    const adapter = this.adapters.for(chain, token)
    if (!adapter || !adapter.receipt) return copy(tx)
    const from = ownAddress(this.vault.addresses(), chain.family)
    let outcome: Receipt
    try { outcome = await adapter.receipt(copy(tx), from) } catch { outcome = { state: 'unknown', confirmations: 0, finalized: false } }
    if (outcome.state === 'unknown' && tx.state === 'submitted') return copy(this.load().transactions.find(t => t.id === tx.id)!)
    this.commit(s => { const t = s.transactions.find(x => x.id === tx.id)!; t.state = outcome.state; t.confirmations = outcome.confirmations; t.finalized = outcome.finalized
      t.updatedAt = this.now(); t.error = outcome.state === 'unknown' ? 'No verified receipt yet. Do not resend.' : outcome.state === 'reverted' ? 'Included on chain but reverted.' : null })
    return copy(this.load().transactions.find(t => t.id === tx.id)!)
  }

  /**
   * Owner-only (passphrase checked by the caller): mark an unresolved record as
   * not sent, after the owner checked the chain. Unblocks that chain. Kept in the journal.
   */
  resolve(requestId: unknown): AgentTx | AgentSwap | DappRecord {
    const id = agentText(requestId, 'requestId', 80)
    const dapp = this.load().dapp.find(d => d.requestId === id)
    if (dapp) {
      if (!dappUnresolved(dapp)) throw new Error('No unresolved dApp transaction with that requestId.')
      if (this.busy) throw new Error('A send or swap is in progress. Try again in a moment.')
      this.commit(s => { const d = s.dapp.find(x => x.id === dapp.id)!; d.state = 'failed'; d.error = 'Owner checked the chain and marked this dApp transaction as not sent.'; d.updatedAt = this.now() })
      return copy(this.load().dapp.find(d => d.id === dapp.id)!)
    }
    const swap = this.load().swaps.find(w => w.requestId === id)
    if (swap) {
      if (!swapUnresolved(swap)) throw new Error('No unresolved swap with that requestId.')
      if (this.busy) throw new Error('A send or swap is in progress. Try again in a moment.')
      this.commit(s => { const w = s.swaps.find(x => x.id === swap.id)!; w.state = 'failed'; w.error = 'Owner checked the chain and marked this swap as not sent.'; w.updatedAt = this.now() })
      return copy(this.load().swaps.find(w => w.id === swap.id)!)
    }
    const tx = this.load().transactions.find(t => t.requestId === id)
    if (!tx || !unresolved(tx)) throw new Error('No unresolved send with that requestId.')
    if (this.busy) throw new Error('A send is in progress. Try again in a moment.')
    this.commit(s => { const t = s.transactions.find(x => x.id === tx.id)!; t.state = 'failed'; t.error = 'Owner checked the chain and marked this as not sent.'; t.updatedAt = this.now() })
    return copy(this.load().transactions.find(t => t.id === tx.id)!)
  }
}

export function message(error: unknown): string {
  return error instanceof Error && error.message.length <= 200 ? error.message : 'Send failed.'
}
