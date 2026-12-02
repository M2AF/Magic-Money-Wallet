/**
 * Offline signing tests for the strict paths, with a public test mnemonic and
 * intercepted RPCs. Nothing here reaches a live network or broadcasts.
 */
import { describe, it, expect, vi } from 'vitest'
import { decodeFunctionData, erc20Abi, keccak256, parseTransaction, recoverTransactionAddress, type Hex, type TransactionSerialized } from 'viem'
import * as btc from '@scure/btc-signer'
import { hex } from '@scure/base'
import { blake2b } from '@noble/hashes/blake2b'
import { SystemProgram, VersionedTransaction, type Connection } from '@solana/web3.js'

// Mirror the add-on build: the core sees the agent store and the agent wallet-core.
vi.mock('../main/secure-store', async () => await import('./seams/secure-store'))
vi.mock('../main/wallet-core', async () => await import('./seams/wallet-core'))

const { deriveAddresses } = await import('./seams/wallet-core')
const { strictEvmAdapter } = await import('./adapters/evm')
const { bitcoinStrictAdapter, solanaStrictAdapter, cardanoStrictAdapter } = await import('./adapters/native')
const { AGENT_CHAINS } = await import('./chains')
const { extractTxBody } = await import('../main/cardano-cip30')
type AgentTx = import('./engine').AgentTx

// Public BIP-39 test vector. Never funded on purpose; never use for real funds.
const M = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const A = await deriveAddresses(M)
const chain = (id: string) => AGENT_CHAINS.find(c => c.id === id)!
const running = () => {}
function record(over: Partial<AgentTx>): AgentTx {
  return { id: '6f1c0b62-1c2e-4c1f-8f53-7a1b2c3d4e5f', requestId: 'r1', chain: 'ethereum', path: 'strict', to: '', payoutId: null, asset: null, symbol: 'ETH', decimals: 18,
    amount: '0', amountRaw: '0', state: 'signing', createdAt: Date.now(), updatedAt: Date.now(), plan: null, txHash: null, explorerUrl: null, confirmations: 0, finalized: false, error: null, ...over }
}

