/**
 * Agent swaps, offline. The quote is a fixture standing in for the core's
 * getSwapQuote; EXECUTION is the real core path (bindSwapIntent +
 * executeBoundSwap, src/main/swap-executor.ts) with the chain layer intercepted
 * and its network submission wrapped by the agent's swap gate, exactly as the
 * add-on build's seam does. Nothing here reaches a network or real funds. The
 * seed is the public Hardhat test mnemonic.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encodeFunctionData, parseAbi, maxUint256 } from 'viem'
import { Keypair, PublicKey, TransactionMessage, VersionedTransaction, TransactionInstruction } from '@solana/web3.js'

const PUBLIC_TEST_MNEMONIC = 'test test test test test test test test test test test junk'
vi.mock('@scure/bip39', async orig => ({ ...(await orig<typeof import('@scure/bip39')>()), generateMnemonic: () => PUBLIC_TEST_MNEMONIC }))

const net = vi.hoisted(() => ({
  sent: [] as Array<{ to: string; data: string; value: string; nonce?: number }>,
  onSend: null as null | ((tx: { to: string; data: string }) => void),
  failSwap: false,
  allowance: 0n,
}))
vi.mock('../main/tx-sender', async orig => {
  const real = await orig<typeof import('../main/tx-sender')>()
  const { gatedEvmSend } = await import('./swap-gate')
  let n = 0
  const fakeSend = async (_m: string, tx: { to: string; data: string; value: string; nonce?: number }) => {
    net.onSend?.(tx)
    if (net.failSwap && !tx.data.startsWith('0x095ea7b3')) throw new Error('socket hang up')
    net.sent.push(tx)
    if (tx.data.startsWith('0x095ea7b3')) net.allowance = BigInt(`0x${tx.data.slice(74)}`)
    return { txHash: `0x${(++n).toString(16).padStart(64, '0')}`, explorerUrl: `https://etherscan.io/tx/0x${n.toString(16).padStart(64, '0')}` }
  }
  return {
    ...real,
    // Same wrapper the add-on bundle applies to swap-executor's import (seams/swap-tx-sender.ts).
    sendRawEvmTransaction: gatedEvmSend(fakeSend as typeof real.sendRawEvmTransaction),
    readEvmSellBalance: vi.fn(async () => 10n ** 30n),
    readErc20Allowance: vi.fn(async () => net.allowance),
    simulateRawEvmTransaction: vi.fn(async () => ({ status: 'pass' })),
    waitForEvmReceipt: vi.fn(async () => undefined),
    getEvmPendingNonce: vi.fn(async () => 7 + net.sent.length),
  }
})

import { AgentWalletVault } from './vault'
import { SendEngine, initialState, type Adapters } from './engine'
import { SwapEngine, planRoute, checkNoWorse, agentRouteRefusal, SWAP_CHAINS, swapView, type SwapCore } from './swaps'
import { SwapGate, withSwapGate, gatedEvmSend, gateSolanaRaw, approveData } from './swap-gate'
import { executeBoundSwap, SwapPreflightError, READ_AFTER_WRITE } from '../main/swap-executor'
import { __clearSwapIntents } from '../main/swap-intent'
import type { NormalizedSwapQuote, SwapQuoteRequest } from '../main/swap-proxy'
import type { WalletConfig } from '../main/secure-store'
import { validAppFee, calldataWithFeeRecipient } from '../main/swap-fixtures'
import { AGENT_CONFIG } from './seams/secure-store'
import type { Sealer } from './dpapi'

const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'
const NATIVE = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'
const ROUTER = '0x3333333333333333333333333333333333333333'
const ATTACKER = '0x000000000000000000000000000000000000dEaD'
const SELL = 2_500_000n
const approve = (spender: string, amount: bigint) => encodeFunctionData({ abi: parseAbi(['function approve(address,uint256)']), functionName: 'approve', args: [spender as `0x${string}`, amount] })

const sealer = (hooks: { onUnseal?: () => void } = {}): Sealer => ({
  seal: async p => Buffer.concat([Buffer.from('sealed:'), Buffer.from(p).reverse()]),
  unseal: async b => { hooks.onUnseal?.(); return Buffer.from(b.subarray(7)).reverse() },
})
const noAdapters: Adapters = { for: () => null, token: async () => { throw new Error('no') } }

let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agent-swap-test-'))
  net.sent = []; net.onSend = null; net.failSwap = false; net.allowance = 0n
  READ_AFTER_WRITE.delayMs = 0
  __clearSwapIntents()
})
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

function route(own: string, over: Partial<NormalizedSwapQuote> = {}): NormalizedSwapQuote {
  return {
    provider: '0x', fromChain: 'ethereum', toChain: 'ethereum', fromTokenAddress: USDC, toTokenAddress: NATIVE, fromTokenSymbol: 'USDC', toTokenSymbol: 'ETH',
    sellAmountRaw: SELL.toString(), buyAmountRaw: '1000000000000000', minBuyAmountRaw: '995000000000000', minReceivedSource: 'provider',
    estimatedGasRaw: '210000', slippageBps: 50, priceImpactPct: 0, rate: 1, expiresAt: Date.now() + 60_000, isCrossChain: false,
    appFee: validAppFee('0x', 'ethereum', SELL.toString()), toAddress: own,
    txData: { to: ROUTER, data: calldataWithFeeRecipient(), value: '0' },
    // Providers ask for an UNLIMITED approval; the agent signs only the exact amount.
    approvalTx: { to: USDC, data: approve(ROUTER, maxUint256), value: '0x0' },
    ...over,
  } as NormalizedSwapQuote
}

async function setup(opts: { quotes?: Array<(req: SwapQuoteRequest) => NormalizedSwapQuote | null>; sealer?: Sealer; core?: Partial<SwapCore> } = {}) {
  const vault = new AgentWalletVault(dir, opts.sealer ?? sealer())
  await vault.create('correct horse battery', initialState())
  const engine = new SendEngine(vault, noAdapters)
  engine.load()
  const a = vault.addresses()
  const own = a.evm
  const queue = [...(opts.quotes ?? [() => route(own), () => route(own)])]
  const core: SwapCore = {
    quote: vi.fn(async req => { const next = queue.shift() ?? (() => route(own)); const q = next(req); return q ? { quote: q, error: null } : { quote: null, error: 'No route.' } }),
    execute: vi.fn((bound, mnemonic, addresses) => executeBoundSwap(bound, mnemonic, AGENT_CONFIG as WalletConfig, addresses, false)),
    isPreflight: e => e instanceof SwapPreflightError,
    status: vi.fn(async () => ({ status: 'done' as const, state: 'completed' as const, error: null, delivered: { chain: 'base', address: NATIVE, symbol: 'ETH', decimals: 18, amountRaw: '990000000000000' }, deliveredAmountSource: 'onchain' as const, destTxHash: `0x${'cd'.repeat(32)}`, destExplorerUrl: 'https://basescan.org/tx/0xcd' })),
    sourceReceipt: vi.fn(async () => ({ state: 'confirmed' as const, confirmations: 3, finalized: false })),
    token: vi.fn(async () => ({ decimals: 6, symbol: 'TKN' })),
    ...opts.core,
  }
  const swaps = new SwapEngine(engine, core, () => ({ evm: a.evm, solana: a.solana, cardano: a.cardano, accountIndex: 0, all: { ethereum: a.evm, base: a.evm, solana: a.solana, cardano: a.cardano } }))
  return { vault, engine, swaps, core, own }
}
const QUOTE = { fromChain: 'ethereum', toChain: 'ethereum', fromToken: USDC, toToken: 'native', sellAmountRaw: SELL.toString(), slippageBps: 50 }

describe('agent swap quotes', () => {
  it('quotes through the core with the agent\'s own addresses and returns an estimate and quoteId, never calldata', async () => {
    const { swaps, core, own } = await setup()
    const q = await swaps.quote(QUOTE)
    expect(q).toMatchObject({ available: true, provider: '0x', recipient: own, approval: { spender: ROUTER.toLowerCase(), amountRaw: SELL.toString(), exact: true },
      sell: { symbol: 'USDC', curated: true, decimals: 6 }, buy: { estimateRaw: '1000000000000000', minimumRaw: '995000000000000' } })
    expect(q.quoteId).toMatch(/^[0-9a-f-]{36}$/)
    const req = vi.mocked(core.quote).mock.calls[0][0]
    expect(req).toMatchObject({ taker: own, toAddress: own, fromToken: USDC, toToken: NATIVE, fromDecimals: 6, toDecimals: 18 })
    const text = JSON.stringify(q)
    for (const secret of ['txData', 'approvalTx', '095ea7b3', calldataWithFeeRecipient().slice(2, 12)]) expect(text).not.toContain(secret)
  })
  it('identifies tokens by address, never by symbol; bitcoin, tron and dogecoin are not swap chains', async () => {
    const { swaps } = await setup()
    await expect(swaps.quote({ ...QUOTE, fromToken: 'USDC' })).rejects.toThrow('symbols are not accepted')
    await expect(swaps.quote({ ...QUOTE, fromChain: 'bitcoin' })).rejects.toThrow('swaps support')
    expect(SWAP_CHAINS).toEqual(expect.arrayContaining(['ethereum', 'monad', 'base', 'solana', 'cardano']))
    expect(SWAP_CHAINS.some(c => ['bitcoin', 'tron', 'dogecoin', 'polkadot'].includes(c))).toBe(false)
  })
  it('reports refused routes as unavailable with the reason (permit, foreign spender, opaque batch)', async () => {
    const cases: Array<[Partial<NormalizedSwapQuote>, RegExp]> = [
      [{ permitTx: { to: '0x000000000022D473030F116dDEE9F6B43aC78BA3', data: '0x2b67b570', value: '0x0' } }, /Permit2/],
      [{ approvalTx: { to: USDC, data: approve(ATTACKER, maxUint256), value: '0x0' } }, /spender is not the contract the swap calls/],
      [{ txData: { to: ROUTER, data: encodeFunctionData({ abi: parseAbi(['function multicall(bytes[])']), functionName: 'multicall', args: [['0x12345678']] }), value: '0' } }, /approval guard/],
      [{ txData: { to: ROUTER, data: encodeFunctionData({ abi: parseAbi(['function execute(bytes,bytes[],uint256)']), functionName: 'execute', args: ['0x00', ['0x'], 1n] }), value: '0' } }, /approval guard/],
      [{ txData: { to: USDC, data: encodeFunctionData({ abi: parseAbi(['function increaseAllowance(address,uint256)']), functionName: 'increaseAllowance', args: [ROUTER, 1n] }), value: '0' }, approvalTx: null }, /approval guard/],
      [{ txData: { to: '0x000000000022D473030F116dDEE9F6B43aC78BA3', data: '0x12345678', value: '0' }, approvalTx: null }, /Permit2/],
      [{ toAddress: ATTACKER }, /own address/],
    ]
    for (const [over, reason] of cases) {
      const { swaps, own: me } = await setup({ quotes: [() => route(me, over)] })
      const q = await swaps.quote(QUOTE)
      expect(q, String(reason)).toMatchObject({ available: false, reason: expect.stringMatching(reason) })
      rmSync(dir, { recursive: true, force: true }); dir = mkdtempSync(join(tmpdir(), 'agent-swap-test-'))
    }
  })
  it('planRoute rewrites an unlimited approval to the exact sell amount and passes the guard', async () => {
    const own = '0x1111111111111111111111111111111111111111'
    const p = planRoute(route(own), own, own)
    expect(p.quote.approvalTx?.data).toBe(approveData(ROUTER, SELL))
    expect(p.approval).toEqual({ spender: ROUTER.toLowerCase(), amountRaw: SELL.toString() })
    expect(p.gate).toMatchObject({ chainId: 1, token: USDC, spender: ROUTER.toLowerCase(), sellAmountRaw: SELL })
  })
  it('refuses Solana routes with a top-level SPL approval or authority change, through the guard', () => {
    const payer = Keypair.generate().publicKey
    const tokenProgram = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
    const ix = new TransactionInstruction({ programId: tokenProgram, keys: [{ pubkey: payer, isSigner: true, isWritable: true }], data: Buffer.from([4, 1, 0, 0, 0, 0, 0, 0, 0]) })
    const msg = new TransactionMessage({ payerKey: payer, recentBlockhash: '11111111111111111111111111111111', instructions: [ix] }).compileToV0Message()
    const b64 = Buffer.from(new VersionedTransaction(msg).serialize()).toString('base64')
    const q = { ...route(payer.toBase58()), provider: 'jupiter', fromChain: 'solana', toChain: 'solana', approvalTx: null, txData: { swapTransaction: b64 } } as NormalizedSwapQuote
    expect(() => planRoute(q, payer.toBase58(), payer.toBase58())).toThrow(/approval guard: Authority changes are refused|approval guard: SPL approval/)
  })
  it('the fresh route must be no worse than the quote beyond slippage, and its minimum within slippage', () => {
    const fresh = (buy: string, min: string) => ({ buyAmountRaw: buy, minBuyAmountRaw: min }) as NormalizedSwapQuote
    expect(() => checkNoWorse('1000000', 50, fresh('995000', '990025'))).not.toThrow()
    expect(() => checkNoWorse('1000000', 50, fresh('994999', '990000'))).toThrow('price moved')
    expect(() => checkNoWorse('1000000', 50, fresh('1000000', '900000'))).toThrow('wider than the requested slippage')
    expect(() => checkNoWorse('1000000', 50, fresh('1000000', '0'))).toThrow('no minimum')
    // One basis point of provider rounding on the minimum only (LI.FI, measured live).
    expect(() => checkNoWorse('9873400000000000', 100, fresh('9873400000000000', '9774660000000000'))).not.toThrow()
    expect(() => checkNoWorse('1000000', 100, fresh('1000000', '989899'))).toThrow('wider')
  })
  it('as a core quote filter, refuses what the agent will not sign and names why', () => {
    const own = '0x1111111111111111111111111111111111111111'
    const req = { taker: own, toAddress: own, slippageBps: 50 } as SwapQuoteRequest
    const refuse = agentRouteRefusal(req)
    expect(refuse(route(own))).toBeNull()
    const uniswap = route(own, { provider: 'uniswap', approvalTx: null,
      txData: { to: ROUTER, data: encodeFunctionData({ abi: parseAbi(['function execute(bytes,bytes[],uint256)']), functionName: 'execute', args: ['0x00', ['0x'], 1n] }), value: '0' } })
    expect(refuse(uniswap)).toMatch(/^agent wallet: Refused by the approval guard/)
    expect(refuse(route(own, { toAddress: ATTACKER }))).toMatch(/own address/)
  })
})

describe('agent swap execution (real core executor, intercepted chain)', () => {
  it('re-quotes, signs an EXACT approval and the planned swap through the gate, and records it', async () => {
    const { swaps, core } = await setup()
    const q = await swaps.quote(QUOTE)
    const w = await swaps.swap({ requestId: 's1', quoteId: q.quoteId })
    expect(core.quote).toHaveBeenCalledTimes(2)
    expect(w).toMatchObject({ state: 'submitted', provider: '0x', handed: ['approval', 'swap'], approval: { amountRaw: SELL.toString() }, error: null })
    expect(w.txHash).toMatch(/^0x0+2$/)
    expect(net.sent.map(t => t.data.slice(0, 10))).toEqual(['0x095ea7b3', calldataWithFeeRecipient().slice(0, 10)])
    expect(net.sent[0].data).toBe(approveData(ROUTER, SELL))
    expect(net.sent.some(t => t.data.includes('f'.repeat(64)))).toBe(false)
    expect(net.sent[1]).toMatchObject({ to: ROUTER })
    expect(swapView(w)).toMatchObject({ kind: 'swap', sell: { amount: '2.5' }, buy: { quoted: '0.001' } })
  })
  it('a lower existing allowance is reset to zero first: both approvals are exact and guard-checked', async () => {
    const { swaps } = await setup()
    net.allowance = 1n
    const q = await swaps.quote(QUOTE)
    const w = await swaps.swap({ requestId: 's1', quoteId: q.quoteId })
    expect(w.handed).toEqual(['reset', 'approval', 'swap'])
    expect(net.sent.slice(0, 2).map(t => t.data)).toEqual([approveData(ROUTER, 0n), approveData(ROUTER, SELL)])
  })
  it('refuses when the fresh price is worse than the quote beyond slippage: nothing is sent', async () => {
    let own = ''
    const t = await setup({ quotes: [() => route(own), () => route(own, { buyAmountRaw: '900000000000000', minBuyAmountRaw: '895500000000000' })] })
    own = t.own
    const swaps = t.swaps
    const q = await swaps.quote(QUOTE)
    const w = await swaps.swap({ requestId: 's1', quoteId: q.quoteId })
    expect(w).toMatchObject({ state: 'failed', error: expect.stringMatching(/^Nothing was sent: .*price moved/), handed: [] })
    expect(net.sent).toHaveLength(0)
  })
  it('refuses when the fresh route pays someone else, or now needs a permit: nothing is sent', async () => {
    for (const over of [{ toAddress: ATTACKER }, { permitTx: { to: '0x000000000022D473030F116dDEE9F6B43aC78BA3', data: '0x2b67b570', value: '0x0' } }]) {
      let me = ''
      const t = await setup({ quotes: [() => route(me), () => route(me, over)] })
      me = t.own
      const q = await t.swaps.quote(QUOTE)
      const w = await t.swaps.swap({ requestId: 's1', quoteId: q.quoteId })
      expect(w).toMatchObject({ state: 'failed', error: expect.stringMatching(/^Nothing was sent/) })
      expect(net.sent).toHaveLength(0)
      rmSync(dir, { recursive: true, force: true }); dir = mkdtempSync(join(tmpdir(), 'agent-swap-test-')); __clearSwapIntents()
    }
  })
  it('requestId is idempotent: a retry returns the same record and never swaps twice', async () => {
    const { swaps, core, engine } = await setup()
    const q = await swaps.quote(QUOTE)
    const first = await swaps.swap({ requestId: 's1', quoteId: q.quoteId })
    const again = await swaps.swap({ requestId: 's1', quoteId: q.quoteId })
    expect(again).toEqual(first)
    expect(core.execute).toHaveBeenCalledTimes(1)
    expect(net.sent).toHaveLength(2)
    await expect(swaps.swap({ requestId: 's1', quoteId: 'other' })).rejects.toThrow('different swap')
    await expect(engine.send({ requestId: 's1', chain: 'ethereum', to: ATTACKER, amount: '1' })).rejects.toThrow('describes a swap')
    await expect(swaps.swap({ requestId: 's2', quoteId: q.quoteId })).rejects.toThrow('Unknown or expired quoteId')
  })
})

describe('Stop at every point of a swap', () => {
  it('before anything: no record, nothing quoted again', async () => {
    const { swaps, engine, core } = await setup()
    const q = await swaps.quote(QUOTE)
    engine.stop()
    await expect(swaps.swap({ requestId: 's1', quoteId: q.quoteId })).rejects.toThrow('stopped')
    expect(core.quote).toHaveBeenCalledTimes(1)
    expect(engine.snapshot().swaps).toHaveLength(0)
  })
  it('during the fresh quote: failed, nothing sent, seed never unsealed', async () => {
    let unseals = 0
    let stop = () => {}
    let me = ''
    const t = await setup({ sealer: sealer({ onUnseal: () => { unseals++ } }), quotes: [() => route(me), () => { stop(); return route(me) }] })
    me = t.own
    stop = () => t.engine.stop()
    const before = unseals
    const q = await t.swaps.quote(QUOTE)
    const w = await t.swaps.swap({ requestId: 's1', quoteId: q.quoteId })
    expect(w).toMatchObject({ state: 'failed', error: 'Nothing was sent: The owner stopped the agent wallet.' })
    expect(unseals).toBe(before)
    expect(net.sent).toHaveLength(0)
  })
  it('while unsealing: failed, nothing sent', async () => {
    let engine: SendEngine | null = null
    let armed = false
    const t = await setup({ sealer: sealer({ onUnseal: () => { if (armed) engine!.stop() } }) })
    engine = t.engine
    const q = await t.swaps.quote(QUOTE)
    armed = true
    const w = await t.swaps.swap({ requestId: 's1', quoteId: q.quoteId })
    expect(w).toMatchObject({ state: 'failed', handed: [] })
    expect(w.error).toMatch(/stopped/)
    expect(net.sent).toHaveLength(0)
  })
  it('after the exact approval went out, before the swap: the gate refuses the swap; recorded as not swapped, approval listed', async () => {
    const t = await setup()
    net.onSend = tx => { if (tx.data.startsWith('0x095ea7b3')) queueMicrotask(() => t.engine.stop()) }
    const q = await t.swaps.quote(QUOTE)
    const w = await t.swaps.swap({ requestId: 's1', quoteId: q.quoteId })
    expect(net.sent.map(x => x.data)).toEqual([approveData(ROUTER, SELL)])
    expect(w).toMatchObject({ state: 'failed', handed: ['approval'] })
    expect(w.error).toMatch(/Swap not sent \(the owner stopped the agent wallet\)\. Already sent: approval/)
  })
})

describe('uncertain outcomes', () => {
  it('a failed swap broadcast is unknown, blocks the chain, is never retried, and only the owner clears it', async () => {
    const t = await setup()
    net.failSwap = true
    const q = await t.swaps.quote(QUOTE)
    const w = await t.swaps.swap({ requestId: 's1', quoteId: q.quoteId })
    expect(w).toMatchObject({ state: 'unknown', handed: ['approval', 'swap'] })
    expect(w.error).toMatch(/never retry/)
    net.failSwap = false
    const q2 = await t.swaps.quote(QUOTE)
    await expect(t.swaps.swap({ requestId: 's2', quoteId: q2.quoteId })).rejects.toThrow('not resolved yet')
    await expect(t.engine.send({ requestId: 'x', chain: 'ethereum', to: ATTACKER, amount: '1' })).rejects.toThrow('not resolved yet')
    expect(await t.swaps.swap({ requestId: 's1', quoteId: q.quoteId })).toMatchObject({ state: 'unknown' })
    expect(t.core.execute).toHaveBeenCalledTimes(1)
    expect(t.engine.resolve('s1')).toMatchObject({ state: 'failed', error: expect.stringContaining('Owner checked') })
  })
  it('an interrupted swap (process died while signing) reloads as unknown', async () => {
    const t = await setup()
    t.engine.mutate(s => { s.swaps.push({ ...JSON.parse(JSON.stringify(s.swaps[0] ?? {})), id: 'i', requestId: 'dead', quoteId: 'q', fromChain: 'base', toChain: 'base', fromToken: USDC, toToken: NATIVE,
      fromSymbol: 'USDC', toSymbol: 'ETH', fromDecimals: 6, toDecimals: 18, sellAmountRaw: '1', quotedBuyRaw: '1', slippageBps: 50, recipient: t.own, provider: '0x', buyAmountRaw: null,
      minBuyAmountRaw: null, approval: null, state: 'signing', createdAt: 1, updatedAt: 1, txHash: null, explorerUrl: null, approvalTxHash: null, providerRequestId: null, handed: [],
      confirmations: 0, finalized: false, destination: null, error: null }) })
    const reopened = new SendEngine(t.vault, noAdapters)
    expect(reopened.load().swaps[0]).toMatchObject({ requestId: 'dead', state: 'unknown' })
  })
})

describe('swap status', () => {
  it('cross-chain: records the source receipt and the core\'s destination evidence; never infers settlement from the quote', async () => {
    let me = ''
    const cross = () => route(me, { provider: 'lifi', toChain: 'base', isCrossChain: true, appFee: validAppFee('lifi', 'ethereum', SELL.toString()), bridgeTool: 'across' })
    const t = await setup({ quotes: [cross, cross] })
    me = t.own
    const q = await t.swaps.quote({ ...QUOTE, toChain: 'base' })
    expect(q).toMatchObject({ available: true, crossChain: true })
    const w = await t.swaps.swap({ requestId: 'x1', quoteId: q.quoteId })
    expect(w).toMatchObject({ state: 'submitted', destination: null })
    const checked = await t.swaps.action('x1')
    expect(t.core.status).toHaveBeenCalledWith(expect.objectContaining({ provider: 'lifi', fromChain: 'ethereum', toChain: 'base', recipient: me, minBuyAmountRaw: '995000000000000' }))
    expect(checked).toMatchObject({ state: 'confirmed', destination: { state: 'completed', deliveredRaw: '990000000000000', deliveredSource: 'onchain' } })
    expect(net.sent).toHaveLength(2)
  })
})

describe('swap gate', () => {
  const plan = { chainId: 1, token: USDC, spender: ROUTER, sellAmountRaw: SELL, evmSwap: { to: ROUTER, data: '0x12345678', value: 0n }, solanaMessage: null, nearIntentsDeposit: false, own: ATTACKER }
  it('refuses any network call outside an agent swap', async () => {
    const send = gatedEvmSend(vi.fn(async (_m: string, _tx: unknown) => ({ txHash: '0x1' })))
    await expect(send('m' as never, { to: ROUTER, data: '0x12345678', value: '0', chainId: 1 } as never)).rejects.toThrow('only allowed inside an agent swap')
    expect(() => gateSolanaRaw(new Uint8Array(10))).toThrow('only allowed inside an agent swap')
  })
  it('allows only the planned steps: exact approval, its zero reset, the planned swap', async () => {
    const gate = new SwapGate(plan, () => {})
    await withSwapGate(gate, async () => {
      expect(gate.evm({ to: USDC, data: approveData(ROUTER, SELL), value: '0', chainId: 1 })).toBe('approval')
      expect(gate.evm({ to: USDC, data: approveData(ROUTER, 0n), value: '0', chainId: 1 })).toBe('reset')
      expect(gate.evm({ to: ROUTER, data: '0x12345678', value: '0', chainId: 1 })).toBe('swap')
      expect(() => gate.evm({ to: USDC, data: approveData(ROUTER, maxUint256), value: '0', chainId: 1 })).toThrow('Unlimited')
      expect(() => gate.evm({ to: USDC, data: approveData(ROUTER, SELL + 1n), value: '0', chainId: 1 })).toThrow('exact token, spender or amount')
      expect(() => gate.evm({ to: USDC, data: approveData(ATTACKER, SELL), value: '0', chainId: 1 })).toThrow('approval guard')
      expect(() => gate.evm({ to: ROUTER, data: '0x12345679', value: '0', chainId: 1 })).toThrow('not the planned swap')
      expect(() => gate.evm({ to: ROUTER, data: '0x12345678', value: '1', chainId: 1 })).toThrow('not the planned swap')
      expect(() => gate.evm({ to: ROUTER, data: '0x12345678', value: '0', chainId: 8453 })).toThrow('different network')
      const increase = encodeFunctionData({ abi: parseAbi(['function increaseAllowance(address,uint256)']), functionName: 'increaseAllowance', args: [ROUTER, SELL] })
      expect(() => gate.evm({ to: USDC, data: increase, value: '0', chainId: 1 })).toThrow()
    })
  })
  it('checks Stop on every call, including Solana re-broadcasts, and refuses a different Solana message', async () => {
    const payer = Keypair.generate()
    const msg = new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: '11111111111111111111111111111111', instructions: [] }).compileToV0Message()
    const tx = new VersionedTransaction(msg); tx.sign([payer])
    let stopped = false
    const gate = new SwapGate({ ...plan, chainId: null, solanaMessage: Buffer.from(msg.serialize()).toString('hex'), evmSwap: null }, () => { if (stopped) throw new Error('The owner stopped the agent wallet.') })
    await withSwapGate(gate, async () => {
      gateSolanaRaw(tx.serialize())
      gateSolanaRaw(tx.serialize())
      expect(gate.handed.map(h => h.step)).toEqual(['swap'])
      const other = new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: '11111111111111111111111111111112', instructions: [] }).compileToV0Message()
      const otherTx = new VersionedTransaction(other); otherTx.sign([payer])
      expect(() => gateSolanaRaw(otherTx.serialize())).toThrow('not the planned swap')
      stopped = true
      expect(() => gateSolanaRaw(tx.serialize())).toThrow('stopped')
      expect(gate.refusedByStop).toBe(true)
    })
  })
})
