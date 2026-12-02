/**
 * Non-EVM sends.
 *
 * Strict (build, sign, decode and verify, save the hash, broadcast once):
 *   Solana SOL  src/main/agent-native-solana.ts with the agent's seed
 *   Cardano ADA src/main/agent-native-cardano.ts (pure-ADA inputs, exact outputs, finite TTL)
 *   Bitcoin BTC P2WPKH from the native SegWit address only (src/main/bitcoin.ts helpers)
 * One-step (the core's send functions): Solana SPL tokens, Tron TRX, Dogecoin DOGE.
 * Dogecoin sends have a read-only receipt check (BlockCypher); Tron sends do not.
 */
import { Connection, PublicKey } from '@solana/web3.js'
import * as btc from '@scure/btc-signer'
import { hex } from '@scure/base'
import { solanaNativeAdapter } from '../../main/agent-native-solana'
import { cardanoNativeAdapter } from '../../main/agent-native-cardano'
import { broadcastBitcoin, esploraGet, feePerVByte, fetchBitcoinUtxos, type BtcUtxo } from '../../main/bitcoin'
import { getSplMintInfo } from '../../main/spl-transfer'
import { estimateSolanaFee, sendSolanaTransaction, sendTronTransaction, sendDogecoinTransaction, estimateTronFee, estimateDogecoinFee } from '../../main/tx-sender'
import { heliusRpcUrl } from '../../main/api-proxy'
import { DOGE_API_BASE } from '../../main/chain-config'
import type { NativeTransaction, NativePlan } from '../../shared/agent-native'
import { getBitcoinKey } from '../seams/wallet-core'
import { AGENT_CONFIG } from '../seams/secure-store'
import { CARDANO_MAINNET, SOLANA_MAINNET } from '../chains'
import type { AgentTx, OneStepAdapter, Plan, Receipt, StrictAdapter, TokenInfo } from '../engine'
import { cleanText } from '../text'

const UNKNOWN: Receipt = { state: 'unknown', confirmations: 0, finalized: false }
const WINDOW = 5 * 60_000

export const solanaConnection = (): Connection => new Connection(heliusRpcUrl(AGENT_CONFIG), 'confirmed')

/** The NativeTransaction shape the shared adapters expect, built from an agent record. */
function nativeTx(tx: AgentTx, from: string, network: NativeTransaction['network'], plan: Plan | null, now: number): NativeTransaction {
  return {
    id: tx.id, requestId: tx.requestId, clientId: 'agent-wallet', clientName: 'Agent wallet', context: 'agent-wallet', accountIndex: 0,
    mode: 'autonomous', policyId: null, network, from, recipient: tx.to, asset: 'native', amountRaw: tx.amountRaw,
    createdAt: tx.createdAt, expiresAt: tx.createdAt + WINDOW, state: 'signing', plan: plan as unknown as NativePlan | null, reservedAt: now,
    txHash: tx.txHash, confirmations: tx.confirmations, finalized: tx.finalized, error: null,
  }
}
const toPlan = (p: NativePlan): Plan => JSON.parse(JSON.stringify(p)) as Plan
const NO_SEED = () => { throw new Error('No seed outside signing.') }

type NativeAdapter = ReturnType<typeof solanaNativeAdapter> | ReturnType<typeof cardanoNativeAdapter>
function sharedStrict(network: NativeTransaction['network'], make: (mnemonic: () => string, assertRunning: () => void) => NativeAdapter, now: () => number): StrictAdapter {
  return {
    kind: 'strict',
    async prepare(tx, from) { return toPlan(await make(NO_SEED, () => {}).build(nativeTx(tx, from, network, null, now()), [])) },
    async sign(tx, plan, from, mnemonic, assertRunning) {
      const signed = await make(() => mnemonic, assertRunning).sign(nativeTx(tx, from, network, plan, now()))
      if (!signed.hash) throw new Error('Signed transaction has no hash.')
      return { hash: signed.hash, raw: signed.raw }
    },
    broadcast: (tx, raw) => make(NO_SEED, () => {}).broadcast(nativeTx(tx, '', network, tx.plan, now()), raw),
    async receipt(tx, from) {
      const r = await make(NO_SEED, () => {}).receipt(nativeTx(tx, from, network, tx.plan, now()))
      return r ? { state: r.reverted ? 'reverted' : 'confirmed', confirmations: r.confirmations, finalized: r.finalized } : UNKNOWN
    },
  }
}

