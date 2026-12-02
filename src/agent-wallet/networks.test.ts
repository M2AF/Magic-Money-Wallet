/**
 * Custom EVM networks (owner decision 2026-12-01): user initiated only. Gemma can
 * request; nothing changes until the owner approves in the page. Guards hold for
 * every add: https RPC, live chain id match, known chain ids refused. Offline:
 * the RPC's chain id comes from a fake reader.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseNetwork, checkNetwork, knownNameFor, reservedChainIds } from './networks'
import { agentChain, allChains } from './chains'
import { agentConfig, setAgentCustomChains } from './seams/secure-store'
import { AgentWalletVault } from './vault'
import { SendEngine, initialState, type AgentTx } from './engine'
import { oneStepEvmAdapter } from './adapters/evm'
import { AgentWalletRuntime } from './runtime'
import { SwapEngine, type SwapCore } from './swaps'

const BNB = { name: 'BNB Smart Chain', chainId: 56, rpcUrl: 'https://bsc-dataseed.bnbchain.org', nativeSymbol: 'BNB', explorerUrl: 'https://bscscan.com' }
const reads = (id: number) => vi.fn(async () => id)
const sealer = { seal: async (p: Buffer) => Buffer.concat([Buffer.from('sealed:'), Buffer.from(p).reverse()]), unseal: async (b: Buffer) => Buffer.from(b.subarray(7)).reverse() }
const noAdapters = { for: () => null, token: async () => { throw new Error('no') } }

let dir = ''
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'agent-net-')); setAgentCustomChains([]) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }); setAgentCustomChains([]) })
async function wallet() {
  const vault = new AgentWalletVault(dir, sealer)
  await vault.create('correct horse battery', initialState())
  const engine = new SendEngine(vault, noAdapters)
  engine.load()
  return { vault, engine }
}

describe('network rules', () => {
  it('accepts a well-formed network and names a well-known chain id for the approval card', () => {
    expect(parseNetwork(BNB)).toEqual({ id: 'custom-56', name: 'BNB Smart Chain', chainId: 56, nativeSymbol: 'BNB', rpcUrl: 'https://bsc-dataseed.bnbchain.org', explorerUrl: 'https://bscscan.com' })
    expect(knownNameFor(56)).toMatch(/BNB/)
  })
  it('refuses chain ids the wallet already knows, including retired ones, so a "new chain" cannot be an existing one', () => {
    for (const id of [1, 8453, 143, 42161, 81457, 2741]) expect(() => parseNetwork({ ...BNB, chainId: id }), String(id)).toThrow('already knows')
    expect(reservedChainIds().has(56)).toBe(false)
  })
  it('refuses non-https RPCs, credentials in URLs and malformed fields', () => {
    for (const rpcUrl of ['http://bsc-dataseed.bnbchain.org', 'https://user:pw@rpc.example.com', 'ftp://x.y', 'https://localhost', 'javascript:alert(1)']) expect(() => parseNetwork({ ...BNB, rpcUrl }), rpcUrl).toThrow('https')
    expect(() => parseNetwork({ ...BNB, nativeSymbol: 'B N B' })).toThrow('nativeSymbol')
    expect(() => parseNetwork({ ...BNB, chainId: -1 })).toThrow('chainId')
    expect(() => parseNetwork({ ...BNB, name: 'ok‮evil' })).toThrow('Invalid name')
  })
  it('the RPC must really be that chain: its live chain id is compared', async () => {
    await expect(checkNetwork(BNB, [], reads(1))).rejects.toThrow('That RPC is chain id 1, not 56')
    await expect(checkNetwork(BNB, [], vi.fn(async () => { throw new Error('ECONNREFUSED') }))).rejects.toThrow('Could not read the chain id')
    expect(await checkNetwork(BNB, [], reads(56))).toMatchObject({ id: 'custom-56' })
  })
})

describe('user initiated: Gemma requests, the owner approves', () => {
  it('a request changes nothing: the network is not usable until the owner approves', async () => {
    const { engine } = await wallet()
    const request = await engine.requestNetwork(BNB, reads(56))
    expect(request).toMatchObject({ chainId: 56, requestId: expect.any(String) })
    expect(agentConfig().customChains).toHaveLength(0)
    expect(() => agentChain('custom-56')).toThrow('Unknown chain')
    await expect(engine.send({ requestId: 's', chain: 'custom-56', to: '0x000000000000000000000000000000000000dEaD', amount: '0.01' })).rejects.toThrow('Unknown chain')
    // A repeated request for the same chain returns the same pending request.
    expect((await engine.requestNetwork(BNB, reads(56))).requestId).toBe(request.requestId)
  })
  it('approval re-reads the chain id live, then the network works for balances, sends and swaps, and survives a restart', async () => {
    const { vault, engine } = await wallet()
    const { requestId } = await engine.requestNetwork(BNB, reads(56))
    await expect(engine.approveNetwork(requestId, reads(97))).rejects.toThrow('chain id 97, not 56')
    expect(engine.snapshot().config.networkRequests).toHaveLength(1)
    await engine.approveNetwork(requestId, reads(56))
    expect(engine.snapshot().config).toMatchObject({ networks: [{ id: 'custom-56' }], networkRequests: [] })
    expect(agentConfig().customChains.map(c => c.id)).toEqual(['custom-56'])
    expect(agentChain('custom-56')).toMatchObject({ family: 'evm', chainId: 56, path: 'one-step', symbol: 'BNB', custom: true, explorer: 'https://bscscan.com/tx' })
    setAgentCustomChains([])
    new SendEngine(vault, noAdapters).load()
    expect(allChains().some(c => c.id === 'custom-56')).toBe(true)
  })
  it('the owner can decline a request or remove a network; removal waits for unresolved sends', async () => {
    const { engine } = await wallet()
    const { requestId } = await engine.requestNetwork(BNB, reads(56))
    engine.declineNetwork(requestId)
    expect(engine.snapshot().config.networkRequests).toHaveLength(0)
    await engine.addNetwork(BNB, reads(56))
    engine.mutate(s => { s.transactions.push({ id: 'u', requestId: 'u', chain: 'custom-56', path: 'one-step', to: '0x000000000000000000000000000000000000dEaD', payoutId: null, asset: null,
      symbol: 'BNB', decimals: 18, amount: '0.01', amountRaw: '10000000000000000', state: 'unknown', createdAt: 1, updatedAt: 1, plan: null, txHash: null, explorerUrl: null,
      confirmations: 0, finalized: false, error: null } as AgentTx) })
    expect(() => engine.removeNetwork('custom-56')).toThrow('not resolved yet')
    engine.resolve('u')
    engine.removeNetwork('custom-56')
    expect(agentConfig().customChains).toHaveLength(0)
    // Its record stays valid in the journal after removal.
    expect(new SendEngine(engine['vault' as never], noAdapters).load().transactions[0].chain).toBe('custom-56')
  })
  it('the page owner control approves; Gemma\'s tool only requests', async () => {
    const vault = new AgentWalletVault(dir, sealer)
    await vault.create('correct horse battery', initialState())
    const runtime = new AgentWalletRuntime(vault, noAdapters, undefined, Date.now, undefined, reads(56))
    runtime.engine.load()
    const access = runtime.access()
    const r = await access.requestNetwork(BNB)
    expect(access.settings().networks).toHaveLength(0)
    expect(runtime.owner(() => {}).view()).toMatchObject({ networkRequests: [{ requestId: r.requestId, knownAs: expect.stringMatching(/BNB/) }] })
    await runtime.owner(() => {}).network({ action: 'approve', requestId: r.requestId })
    expect(access.settings().networks.map(n => n.id)).toEqual(['custom-56'])
    expect(access.addresses()['custom-56']).toBe(vault.addresses().evm)
  })
})

describe('sending and swapping on a custom network', () => {
  it('a custom network missing from the config is refused before signing (the core would fall back to Ethereum)', async () => {
    const chain = { id: 'custom-56', name: 'BNB Smart Chain', family: 'evm' as const, symbol: 'BNB', decimals: 18, chainId: 56, path: 'one-step' as const, tokens: true, explorer: '', custom: true }
    const rpc = vi.fn(() => ({ getChainId: async () => 1 }) as never)
    const adapter = oneStepEvmAdapter(chain, rpc)
    const tx = { to: '0x000000000000000000000000000000000000dEaD', amount: '0.01', amountRaw: '10000000000000000', asset: null } as unknown as AgentTx
    await expect(adapter.prepare(tx, '0x1111111111111111111111111111111111111111')).rejects.toThrow('not a network the wallet can send on')
    expect(rpc).not.toHaveBeenCalled()
    setAgentCustomChains([parseNetwork(BNB)])
    await expect(adapter.prepare(tx, '0x1111111111111111111111111111111111111111')).rejects.toThrow('RPC network is not BNB Smart Chain')
    expect(rpc).toHaveBeenCalled()
  })
  it('a swap quote on a custom network carries its numeric chain id for the providers', async () => {
    const { vault, engine } = await wallet()
    await engine.addNetwork(BNB, reads(56))
    const quote = vi.fn(async (_req: unknown) => ({ quote: null, error: 'No route.' }))
    const core = { quote, token: async () => ({ decimals: 18, symbol: 'X' }) } as unknown as SwapCore
    const a = vault.addresses()
    const swaps = new SwapEngine(engine, core, () => ({ evm: a.evm, solana: a.solana, cardano: a.cardano, accountIndex: 0, all: { 'custom-56': a.evm } }))
    expect(await swaps.quote({ fromChain: 'custom-56', toChain: 'custom-56', fromToken: 'native', toToken: '0x55d398326f99059fF775485246999027B3197955', sellAmountRaw: '1000', slippageBps: 50 }))
      .toMatchObject({ available: false })
    expect(quote.mock.calls[0][0]).toMatchObject({ fromChain: 'custom-56', fromChainId: 56, toChainId: 56, taker: a.evm, toAddress: a.evm })
  })
})
