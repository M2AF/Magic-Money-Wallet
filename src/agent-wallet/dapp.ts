/**
 * dApps in Nebula's browser (revision 4 phase 3): the wallet side of
 * `walletDappRequest`. Nebula's main-process broker owns the page boundary
 * (origin, document, App Hub class, the owner's one-request cards); it reaches
 * this service only over the host channel (host.ts). This module re-checks all
 * of it and stays the final authority:
 *
 *   - the request's digest, origin, App Hub class (this wallet's own list) and,
 *     for unlisted sites, the owner's approval of THIS request (connect + sign);
 *   - a document must have connected (here, not only in Nebula) before reads and
 *     signatures; connections are per document and never remembered;
 *   - Stop before unsealing, inside the seed callback right before the signature,
 *     after signing and before any broadcast, plus a fresh "is this document still
 *     current" round trip to the host before the signature (final commitment);
 *   - exact approvals only: EVM calls through `checkEvmCall` with no exact intent
 *     (so a dApp's token approvals are refused: the wallet cannot know the exact
 *     trade amount), typed data through `checkEvmTypedData` (logins only; Permit,
 *     Permit2, orders refused), Solana through `checkSolanaInstructions` on the
 *     decoded bytes, Cardano without certificates/withdrawals/governance;
 *   - requestId idempotency (same id and digest = the stored outcome, a different
 *     digest is refused), the send rules for broadcasts (hash saved first, one
 *     broadcast, uncertain = unknown, never retried, cleared only by the owner).
 * App Hub sites skip the owner card, never these checks.
 */
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { getAddress, keccak256, parseTransaction, recoverTransactionAddress, type Hex, type TransactionSerialized } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { ed25519 } from '@noble/curves/ed25519'
import { blake2b } from '@noble/hashes/blake2b'
import { base58 } from '@scure/base'
import { checkEvmCall, checkEvmTypedData, checkSolanaInstructions } from '../shared/agent-approval-guard'
import { dappTrust } from '../shared/agent-dapp-trust'
import { addressToHex, bytesToHex, cip30SignData, cip30SignTx, extractTxBody, hexToBytes } from '../main/cardano-cip30'
import { decodeTxBody } from '../main/cardano-tx-inspect'
import type { WalletAddresses } from '../main/wallet-core'
import { getEvmPrivateKey, getSolanaKeypair } from './seams/wallet-core'
import { RETIRED_CHAINS, allChains, type AgentChain } from './chains'
import { chainBusy, type DappRecord, type SendEngine } from './engine'
import {
  checkCardanoBody, checkMessage, decodeSolanaTx, methodKind, personalSignBytes, readableText, requestDigest, serializeSolanaTx,
  solanaSignature, validOrigin, type ChainFamily, type DappRequest, type Kind, type SolanaTx,
} from './dapp-policy'

export type { DappRequest } from './dapp-policy'

/** An error the page sees as an EIP-1193 / CIP-30 style code and a short message. */
export class DappError extends Error {
  constructor(readonly code: number, message: string) { super(message) }
}
const refuse = (message: string) => new DappError(4100, message)
const invalid = (message: string) => new DappError(-32602, message)
const STOPPED = 'The owner stopped the agent wallet.'
const CHANGED = 'The dApp document changed or the request was cancelled.'

export interface DappLifecycle {
  /** Aborted by the host when the document, view or service is revoked. */
  signal: AbortSignal
  /** A fresh host check that the request's document is still the current one. False or an error = do not sign. */
  isCurrent(): Promise<boolean>
}

export interface EvmDappRpc {
  getChainId(): Promise<number>
  getCode(a: { address: `0x${string}` }): Promise<Hex | undefined>
  getTransactionCount(a: { address: `0x${string}`; blockTag: 'pending' }): Promise<number>
  getBalance(a: { address: `0x${string}`; blockTag: 'pending' }): Promise<bigint>
  getGasPrice(): Promise<bigint>
  estimateGas(a: { account: `0x${string}`; to: `0x${string}`; value: bigint; data: Hex }): Promise<bigint>
  call(a: { account: `0x${string}`; to: `0x${string}`; value: bigint; data: Hex; gas: bigint; gasPrice: bigint }): Promise<{ data?: Hex }>
  /** Read-only JSON-RPC pass-through for the methods in the read allowlist. */
  request(a: { method: string; params: unknown[] }): Promise<unknown>
}
/** Chain I/O, injected so tests never reach a network. */
export interface DappNet {
  evm(chain: AgentChain): { rpc: EvmDappRpc; broadcast(raw: Hex): Promise<string> }
  solana: { simulate(raw: Uint8Array): Promise<void>; send(raw: Uint8Array): Promise<string> }
  cardano: {
    balance(address: string): Promise<string>; utxos(address: string): Promise<string[]>
    collateral(address: string, amountHex?: string): Promise<string[]>; submit(txHex: string): Promise<string>
  }
}
/** What the dApp service may use of the wallet. */
export interface DappWallet {
  ready(): void
  addresses(): WalletAddresses
  engine: Pick<SendEngine, 'snapshot' | 'mutate' | 'exclusive' | 'epoch' | 'assertRunning' | 'stopped' | 'withSeed'>
}

