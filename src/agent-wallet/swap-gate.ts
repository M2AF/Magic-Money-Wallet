/**
 * Swap gate: the last check before any transaction the core's swap executor
 * hands to a network.
 *
 * The add-on build routes three imports of src/main/swap-executor.ts to seams
 * (scripts/build-agent-wallet.mjs, AGENT_SCOPED_SEAMS):
 *   ./tx-sender      sendRawEvmTransaction, submitSignedCardanoTx
 *   ./cardano-cip30  cip30SubmitTx
 *   @solana/web3.js  Connection.sendRawTransaction
 * Each seam calls the active gate first. With no active gate the call is
 * refused, so the executor can only reach a network inside `withSwapGate`.
 *
 * What the gate enforces, per transaction:
 *   - the owner's Stop (checked immediately before the core function signs and
 *     sends; signing and sending are one core call, so this is also the check
 *     "after signing, before broadcast" up to that call's own local signing);
 *   - EVM: the call is one of the planned steps (an exact approval, its zero
 *     reset, the swap itself, or a NEAR Intents deposit of the exact sell
 *     amount) and passes agent-approval-guard `checkEvmCall` with the exact
 *     token, spender and amount;
 *   - Solana: the message is the planned one (same bytes), or a NEAR Intents
 *     deposit of exactly the sell amount in SOL;
 *   - it records what was handed to the network, so the engine can tell
 *     "nothing was sent" from "outcome uncertain" without trusting error text.
 */
import { Message, VersionedMessage, VersionedTransaction, Transaction } from '@solana/web3.js'
import { checkEvmCall, type ApprovalCheck } from '../shared/agent-approval-guard'

export type SwapStep = 'reset' | 'approval' | 'swap' | 'deposit'
export interface EvmPlannedCall { to: string; data: string; value: bigint }
export interface SwapGatePlan {
  chainId: number | null
  /** Sell token contract (EVM ERC-20 sells), else null. */
  token: string | null
  /** The route's spender for an exact approval, else null. */
  spender: string | null
  sellAmountRaw: bigint
  /** Planned EVM swap call (null for NEAR Intents deposits or non-EVM). */
  evmSwap: EvmPlannedCall | null
  /** Planned Solana message bytes, hex (null for NEAR Intents deposits or non-Solana). */
  solanaMessage: string | null
  /** NEAR Intents: the deposit transfer is built by the core at signing time. */
  nearIntentsDeposit: boolean
  /** The agent's own address on the source chain. */
  own: string
}
export interface HandedTx { step: SwapStep; at: number }

export class SwapGateRefusal extends Error {}

export class SwapGate {
  readonly handed: HandedTx[] = []
  refusedByStop = false

  constructor(private plan: SwapGatePlan, private assertRunning: () => void, private now: () => number = Date.now) {}

  private running(): void {
    try { this.assertRunning() } catch (e) { this.refusedByStop = true; throw e }
  }

  /** Returns the step this call is, or throws. */
  evm(tx: { to?: string; data?: string; value?: string | bigint; chainId?: number }): SwapStep {
    this.running()
    const p = this.plan
    const to = String(tx.to ?? '').toLowerCase(), data = String(tx.data ?? '0x').toLowerCase()
    let value: bigint
    try { value = BigInt(tx.value ?? 0) } catch { throw new SwapGateRefusal('Malformed transaction value.') }
    if (p.chainId === null || tx.chainId !== p.chainId) throw new SwapGateRefusal('Transaction is for a different network than the swap.')
    const call = { chainId: p.chainId, to: tx.to ?? '', data: tx.data ?? '0x', value }
    const refuse = (r: ApprovalCheck) => { if (!r.ok) throw new SwapGateRefusal(`Refused by the approval guard: ${r.reason}.`) }
    let step: SwapStep
    if (p.token && to === p.token.toLowerCase() && data.startsWith('0x095ea7b3')) {
      if (!p.spender) throw new SwapGateRefusal('This swap has no approval step.')
      const reset = data === approveData(p.spender, 0n)
      refuse(checkEvmCall(call, { expectedApproval: { token: p.token, spender: p.spender, amount: reset ? 0n : p.sellAmountRaw } }))
      step = reset ? 'reset' : 'approval'
    } else if (p.evmSwap) {
      if (to !== p.evmSwap.to.toLowerCase() || data !== p.evmSwap.data.toLowerCase() || value !== p.evmSwap.value) throw new SwapGateRefusal('Transaction is not the planned swap.')
      refuse(checkEvmCall(call))
      step = 'swap'
    } else if (p.nearIntentsDeposit) {
      if (to === p.own.toLowerCase()) throw new SwapGateRefusal('Deposit to the agent\'s own address.')
      if (p.token) {
        // ERC-20 transfer(deposit, exactly the sell amount) on the sell token, no value.
        if (to !== p.token.toLowerCase() || value !== 0n || !data.startsWith('0xa9059cbb') || data.length !== 138
          || BigInt(`0x${data.slice(74)}`) !== p.sellAmountRaw) throw new SwapGateRefusal('Deposit is not an exact token transfer.')
      } else if (data !== '0x' || value !== p.sellAmountRaw) throw new SwapGateRefusal('Deposit is not an exact native transfer.')
      refuse(checkEvmCall(call))
      step = 'deposit'
    } else throw new SwapGateRefusal('Transaction is not part of this swap.')
    return step
  }

