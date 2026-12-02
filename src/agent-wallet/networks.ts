/**
 * Custom EVM networks for the agent wallet (owner decision 2026-12-01).
 *
 * User initiated only. Gemma can REQUEST a network (agent_wallet_request_network)
 * when the owner tells it to, but a request does nothing until the owner clicks
 * Approve in the Agent Wallet tab. The wallet cannot tell whether a tool call
 * came from the owner's instruction or from a web page; the owner's click is the
 * proof. The owner can also add a network directly in the tab.
 *
 * Guards on every add and approval, whoever asked:
 *   - https RPC; the RPC's eth_chainId must equal the stated chain id, read live;
 *   - chain ids the wallet already knows (built-in, retired) are refused, so a
 *     "new chain" can never be an existing one in disguise: a test send on it
 *     would be a valid transaction on the real chain;
 *   - names and symbols are untrusted text, cleaned and length-limited.
 */
import { randomUUID } from 'node:crypto'
import type { CustomChain } from '../main/secure-store'
import { EVM_CHAINS } from '../main/tx-sender'
import { agentText } from '../main/agent-access-core'
import { AGENT_CHAINS, CUSTOM_ONLY_CHAINS, RETIRED_CHAINS } from './chains'
import { cleanText } from './text'

export interface NetworkRequest extends CustomChain { requestId: string; requestedAt: number }
export const MAX_NETWORKS = 20
export const MAX_REQUESTS = 5
const CHAIN_ID_MAX = Number.MAX_SAFE_INTEGER

/** Chain ids that can never be added as a custom network. */
export function reservedChainIds(): Map<number, string> {
  const out = new Map<number, string>()
  for (const c of AGENT_CHAINS) if (c.chainId) out.set(c.chainId, c.name)
  for (const [id, e] of Object.entries(EVM_CHAINS)) {
    if (RETIRED_CHAINS.includes(id)) out.set(e.chain.id, `${e.chain.name} (retired)`)
  }
  return out
}
/** The name a well-known chain id goes by, for the owner's approval card (built-ins that may be added as custom, e.g. 56). */
export function knownNameFor(chainId: number): string | null {
  for (const [id, e] of Object.entries(EVM_CHAINS)) if (CUSTOM_ONLY_CHAINS.includes(id) && e.chain.id === chainId) return e.chain.name
  return null
}

function httpsUrl(raw: unknown, what: string, originOnly: boolean): string {
  const text = agentText(raw, what, 300).trim()
  let url: URL
  try { url = new URL(text) } catch { throw new Error(`${what} must be an https URL.`) }
  if (url.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.')) throw new Error(`${what} must be an https URL.`)
  if (originOnly) return url.origin
  return url.toString().replace(/\/$/, '')
}

/** Shape checks only (no network). Throws a fixed message. */
export function parseNetwork(input: Record<string, unknown>): CustomChain {
  const chainId = typeof input.chainId === 'number' ? input.chainId : typeof input.chainId === 'string' && /^[1-9][0-9]{0,15}$/.test(input.chainId) ? Number(input.chainId) : NaN
  if (!Number.isSafeInteger(chainId) || chainId < 1 || chainId > CHAIN_ID_MAX) throw new Error('chainId must be a positive integer.')
  const name = cleanText(agentText(input.name, 'name', 60), 40)
  if (!name) throw new Error('name is required.')
  const nativeSymbol = agentText(input.nativeSymbol, 'nativeSymbol', 10).trim()
  if (!/^[A-Za-z0-9]{1,10}$/.test(nativeSymbol)) throw new Error('nativeSymbol must be 1-10 letters or digits.')
  const rpcUrl = httpsUrl(input.rpcUrl, 'rpcUrl', false)
  const explorerUrl = input.explorerUrl === undefined || input.explorerUrl === '' ? '' : httpsUrl(input.explorerUrl, 'explorerUrl', true)
  const reserved = reservedChainIds().get(chainId)
  if (reserved) throw new Error(`Chain id ${chainId} is ${reserved}, which the wallet already knows. It cannot be added as a custom network.`)
  return { id: `custom-${chainId}`, name, chainId, nativeSymbol: nativeSymbol.toUpperCase(), rpcUrl, explorerUrl }
}

export type ChainIdReader = (rpcUrl: string) => Promise<number>
/** eth_chainId from the RPC itself, one request, 10 s. */
export const liveChainId: ChainIdReader = async rpcUrl => {
  const res = await fetch(rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
    signal: AbortSignal.timeout(10_000), redirect: 'error' })
  if (!res.ok) throw new Error(`RPC answered HTTP ${res.status}.`)
  const j = await res.json() as { result?: unknown }
  if (typeof j.result !== 'string' || !/^0x[0-9a-f]{1,14}$/i.test(j.result)) throw new Error('RPC did not return a chain id.')
  return Number(BigInt(j.result))
}

/** Full check before a network can exist: shape, not reserved, not duplicated, live chain id matches. */
export async function checkNetwork(input: Record<string, unknown>, existing: readonly CustomChain[], read: ChainIdReader = liveChainId): Promise<CustomChain> {
  const net = parseNetwork(input)
  if (existing.some(c => c.chainId === net.chainId)) throw new Error(`A network with chain id ${net.chainId} already exists.`)
  if (existing.length >= MAX_NETWORKS) throw new Error(`Up to ${MAX_NETWORKS} custom networks.`)
  let actual: number
  try { actual = await read(net.rpcUrl) } catch (e) { throw new Error(`Could not read the chain id from that RPC: ${cleanText(e instanceof Error ? e.message : 'error', 120)}`) }
  if (actual !== net.chainId) throw new Error(`That RPC is chain id ${actual}, not ${net.chainId}. Nothing was added.`)
  return net
}

export function newRequest(net: CustomChain, now: number): NetworkRequest {
  return { ...net, requestId: randomUUID().slice(0, 8), requestedAt: now }
}

export function validNetwork(c: unknown): c is CustomChain {
  const n = c as CustomChain
  return !!n && typeof n.id === 'string' && n.id === `custom-${n.chainId}` && Number.isSafeInteger(n.chainId) && n.chainId > 0 && typeof n.name === 'string' && n.name.length <= 40
    && typeof n.nativeSymbol === 'string' && /^[A-Z0-9]{1,10}$/.test(n.nativeSymbol) && typeof n.rpcUrl === 'string' && n.rpcUrl.startsWith('https://')
    && typeof n.explorerUrl === 'string' && (n.explorerUrl === '' || n.explorerUrl.startsWith('https://'))
}