interface Document { origin: string; launchId: string; families: Set<ChainFamily>; chainId: number; at: number }
const MAX_DOCUMENTS = 256
const MAX_GAS = 30_000_000n
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const KEYS = ['requestId', 'launchId', 'documentId', 'epoch', 'origin', 'trusted', 'approvedByOwner', 'chainFamily', 'method', 'params', 'digest']
const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const hexQty = (v: unknown) => typeof v === 'string' && /^0x[0-9a-fA-F]{1,64}$/.test(v)
const evmAddr = (v: unknown): v is string => typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v)
const cborHex = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 32_768 && /^(?:[0-9a-fA-F]{2})+$/.test(v)
const byteList = (v: unknown, max: number): v is number[] => Array.isArray(v) && v.length > 0 && v.length <= max && v.every(n => Number.isInteger(n) && n >= 0 && n <= 255)
const sameHex = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))

export class DappService {
  private documents = new Map<string, Document>()
  private inflight = new Map<string, { digest: string; result: Promise<unknown> }>()

  constructor(private wallet: DappWallet, private net: DappNet, private now: () => number = Date.now) {}

  /** A new host session (or none): every document connection of the old one ends. */
  revokeAll(): void { this.documents.clear() }

  /**
   * One request from the host. `launchId` is the authenticated host session's; a request
   * carrying another one is refused (replay from an older session).
   */
  handle(input: unknown, launchId: string, life: DappLifecycle): Promise<unknown> {
    let req: DappRequest & { kind: Kind }
    try { req = this.validate(input, launchId) } catch (error) { return Promise.reject(error) }
    const prior = this.inflight.get(req.requestId)
    if (prior) {
      if (!sameHex(prior.digest, req.digest)) return Promise.reject(refuse('requestId already describes a different request.'))
      return prior.result
    }
    const result = this.dispatch(req, life)
    this.inflight.set(req.requestId, { digest: req.digest, result })
    const forget = () => { this.inflight.delete(req.requestId) }
    result.then(forget, forget)
    return result
  }

  private validate(input: unknown, launchId: string): DappRequest & { kind: Kind } {
    if (!record(input) || Object.keys(input).length !== KEYS.length || KEYS.some(k => !Object.hasOwn(input, k))) throw invalid('Malformed wallet request.')
    const r = input as unknown as DappRequest
    if (typeof r.requestId !== 'string' || !UUID.test(r.requestId) || typeof r.launchId !== 'string' || !UUID.test(r.launchId)
      || !Number.isSafeInteger(r.epoch) || r.epoch < 0 || typeof r.documentId !== 'string' || !/^\d{1,12}:\d{1,12}$/.test(r.documentId)
      || r.documentId.split(':')[1] !== String(r.epoch) || typeof r.trusted !== 'boolean' || typeof r.approvedByOwner !== 'boolean'
      || !Array.isArray(r.params) || r.params.length > 8 || typeof r.digest !== 'string' || !/^[0-9a-f]{64}$/.test(r.digest)) throw invalid('Malformed wallet request.')
    if (!validOrigin(r.origin)) throw refuse('Only an HTTPS site origin may use the wallet.')
    const kind = methodKind(r.chainFamily, r.method)
    if (!kind) throw new DappError(4200, 'Unsupported Agent Wallet method.')
    if (r.launchId !== launchId) throw refuse('Request from another wallet session.')
    if (!sameHex(requestDigest(r), r.digest)) throw refuse('Request digest does not match.')
    // This wallet's own App Hub list decides, never the host's word alone: a mismatch means the lists drifted.
    const trust = dappTrust(`${r.origin}/`)
    if (trust.trusted !== r.trusted) throw refuse('Site classification differs between Nebula and the wallet.')
    if (!trust.trusted && (kind === 'connect' || kind === 'sign') && !r.approvedByOwner) throw refuse('This site is not in the App Hub: the owner must approve this request.')
    return { ...r, kind }
  }

