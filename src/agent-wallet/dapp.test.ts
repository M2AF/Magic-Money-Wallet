import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { encodeFunctionData, erc20Abi, keccak256, parseTransaction, recoverMessageAddress, recoverTypedDataAddress, type Hex } from 'viem'
import { ed25519 } from '@noble/curves/ed25519'
import { base58 } from '@scure/base'
import { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from '@solana/web3.js'
import { AgentWalletRuntime } from './runtime'
import { AgentWalletVault } from './vault'
import { initialState, type Adapters } from './engine'
import type { Sealer } from './dpapi'
import { DappError, type DappLifecycle, type DappNet, type DappService } from './dapp'
import { requestDigest, type DappRequest } from './dapp-policy'
import { addressToHex, bytesToHex, cborArray, cborBytes, cborMap, cborUint, addrToBytes } from '../main/cardano-cip30'

const sealer: Sealer = { seal: async p => Buffer.concat([Buffer.from('s:'), p]), unseal: async b => Buffer.from(b.subarray(2)) }
const PASS = 'owner passphrase 1'
const SEED = 'test test test test test test test test test test test junk'
const EVM = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'
const SPENDER = '0x1111111254EEB25477B68fb85Ed929f73A960582'
const TOKEN = '0xA0b86991c6218b36c1d19d4a2e9eB0cE3606eB48'
const TRUSTED = 'https://opensea.io'
const UNLISTED = 'https://unlisted-example.xyz'
const adapters: Adapters = { for: () => null, token: async () => { throw new Error('no tokens') } }

let dir = ''
let runtime: AgentWalletRuntime
let dapp: DappService
let net: ReturnType<typeof fakeNet>
const LAUNCH = randomUUID()
const live = (current = true) => ({ signal: new AbortController().signal, isCurrent: vi.fn(async () => current) })

function fakeNet() {
  const sent: Hex[] = []
  const rpc = {
    getChainId: vi.fn(async () => 1), getCode: vi.fn(async () => '0x' as Hex), getTransactionCount: vi.fn(async () => 7),
    getBalance: vi.fn(async () => 10n ** 18n), getGasPrice: vi.fn(async () => 10n ** 9n), estimateGas: vi.fn(async () => 50_000n),
    call: vi.fn(async () => ({ data: '0x' as Hex })), request: vi.fn(async ({ method }: { method: string }) => method === 'eth_blockNumber' ? '0x10' : null),
  }
  const broadcast = vi.fn(async (raw: Hex) => { sent.push(raw); return keccak256(raw) })
  const solanaSent: Uint8Array[] = []
  const solana = {
    simulate: vi.fn(async () => {}),
    send: vi.fn(async (raw: Uint8Array) => { solanaSent.push(raw); return base58.encode(raw.slice(1, 65)) }),
  }
  const cardano = { balance: vi.fn(async () => '1a000f4240'), utxos: vi.fn(async () => ['aa', 'bb']), collateral: vi.fn(async () => []), submit: vi.fn(async () => '00') }
  const value: DappNet = { evm: () => ({ rpc, broadcast }), solana, cardano }
  return { value, rpc, broadcast, sent, solana, solanaSent, cardano }
}

let doc = 1
function req(origin: string, chainFamily: DappRequest['chainFamily'], method: string, params: unknown[], over: Partial<DappRequest> & { document?: number } = {}): DappRequest {
  const epoch = over.epoch ?? 0
  const base = { requestId: over.requestId ?? randomUUID(), launchId: over.launchId ?? LAUNCH, documentId: `${over.document ?? doc}:${epoch}`, epoch,
    origin, trusted: over.trusted ?? origin === TRUSTED, chainFamily, method, params }
  return { ...base, approvedByOwner: over.approvedByOwner ?? false, digest: over.digest ?? requestDigest(base) }
}
const call = (r: DappRequest, life: DappLifecycle = live()) => dapp.handle(r, LAUNCH, life)
async function connect(origin = TRUSTED, family: DappRequest['chainFamily'] = 'evm', document = doc) {
  const method = family === 'evm' ? 'eth_requestAccounts' : family === 'solana' ? 'connect' : 'enable'
  return call(req(origin, family, method, [], { approvedByOwner: origin !== TRUSTED, document }))
}
const siwe = (domain: string, address = EVM) =>
  `${domain} wants you to sign in with your Ethereum account:\n${address}\n\nSign in to the marketplace.\n\nURI: https://${domain}\nVersion: 1\nChain ID: 1\nNonce: 12345678\nIssued At: 2026-12-01T00:00:00Z`
const hexText = (text: string) => `0x${Buffer.from(text).toString('hex')}`

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'agent-wallet-dapp-'))
  runtime = new AgentWalletRuntime(new AgentWalletVault(dir, sealer), adapters)
  await runtime.owner(() => {}).restore({ passphrase: PASS, seed: SEED })
  net = fakeNet()
  dapp = runtime.dapp(net.value)
  doc++
})
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