describe('strict EVM (Ethereum 1, Monad 143)', () => {
  const OWNER = '0x000000000000000000000000000000000000dEaD'
  const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'
  function rpc(chainId: number, over: Record<string, unknown> = {}) {
    const s = { nonce: 4, balance: 10n ** 18n, gasPrice: 3n * 10n ** 9n, ...over }
    return {
      getChainId: vi.fn(async () => chainId),
      getCode: vi.fn(async ({ address }: { address: string }): Promise<string> => (address.toLowerCase() === USDC.toLowerCase() ? '0x6080' : '0x')),
      getTransactionCount: vi.fn(async () => s.nonce), getBalance: vi.fn(async () => s.balance), getGasPrice: vi.fn(async () => s.gasPrice),
      estimateGas: vi.fn(async () => 50_000n), call: vi.fn(async () => ({ data: `0x${'0'.repeat(63)}1` as Hex })),
      readContract: vi.fn(), getTransactionReceipt: vi.fn(), getTransaction: vi.fn(), getBlockNumber: vi.fn(), getBlock: vi.fn(),
    }
  }
  for (const [id, chainId] of [['ethereum', 1], ['monad', 143]] as const) {
    it(`${id}: signs an exact native transfer, verified by decoding and recovering the sender`, async () => {
      const r = rpc(chainId)
      const adapter = strictEvmAdapter(chain(id), () => r as never, () => async raw => keccak256(raw))
      const tx = record({ chain: id, to: OWNER, amount: '0.25', amountRaw: '250000000000000000' })
      const plan = await adapter.prepare(tx, A.evm)
      expect(plan).toMatchObject({ nonce: 4, gas: '21000', gasPriceRaw: '3000000000' })
      const signed = await adapter.sign(tx, plan, A.evm, M, running)
      const decoded = parseTransaction(signed.raw as TransactionSerialized)
      expect(decoded).toMatchObject({ chainId, nonce: 4, to: OWNER.toLowerCase(), value: 250000000000000000n, gas: 21000n, gasPrice: 3000000000n })
      expect(await recoverTransactionAddress({ serializedTransaction: signed.raw as TransactionSerialized })).toBe(A.evm)
      expect(signed.hash).toBe(keccak256(signed.raw as Hex))
      expect(await adapter.broadcast(tx, signed.raw)).toBe(signed.hash)
    })
  }
  it('signs an ERC-20 transfer with calldata bound to the recipient and amount', async () => {
    const r = rpc(1)
    const adapter = strictEvmAdapter(chain('ethereum'), () => r as never, () => async raw => keccak256(raw))
    const tx = record({ to: OWNER, asset: USDC, symbol: 'USDC', decimals: 6, amount: '12.5', amountRaw: '12500000' })
    const plan = await adapter.prepare(tx, A.evm)
    expect(plan.gas).toBe('60000')
    const signed = await adapter.sign(tx, plan, A.evm, M, running)
    const decoded = parseTransaction(signed.raw as TransactionSerialized)
    expect(decoded.to).toBe(USDC.toLowerCase())
    expect(decoded.value ?? 0n).toBe(0n)
    expect(decodeFunctionData({ abi: erc20Abi, data: decoded.data! })).toEqual({ functionName: 'transfer', args: [OWNER, 12500000n] })
  })
  it('refuses the wrong network, contract senders, native sends to contracts, short balances and changed nonces', async () => {
    const tx = record({ to: OWNER, amount: '0.25', amountRaw: '250000000000000000' })
    await expect(strictEvmAdapter(chain('ethereum'), () => rpc(143) as never, () => vi.fn()).prepare(tx, A.evm)).rejects.toThrow('not Ethereum')
    await expect(strictEvmAdapter(chain('ethereum'), () => rpc(1, { balance: 10n ** 15n }) as never, () => vi.fn()).prepare(tx, A.evm)).rejects.toThrow('Not enough ETH')
    await expect(strictEvmAdapter(chain('ethereum'), () => rpc(1) as never, () => vi.fn()).prepare({ ...tx, to: USDC }, A.evm)).rejects.toThrow('plain wallet')
    const contractSender = rpc(1); contractSender.getCode.mockResolvedValue('0x60')
    await expect(strictEvmAdapter(chain('ethereum'), () => contractSender as never, () => vi.fn()).prepare(tx, A.evm)).rejects.toThrow('contract code')
    const moving = rpc(1), adapter = strictEvmAdapter(chain('ethereum'), () => moving as never, () => vi.fn())
    const plan = await adapter.prepare(tx, A.evm)
    moving.getTransactionCount.mockResolvedValue(5)
    await expect(adapter.sign(tx, plan, A.evm, M, running)).rejects.toThrow('Nonce or fee changed')
    const stopped = () => { throw new Error('The owner stopped the agent wallet.') }
    await expect(strictEvmAdapter(chain('ethereum'), () => rpc(1) as never, () => vi.fn()).sign(tx, plan, A.evm, M, stopped)).rejects.toThrow('stopped')
  })
})