  solana(raw: Uint8Array): SwapStep {
    this.running()
    const p = this.plan
    let message: Uint8Array
    try { message = solanaMessageBytes(raw) } catch { throw new SwapGateRefusal('Malformed Solana transaction.') }
    if (p.solanaMessage) {
      if (Buffer.from(message).toString('hex') !== p.solanaMessage) throw new SwapGateRefusal('Solana transaction is not the planned swap.')
      return 'swap'
    }
    if (p.nearIntentsDeposit) {
      // One System transfer of exactly the sell amount from the agent's address.
      const m = VersionedMessage.deserialize(message)
      const keys = m.staticAccountKeys.map(k => k.toBase58())
      const ix = m.compiledInstructions
      const lamports = ix.length === 1 && ix[0].data.length === 12 ? Buffer.from(ix[0].data).readBigUInt64LE(4) : -1n
      if (ix.length !== 1 || keys[ix[0].programIdIndex] !== '11111111111111111111111111111111' || Buffer.from(ix[0].data).readUInt32LE(0) !== 2
        || keys[ix[0].accountKeyIndexes[0]] !== p.own || keys[ix[0].accountKeyIndexes[1]] === p.own || lamports !== p.sellAmountRaw
        || m.addressTableLookups.length) throw new SwapGateRefusal('Deposit is not an exact SOL transfer.')
      return 'deposit'
    }
    throw new SwapGateRefusal('Transaction is not part of this swap.')
  }

  cardano(): SwapStep {
    this.running()
    return this.plan.nearIntentsDeposit ? 'deposit' : 'swap'
  }

  note(step: SwapStep): void { this.handed.push({ step, at: this.now() }) }
  /** True once the swap (or deposit) itself was handed to a network. */
  swapHanded(): boolean { return this.handed.some(h => h.step === 'swap' || h.step === 'deposit') }
}

let active: SwapGate | null = null

/** Run the core executor with this gate active. One swap at a time (the engine's lock). */
export async function withSwapGate<T>(gate: SwapGate, run: () => Promise<T>): Promise<T> {
  if (active) throw new Error('Another swap is being signed.')
  active = gate
  try { return await run() } finally { active = null }
}
function current(): SwapGate {
  if (!active) throw new SwapGateRefusal('Swap signing is only allowed inside an agent swap.')
  return active
}

export function approveData(spender: string, amount: bigint): string {
  return `0x095ea7b3${spender.toLowerCase().replace(/^0x/, '').padStart(64, '0')}${amount.toString(16).padStart(64, '0')}`
}

function solanaMessageBytes(raw: Uint8Array): Uint8Array {
  try { return VersionedTransaction.deserialize(raw).message.serialize() } catch { /* legacy below */ }
  return (Transaction.from(raw).compileMessage() as Message).serialize()
}

// ── Wrappers used by the seams ────────────────────────────────────────────────
type EvmSend<R> = (mnemonic: string, tx: { to: string; data: string; value: string; chainId: number; nonce?: number; gas?: string }, ...rest: never[]) => Promise<R>

export function gatedEvmSend<F extends (...args: never[]) => Promise<unknown>>(real: F): F {
  return (async (...args: Parameters<EvmSend<unknown>>) => {
    const gate = current()
    const step = gate.evm(args[1])
    gate.note(step)
    return (real as unknown as EvmSend<unknown>)(...args)
  }) as unknown as F
}
export function gatedCardanoSubmit<F extends (...args: never[]) => Promise<unknown>>(real: F): F {
  return (async (...args: never[]) => {
    const gate = current()
    gate.note(gate.cardano())
    return real(...args)
  }) as unknown as F
}
/** For Connection.sendRawTransaction. A re-broadcast of the same bytes is checked again (Stop included). */
export function gateSolanaRaw(raw: Uint8Array | Buffer | number[]): void {
  const gate = current()
  const step = gate.solana(Uint8Array.from(raw as ArrayLike<number>))
  if (!gate.handed.some(h => h.step === step)) gate.note(step)
}