describe('dApp requests: connection and the host contract', () => {
  it('an App Hub site connects without the owner; reads and signatures need the connection first', async () => {
    expect(await call(req(TRUSTED, 'evm', 'eth_accounts', []))).toEqual([])
    await expect(call(req(TRUSTED, 'evm', 'eth_blockNumber', []))).rejects.toMatchObject({ code: 4100 })
    expect(await connect()).toEqual([EVM])
    expect(await call(req(TRUSTED, 'evm', 'eth_accounts', []))).toEqual([EVM])
    expect(await call(req(TRUSTED, 'evm', 'eth_chainId', []))).toBe('0x1')
    expect(await call(req(TRUSTED, 'evm', 'eth_blockNumber', []))).toBe('0x10')
    // A connection belongs to one document: the next document starts unconnected.
    expect(await call(req(TRUSTED, 'evm', 'eth_accounts', [], { document: doc + 1000 }))).toEqual([])
  })

  it('an unlisted site needs the owner for every connection and signature, never remembered', async () => {
    await expect(call(req(UNLISTED, 'evm', 'eth_requestAccounts', []))).rejects.toThrow(/owner must approve/)
    expect(await connect(UNLISTED)).toEqual([EVM])
    await expect(call(req(UNLISTED, 'evm', 'personal_sign', [hexText('hello'), EVM]))).rejects.toThrow(/owner must approve/)
    const signature = await call(req(UNLISTED, 'evm', 'personal_sign', [hexText('hello'), EVM], { approvedByOwner: true })) as Hex
    expect(await recoverMessageAddress({ message: 'hello', signature })).toBe(EVM)
    await expect(call(req(UNLISTED, 'evm', 'personal_sign', [hexText('hello again'), EVM]))).rejects.toThrow(/owner must approve/)
  })

  it('refuses a tampered digest, a wrong trust claim, another session, a cross-origin document and a stale document', async () => {
    await connect()
    const good = req(TRUSTED, 'evm', 'personal_sign', [hexText('hi'), EVM])
    await expect(call({ ...good, params: [hexText('other'), EVM] })).rejects.toThrow(/digest/)
    await expect(call(req(UNLISTED, 'evm', 'eth_requestAccounts', [], { trusted: true }))).rejects.toThrow(/classification/)
    await expect(call(req(TRUSTED, 'evm', 'eth_requestAccounts', [], { trusted: false, approvedByOwner: true }))).rejects.toThrow(/classification/)
    await expect(call(req(TRUSTED, 'evm', 'eth_accounts', [], { launchId: randomUUID() }))).rejects.toThrow(/another wallet session/)
    // Same document id, another origin: refused.
    await expect(call(req('https://evil.example', 'evm', 'eth_accounts', [], { approvedByOwner: true }))).rejects.toThrow(/document changed/)
    // The host says the document is no longer current at the final commitment: nothing is signed.
    await expect(call(good, live(false))).rejects.toThrow(/document changed/)
    expect(runtime.engine.snapshot().dapp).toHaveLength(0)
    const aborted = new AbortController(); aborted.abort()
    await expect(call(req(TRUSTED, 'evm', 'personal_sign', [hexText('x'), EVM]), { signal: aborted.signal, isCurrent: async () => true })).rejects.toThrow(/document changed/)
    await expect(call(req(TRUSTED, 'evm', 'eth_sign', [EVM, '0x00']))).rejects.toMatchObject({ code: 4200 })
  })
})