  private async dispatch(req: DappRequest & { kind: Kind }, life: DappLifecycle): Promise<unknown> {
    this.wallet.ready()
    const a = this.wallet.addresses()
    const doc = this.documents.get(req.documentId)
    if (doc && (doc.origin !== req.origin || doc.launchId !== req.launchId)) throw refuse(CHANGED)
    const connected = !!doc && doc.families.has(req.chainFamily)
    switch (req.kind) {
      case 'public': {
        const id = doc?.chainId ?? 1
        return req.method === 'eth_chainId' ? `0x${id.toString(16)}` : String(id)
      }
      case 'passive': return this.passive(req, a, connected)
      case 'disconnect': doc?.families.delete(req.chainFamily); return null
      case 'connect': return this.connect(req, a, life)
      case 'read': if (!connected) throw refuse('Connect this dApp document before using the wallet.'); return this.read(req, a, doc!)
      case 'sign': if (!connected) throw refuse('Connect this dApp document before using the wallet.'); return this.sign(req, a, doc!, life)
    }
  }

  private passive(req: DappRequest, a: WalletAddresses, connected: boolean): unknown {
    if (req.method === 'isEnabled') return connected
    if (!connected) return []
    if (req.method === 'eth_accounts') return [a.evm]
    if (req.method === 'wallet_getPermissions') return [{ parentCapability: 'eth_accounts', caveats: [{ type: 'restrictReturnedAccounts', value: [a.evm] }] }]
    return [solanaAccount(a.solana)]
  }

  private document(req: DappRequest): Document {
    let doc = this.documents.get(req.documentId)
    if (!doc) {
      if (this.documents.size >= MAX_DOCUMENTS) {
        const oldest = [...this.documents.entries()].sort((x, y) => x[1].at - y[1].at)[0]
        this.documents.delete(oldest[0])
      }
      doc = { origin: req.origin, launchId: req.launchId, families: new Set(), chainId: 1, at: this.now() }
      this.documents.set(req.documentId, doc)
    }
    return doc
  }

  private async connect(req: DappRequest, a: WalletAddresses, life: DappLifecycle): Promise<unknown> {
    const p = req.params
    if (req.method === 'wallet_switchEthereumChain') {
      const raw = record(p[0]) && typeof p[0].chainId === 'string' && /^0x[1-9a-fA-F][0-9a-fA-F]{0,15}$/.test(p[0].chainId) ? Number.parseInt(p[0].chainId, 16) : NaN
      if (p.length !== 1 || !Number.isSafeInteger(raw)) throw invalid('Invalid chain request.')
      if (!evmChain(raw)) throw new DappError(4902, `The agent wallet does not use chain 0x${raw.toString(16)}.`)
      await current(life)
      this.document(req).chainId = raw
      return null
    }
    if (p.length > (req.method === 'wallet_requestPermissions' ? 1 : 0)) throw invalid('Wrong wallet parameter count.')
    await current(life)
    this.document(req).families.add(req.chainFamily)
    if (req.method === 'eth_requestAccounts') return [a.evm]
    if (req.method === 'wallet_requestPermissions') return [{ parentCapability: 'eth_accounts', caveats: [{ type: 'restrictReturnedAccounts', value: [a.evm] }] }]
    if (req.method === 'connect') return solanaAccount(a.solana)
    return true // Cardano enable
  }

  private async read(req: DappRequest, a: WalletAddresses, doc: Document): Promise<unknown> {
    const p = req.params
    if (req.chainFamily === 'evm') {
      const chain = evmChain(doc.chainId)
      if (!chain) throw refuse('This document\'s chain is no longer available.')
      return this.net.evm(chain).rpc.request({ method: req.method, params: p })
    }
    const page = <T>(items: T[], at: unknown): T[] => {
      if (at === undefined) return items
      if (!record(at) || !Number.isSafeInteger(at.page) || !Number.isSafeInteger(at.limit) || (at.limit as number) < 1 || (at.limit as number) > 100 || (at.page as number) < 0) throw invalid('Invalid pagination.')
      const start = (at.page as number) * (at.limit as number)
      if (items.length && start >= items.length) throw new DappError(-2, `Pagination out of range (max ${Math.ceil(items.length / (at.limit as number)) - 1}).`)
      return items.slice(start, start + (at.limit as number))
    }
    switch (req.method) {
      case 'getNetworkId': return 1
      case 'getExtensions': return []
      case 'getUnusedAddresses': return []
      case 'getChangeAddress': return addressToHex(a.cardano)
      case 'getRewardAddresses': return [addressToHex(a.cardanoStake)]
      case 'getUsedAddresses': return page([addressToHex(a.cardano)], p[0])
      case 'getBalance': return this.net.cardano.balance(a.cardano)
      case 'getUtxos': {
        if (p[0] !== undefined && p[0] !== null && !cborHex(p[0])) throw invalid('Invalid UTxO amount.')
        const all = await this.net.cardano.utxos(a.cardano)
        return all.length ? page(all, p[1]) : null
      }
      case 'getCollateral': {
        if (p[0] !== undefined && !cborHex(p[0])) throw invalid('Invalid collateral amount.')
        const found = await this.net.cardano.collateral(a.cardano, p[0] as string | undefined)
        return found.length ? found : null
      }
    }
    throw new DappError(4200, 'Unsupported Agent Wallet method.')
  }

