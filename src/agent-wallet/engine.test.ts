import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentWalletVault, deriveEvm } from './vault'
import { SendEngine, initialState, migrateState, type Adapter, type Adapters, type AgentTx, type OneStepAdapter, type StrictAdapter } from './engine'
import { deriveAddresses } from './seams/wallet-core'
import type { Sealer } from './dpapi'

/** Test-only reversible sealer: tags the blob so a wrong-entropy unseal is detectable. */
export const fakeSealer = (): Sealer & { calls: number } => {
  const s = { calls: 0,
    seal: async (p: Buffer) => { s.calls++; return Buffer.concat([Buffer.from('sealed:'), Buffer.from(p).reverse()]) },
    unseal: async (b: Buffer) => { s.calls++; if (!b.subarray(0, 7).equals(Buffer.from('sealed:'))) throw new Error('bad blob'); return Buffer.from(b.subarray(7)).reverse() } }
  return s
}
const PASS = 'correct horse battery'
const OWNER = '0x000000000000000000000000000000000000dEaD'
const OTHER = '0x1111111111111111111111111111111111111111'
const HASH = (n: number) => `0x${n.toString(16).padStart(64, '0')}`

function strictFake(over: Partial<StrictAdapter> = {}) {
  const log: string[] = []
  let n = 0
  const adapter: StrictAdapter & { log: string[] } = {
    kind: 'strict', log,
    prepare: vi.fn(async () => { log.push('prepare'); return { nonce: 0, gas: '21000' } }),
    sign: vi.fn(async (_tx, _plan, _from, mnemonic: string, assertRunning: () => void) => { assertRunning(); log.push(`sign:${mnemonic.split(' ').length}`); n++; return { hash: HASH(n), raw: `raw${n}` } }),
    broadcast: vi.fn(async (_tx, raw: string) => { log.push(`broadcast:${raw}`); return HASH(Number(raw.slice(3))) }),
    receipt: vi.fn(async () => ({ state: 'confirmed' as const, confirmations: 3, finalized: false })),
    ...over,
  }
  return adapter
}
function oneStepFake(over: Partial<OneStepAdapter> = {}): OneStepAdapter {
  return { kind: 'one-step', prepare: vi.fn(async () => ({ estimatedFee: '0.0001' })), send: vi.fn(async () => ({ hash: HASH(77), explorerUrl: `https://arbiscan.io/tx/${HASH(77)}` })), ...over }
}
function adapters(strict: Adapter, oneStep: Adapter = oneStepFake(), token = vi.fn(async (_c: unknown, a: string) => ({ address: a, decimals: 6, symbol: 'USDC' }))): Adapters {
  return { for: chain => chain.path === 'none' ? null : chain.path === 'strict' ? strict : oneStep, token }
}

let dir = ''
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'agent-wallet-test-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

async function setup(opts: { strict?: Adapter; oneStep?: Adapter; adapters?: Adapters; now?: () => number } = {}) {
  const sealer = fakeSealer()
  const vault = new AgentWalletVault(dir, sealer)
  const address = await vault.create(PASS, initialState())
  const strict = (opts.strict ?? strictFake()) as StrictAdapter
  const engine = new SendEngine(vault, opts.adapters ?? adapters(strict, opts.oneStep), opts.now)
  engine.load()
  return { vault, engine, address, sealer, strict }
}
const send = (over: Record<string, unknown> = {}) => ({ requestId: 'r1', chain: 'ethereum', to: OWNER, amount: '0.001', ...over })