export function solanaStrictAdapter(connection: () => Connection, now: () => number = Date.now): StrictAdapter {
  return sharedStrict(SOLANA_MAINNET, (m, a) => solanaNativeAdapter(connection(), m, now, a), now)
}
export function cardanoStrictAdapter(fetcher: typeof fetch = fetch, now: () => number = Date.now): StrictAdapter {
  return sharedStrict(CARDANO_MAINNET, (m, a) => cardanoNativeAdapter(m, now, fetcher, a), now)
}

/** SPL token details from the mint account. */
export async function splToken(connection: Connection, mint: string): Promise<TokenInfo> {
  let key: PublicKey
  try { key = new PublicKey(mint) } catch { throw new Error('asset must be the token mint address.') }
  const info = await getSplMintInfo(connection, key)
  return { address: key.toBase58(), decimals: info.decimals, symbol: 'SPL' }
}
export function solanaTokenAdapter(connection: () => Connection): OneStepAdapter {
  const asset = (tx: AgentTx) => ({ kind: 'token' as const, contractAddress: tx.asset!, decimals: tx.decimals, symbol: tx.symbol })
  return {
    kind: 'one-step',
    async prepare(tx) {
      const fee = await estimateSolanaFee(AGENT_CONFIG, { asset: asset(tx), to: tx.to })
      return { estimatedFee: cleanText(fee.fee, 40), feeSymbol: 'SOL' }
    },
    async send(tx, _from, mnemonic) {
      const r = await sendSolanaTransaction(mnemonic, tx.to, tx.amount, AGENT_CONFIG, 0, asset(tx))
      return { hash: r.txHash, explorerUrl: r.explorerUrl }
    },
    async receipt(tx) {
      const status = (await connection().getSignatureStatuses([tx.txHash!], { searchTransactionHistory: true })).value[0]
      if (!status) return UNKNOWN
      return { state: status.err ? 'reverted' : 'confirmed', confirmations: status.confirmations ?? 1, finalized: status.confirmationStatus === 'finalized' }
    },
  }
}

// ─── Bitcoin (strict, P2WPKH) ─────────────────────────────────────────────────

const DUST = 546n
/** Output script for a mainnet Bitcoin address. */
const scriptOf = (address: string): Uint8Array => {
  const decoded = btc.Address(btc.NETWORK).decode(address)
  if (!decoded) throw new Error('Invalid Bitcoin address.')
  return btc.OutScript.encode(decoded)
}
const txidHex = (t: unknown) => typeof t === 'string' ? t.toLowerCase() : hex.encode(t as Uint8Array)
const MAX_FEE_RATE = 500n
export interface BitcoinIo { utxos(address: string): Promise<BtcUtxo[]>; feeRate(): Promise<bigint>; broadcast(rawHex: string): Promise<string>; get(path: string): Promise<Response | null> }
export const bitcoinIo: BitcoinIo = { utxos: fetchBitcoinUtxos, feeRate: feePerVByte, broadcast: broadcastBitcoin, get: path => esploraGet(path) }

function select(tx: AgentTx, from: string, utxos: BtcUtxo[], feeRate: bigint, publicKeyOrScript: Uint8Array, signing: boolean) {
  const script = signing ? btc.p2wpkh(publicKeyOrScript, btc.NETWORK).script : publicKeyOrScript
  const inputs = utxos.map(u => ({ txid: u.txid, index: u.vout, witnessUtxo: { script, amount: u.value } }))
  const selected = btc.selectUTXO(inputs, [{ address: tx.to, amount: BigInt(tx.amountRaw) }], 'default', {
    changeAddress: from, feePerByte: feeRate, bip69: true, createTx: true, dust: DUST, network: btc.NETWORK,
  })
  if (!selected || !selected.tx) throw new Error('Not enough BTC on the SegWit address for the amount plus fee.')
  return selected
}

