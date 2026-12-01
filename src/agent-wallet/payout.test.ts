import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { keccak256, parseTransaction, recoverTransactionAddress, type Hex, type TransactionSerialized } from 'viem'
import { AgentWalletVault, deriveEvm } from './vault'
import { PayoutEngine, initialState, SEPOLIA, type Rpc } from './payout'
import type { Sealer } from './dpapi'

/** Test-only reversible sealer: tags the blob so a wrong-entropy unseal is detectable. */
const fakeSealer = (): Sealer & { calls: number } => {
  const s = { calls: 0,
    seal: async (p: Buffer) => { s.calls++; return Buffer.concat([Buffer.from('sealed:'), Buffer.from(p).reverse()]) },
    unseal: async (b: Buffer) => { s.calls++; if (!b.subarray(0, 7).equals(Buffer.from('sealed:'))) throw new Error('bad blob'); return Buffer.from(b.subarray(7)).reverse() } }
  return s
}
const PASS = 'correct horse battery'
const OWNER = '0x000000000000000000000000000000000000dEaD'
const OWNER2 = '0x1111111111111111111111111111111111111111'
const GWEI = 1_000_000_000n

function fakeRpc(over: Partial<Record<string, unknown>> = {}) {
  const sent: string[] = []
  const state = { nonce: 0, balance: 10n ** 18n, gasPrice: 2n * GWEI, chainId: SEPOLIA, toCode: '0x', fromCode: '0x', gas: 21000n, sendError: null as Error | null, callError: null as Error | null, ...over }
  const rpc = {
    getChainId: vi.fn(async () => state.chainId),
    getCode: vi.fn(async ({ address }: { address: string }) => (address.toLowerCase() === OWNER.toLowerCase() || address.toLowerCase() === OWNER2.toLowerCase() ? state.toCode : state.fromCode)),
    getTransactionCount: vi.fn(async () => state.nonce),
    getBalance: vi.fn(async () => state.balance),
    getGasPrice: vi.fn(async () => state.gasPrice),
    estimateGas: vi.fn(async () => state.gas),
    call: vi.fn(async () => { if (state.callError) throw state.callError; return { data: '0x' } }),
    request: vi.fn(async ({ params }: { params: [string] }) => { if (state.sendError) throw state.sendError; sent.push(params[0]); return keccak256(params[0] as Hex) }),
    getTransactionReceipt: vi.fn(), getTransaction: vi.fn(), getBlockNumber: vi.fn(), getBlock: vi.fn(),
  }
  return { rpc: rpc as unknown as Rpc, raw: rpc, sent, state }
}

let dir = ''
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'agent-wallet-test-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

async function setup(opts: { configure?: boolean; rpc?: ReturnType<typeof fakeRpc>; now?: () => number } = {}) {
  const sealer = fakeSealer()
  const vault = new AgentWalletVault(dir, sealer)
  const address = await vault.create(PASS, initialState())
  const net = opts.rpc ?? fakeRpc()
  const engine = new PayoutEngine(vault, () => net.rpc, opts.now)
  engine.load()
  if (opts.configure !== false) engine.configure({ payouts: [{ label: 'Mine', address: OWNER }, { label: 'Spare', address: OWNER2 }], perSend: '0.01', daily: '0.03', total: '0.1', maxFee: '0.001' })
  return { vault, engine, net, address, sealer }
}
const pay = (amount = '0.001', requestId = 'r1', payoutId = 'p1') => ({ requestId, chain: 'sepolia', payoutId, amount })