describe('agent wallet vault', () => {
  it('creates a separate seed, sealed; files hold no plaintext seed; reopens to the same addresses', async () => {
    const { vault, address } = await setup()
    expect(existsSync(vault.keyPath) && existsSync(vault.ownerPath) && existsSync(vault.statePath)).toBe(true)
    const seed = await vault.revealSeed()
    expect(seed.split(' ')).toHaveLength(24)
    expect(deriveEvm(seed).address).toBe(address)
    expect(vault.addresses()).toEqual(await deriveAddresses(seed))
    for (const file of [vault.keyPath, vault.ownerPath, vault.statePath]) {
      const text = readFileSync(file, 'utf8')
      expect(text).not.toContain(seed)
      expect(text).not.toContain(seed.split(' ').slice(0, 3).join(' '))
      expect(text).not.toContain(PASS)
    }
    const again = new AgentWalletVault(dir, fakeSealer())
    await again.open()
    expect(again.address()).toBe(address)
    expect(again.addresses()).toEqual(vault.addresses())
  })
  it('refuses to create over existing files and checks the sealer before writing anything', async () => {
    await setup()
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
    const { vault, engine } = await setup()
    engine.setPayouts([{ label: 'Mine', chain: 'ethereum', address: OWNER }])
    const file = JSON.parse(readFileSync(vault.statePath, 'utf8'))
    const body = JSON.parse(file.body); body.config.stopped = false; body.config.payouts[0].address = OTHER
    writeFileSync(vault.statePath, JSON.stringify({ ...file, body: JSON.stringify(body) }))
    await expect(new AgentWalletVault(dir, fakeSealer()).open()).rejects.toThrow('failed authentication')
    rmSync(vault.statePath)
    await expect(new AgentWalletVault(dir, fakeSealer()).open()).rejects.toThrow('missing')
  })
  it('withSeed hands the signer only the agent\'s own seed, after an identity check', async () => {
    const { vault } = await setup()
    const seed = await vault.revealSeed()
    expect(await vault.withSeed(async m => m)).toBe(seed)
    const swapped = new AgentWalletVault(dir, { seal: async p => p, unseal: async () => Buffer.from('legal winner thank year wave sausage worth useful legal winner thank yellow') })
    Object.assign(swapped, { address_: vault.address() })
    await expect(swapped.withSeed(async m => m)).rejects.toThrow('identity mismatch')
  })
})