describe('strict Bitcoin (P2WPKH)', () => {
  const TO = 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh'
  const utxos = [{ txid: 'aa'.repeat(32), vout: 1, value: 80_000n }, { txid: 'bb'.repeat(32), vout: 0, value: 30_000n }]
  const io = (over: Record<string, unknown> = {}) => ({ utxos: vi.fn(async () => utxos), feeRate: vi.fn(async () => 5n), broadcast: vi.fn(async (raw: string) => btc.Transaction.fromRaw(hex.decode(raw)).id), get: vi.fn(), ...over })
  it('signs from the SegWit address only, with the exact payment and change back to itself', async () => {
    const net = io(), adapter = bitcoinStrictAdapter(net)
    const tx = record({ chain: 'bitcoin', to: TO, symbol: 'BTC', decimals: 8, amount: '0.0005', amountRaw: '50000' })
    const plan = await adapter.prepare(tx, A.bitcoin)
    expect(plan.inputs).toEqual([`${'aa'.repeat(32)}:1`])
    const signed = await adapter.sign(tx, plan, A.bitcoin, M, running)
    const decoded = btc.Transaction.fromRaw(hex.decode(signed.raw))
    expect(decoded.id).toBe(signed.hash)
    const outs = Array.from({ length: decoded.outputsLength }, (_, i) => decoded.getOutput(i))
    const addr = (s: Uint8Array) => btc.Address(btc.NETWORK).encode(btc.OutScript.decode(s) as Parameters<ReturnType<typeof btc.Address>['encode']>[0])
    expect(outs.map(o => [addr(o.script!), o.amount])).toEqual(expect.arrayContaining([[TO, 50_000n]]))
    expect(outs.every(o => [TO, A.bitcoin].includes(addr(o.script!)))).toBe(true)
    const fee = 80_000n - outs.reduce((n, o) => n + o.amount!, 0n)
    expect(fee).toBe(BigInt(plan.feeRaw as string))
    expect(await adapter.broadcast(tx, signed.raw)).toBe(signed.hash)
  })
  it('refuses when the planned inputs disappear or the fee rate jumps', async () => {
    const tx = record({ chain: 'bitcoin', to: TO, decimals: 8, amountRaw: '50000' })
    const plan = await bitcoinStrictAdapter(io()).prepare(tx, A.bitcoin)
    await expect(bitcoinStrictAdapter(io({ utxos: vi.fn(async () => [utxos[1]]) })).sign(tx, plan, A.bitcoin, M, running)).rejects.toThrow('inputs changed')
    await expect(bitcoinStrictAdapter(io({ feeRate: vi.fn(async () => 50n) })).sign(tx, plan, A.bitcoin, M, running)).rejects.toThrow('fee rate jumped')
    await expect(bitcoinStrictAdapter(io({ utxos: vi.fn(async () => []) })).prepare(tx, A.bitcoin)).rejects.toThrow('No spendable')
    await expect(bitcoinStrictAdapter(io()).prepare({ ...tx, amountRaw: '500000' }, A.bitcoin)).rejects.toThrow('Not enough BTC')
  })
})

describe('strict Solana (agent-native-solana with the agent seed)', () => {
  const TO = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM'
  function connection() {
    const sent: Uint8Array[] = []
    const c = {
      sent,
      getGenesisHash: vi.fn(async () => '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'),
      getLatestBlockhash: vi.fn(async () => ({ blockhash: 'EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k', lastValidBlockHeight: 1000 })),
      getFeeForMessage: vi.fn(async () => ({ value: 5000 })),
      getAccountInfo: vi.fn(async (key: { toBase58(): string }) => key.toBase58() === A.solana ? { lamports: 2_000_000_000, owner: SystemProgram.programId, executable: false, data: Buffer.alloc(0) } : null),
      getMinimumBalanceForRentExemption: vi.fn(async () => 890880),
      getBlockHeight: vi.fn(async () => 900), isBlockhashValid: vi.fn(async () => ({ value: true })),
      simulateTransaction: vi.fn(async () => ({ value: { err: null } })),
      sendRawTransaction: vi.fn(async (raw: Uint8Array) => { sent.push(raw); return 'sig' }),
    }
    return c
  }
  it('builds, signs and verifies an exact SOL transfer from the agent key', async () => {
    const conn = connection(), adapter = solanaStrictAdapter(() => conn as unknown as Connection)
    const tx = record({ chain: 'solana', to: TO, symbol: 'SOL', decimals: 9, amount: '0.5', amountRaw: '500000000' })
    const plan = await adapter.prepare(tx, A.solana)
    expect(plan).toMatchObject({ feeRaw: '5000', totalRaw: '500005000', lastValidBlockHeight: 1000 })
    const signed = await adapter.sign({ ...tx, plan }, plan, A.solana, M, running)
    const vt = VersionedTransaction.deserialize(Buffer.from(signed.raw, 'base64'))
    expect(vt.message.staticAccountKeys[0].toBase58()).toBe(A.solana)
    expect(vt.message.staticAccountKeys.map(k => k.toBase58())).toContain(TO)
    expect(signed.hash).toMatch(/^[1-9A-HJ-NP-Za-km-z]{80,90}$/)
    await adapter.broadcast({ ...tx, plan }, signed.raw)
    expect(conn.sendRawTransaction).toHaveBeenCalledWith(expect.anything(), { skipPreflight: false, maxRetries: 0 })
  })
  it('refuses a different cluster and an unfunded sender', async () => {
    const tx = record({ chain: 'solana', to: TO, decimals: 9, amountRaw: '500000000' })
    const devnet = connection(); devnet.getGenesisHash.mockResolvedValue('EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG')
    await expect(solanaStrictAdapter(() => devnet as unknown as Connection).prepare(tx, A.solana)).rejects.toThrow('genesis mismatch')
    const poor = connection(); poor.getAccountInfo.mockResolvedValue(null)
    await expect(solanaStrictAdapter(() => poor as unknown as Connection).prepare(tx, A.solana)).rejects.toThrow('funded system account')
  })
})