describe('agent wallet vault', () => {
  it('creates a separate seed, sealed; files hold no plaintext seed; reopens to the same address', async () => {
    const { vault, address } = await setup({ configure: false })
    expect(existsSync(vault.keyPath) && existsSync(vault.ownerPath) && existsSync(vault.statePath)).toBe(true)
    const seed = await vault.revealSeed()
    expect(seed.split(' ')).toHaveLength(24)
    expect(deriveEvm(seed).address).toBe(address)
    for (const file of [vault.keyPath, vault.ownerPath, vault.statePath]) {
      const text = readFileSync(file, 'utf8')
      expect(text).not.toContain(seed)
      expect(text).not.toContain(seed.split(' ').slice(0, 3).join(' '))
      expect(text).not.toContain(PASS)
    }
    const again = new AgentWalletVault(dir, fakeSealer())
    await again.open()
    expect(again.address()).toBe(address)
  })
  it('refuses to create over existing files and checks the sealer before writing anything', async () => {
    await setup({ configure: false })
    await expect(new AgentWalletVault(dir, fakeSealer()).create(PASS, initialState())).rejects.toThrow('already exist')
    const other = mkdtempSync(join(tmpdir(), 'agent-wallet-test-'))
    try {
      const broken: Sealer = { seal: async p => Buffer.from(p), unseal: async () => Buffer.from('different') }
      await expect(new AgentWalletVault(other, broken).create(PASS, initialState())).rejects.toThrow('self-check')
      expect(existsSync(join(other, 'key.dpapi'))).toBe(false)
      const failing: Sealer = { seal: async () => { throw new Error('DPAPI unavailable') }, unseal: async () => Buffer.alloc(0) }
      await expect(new AgentWalletVault(other, failing).create(PASS, initialState())).rejects.toThrow('DPAPI')
      expect(existsSync(join(other, 'state.json'))).toBe(false)
    } finally { rmSync(other, { recursive: true, force: true }) }
  })
  it('requires a 12+ character passphrase; wrong passphrases fail and lock out after five', async () => {
    await expect(new AgentWalletVault(dir, fakeSealer()).create('short', initialState())).rejects.toThrow('12')
    let now = 1_000
    const vault = new AgentWalletVault(dir, fakeSealer(), undefined, () => now)
    await vault.create(PASS, initialState())
    await vault.verifyOwner(PASS)
    for (let i = 0; i < 5; i++) await expect(vault.verifyOwner('wrong passphrase!')).rejects.toThrow('incorrect')
    await expect(vault.verifyOwner(PASS)).rejects.toThrow('Too many')
    now += 61_000
    await expect(vault.verifyOwner(PASS)).resolves.toBeUndefined()
  }, 30_000)
  it('detects edited or missing state and fails closed', async () => {
    const { vault } = await setup()
    const file = JSON.parse(readFileSync(vault.statePath, 'utf8'))
    const body = JSON.parse(file.body); body.config.perSendRaw = '1000000000000000000000'
    writeFileSync(vault.statePath, JSON.stringify({ ...file, body: JSON.stringify(body) }))
    const reopened = new AgentWalletVault(dir, fakeSealer())
    await expect(reopened.open()).rejects.toThrow('failed authentication')
    rmSync(vault.statePath)
    await expect(new AgentWalletVault(dir, fakeSealer()).open()).rejects.toThrow('missing')
  })
})