  // ── Signatures ─────────────────────────────────────────────────────────────

  private async sign(req: DappRequest, a: WalletAddresses, doc: Document, life: DappLifecycle): Promise<unknown> {
    const engine = this.wallet.engine
    const prior = engine.snapshot().dapp.find(d => d.requestId === req.requestId)
    if (prior) return this.replay(prior, req)
    if (engine.snapshot().transactions.some(t => t.requestId === req.requestId) || engine.snapshot().swaps.some(w => w.requestId === req.requestId)) throw refuse('requestId already used.')
    const epoch = engine.epoch()
    if (engine.stopped()) throw refuse(STOPPED)
    const p = req.params
    switch (req.method) {
      case 'personal_sign': {
        if (p.length !== 2 || typeof p[0] !== 'string' || !evmAddr(p[1])) throw invalid('Invalid message-signing parameters.')
        if (p[1].toLowerCase() !== a.evm.toLowerCase()) throw refuse('Message is for another account.')
        const bytes = personalSignBytes(p[0])
        must(checkMessage(bytes, req.origin, a.evm, 'evm'))
        return this.message(req, doc, epoch, life, async mnemonic => {
          const account = privateKeyToAccount(await getEvmPrivateKey(mnemonic))
          return account.signMessage({ message: { raw: bytes } })
        })
      }
      case 'eth_signTypedData_v4': {
        if (p.length !== 2 || !evmAddr(p[0]) || !(typeof p[1] === 'string' || record(p[1]))) throw invalid('Invalid typed-data parameters.')
        if (p[0].toLowerCase() !== a.evm.toLowerCase()) throw refuse('Typed data is for another account.')
        const json = typeof p[1] === 'string' ? p[1] : JSON.stringify(p[1])
        must(checkEvmTypedData(json))
        const typed = JSON.parse(json) as { domain: Record<string, unknown>; types: Record<string, Array<{ name: string; type: string }>>; primaryType: string; message: Record<string, unknown> }
        return this.message(req, doc, epoch, life, async mnemonic => {
          const account = privateKeyToAccount(await getEvmPrivateKey(mnemonic))
          const { EIP712Domain: _domain, ...types } = typed.types
          return account.signTypedData({ domain: typed.domain, types, primaryType: typed.primaryType, message: typed.message } as Parameters<typeof account.signTypedData>[0])
        })
      }
      case 'eth_signTransaction':
        throw new DappError(4200, 'Sign-only EVM transactions are refused: the agent wallet broadcasts its own transactions so it can track them.')
      case 'eth_sendTransaction': return this.evmSend(req, a, doc, epoch, life)
      case 'signMessage': {
        const input = solanaInput(p, 'message', 8192, a.solana)
        must(checkMessage(input, req.origin, a.solana, 'solana'))
        return this.message(req, doc, epoch, life, async mnemonic => {
          const keypair = await getSolanaKeypair(mnemonic)
          if (keypair.publicKey.toBase58() !== a.solana) throw new Error('Signing identity mismatch.')
          return { signature: Array.from(ed25519.sign(input, keypair.secretKey.slice(0, 32))) }
        })
      }
      case 'signTransaction':
      case 'signAndSendTransaction': return this.solanaTx(req, a, epoch, life)
      case 'signData': {
        if (p.length !== 2 || !cborHex(p[0]) || !cborHex(p[1])) throw invalid('Invalid Cardano signing request.')
        if (p[0].toLowerCase() !== addressToHex(a.cardano).toLowerCase()) throw refuse('signData is only for the agent\'s Cardano payment address.')
        if (readableText(hexToBytes(p[1])) === null) throw refuse('Only readable text payloads are signed (no hashes or binary data).')
        return this.message(req, doc, epoch, life, mnemonic => cip30SignData(p[0] as string, p[1] as string, mnemonic, 0))
      }
      case 'signTx': return this.cardanoSign(req, a, epoch, life)
      case 'submitTx': return this.cardanoSubmit(req, epoch, life)
    }
    throw new DappError(4200, 'Unsupported Agent Wallet method.')
  }