describe('strict Cardano (agent-native-cardano with the agent seed)', () => {
  const TO = 'addr1qx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgse35a3x'
  function koios(now: number) {
    const fetcher = vi.fn(async (url: string, init?: { body?: unknown }) => {
      const path = new URL(url).pathname.replace('/api/v1', '')
      const body = (v: unknown) => ({ ok: true, json: async () => v }) as Response
      if (path === '/genesis') return body([{ networkmagic: '764824073', slotlength: '1' }])
      if (path === '/tip') return body([{ abs_slot: 150_000_000, block_time: Math.floor(now / 1000), block_height: 11_000_000 }])
      if (path === '/cli_protocol_params') return body({ txFeePerByte: 44, txFeeFixed: 155381, utxoCostPerByte: 4310, maxTxSize: 16384 })
      if (path === '/address_utxos') return body([{ tx_hash: 'cd'.repeat(32), tx_index: 0, value: '20000000', asset_list: [], address: A.cardano, is_spent: false, datum_hash: null, inline_datum: null, reference_script: null }])
      if (path === '/submittx') return body(Buffer.from(blake2b(extractTxBody(init!.body as Uint8Array), { dkLen: 32 })).toString('hex'))
      throw new Error(`unexpected ${path}`)
    })
    return fetcher as unknown as typeof fetch
  }
  it('builds, signs and verifies an exact ADA payment with change to itself', async () => {
    const now = Date.now(), adapter = cardanoStrictAdapter(koios(now), () => now)
    const tx = record({ chain: 'cardano', to: TO, symbol: 'ADA', decimals: 6, amount: '5', amountRaw: '5000000', createdAt: now })
    const plan = await adapter.prepare(tx, A.cardano)
    expect(plan.locks).toEqual([`${'cd'.repeat(32)}#0`])
    expect(BigInt(plan.feeRaw as string)).toBeGreaterThan(155381n)
    const signed = await adapter.sign({ ...tx, plan }, plan, A.cardano, M, running)
    expect(signed.hash).toBe(plan.txHash)
    expect(await adapter.broadcast({ ...tx, plan }, signed.raw)).toBe(signed.hash)
  })
  it('refuses a testnet recipient and a stale chain tip', async () => {
    const now = Date.now()
    const tx = record({ chain: 'cardano', to: 'addr_test1vz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzerspjrlsz', decimals: 6, amountRaw: '5000000', createdAt: now })
    await expect(cardanoStrictAdapter(koios(now), () => now).prepare(tx, A.cardano)).rejects.toThrow('Cardano address')
    const later = now + 10 * 60_000
    await expect(cardanoStrictAdapter(koios(now), () => later).prepare({ ...tx, to: TO, createdAt: later }, A.cardano)).rejects.toThrow('stale')
  })
})