describe('agent wallet payouts', () => {
  it('signs a correct legacy Sepolia transfer to the allowlisted address and records the hash before broadcast', async () => {
    const { engine, net, address, vault } = await setup()
    const order: string[] = []
    const write = vault.writeState.bind(vault)
    vi.spyOn(vault, 'writeState').mockImplementation(s => { order.push(`write:${(s as ReturnType<typeof initialState>).transactions.at(-1)?.state ?? '-'}`); write(s) })
    net.raw.request.mockImplementation(async ({ params }: { params: [string] }) => { order.push('broadcast'); net.sent.push(params[0]); return keccak256(params[0] as Hex) })
    const tx = await engine.payout(pay())
    expect(tx).toMatchObject({ state: 'submitted', to: OWNER, valueRaw: '1000000000000000' })
    expect(order.indexOf('write:unknown')).toBeLessThan(order.indexOf('broadcast')) // hash persisted first
    expect(order.indexOf('write:signing')).toBeLessThan(order.indexOf('write:unknown')) // reservation before signing
    const raw = net.sent[0] as TransactionSerialized
    const decoded = parseTransaction(raw)
    expect(decoded).toMatchObject({ chainId: SEPOLIA, to: OWNER.toLowerCase(), value: 10n ** 15n, gas: 21000n, gasPrice: 2n * GWEI, nonce: 0 })
    expect(await recoverTransactionAddress({ serializedTransaction: raw })).toBe(address)
    expect(tx.txHash).toBe(keccak256(raw))
    expect(net.raw.request).toHaveBeenCalledWith(expect.anything(), { retryCount: 0 })
  })
  it('enforces per-payout, fee, daily and total limits including the maximum fee', async () => {
    const { engine } = await setup()
    await expect(engine.payout(pay('0.01'))).rejects.toThrow('per-payout') // 0.01 + fee > 0.01
    rmSync(dir, { recursive: true, force: true }); dir = mkdtempSync(join(tmpdir(), 'agent-wallet-test-'))
    const fee = await setup({ rpc: fakeRpc({ gasPrice: 100n * GWEI }) }) // 21000 * 100 gwei = 0.0021 > 0.001
    await expect(fee.engine.payout(pay('0.001', 'f1'))).rejects.toThrow('maximum fee')
  })
  it('daily and lifetime caps count every reserved payout; failed records before signing are not charged', async () => {
    let now = 1_000_000
    const net = fakeRpc()
    const { engine } = await setup({ rpc: net, now: () => now, configure: false })
    // Each payout costs 0.009 + 21000 * 2 gwei = 0.009042 ETH.
    engine.configure({ payouts: [{ address: OWNER }], perSend: '0.01', daily: '0.03', total: '0.035', maxFee: '0.001' })
    for (let i = 0; i < 3; i++) { expect((await engine.payout(pay('0.009', `d${i}`))).state).toBe('submitted'); net.state.nonce++; await settle(engine, net, `d${i}`) }
    await expect(engine.payout(pay('0.009', 'd3'))).rejects.toThrow('24-hour')
    expect(engine.snapshot().transactions.find(t => t.requestId === 'd3')).toMatchObject({ state: 'failed', reservedAt: null })
    expect(engine.remaining().dailyRaw).toBe((30_000_000_000_000_000n - 3n * 9_042_000_000_000_000n).toString())
    now += 24 * 60 * 60_000 + 1
    // The 24-hour window has rolled over, but the lifetime total still counts everything.
    expect(engine.remaining().dailyRaw).toBe('30000000000000000')
    await expect(engine.payout(pay('0.009', 'd4'))).rejects.toThrow('total limit')
    expect((await engine.payout(pay('0.007', 'd5'))).state).toBe('submitted')
  })
  it('sends only to allowlisted payout ids; refuses unconfigured wallets, unknown ids, other chains and contract recipients', async () => {
    const bare = await setup({ configure: false })
    await expect(bare.engine.payout(pay())).rejects.toThrow('not set limits')
    rmSync(dir, { recursive: true, force: true }); dir = mkdtempSync(join(tmpdir(), 'agent-wallet-test-'))
    const { engine } = await setup({ rpc: fakeRpc({ toCode: '0x6080' }) })
    await expect(engine.payout(pay('0.001', 'x', 'p9'))).rejects.toThrow('Unknown payoutId')
    await expect(engine.payout({ ...pay(), chain: 'ethereum' })).rejects.toThrow('sepolia')
    await expect(engine.payout(pay('0.001', 'c1'))).rejects.toThrow('plain wallet')
  })
  it('the same requestId never sends twice; a changed request under the same id is refused', async () => {
    const { engine, net } = await setup()
    const first = await engine.payout(pay())
    const again = await engine.payout(pay())
    expect(again.id).toBe(first.id)
    expect(net.sent).toHaveLength(1)
    await expect(engine.payout(pay('0.002'))).rejects.toThrow('different payout')
  })
  it('an unresolved payout blocks the next one', async () => {
    const { engine } = await setup()
    await engine.payout(pay())
    await expect(engine.payout(pay('0.001', 'r2'))).rejects.toThrow('needs confirmation')
  })
  it('a broadcast error leaves the payout unknown and charged; it is never resent', async () => {
    const net = fakeRpc(); net.state.sendError = new Error('timeout')
    const { engine } = await setup({ rpc: net })
    const tx = await engine.payout(pay())
    expect(tx).toMatchObject({ state: 'unknown' })
    expect(tx.txHash).toMatch(/^0x[0-9a-f]{64}$/)
    expect(tx.reservedAt).not.toBeNull()
    net.state.sendError = null
    expect((await engine.payout(pay())).state).toBe('unknown')
    expect(net.raw.request).toHaveBeenCalledTimes(1)
  })
  it('Stop blocks new payouts at once, persists across restart and needs an explicit resume', async () => {
    const { engine, vault, net } = await setup()
    engine.stop()
    await expect(engine.payout(pay())).rejects.toThrow('stopped')
    const reopened = new AgentWalletVault(dir, fakeSealer()); await reopened.open()
    const fresh = new PayoutEngine(reopened, () => net.rpc)
    expect(fresh.stopped()).toBe(true)
    await expect(fresh.payout(pay('0.001', 'r2'))).rejects.toThrow('stopped')
    fresh.resume()
    expect((await fresh.payout(pay('0.001', 'r3'))).state).toBe('submitted')
    expect(vault.isOpen()).toBe(true)
  })
  it('Stop during preparation prevents signing and charges nothing', async () => {
    const net = fakeRpc()
    const { engine, sealer } = await setup({ rpc: net })
    const before = sealer.calls
    net.raw.getGasPrice.mockImplementationOnce(async () => { engine.stop(); return 2n * GWEI })
    await expect(engine.payout(pay())).rejects.toThrow('stopped')
    expect(engine.snapshot().transactions[0]).toMatchObject({ state: 'failed', reservedAt: null, txHash: null })
    expect(sealer.calls).toBe(before) // key never unsealed
    expect(net.sent).toHaveLength(0)
  })
  it('Stop while signing blocks the broadcast; the reservation stays charged', async () => {
    const net = fakeRpc()
    const { engine, vault } = await setup({ rpc: net })
    const sign = vault.withSigningKey.bind(vault)
    vi.spyOn(vault, 'withSigningKey').mockImplementation(async use => { const r = await sign(use); engine.stop(); return r })
    const tx = await engine.payout(pay())
    expect(tx.state).toBe('failed')
    expect(tx.reservedAt).not.toBeNull()
    expect(net.sent).toHaveLength(0)
  })
  it('a restart turns interrupted signing into unknown or failed and never resumes it', async () => {
    const { engine, vault, net } = await setup()
    await engine.payout(pay())
    const s = vault.readState() as unknown as ReturnType<typeof initialState>
    s.transactions[0].state = 'signing'
    s.transactions.push({ ...s.transactions[0], id: 'other', requestId: 'r9', state: 'signing', txHash: null })
    vault.writeState(s)
    const reopened = new AgentWalletVault(dir, fakeSealer()); await reopened.open()
    const fresh = new PayoutEngine(reopened, () => net.rpc)
    const states = fresh.snapshot().transactions.map(t => [t.requestId, t.state])
    expect(states).toEqual([['r1', 'unknown'], ['r9', 'failed']])
  })
  it('owner configuration validates addresses and limit ordering and refuses the agent address', async () => {
    const { engine, address } = await setup({ configure: false })
    const base = { perSend: '0.01', daily: '0.03', total: '0.1', maxFee: '0.001' }
    expect(() => engine.configure({ ...base, payouts: [] })).toThrow('1 to 5')
    expect(() => engine.configure({ ...base, payouts: [{ address }] })).toThrow('not the agent wallet')
    expect(() => engine.configure({ ...base, payouts: [{ address: '0x1234' }] })).toThrow('not a valid')
    expect(() => engine.configure({ ...base, payouts: [{ address: OWNER }, { address: OWNER }] })).toThrow('different')
    expect(() => engine.configure({ ...base, maxFee: '0.02', payouts: [{ address: OWNER }] })).toThrow('max fee <')
    expect(() => engine.configure({ ...base, daily: '0.005', payouts: [{ address: OWNER }] })).toThrow('per day')
    expect(engine.configure({ ...base, payouts: [{ label: 'Mine', address: OWNER.toLowerCase() }] }).payouts).toEqual([{ id: 'p1', label: 'Mine', address: OWNER }])
  })
  it('reconciles a receipt only when every field matches the signed payout', async () => {
    const { engine, net, address } = await setup()
    const tx = await engine.payout(pay())
    const hash = tx.txHash as Hex
    net.raw.getTransactionReceipt.mockResolvedValue({ blockNumber: 10n, blockHash: '0xb', transactionHash: hash, gasUsed: 21000n, effectiveGasPrice: 2n * GWEI, status: 'success' })
    net.raw.getTransaction.mockResolvedValue({ from: address, to: OWNER, value: 10n ** 15n, nonce: 0, chainId: SEPOLIA, input: '0x' })
    net.raw.getBlockNumber.mockResolvedValue(12n)
    net.raw.getBlock.mockImplementation(async (a: { blockTag?: string }) => a.blockTag ? { number: 5n } : { hash: '0xb' })
    expect(await engine.action({ requestId: 'r1' })).toMatchObject({ state: 'confirmed', confirmations: 3, finalized: false })
    net.raw.getTransaction.mockResolvedValue({ from: address, to: OWNER2, value: 10n ** 15n, nonce: 0, chainId: SEPOLIA, input: '0x' })
    expect(await engine.action({ requestId: 'r1' })).toMatchObject({ state: 'unknown' })
    await expect(engine.action({ requestId: 'nope' })).rejects.toThrow('No payout')
  })
  it('refuses a wrong network, low balance and failed simulation without signing', async () => {
    for (const [over, msg] of [[{ chainId: 1 }, 'not Sepolia'], [{ balance: 1n }, 'Not enough'], [{ callError: new Error('revert') }, 'simulation failed'], [{ fromCode: '0xef0100' }, 'contract code']] as const) {
      rmSync(dir, { recursive: true, force: true }); dir = mkdtempSync(join(tmpdir(), 'agent-wallet-test-'))
      const net = fakeRpc(over as Record<string, unknown>)
      const { engine } = await setup({ rpc: net })
      await expect(engine.payout(pay())).rejects.toThrow(msg)
      expect(net.sent).toHaveLength(0)
    }
  })
})

/** Mark a submitted payout confirmed so the next one can run. */
async function settle(engine: PayoutEngine, net: ReturnType<typeof fakeRpc>, requestId: string) {
  const tx = engine.snapshot().transactions.find(t => t.requestId === requestId)!
  if (!tx.txHash) return
  net.raw.getTransactionReceipt.mockResolvedValueOnce({ blockNumber: 1n, blockHash: '0xb', transactionHash: tx.txHash, gasUsed: 21000n, effectiveGasPrice: BigInt(tx.plan!.gasPriceRaw), status: 'success' })
  const decoded = parseTransaction(net.sent.at(-1) as TransactionSerialized)
  const sender = await recoverTransactionAddress({ serializedTransaction: net.sent.at(-1) as TransactionSerialized })
  net.raw.getTransaction.mockResolvedValueOnce({ from: sender, to: decoded.to, value: decoded.value, nonce: decoded.nonce, chainId: SEPOLIA, input: '0x' })
  net.raw.getBlockNumber.mockResolvedValueOnce(1n)
  net.raw.getBlock.mockResolvedValueOnce({ hash: '0xb' }).mockResolvedValueOnce({ number: 0n })
  const result = await engine.action({ requestId })
  expect(result.state).toBe('confirmed')
}