describe('dApp signatures: messages and typed data', () => {
  it('signs a sign-in message for this site and refuses one naming another site or account, or binary data', async () => {
    await connect()
    const signature = await call(req(TRUSTED, 'evm', 'personal_sign', [hexText(siwe('opensea.io')), EVM])) as Hex
    expect(await recoverMessageAddress({ message: siwe('opensea.io'), signature })).toBe(EVM)
    await expect(call(req(TRUSTED, 'evm', 'personal_sign', [hexText(siwe('evil.example')), EVM]))).rejects.toThrow(/another site/)
    await expect(call(req(TRUSTED, 'evm', 'personal_sign', [hexText(siwe('opensea.io', SPENDER)), EVM]))).rejects.toThrow(/another account/)
    await expect(call(req(TRUSTED, 'evm', 'personal_sign', [`0x${'ab'.repeat(32)}`, EVM]))).rejects.toThrow(/readable text/)
    await expect(call(req(TRUSTED, 'evm', 'personal_sign', [hexText('hi'), SPENDER]))).rejects.toThrow(/another account/)
  })

  it('refuses Permit, Permit2 and orders even on an App Hub site; signs a login schema', async () => {
    await connect()
    const permit = { types: { EIP712Domain: [{ name: 'name', type: 'string' }], Permit: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] },
      domain: { name: 'USD Coin' }, primaryType: 'Permit', message: { owner: EVM, spender: SPENDER, value: '1', nonce: '0', deadline: '9' } }
    await expect(call(req(TRUSTED, 'evm', 'eth_signTypedData_v4', [EVM, JSON.stringify(permit)]))).rejects.toThrow(/Refused/)
    const permit2 = { types: { PermitSingle: [{ name: 'spender', type: 'address' }] }, domain: { name: 'Permit2', verifyingContract: '0x000000000022D473030F116dDEE9F6B43aC78BA3' }, primaryType: 'PermitSingle', message: { spender: SPENDER } }
    await expect(call(req(TRUSTED, 'evm', 'eth_signTypedData_v4', [EVM, permit2]))).rejects.toThrow(/Refused/)
    const order = { types: { OrderComponents: [{ name: 'offerer', type: 'address' }] }, domain: { name: 'Seaport' }, primaryType: 'OrderComponents', message: { offerer: EVM } }
    await expect(call(req(TRUSTED, 'evm', 'eth_signTypedData_v4', [EVM, order]))).rejects.toThrow(/Refused/)
    const login = { types: { Login: [{ name: 'message', type: 'string' }, { name: 'nonce', type: 'string' }] }, domain: { name: 'OpenSea' }, primaryType: 'Login', message: { message: 'Sign in', nonce: 'n1' } }
    const signature = await call(req(TRUSTED, 'evm', 'eth_signTypedData_v4', [EVM, login])) as Hex
    expect(await recoverTypedDataAddress({ ...login, types: { Login: login.types.Login }, signature } as Parameters<typeof recoverTypedDataAddress>[0])).toBe(EVM)
  })

  it('requestId is idempotent: the same request returns the stored signature, a different one is refused', async () => {
    await connect()
    const r = req(TRUSTED, 'evm', 'personal_sign', [hexText('once'), EVM])
    const [a, b] = await Promise.all([call(r), call(r)])
    expect(a).toBe(b)
    expect(await call(r)).toBe(a)
    const records = runtime.engine.snapshot().dapp
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ state: 'signed', kind: 'message', origin: TRUSTED, trusted: true })
    const other = req(TRUSTED, 'evm', 'personal_sign', [hexText('twice'), EVM], { requestId: r.requestId })
    await expect(call(other)).rejects.toThrow(/different request/)
  })
})

