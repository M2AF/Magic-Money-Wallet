/**
 * Dogecoin send receipts (QA blocker O03): a submitted DOGE send can now be
 * promoted to confirmed, but only on exact evidence. The fixture follows the
 * shape of a real BlockCypher /txs response read on 2026-12-01
 * (.local-artifacts/agent-swaps/doge-tx-sample.json). Nothing reaches a network.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('../main/secure-store', async () => await import('./seams/secure-store'))
vi.mock('../main/wallet-core', async () => await import('./seams/wallet-core'))

const { dogecoinReceipt, dogecoinAdapter, DOGE_FINAL_CONFIRMATIONS } = await import('./adapters/native')
const { AgentWalletVault } = await import('./vault')
const { SendEngine, initialState } = await import('./engine')
type AgentTx = import('./engine').AgentTx

const FROM = 'D8jDDM7dauoy156VjHPuJTzNxRQ1ZY8M8w'
const TO = 'DSXCkst5YA9GXx5Pi5qdJhozEKZYttsWT6'
const HASH = '8898e0ab13968a5b02fd1f87799af278add158654ceb23059f7be1d1e28e037b'
const AMOUNT = 10_000_000n // 0.1 DOGE

const tx = (over: Partial<AgentTx> = {}): AgentTx => ({ id: 'x', requestId: 'r1', chain: 'dogecoin', path: 'one-step', to: TO, payoutId: null, asset: null, symbol: 'DOGE', decimals: 8,
  amount: '0.1', amountRaw: AMOUNT.toString(), state: 'submitted', createdAt: 1, updatedAt: 1, plan: null, txHash: HASH, explorerUrl: null, confirmations: 0, finalized: false, error: null, ...over })
function body(over: Record<string, unknown> = {}) {
  return { hash: HASH, block_height: 6481075, block_hash: 'b', confirmations: 3, double_spend: false, vin_sz: 1, vout_sz: 2,
    inputs: [{ addresses: [FROM], output_value: 50_000_000, script_type: 'pay-to-pubkey-hash' }],
    outputs: [{ value: Number(AMOUNT), addresses: [TO] }, { value: 39_000_000, addresses: [FROM] }], ...over }
}
const fetcher = (b: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(b), { status })) as unknown as typeof fetch

describe('Dogecoin receipt', () => {
  it('confirms only an included, exact payment from the agent, with change back to it', async () => {
    const f = fetcher(body())
    expect(await dogecoinReceipt(tx(), FROM, f)).toEqual({ state: 'confirmed', confirmations: 3, finalized: false })
    expect(vi.mocked(f).mock.calls[0][0]).toBe(`https://api.blockcypher.com/v1/doge/main/txs/${HASH}?limit=50`)
    expect(await dogecoinReceipt(tx(), FROM, fetcher(body({ confirmations: DOGE_FINAL_CONFIRMATIONS })))).toMatchObject({ finalized: true })
  })
  it('anything doubtful is unknown, never failed', async () => {
    const cases: Array<[string, typeof fetch]> = [
      ['unconfirmed', fetcher(body({ block_height: -1, confirmations: 0 }))],
      ['wrong amount', fetcher(body({ outputs: [{ value: Number(AMOUNT) - 1, addresses: [TO] }, { value: 39_000_000, addresses: [FROM] }] }))],
      ['foreign input', fetcher(body({ inputs: [{ addresses: [FROM] }, { addresses: [TO] }] }))],
      ['unexpected output', fetcher(body({ vout_sz: 3, outputs: [{ value: Number(AMOUNT), addresses: [TO] }, { value: 1, addresses: ['DOtherAddressxxxxxxxxxxxxxxxxxxxxx'] }, { value: 2, addresses: [FROM] }] }))],
      ['double spend', fetcher(body({ double_spend: true }))],
      ['truncated outputs', fetcher(body({ vout_sz: 3 }))],
      ['different hash', fetcher(body({ hash: 'ff'.repeat(32) }))],
      ['HTTP error', fetcher({ error: 'Transaction not found.' }, 404)],
      ['network error', vi.fn(async () => { throw new Error('fetch failed') }) as unknown as typeof fetch],
    ]
    for (const [name, f] of cases) expect(await dogecoinReceipt(tx(), FROM, f), name).toEqual({ state: 'unknown', confirmations: 0, finalized: false })
  })
})

describe('engine: a submitted Dogecoin send reconciles through agent_wallet_action', () => {
  let dir = ''
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'agent-doge-test-')) })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })
  const sealer = { seal: async (p: Buffer) => Buffer.concat([Buffer.from('sealed:'), Buffer.from(p).reverse()]), unseal: async (b: Buffer) => Buffer.from(b.subarray(7)).reverse() }

  it('submitted → confirmed on exact evidence; stays submitted while unconfirmed; never resends', async () => {
    const vault = new AgentWalletVault(dir, sealer)
    await vault.create('correct horse battery', initialState())
    const own = vault.addresses().dogecoin
    let response = body({ inputs: [{ addresses: [own] }], outputs: [{ value: Number(AMOUNT), addresses: [TO] }, { value: 1, addresses: [own] }], block_height: -1, confirmations: 0 })
    const f = vi.fn(async () => new Response(JSON.stringify(response))) as unknown as typeof fetch
    const adapter = { ...dogecoinAdapter(f), send: vi.fn(), prepare: vi.fn() }
    const engine = new SendEngine(vault, { for: () => adapter, token: async () => { throw new Error('no') } })
    engine.mutate(s => { s.transactions.push(tx()) })
    expect(await engine.action({ requestId: 'r1' })).toMatchObject({ state: 'submitted' })
    response = { ...response, block_height: 6481080, confirmations: 2 }
    expect(await engine.action({ requestId: 'r1' })).toMatchObject({ state: 'confirmed', confirmations: 2, finalized: false, error: null })
    expect(adapter.send).not.toHaveBeenCalled()
  })
})