  /** A stored outcome for the same requestId: same digest returns it, never a second signature. */
  private replay(prior: DappRecord, req: DappRequest): unknown {
    if (!sameHex(prior.digest, req.digest)) throw refuse('requestId already describes a different request.')
    if (prior.state === 'signed' || prior.state === 'submitted') return prior.result
    if (prior.state === 'released') {
      if (prior.method === 'signTransaction') {
        const tx = decodeSolanaTx(Uint8Array.from((req.params[0] as { transaction: number[] }).transaction))
        const sigs = tx.signatures.slice()
        sigs[tx.signers.indexOf(this.wallet.addresses().solana)] = base58.decode(String(prior.result))
        return { signedTransaction: Array.from(serializeSolanaTx(tx, sigs)) }
      }
      return prior.result
    }
    if (prior.state === 'unknown') throw new DappError(-32603, `Outcome uncertain${prior.txHash ? ` (${prior.txHash})` : ''}. It is never resent; the owner checks the chain.`)
    throw refuse(prior.error ?? 'This request failed. Nothing was signed.')
  }

  private newRecord(req: DappRequest, chain: string, kind: DappRecord['kind'], extra: Partial<DappRecord> = {}): DappRecord {
    const rec: DappRecord = { id: randomUUID(), requestId: req.requestId, digest: req.digest, origin: req.origin, trusted: req.trusted, approvedByOwner: req.approvedByOwner,
      family: req.chainFamily, method: req.method, chain, kind, to: null, valueRaw: null, state: 'signing', createdAt: this.now(), updatedAt: this.now(),
      txHash: null, explorerUrl: null, result: null, error: null, ...extra }
    this.wallet.engine.mutate(s => { s.dapp.push(rec) })
    return rec
  }
  private update(id: string, change: (d: DappRecord) => void): void {
    this.wallet.engine.mutate(s => { const d = s.dapp.find(x => x.id === id)!; change(d); d.updatedAt = this.now() })
  }

  /** Final commitment before a signature: not cancelled, the host says the document is current, not stopped. */
  private async commit(epoch: number, life: DappLifecycle): Promise<void> {
    await current(life)
    this.wallet.engine.assertRunning(epoch)
  }

  /** Message-style signatures (and signatures released to the dApp). Records "signing" first; the result is stored for replay. */
  private async message<T>(req: DappRequest, _doc: Document, epoch: number, life: DappLifecycle, signer: (mnemonic: string) => Promise<T>,
    kind: DappRecord['kind'] = 'message', chain = chainOf(req, _doc), keep: (r: T) => unknown = r => r, extra: Partial<DappRecord> = {}): Promise<T> {
    await this.commit(epoch, life)
    const rec = this.newRecord(req, chain, kind, extra)
    try {
      const result = await this.wallet.engine.withSeed(async mnemonic => {
        await this.commit(epoch, life)
        return signer(mnemonic)
      })
      this.wallet.engine.assertRunning(epoch)
      this.update(rec.id, d => { d.state = kind === 'released' ? 'released' : 'signed'; d.result = keep(result); d.error = null })
      return result
    } catch (error) {
      this.update(rec.id, d => { d.state = 'failed'; d.error = `Nothing was signed: ${short(error)}` })
      throw asDapp(error)
    }
  }