describe('dApp transactions (EVM)', () => {
  const approve = (amount: bigint) => encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [SPENDER, amount] })

  it('refuses unlimited and unproven approvals even on an App Hub site; sign-only transactions are refused', async () => {
    await connect()
    await expect(call(req(TRUSTED, 'evm', 'eth_sendTransaction', [{ from: EVM, to: TOKEN, data: approve((1n << 256n) - 1n) }]))).rejects.toThrow(/Unlimited|huge/)
    await expect(call(req(TRUSTED, 'evm', 'eth_sendTransaction', [{ from: EVM, to: TOKEN, data: approve(5_000_000n) }]))).rejects.toThrow(/exact intent/)
    await expect(call(req(TRUSTED, 'evm', 'eth_sendTransaction', [{ to: '0x000000000022D473030F116dDEE9F6B43aC78BA3', data: '0x12345678' }]))).rejects.toThrow(/Permit2/)
    await expect(call(req(TRUSTED, 'evm', 'eth_signTransaction', [{ to: SPENDER, value: '0x1' }]))).rejects.toMatchObject({ code: 4200 })
    expect(net.broadcast).not.toHaveBeenCalled()
  })

  it('simulates, signs and broadcasts once; the journal records it; a replay never broadcasts again', async () => {
    await connect()
    const r = req(TRUSTED, 'evm', 'eth_sendTransaction', [{ from: EVM, to: SPENDER, value: '0x2386f26fc10000', data: '0xa0712d68' }])
    const hash = await call(r) as string
    expect(net.rpc.call).toHaveBeenCalled()
    expect(net.broadcast).toHaveBeenCalledTimes(1)
    const tx = parseTransaction(net.sent[0])
    expect(tx).toMatchObject({ chainId: 1, nonce: 7, to: SPENDER.toLowerCase(), value: 10_000_000_000_000_000n, data: '0xa0712d68', gas: 60_000n })
    expect(hash).toBe(keccak256(net.sent[0]))
    expect(await call(r)).toBe(hash)
    expect(net.broadcast).toHaveBeenCalledTimes(1)
    expect(runtime.engine.snapshot().dapp[0]).toMatchObject({ state: 'submitted', kind: 'tx', chain: 'ethereum', txHash: hash })
    // A failing simulation sends nothing.
    net.rpc.call.mockRejectedValueOnce(new Error('revert'))
    await expect(call(req(TRUSTED, 'evm', 'eth_sendTransaction', [{ to: SPENDER, data: '0xa0712d68' }]))).rejects.toThrow(/Simulation failed/)
    expect(net.broadcast).toHaveBeenCalledTimes(1)
  })

  it('follows wallet_switchEthereumChain per document and refuses unknown chains', async () => {
    await connect()
    expect(await call(req(TRUSTED, 'evm', 'wallet_switchEthereumChain', [{ chainId: '0x2105' }]))).toBeNull()
    expect(await call(req(TRUSTED, 'evm', 'eth_chainId', []))).toBe('0x2105')
    await expect(call(req(TRUSTED, 'evm', 'wallet_switchEthereumChain', [{ chainId: '0x539' }]))).rejects.toMatchObject({ code: 4902 })
    await expect(call(req(TRUSTED, 'evm', 'eth_sendTransaction', [{ to: SPENDER, value: '0x1', chainId: '0x1' }]))).rejects.toThrow(/chain differs/)
  })

  it('an uncertain broadcast is unknown, never retried, and blocks the chain until the owner clears it', async () => {
    await connect()
    net.broadcast.mockRejectedValueOnce(new Error('timeout'))
    const r = req(TRUSTED, 'evm', 'eth_sendTransaction', [{ to: SPENDER, value: '0x1' }])
    await expect(call(r)).rejects.toMatchObject({ code: -32603 })
    await expect(call(r)).rejects.toThrow(/uncertain/)
    expect(net.broadcast).toHaveBeenCalledTimes(1)
    expect(runtime.engine.snapshot().dapp[0]).toMatchObject({ state: 'unknown' })
    await expect(call(req(TRUSTED, 'evm', 'eth_sendTransaction', [{ to: SPENDER, value: '0x1' }]))).rejects.toThrow(/not resolved/)
    await runtime.owner(() => {}).resolve({ passphrase: PASS, requestId: r.requestId })
    await call(req(TRUSTED, 'evm', 'eth_sendTransaction', [{ to: SPENDER, value: '0x1' }]))
    expect(net.broadcast).toHaveBeenCalledTimes(2)
  })
})