export function bitcoinStrictAdapter(io: BitcoinIo = bitcoinIo): StrictAdapter {
  async function plan(tx: AgentTx, from: string): Promise<Plan & { inputs: string[] }> {
    const [utxos, feeRate] = await Promise.all([io.utxos(from), io.feeRate()])
    if (!utxos.length) throw new Error('No spendable BTC on the SegWit address.')
    if (feeRate <= 0n || feeRate > MAX_FEE_RATE) throw new Error('Bitcoin fee rate out of range.')
    const script = scriptOf(from)
    const selected = select(tx, from, utxos, feeRate, script, false)
    const inputs = selected.inputs.map(i => `${txidHex(i.txid)}:${i.index}`)
    return { feeRate: feeRate.toString(), feeRaw: (selected.fee ?? 0n).toString(), inputs }
  }
  return {
    kind: 'strict',
    prepare: plan,
    async sign(tx, stored, from, mnemonic, assertRunning) {
      const [utxos, feeRate] = await Promise.all([io.utxos(from), io.feeRate()])
      const wanted = new Set(stored.inputs as string[])
      const fixed = utxos.filter(u => wanted.has(`${u.txid}:${u.vout}`))
      if (fixed.length !== wanted.size) throw new Error('Bitcoin inputs changed. Nothing was sent; use a new requestId.')
      if (feeRate > BigInt(stored.feeRate as string) * 2n) throw new Error('Bitcoin fee rate jumped. Nothing was sent; use a new requestId.')
      assertRunning()
      const key = await getBitcoinKey(mnemonic)
      if (btc.p2wpkh(key.publicKey, btc.NETWORK).address !== from) throw new Error('Signing identity mismatch.')
      const selected = select(tx, from, fixed, BigInt(stored.feeRate as string), key.publicKey, true)
      const t = selected.tx!
      t.sign(key.privateKey); t.finalize()
      key.privateKey.fill(0)
      assertRunning()
      const raw = t.extract()
      // Decode the signed bytes: exact payment, change only to ourselves, the planned inputs, bounded fee.
      const decoded = btc.Transaction.fromRaw(raw)
      const ownScript = hex.encode(scriptOf(from))
      const payScript = hex.encode(scriptOf(tx.to))
      let paid = 0n, out = 0n
      for (let i = 0; i < decoded.outputsLength; i++) {
        const o = decoded.getOutput(i), s = hex.encode(o.script!)
        out += o.amount!
        if (s === payScript) paid += o.amount!
        else if (s !== ownScript) throw new Error('Signed Bitcoin transaction pays an unexpected address.')
      }
      const inSum = fixed.reduce((n, u) => n + u.value, 0n)
      const spent = new Set(Array.from({ length: decoded.inputsLength }, (_, i) => { const x = decoded.getInput(i); return `${txidHex(x.txid)}:${x.index}` }))
      if (paid !== BigInt(tx.amountRaw) || spent.size !== wanted.size || [...spent].some(s => !wanted.has(s)) || inSum - out > BigInt(stored.feeRaw as string) * 2n + 1000n) throw new Error('Signed Bitcoin transaction failed verification.')
      return { hash: t.id, raw: hex.encode(raw) }
    },
    // Same signed bytes to each Esplora host until one accepts: the txid is fixed, so this can never pay twice.
    broadcast: (_tx, raw) => io.broadcast(raw),
    async receipt(tx) {
      const [txRes, tipRes] = await Promise.all([io.get(`/tx/${tx.txHash}`), io.get('/blocks/tip/height')])
      if (!txRes || !tipRes) return UNKNOWN
      const body = await txRes.json() as { txid: string; vout: Array<{ scriptpubkey_address?: string; value: number }>; status: { confirmed: boolean; block_height?: number } }
      const tip = Number(await tipRes.text())
      if (body.txid !== tx.txHash || !body.vout.some(o => o.scriptpubkey_address === tx.to && BigInt(o.value) === BigInt(tx.amountRaw))) return UNKNOWN
      if (!body.status.confirmed || !Number.isSafeInteger(body.status.block_height) || !Number.isSafeInteger(tip)) return UNKNOWN
      const confirmations = tip - body.status.block_height! + 1
      return { state: 'confirmed', confirmations, finalized: confirmations >= 6 }
    },
  }
}

