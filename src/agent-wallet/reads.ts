/**
 * Balances and tokens for every agent chain through the wallet core's own
 * fetchers (balance-fetcher.ts, token-fetcher.ts), with the agent store's fixed
 * mainnet config. All chain and token text is untrusted and passes cleanText().
 */
import { fetchAllBalances } from '../main/balance-fetcher'
import { fetchAllTokens } from '../main/token-fetcher'
import type { WalletAddresses } from '../main/wallet-core'
import { agentConfig } from './seams/secure-store'
import { allChains } from './chains'
import { cleanText } from './text'

export interface BalanceRow { chain: string; name: string; symbol: string; amount: string | null; usd: number | null; error: string | null }
export interface TokenRow { chain: string; symbol: string; name: string; asset: string; amount: string; raw: string | null; decimals: number; usd: number | null; suspectedSpam: boolean }
export interface Holdings { balances: BalanceRow[]; tokens: TokenRow[]; tokenErrors: Record<string, string>; fetchedAt: number }

export type Fetchers = { balances: typeof fetchAllBalances; tokens: typeof fetchAllTokens }
const LIVE: Fetchers = { balances: fetchAllBalances, tokens: fetchAllTokens }
const usd = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : null

export async function readHoldings(a: WalletAddresses, fetchers: Fetchers = LIVE, now: () => number = Date.now): Promise<Holdings> {
  const addresses = { evm: a.evm, solana: a.solana, cardano: a.cardano, cardanoStake: a.cardanoStake, bitcoin: a.bitcoin, bitcoinNested: a.bitcoinNested,
    bitcoinTaproot: a.bitcoinTaproot, polkadot: a.polkadot, tron: a.tron, dogecoin: a.dogecoin }
  const [balances, tokens] = await Promise.allSettled([fetchers.balances(addresses, agentConfig()), fetchers.tokens(addresses, agentConfig())])
  const chains = balances.status === 'fulfilled' ? balances.value.chains : {}
  const chainList = allChains()
  const rows: BalanceRow[] = chainList.map(c => {
    const b = chains[c.id]
    if (!b) return { chain: c.id, name: c.name, symbol: c.symbol, amount: null, usd: null, error: 'Balance unavailable right now. This is not a zero balance.' }
    return { chain: c.id, name: c.name, symbol: c.symbol, amount: b.error ? null : cleanText(b.native, 40), usd: usd(b.usdValue),
      error: b.error ? 'Balance unavailable right now. This is not a zero balance.' : null }
  })
  const list = tokens.status === 'fulfilled' ? tokens.value.tokens : []
  const tokenRows: TokenRow[] = list.filter(t => chainList.some(c => c.id === t.chain)).slice(0, 200).map(t => ({
    chain: t.chain, symbol: cleanText(t.symbol, 16), name: cleanText(t.name, 48), asset: cleanText(t.contractAddress, 128), amount: cleanText(t.balance, 40),
    raw: t.rawBalance && /^[0-9]{1,78}$/.test(t.rawBalance) ? t.rawBalance : null, decimals: Number.isInteger(t.decimals) ? t.decimals : 0, usd: usd(t.usdValue), suspectedSpam: !!t.suspectedSpam,
  }))
  const tokenErrors: Record<string, string> = tokens.status === 'fulfilled'
    ? Object.fromEntries(Object.keys(tokens.value.chainErrors ?? {}).filter(k => chainList.some(c => c.id === k)).map(k => [k, 'Tokens unavailable right now.']))
    : { all: 'Tokens unavailable right now.' }
  return { balances: rows, tokens: tokenRows, tokenErrors, fetchedAt: now() }
}