describe('Stop blocks every dApp signature', () => {
  it('before the request, at the host check, inside the seed callback and before broadcast', async () => {
    await connect()
    const owner = runtime.owner(() => {})
    // 1. Already stopped.
    owner.stop()
    await expect(call(req(TRUSTED, 'evm', 'personal_sign', [hexText('a'), EVM]))).rejects.toThrow(/stopped/)
    await owner.resume({ passphrase: PASS })
    // 2. Stopped while the host confirms the document (final commitment).
    let n = 0
    const stopAtCheck = { signal: new AbortController().signal, isCurrent: async () => { if (++n === 1) owner.stop(); return true } }
    await expect(call(req(TRUSTED, 'evm', 'eth_sendTransaction', [{ to: SPENDER, value: '0x1' }]), stopAtCheck)).rejects.toThrow(/stopped/)
    await owner.resume({ passphrase: PASS })
    // 3. Stopped while the seed is unsealed (second host check, inside the callback).
    n = 0
    const stopInSeed = { signal: new AbortController().signal, isCurrent: async () => { if (++n === 2) owner.stop(); return true } }
    await expect(call(req(TRUSTED, 'evm', 'eth_sendTransaction', [{ to: SPENDER, value: '0x1' }]), stopInSeed)).rejects.toThrow(/stopped/)
    await owner.resume({ passphrase: PASS })
    // 4. Stopped after signing, before broadcast (third check): the signed bytes are dropped.
    n = 0
    const stopBeforeSend = { signal: new AbortController().signal, isCurrent: async () => { if (++n === 3) owner.stop(); return true } }
    await expect(call(req(TRUSTED, 'evm', 'eth_sendTransaction', [{ to: SPENDER, value: '0x1' }]), stopBeforeSend)).rejects.toThrow(/stopped/)
    expect(net.broadcast).not.toHaveBeenCalled()
    expect(runtime.engine.snapshot().dapp.every(d => d.state === 'failed')).toBe(true)
  })
})