describe('send engine', () => {
  it('strict path: plan persisted as signing, hash saved before broadcast, broadcast once', async () => {
    const { engine, vault, strict } = await setup()
    const order: string[] = []
    const write = vault.writeState.bind(vault)
    vi.spyOn(vault, 'writeState').mockImplementation(s => { const t = (s as ReturnType<typeof initialState>).transactions.at(-1); order.push(`write:${t?.state ?? '-'}:${t?.txHash ? 'hash' : ''}`); write(s) })
    ;(strict.broadcast as ReturnType<typeof vi.fn>).mockImplementation(async (_t: unknown, raw: string) => { order.push('broadcast'); return HASH(Number(raw.slice(3))) })
    const tx = await engine.send(send())
    expect(tx).toMatchObject({ state: 'submitted', chain: 'ethereum', to: OWNER, amountRaw: '1000000000000000', txHash: HASH(1), path: 'strict', explorerUrl: `https://etherscan.io/tx/${HASH(1)}` })
    expect(order.indexOf('write:signing:')).toBeLessThan(order.indexOf('write:unknown:hash'))
    expect(order.indexOf('write:unknown:hash')).toBeLessThan(order.indexOf('broadcast'))
    expect(strict.broadcast).toHaveBeenCalledTimes(1)
    expect(strict.sign).toHaveBeenCalledWith(expect.anything(), expect.anything(), vault.addresses().evm, expect.stringMatching(/^(\w+ ){23}\w+$/), expect.any(Function))
    // The journal never holds the seed or the signed bytes.
    const text = readFileSync(vault.statePath, 'utf8')
    expect(text).not.toContain('raw1')
    expect(text).not.toContain((await vault.revealSeed()).split(' ').slice(0, 2).join(' '))
  })
  it('requestId is idempotent; a different intent under the same id is refused', async () => {
    const { engine, strict } = await setup()
    const first = await engine.send(send())
    expect(await engine.send(send())).toEqual(first)
    expect(strict.sign).toHaveBeenCalledTimes(1)
    await expect(engine.send(send({ amount: '0.002' }))).rejects.toThrow('different send')
    await expect(engine.send(send({ to: OTHER }))).rejects.toThrow('different send')
    await expect(engine.send(send({ chain: 'monad' }))).rejects.toThrow('different send')
  })
  it('one unresolved send per chain; other chains are not blocked; a receipt resolves it', async () => {
    const { engine, strict } = await setup()
    await engine.send(send())
    await expect(engine.send(send({ requestId: 'r2' }))).rejects.toThrow('not resolved')
    expect(await engine.send(send({ requestId: 'r3', chain: 'monad' }))).toMatchObject({ state: 'submitted' })
    expect(await engine.action({ requestId: 'r1' })).toMatchObject({ state: 'confirmed', confirmations: 3 })
    expect(await engine.send(send({ requestId: 'r2' }))).toMatchObject({ state: 'submitted' })
    expect(strict.broadcast).toHaveBeenCalledTimes(3)
  })
  it('a broadcast failure after signing is unknown, never resent; only the owner can clear it', async () => {
    const strict = strictFake({ broadcast: vi.fn(async () => { throw new Error('timeout') }) })
    const { engine } = await setup({ strict })
    expect(await engine.send(send())).toMatchObject({ state: 'unknown', txHash: HASH(1), error: expect.stringContaining('never resend') })
    expect(await engine.send(send())).toMatchObject({ state: 'unknown' }) // same requestId: same record, no new signature
    expect(strict.sign).toHaveBeenCalledTimes(1)
    await expect(engine.send(send({ requestId: 'r2' }))).rejects.toThrow('not resolved')
    expect(engine.resolve('r1')).toMatchObject({ state: 'failed', error: expect.stringContaining('Owner checked') })
    expect(() => engine.resolve('r1')).toThrow('No unresolved')
  })
  it('a prepare failure records failed with nothing sent and never unseals', async () => {
    const strict = strictFake({ prepare: vi.fn(async () => { throw new Error('Not enough ETH.') }) })
    const { engine, sealer } = await setup({ strict })
    const before = sealer.calls
    expect(await engine.send(send())).toMatchObject({ state: 'failed', error: 'Nothing was sent: Not enough ETH.' })
    expect(sealer.calls).toBe(before)
    expect(await engine.send(send({ requestId: 'r2' }))).toMatchObject({ state: 'failed' }) // failed does not block
  })
  it('Stop blocks every signature on every chain, in memory first, even if the disk write fails, and survives restart', async () => {
    const { engine, vault, strict } = await setup()
    vi.spyOn(vault, 'writeState').mockImplementationOnce(() => { throw new Error('disk full') })
    expect(() => engine.stop()).toThrow('disk full')
    expect(engine.stopped()).toBe(true)
    for (const chain of ['ethereum', 'arbitrum', 'solana', 'bitcoin', 'cardano', 'tron', 'dogecoin'])
      await expect(engine.send({ requestId: `x-${chain}`, chain, to: chain === 'ethereum' || chain === 'arbitrum' ? OWNER : 'x', amount: '1' })).rejects.toThrow(/stopped|valid/)
    expect((strict as StrictAdapter).sign).not.toHaveBeenCalled()
    engine.stop()
    const reopened = new SendEngine(vault, adapters(strict))
    reopened.load()
    expect(reopened.stopped()).toBe(true)
    await expect(reopened.send(send())).rejects.toThrow('stopped')
    reopened.resume()
    expect(await reopened.send(send())).toMatchObject({ state: 'submitted' })
  })
  it('Stop pressed mid-send prevents the signature or the broadcast', async () => {
    let engine!: SendEngine
    const strict = strictFake({ prepare: vi.fn(async () => { engine.stop(); return { nonce: 0 } }) })
    ;({ engine } = await setup({ strict }))
    expect(await engine.send(send())).toMatchObject({ state: 'failed', error: expect.stringContaining('stopped') })
    expect(strict.sign).not.toHaveBeenCalled()
    engine.resume()
    const late = strictFake({ sign: vi.fn(async () => { engine.stop(); return { hash: HASH(9), raw: 'raw9' } }) })
    engine = new SendEngine((engine as unknown as { vault: AgentWalletVault }).vault, adapters(late))
    engine.load()
    expect(await engine.send(send({ requestId: 'late' }))).toMatchObject({ state: 'failed' })
    expect(late.broadcast).not.toHaveBeenCalled()
  })
  it('one-step path: uncertain outcome is unknown and blocks the chain; success is submitted', async () => {
    const oneStep = oneStepFake({ send: vi.fn(async () => { throw new Error('socket hang up') }) })
    const { engine } = await setup({ oneStep })
    expect(await engine.send(send({ chain: 'arbitrum' }))).toMatchObject({ state: 'unknown', path: 'one-step', error: expect.stringContaining('never resend') })
    await expect(engine.send(send({ chain: 'arbitrum', requestId: 'r2' }))).rejects.toThrow('not resolved')
    engine.resolve('r1')
    ;(oneStep.send as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ hash: HASH(5), explorerUrl: `https://arbiscan.io/tx/${HASH(5)}` })
    expect(await engine.send(send({ chain: 'arbitrum', requestId: 'r2' }))).toMatchObject({ state: 'submitted', txHash: HASH(5) })
    // A one-step "submitted" send does not block the next one on that chain.
    ;(oneStep.send as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ hash: HASH(6), explorerUrl: '' })
    expect(await engine.send(send({ chain: 'arbitrum', requestId: 'r3' }))).toMatchObject({ state: 'submitted', explorerUrl: `https://arbiscan.io/tx/${HASH(6)}` })
  })
  it('validates chain, recipient, amount precision and asset; read-only chains cannot send', async () => {
    const { engine, vault } = await setup()
    await expect(engine.send(send({ chain: 'monero' }))).rejects.toThrow('Unknown chain')
    await expect(engine.send(send({ chain: 'polkadot', to: '1xyz' }))).rejects.toThrow('not supported')
    await expect(engine.send(send({ to: '0x0000000000000000000000000000000000000000' }))).rejects.toThrow('nonzero')
    await expect(engine.send(send({ to: vault.addresses().evm }))).rejects.toThrow('own address')
    await expect(engine.send(send({ amount: '0' }))).rejects.toThrow('greater than zero')
    await expect(engine.send(send({ amount: '1e5' }))).rejects.toThrow('decimal')
    await expect(engine.send(send({ chain: 'bitcoin', to: 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh', amount: '0.000000001' }))).rejects.toThrow('8 decimal')
    await expect(engine.send(send({ chain: 'bitcoin', to: 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx' }))).rejects.toThrow('mainnet Bitcoin')
    await expect(engine.send(send({ chain: 'cardano', to: 'addr_test1vz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzerspjrlsz', amount: '1' }))).rejects.toThrow('Cardano')
    await expect(engine.send(send({ chain: 'bitcoin', to: 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh', asset: '0xabc' }))).rejects.toThrow('not supported yet')
    await expect(engine.send(send({ asset: 'not-an-address' }))).rejects.toThrow('contract address')
    await expect(engine.send({ requestId: 'r', chain: 'ethereum', amount: '1' })).rejects.toThrow('exactly one')
    await expect(engine.send({ ...send(), payoutId: 'p1' })).rejects.toThrow('exactly one')
  })
  it('token sends use on-chain decimals and record the token', async () => {
    const token = vi.fn(async () => ({ address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', decimals: 6, symbol: 'USDC' }))
    const strict = strictFake()
    const { engine } = await setup({ adapters: adapters(strict, oneStepFake(), token) })
    const tx = await engine.send(send({ amount: '12.5', asset: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' }))
    expect(tx).toMatchObject({ asset: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', symbol: 'USDC', decimals: 6, amountRaw: '12500000' })
    expect(await engine.send(send({ amount: '12.5', asset: '0xA0B86991C6218B36C1D19D4A2E9EB0CE3606EB48' }))).toEqual(tx) // same intent, any case
    await expect(engine.send(send({ requestId: 'r2', chain: 'base', amount: '0.0000001', asset: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' }))).rejects.toThrow('6 decimal')
  })
  it('payout shortcuts are owner-set per chain family and usable by payoutId', async () => {
    const { engine } = await setup()
    expect(() => engine.setPayouts([{ label: 'Mine', chain: 'bitcoin', address: OWNER }])).toThrow('Bitcoin')
    expect(() => engine.setPayouts([{ chain: 'ethereum', address: OWNER }, { chain: 'base', address: OWNER.toLowerCase() }])).toThrow('different')
    expect(engine.setPayouts([{ label: 'Mine', chain: 'ethereum', address: OWNER.toLowerCase() }, { label: 'Cold', chain: 'bitcoin', address: 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh' }]))
      .toEqual([{ id: 'p1', label: 'Mine', family: 'evm', address: OWNER }, { id: 'p2', label: 'Cold', family: 'bitcoin', address: 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh' }])
    expect(await engine.send({ requestId: 'r1', chain: 'base', payoutId: 'p1', amount: '0.1' })).toMatchObject({ to: OWNER, payoutId: 'p1', state: 'submitted' })
    await expect(engine.send({ requestId: 'r2', chain: 'solana', payoutId: 'p1', amount: '0.1' })).rejects.toThrow('not a Solana address')
    await expect(engine.send({ requestId: 'r3', chain: 'ethereum', payoutId: 'p9', amount: '0.1' })).rejects.toThrow('Unknown payoutId')
  })
  it('interrupted records reload as failed (before signing) or unknown (during), never re-signed', async () => {
    const { engine, vault } = await setup()
    const s = engine.snapshot()
    const base = { path: 'strict' as const, to: OWNER, payoutId: null, asset: null, symbol: 'ETH', decimals: 18, amount: '1', amountRaw: '1', createdAt: 1, updatedAt: 1, plan: null, txHash: null, explorerUrl: null, confirmations: 0, finalized: false, error: null }
    s.transactions.push({ ...base, id: 'a', requestId: 'a', chain: 'ethereum', state: 'preparing' } as AgentTx, { ...base, id: 'b', requestId: 'b', chain: 'monad', state: 'signing' } as AgentTx)
    vault.writeState(s)
    const reloaded = new SendEngine(vault, adapters(strictFake()))
    expect(reloaded.load().transactions.map(t => t.state)).toEqual(['failed', 'unknown'])
  })
  it('migrates revision 3 state: payout addresses become EVM shortcuts, caps dropped, Sepolia records kept read-only', () => {
    const v1 = { version: 1, config: { chainId: 11155111, configured: true, payouts: [{ id: 'p1', label: 'Mine', address: OWNER }], perSendRaw: '1', dailyRaw: '1', totalRaw: '1', maxFeeRaw: '0', stopped: true, stoppedReason: 'Stopped by the owner.' },
      transactions: [{ id: 'x', requestId: 'old', payoutId: 'p1', to: OWNER, valueRaw: '5', chainId: 11155111, state: 'confirmed', txHash: HASH(1), createdAt: 7 }] }
    const { state, migrated } = migrateState(v1)
    expect(migrated).toBe(true)
    expect(state).toEqual({ version: 2, config: { payouts: [{ id: 'p1', label: 'Mine', family: 'evm', address: OWNER }], stopped: true, stoppedReason: 'Stopped by the owner.', networks: [], networkRequests: [] }, transactions: [],
      legacy: [{ requestId: 'old', to: OWNER, valueRaw: '5', state: 'confirmed', txHash: HASH(1), createdAt: 7 }], swaps: [], dapp: [] })
    expect(() => migrateState({ version: 3 })).toThrow('Invalid')
  })
})