  private async evmSend(req: DappRequest, a: WalletAddresses, doc: Document, epoch: number, life: DappLifecycle): Promise<string> {
    const p = req.params
    if (p.length !== 1 || !record(p[0])) throw invalid('Invalid transaction object.')
    const tx = p[0]
    const allowed = ['from', 'to', 'data', 'value', 'gas', 'gasPrice', 'maxFeePerGas', 'maxPriorityFeePerGas', 'nonce', 'chainId', 'type']
    if (Object.keys(tx).some(k => !allowed.includes(k)) || !evmAddr(tx.to) || (tx.from !== undefined && !evmAddr(tx.from))
      || (tx.data !== undefined && !(typeof tx.data === 'string' && /^0x(?:[0-9a-fA-F]{2})*$/.test(tx.data)))
      || ['value', 'gas', 'gasPrice', 'maxFeePerGas', 'maxPriorityFeePerGas', 'nonce', 'chainId', 'type'].some(k => tx[k] !== undefined && !hexQty(tx[k]))) throw invalid('Invalid transaction object.')
    if (tx.from !== undefined && (tx.from as string).toLowerCase() !== a.evm.toLowerCase()) throw refuse('Transaction is from another account.')
    const chain = evmChain(doc.chainId)
    if (!chain) throw refuse('This document\'s chain is no longer available.')
    if (tx.chainId !== undefined && Number(BigInt(tx.chainId as string)) !== chain.chainId) throw refuse('Transaction chain differs from the connected chain.')
    const to = getAddress(tx.to as string), data = (tx.data ?? '0x') as Hex, value = tx.value === undefined ? 0n : BigInt(tx.value as string)
    must(checkEvmCall({ chainId: chain.chainId!, to, data, value }))
    const engine = this.wallet.engine
    return engine.exclusive(async () => {
      if (chainBusy(engine.snapshot(), chain.id)) throw refuse(`A previous ${chain.name} transaction is not resolved yet. The owner must check it first.`)
      engine.assertRunning(epoch)
      const { rpc, broadcast } = this.net.evm(chain)
      const from = getAddress(a.evm)
      // Read-only checks and simulation. An error here means nothing was signed.
      let nonce: number, gas: bigint, gasPrice: bigint
      try {
        if (await rpc.getChainId() !== chain.chainId) throw new Error(`RPC network is not ${chain.name}.`)
        const [code, n, balance, price] = await Promise.all([rpc.getCode({ address: from }), rpc.getTransactionCount({ address: from, blockTag: 'pending' }),
          rpc.getBalance({ address: from, blockTag: 'pending' }), rpc.getGasPrice()])
        if (code && code !== '0x') throw new Error('The agent wallet address has contract code; refusing to sign.')
        if (price <= 0n || !Number.isSafeInteger(n) || n < 0) throw new Error('Invalid fee or nonce from the network.')
        let estimate: bigint
        try { estimate = await rpc.estimateGas({ account: from, to, value, data }) } catch { throw new Error('Simulation failed (the transaction would revert).') }
        const asked = tx.gas === undefined ? 0n : BigInt(tx.gas as string)
        gas = (estimate * 12n) / 10n > asked ? (estimate * 12n) / 10n : asked
        if (gas > MAX_GAS) throw new Error('Transaction needs unusually high gas; refusing.')
        if (balance < value + gas * price) throw new Error(`Not enough ${chain.symbol} for the value plus the maximum network fee.`)
        try { await rpc.call({ account: from, to, value, data, gas, gasPrice: price }) } catch { throw new Error('Simulation failed (the transaction would revert).') }
        nonce = n; gasPrice = price
      } catch (error) {
        this.newRecord(req, chain.id, 'tx', { to, valueRaw: value.toString(), state: 'failed', error: `Nothing was sent: ${short(error)}` })
        throw refuse(`Nothing was sent: ${short(error)}`)
      }
      await this.commit(epoch, life)
      const rec = this.newRecord(req, chain.id, 'tx', { to, valueRaw: value.toString() })
      let hash: string | null = null
      try {
        const raw = await engine.withSeed(async mnemonic => {
          await this.commit(epoch, life)
          const account = privateKeyToAccount(await getEvmPrivateKey(mnemonic))
          if (account.address.toLowerCase() !== from.toLowerCase()) throw new Error('Signing identity mismatch.')
          return account.signTransaction({ chainId: chain.chainId!, type: 'legacy', to, value, data: data === '0x' ? undefined : data, nonce, gas, gasPrice })
        })
        engine.assertRunning(epoch)
        const decoded = parseTransaction(raw)
        const sender = await recoverTransactionAddress({ serializedTransaction: raw as TransactionSerialized })
        if (sender.toLowerCase() !== from.toLowerCase() || decoded.chainId !== chain.chainId || decoded.nonce !== nonce || (decoded.to ?? '').toLowerCase() !== to.toLowerCase()
          || (decoded.value ?? 0n) !== value || decoded.gas !== gas || decoded.gasPrice !== gasPrice || (decoded.data ?? '0x') !== data) throw new Error('Signed transaction failed verification.')
        hash = keccak256(raw)
        const signedHash = hash
        // Cancelled or stopped after signing but before broadcast: the bytes are dropped, nothing was sent.
        await this.commit(epoch, life)
        this.update(rec.id, d => { d.txHash = signedHash; d.state = 'unknown'; d.explorerUrl = `${chain.explorer}/${signedHash}` })
        const returned = await broadcast(raw)
        if (typeof returned !== 'string' || returned.toLowerCase() !== signedHash.toLowerCase()) throw new Error('Broadcast hash mismatch.')
        this.update(rec.id, d => { d.state = 'submitted'; d.result = signedHash; d.error = null })
        return signedHash
      } catch (error) {
        const sent = this.recordOf(rec.id)?.state === 'unknown'
        this.update(rec.id, d => {
          d.state = sent ? 'unknown' : 'failed'
          d.error = sent ? 'Submission uncertain. Never resent; the owner checks the chain.' : `Nothing was sent: ${short(error)}`
        })
        if (sent) throw new DappError(-32603, `Submission uncertain (${hash}). It is never resent; check the chain.`)
        throw asDapp(error)
      }
    })
  }