describe('Solana and Cardano', () => {
  it('Solana: connect, readable messages only, plain transfers sent once, approvals refused', async () => {
    const own = runtime.vault.addresses().solana
    expect(await connect(TRUSTED, 'solana')).toEqual({ address: own, publicKey: Array.from(base58.decode(own)) })
    const message = Array.from(Buffer.from('Sign in to OpenSea'))
    const { signature } = await call(req(TRUSTED, 'solana', 'signMessage', [{ message }])) as { signature: number[] }
    expect(ed25519.verify(Uint8Array.from(signature), Uint8Array.from(message), base58.decode(own))).toBe(true)
    await expect(call(req(TRUSTED, 'solana', 'signMessage', [{ message: [1, 0, 2, 3] }]))).rejects.toThrow(/readable/)
    const payer = new PublicKey(own), blockhash = Keypair.generate().publicKey.toBase58()
    const transfer = new Transaction({ feePayer: payer, recentBlockhash: blockhash }).add(SystemProgram.transfer({ fromPubkey: payer, toPubkey: Keypair.generate().publicKey, lamports: 1000 }))
    const bytes = Array.from(transfer.serialize({ requireAllSignatures: false, verifySignatures: false }))
    const sent = await call(req(TRUSTED, 'solana', 'signAndSendTransaction', [{ transaction: bytes }])) as { signature: number[] }
    expect(net.solana.send).toHaveBeenCalledTimes(1)
    expect(Transaction.from(net.solanaSent[0]).verifySignatures()).toBe(true)
    expect(sent.signature).toHaveLength(64)
    const approveIx = new TransactionInstruction({ programId: new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'),
      keys: [Keypair.generate().publicKey, Keypair.generate().publicKey, payer].map((pubkey, i) => ({ pubkey, isSigner: i === 2, isWritable: i === 0 })),
      data: Buffer.from([4, 255, 255, 255, 255, 255, 255, 255, 255]) })
    const approve = new Transaction({ feePayer: payer, recentBlockhash: blockhash }).add(approveIx)
    await expect(call(req(TRUSTED, 'solana', 'signTransaction', [{ transaction: Array.from(approve.serialize({ requireAllSignatures: false, verifySignatures: false })) }]))).rejects.toThrow(/Refused/)
    // signTransaction of a plain transfer is released to the dApp (it submits); only the signature is kept.
    const released = await call(req(TRUSTED, 'solana', 'signTransaction', [{ transaction: bytes }])) as { signedTransaction: number[] }
    expect(Transaction.from(Uint8Array.from(released.signedTransaction)).verifySignatures()).toBe(true)
    expect(net.solana.send).toHaveBeenCalledTimes(1)
  })

  it('Cardano: enable, signData on readable text, signTx refuses certificates', async () => {
    const a = runtime.vault.addresses()
    expect(await connect(TRUSTED, 'cardano')).toBe(true)
    expect(await call(req(TRUSTED, 'cardano', 'getNetworkId', []))).toBe(1)
    expect(await call(req(TRUSTED, 'cardano', 'getUsedAddresses', []))).toEqual([addressToHex(a.cardano)])
    const signed = await call(req(TRUSTED, 'cardano', 'signData', [addressToHex(a.cardano), Buffer.from('Login to jpg.store').toString('hex')])) as { signature: string; key: string }
    expect(signed.signature).toMatch(/^84/)
    await expect(call(req(TRUSTED, 'cardano', 'signData', [addressToHex(a.cardano), 'ab'.repeat(32)]))).rejects.toThrow(/readable/)
    const input = cborArray([cborArray([cborBytes(new Uint8Array(32).fill(1)), cborUint(0)])])
    const output = cborArray([cborArray([cborBytes(addrToBytes(a.cardano)), cborUint(1_500_000)])])
    const body = (extra: Array<[Uint8Array, Uint8Array]> = []) => cborMap([[cborUint(0), input], [cborUint(1), output], [cborUint(2), cborUint(170_000)], ...extra])
    const tx = (b: Uint8Array) => bytesToHex(cborArray([b, cborMap([]), Uint8Array.of(0xf5), Uint8Array.of(0xf6)]))
    const witness = await call(req(TRUSTED, 'cardano', 'signTx', [tx(body()), false])) as string
    expect(witness).toMatch(/^a1/)
    const cert = cborArray([cborArray([cborUint(2), cborArray([cborUint(0), cborBytes(new Uint8Array(28))]), cborBytes(new Uint8Array(28))])])
    await expect(call(req(TRUSTED, 'cardano', 'signTx', [tx(body([[cborUint(4), cert]])), false]))).rejects.toThrow(/certificates/)
    expect(runtime.engine.snapshot().dapp.find(d => d.method === 'signTx')).toMatchObject({ state: 'released', kind: 'released' })
  })
})

it('DappError carries a code', () => { expect(new DappError(4001, 'x').code).toBe(4001) })
void initialState
