/**
 * getSwapQuote's optional `refuse` host rule (used only by the agent wallet
 * add-on): a candidate the host will not sign is excluded BEFORE route
 * selection, so it cannot hide a route the host would sign. Without the option
 * nothing changes. Upstreams are mocked; nothing reaches a provider.
 */
import { describe, expect, it, afterEach } from 'vitest'
import { getSwapQuote, setSwapFetch, type NormalizedSwapQuote } from './swap-proxy'
import type { WalletConfig } from './secure-store'
import { validAppFee, calldataWithFeeRecipient } from './swap-fixtures'

const CONFIG = { swapProxyUrl: 'https://worker.test', clientToken: '' } as unknown as WalletConfig
const TAKER = '0x5555555555555555555555555555555555555555'
const NATIVE = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'
const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'
const realFetch = globalThis.fetch
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

function candidate(provider: string, buy: string): NormalizedSwapQuote {
  return {
    provider, fromChain: 'ethereum', toChain: 'ethereum', fromTokenAddress: NATIVE, toTokenAddress: USDC, fromTokenSymbol: 'ETH', toTokenSymbol: 'USDC',
    sellAmountRaw: '1000000000000000000', buyAmountRaw: buy, minBuyAmountRaw: String(BigInt(buy) * 99n / 100n), minReceivedSource: 'provider',
    estimatedGasRaw: '0', slippageBps: 100, priceImpactPct: 0, rate: 1, expiresAt: Date.now() + 30_000, isCrossChain: false,
    appFee: validAppFee(provider, 'ethereum', '1000000000000000000'), toAddress: TAKER,
    txData: { to: '0x3333333333333333333333333333333333333333', data: calldataWithFeeRecipient(), value: '1000000000000000000' }, approvalTx: null,
  } as NormalizedSwapQuote
}
const request = {
  fromChain: 'ethereum' as const, toChain: 'ethereum' as const, fromToken: NATIVE, toToken: USDC, fromSymbol: 'ETH', toSymbol: 'USDC',
  sellAmountRaw: '1000000000000000000', slippageBps: 100, taker: TAKER, toAddress: TAKER, fromDecimals: 18, toDecimals: 6,
}

afterEach(() => { setSwapFetch((input, init) => realFetch(input, init)) })

describe('getSwapQuote refuse option', () => {
  it('without it, the best safe route is selected as before', async () => {
    setSwapFetch(async () => json({ candidates: [candidate('uniswap', '2000000'), candidate('0x', '1990000')], error: null }))
    const res = await getSwapQuote(request, CONFIG)
    expect(res.quote?.provider).toBe('uniswap')
  })
  it('with it, a refused candidate is excluded before selection and the next safe route is offered', async () => {
    setSwapFetch(async () => json({ candidates: [candidate('uniswap', '2000000'), candidate('0x', '1990000')], error: null }))
    const res = await getSwapQuote(request, CONFIG, { refuse: q => q.provider === 'uniswap' ? 'needs Permit2' : null })
    expect(res.quote?.provider).toBe('0x')
    expect(res.routing?.excluded).toContain('uniswap: needs Permit2')
  })
  it('when every candidate is refused, there is no quote and the reasons are given', async () => {
    setSwapFetch(async () => json({ candidates: [candidate('uniswap', '2000000')], error: null }))
    const res = await getSwapQuote(request, CONFIG, { refuse: () => 'refused by host' })
    expect(res.quote).toBeNull()
    expect(res.error).toMatch(/uniswap: refused by host/)
  })
})