  private recordOf(id: string): DappRecord | undefined { return this.wallet.engine.snapshot().dapp.find(d => d.id === id) }

  private async solanaTx(req: DappRequest, a: WalletAddresses, epoch: number, life: DappLifecycle): Promise<unknown> {
    const bytes = solanaInput(req.params, 'transaction', 1232, a.solana)
    let tx: SolanaTx
    try { tx = decodeSolanaTx(bytes) } catch { throw invalid('Malformed Solana transaction.') }
    if (tx.lookups) throw refuse('Solana transactions with address lookup tables are refused (accounts the wallet cannot review).')
    const index = tx.signers.indexOf(a.solana)
    if (index < 0) throw refuse('The agent wallet is not a signer of this transaction.')
    if (tx.signatures[index]) throw refuse('This transaction already carries the agent wallet\'s signature.')
    must(checkSolanaInstructions(tx.instructions))
    const signer = async (mnemonic: string) => {
      const keypair = await getSolanaKeypair(mnemonic)
      if (keypair.publicKey.toBase58() !== a.solana) throw new Error('Signing identity mismatch.')
      const sigs = tx.signatures.slice()
      sigs[index] = ed25519.sign(tx.message, keypair.secretKey.slice(0, 32))
      return sigs
    }
    if (req.method === 'signTransaction') {
      // Released to the dApp, which submits it; Solana's recent blockhash bounds its life. Only the signature is kept.
      const sigs = await this.message(req, {} as Document, epoch, life, signer, 'released', 'solana', s => solanaSignature(s[index]!))
      return { signedTransaction: Array.from(serializeSolanaTx(tx, sigs)) }
    }
    if (tx.signatures.some((s, i) => i !== index && !s)) throw refuse('Other signatures are missing; the wallet only sends complete transactions.')
    const engine = this.wallet.engine
    return engine.exclusive(async () => {
      if (chainBusy(engine.snapshot(), 'solana')) throw refuse('A previous Solana transaction is not resolved yet. The owner must check it first.')
      await this.commit(epoch, life)
      const rec = this.newRecord(req, 'solana', 'tx')
      try {
        const sigs = await engine.withSeed(async mnemonic => { await this.commit(epoch, life); return signer(mnemonic) })
        engine.assertRunning(epoch)
        const raw = serializeSolanaTx(tx, sigs), signature = solanaSignature(sigs[index]!)
        try { await this.net.solana.simulate(raw) } catch (error) { throw new Error(`Simulation failed: ${short(error)}`) }
        await this.commit(epoch, life)
        this.update(rec.id, d => { d.txHash = signature; d.state = 'unknown'; d.explorerUrl = `https://solscan.io/tx/${signature}` })
        const returned = await this.net.solana.send(raw)
        if (returned !== signature) throw new Error('Broadcast signature mismatch.')
        const result = { signature: Array.from(sigs[index]!) }
        this.update(rec.id, d => { d.state = 'submitted'; d.result = result; d.error = null })
        return result
      } catch (error) {
        const sent = this.recordOf(rec.id)?.state === 'unknown'
        this.update(rec.id, d => { d.state = sent ? 'unknown' : 'failed'; d.error = sent ? 'Submission uncertain. Never resent; the owner checks the chain.' : `Nothing was sent: ${short(error)}` })
        if (sent) throw new DappError(-32603, `Submission uncertain (${this.recordOf(rec.id)?.txHash}). It is never resent; check the chain.`)
        throw asDapp(error)
      }
    })
  }