// ─── One-step: Tron, Dogecoin ─────────────────────────────────────────────────

export function tronAdapter(): OneStepAdapter {
  return {
    kind: 'one-step',
    async prepare(tx) { const fee = await estimateTronFee(tx.to, AGENT_CONFIG); return { estimatedFee: cleanText(fee.fee, 40), feeSymbol: 'TRX' } },
    async send(tx, _from, mnemonic) { const r = await sendTronTransaction(mnemonic, tx.to, tx.amount, AGENT_CONFIG, 0); return { hash: r.txHash, explorerUrl: r.explorerUrl } },
  }
}
/** Confirmations after which a Dogecoin send is reported as finalized (a convention: Dogecoin has no protocol finality). */
export const DOGE_FINAL_CONFIRMATIONS = 6

/**
 * Read-only receipt for a Dogecoin send, from the same keyless BlockCypher API
 * the core sends through. "confirmed" only when the transaction is in a block,
 * is not a double spend, every input is the agent's own address, the recipient
 * received exactly the recorded amount and every other output is change back to
 * the agent. Anything else, or any read failure, is "unknown" (never "failed").
 */
export async function dogecoinReceipt(tx: AgentTx, from: string, fetcher: typeof fetch = fetch): Promise<Receipt> {
  if (!tx.txHash || !/^[0-9a-f]{64}$/i.test(tx.txHash)) return UNKNOWN
  try {
    const res = await fetcher(`${DOGE_API_BASE}/txs/${tx.txHash.toLowerCase()}?limit=50`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(12_000) })
    if (!res.ok) return UNKNOWN
    const j = await res.json() as {
      hash?: unknown; block_height?: unknown; confirmations?: unknown; double_spend?: unknown; vout_sz?: unknown
      inputs?: Array<{ addresses?: unknown }>; outputs?: Array<{ value?: unknown; addresses?: unknown }>
    }
    if (typeof j.hash !== 'string' || j.hash.toLowerCase() !== tx.txHash.toLowerCase() || j.double_spend !== false) return UNKNOWN
    const inputs = Array.isArray(j.inputs) ? j.inputs : [], outputs = Array.isArray(j.outputs) ? j.outputs : []
    if (!inputs.length || !outputs.length || outputs.length !== j.vout_sz) return UNKNOWN
    const only = (a: unknown, address: string) => Array.isArray(a) && a.length === 1 && a[0] === address
    if (!inputs.every(i => only(i.addresses, from))) return UNKNOWN
    let paid = 0n
    for (const o of outputs) {
      if (typeof o.value !== 'number' || !Number.isSafeInteger(o.value) || o.value < 0) return UNKNOWN
      if (only(o.addresses, tx.to)) paid += BigInt(o.value)
      else if (!only(o.addresses, from)) return UNKNOWN
    }
    if (paid !== BigInt(tx.amountRaw)) return UNKNOWN
    const confirmations = typeof j.confirmations === 'number' && Number.isSafeInteger(j.confirmations) ? j.confirmations : 0
    if (typeof j.block_height !== 'number' || j.block_height <= 0 || confirmations < 1) return UNKNOWN
    return { state: 'confirmed', confirmations, finalized: confirmations >= DOGE_FINAL_CONFIRMATIONS }
  } catch { return UNKNOWN }
}
export function dogecoinAdapter(fetcher: typeof fetch = fetch): OneStepAdapter {
  return {
    kind: 'one-step',
    async prepare(tx, from) { const fee = await estimateDogecoinFee(from, tx.to, tx.amount); return { estimatedFee: cleanText(fee.fee, 40), feeSymbol: 'DOGE' } },
    async send(tx, from, mnemonic) { const r = await sendDogecoinTransaction(mnemonic, from, tx.to, tx.amount, 0); return { hash: r.txHash, explorerUrl: r.explorerUrl } },
    receipt: (tx, from) => dogecoinReceipt(tx, from, fetcher),
  }
}