  private cardanoBody(txHex: string): { id: string } {
    let id: string
    try {
      const body = extractTxBody(hexToBytes(txHex))
      must(checkCardanoBody(decodeTxBody(body)))
      id = bytesToHex(blake2b(body, { dkLen: 32 }))
    } catch (error) { if (error instanceof DappError) throw error; throw invalid('Malformed Cardano transaction.') }
    return { id }
  }

  private async cardanoSign(req: DappRequest, _a: WalletAddresses, epoch: number, life: DappLifecycle): Promise<string> {
    const p = req.params
    if (p.length !== 2 || !cborHex(p[0]) || typeof p[1] !== 'boolean') throw invalid('Invalid Cardano signing request.')
    const { id } = this.cardanoBody(p[0])
    // The witness set (signatures only) goes back to the dApp, which submits the transaction.
    return this.message(req, {} as Document, epoch, life, mnemonic => cip30SignTx(p[0] as string, mnemonic, 0), 'released', 'cardano', r => r,
      { txHash: id, explorerUrl: `https://cardanoscan.io/transaction/${id}` })
  }

  private async cardanoSubmit(req: DappRequest, epoch: number, life: DappLifecycle): Promise<string> {
    const p = req.params
    if (p.length !== 1 || !cborHex(p[0])) throw invalid('Invalid Cardano transaction.')
    const { id } = this.cardanoBody(p[0])
    const engine = this.wallet.engine
    return engine.exclusive(async () => {
      if (chainBusy(engine.snapshot(), 'cardano')) throw refuse('A previous Cardano transaction is not resolved yet. The owner must check it first.')
      await this.commit(epoch, life)
      const rec = this.newRecord(req, 'cardano', 'tx', { txHash: id, explorerUrl: `https://cardanoscan.io/transaction/${id}`, state: 'unknown' })
      try {
        const returned = await this.net.cardano.submit(p[0] as string)
        if (String(returned).toLowerCase() !== id) throw new Error('Submitted transaction id mismatch.')
        this.update(rec.id, d => { d.state = 'submitted'; d.result = id; d.error = null })
        return id
      } catch {
        this.update(rec.id, d => { d.state = 'unknown'; d.error = 'Submission uncertain. Never resent; the owner checks the chain.' })
        throw new DappError(-32603, `Submission uncertain (${id}). It is never resent; check the chain.`)
      }
    })
  }
}

// ── helpers ──────────────────────────────────────────────────────────────────

function must(check: { ok: true } | { ok: false; reason: string }): void {
  if (!check.ok) throw refuse(`Refused: ${check.reason}.`)
}
async function current(life: DappLifecycle): Promise<void> {
  if (life.signal.aborted) throw refuse(CHANGED)
  let ok = false
  try { ok = await life.isCurrent() } catch { ok = false }
  if (!ok || life.signal.aborted) throw refuse(CHANGED)
}
function short(error: unknown): string {
  const m = error instanceof Error ? error.message : ''
  return m && m.length <= 200 ? m.replace(/[\u0000-\u001f]/g, ' ') : 'request failed'
}
function asDapp(error: unknown): DappError {
  if (error instanceof DappError) return error
  const m = short(error)
  return refuse(/stopped/i.test(m) ? STOPPED : `Nothing was signed: ${m}`)
}
export function evmChain(chainId: number): AgentChain | undefined {
  return allChains().find(c => c.family === 'evm' && c.chainId === chainId && !RETIRED_CHAINS.includes(c.id) && c.path !== 'none')
}
function chainOf(req: DappRequest, doc: Document): string {
  if (req.chainFamily !== 'evm') return req.chainFamily
  return evmChain(doc.chainId)?.id ?? 'ethereum'
}
function solanaAccount(address: string): { address: string; publicKey: number[] } {
  return { address, publicKey: Array.from(base58.decode(address)) }
}
/** One Solana signing input `{message|transaction, account?, chain?}`; no batches. */
function solanaInput(p: unknown[], field: 'message' | 'transaction', max: number, own: string): Uint8Array {
  const x = p[0]
  if (p.length !== 1 || !record(x) || Object.keys(x).some(k => ![field, 'account', 'chain'].includes(k)) || !byteList(x[field], max)
    || (x.chain !== undefined && x.chain !== 'solana:mainnet')) throw invalid('Invalid Solana signing request; batches are unsupported.')
  if (x.account !== undefined && x.account !== own) throw refuse('Request is for another account.')
  return Uint8Array.from(x[field] as number[])
}
