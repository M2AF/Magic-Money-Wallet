/**
 * Blast and Abstract are retired from the agent wallet (owner decision
 * 2026-12-01: sunsetting or shut down). Nothing new can use them; old journal
 * records on them still load and are never reconciled or resent.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AGENT_CHAINS, RETIRED_CHAINS, agentChain, knownChainId } from './chains'
import { SWAP_CHAINS } from './swaps'
import { CHAIN_ICONS } from './page-assets'
import { AGENT_WALLET_TOOLS } from './core'
import { AgentWalletVault } from './vault'
import { SendEngine, initialState, type AgentTx } from './engine'

const sealer = { seal: async (p: Buffer) => Buffer.concat([Buffer.from('sealed:'), Buffer.from(p).reverse()]), unseal: async (b: Buffer) => Buffer.from(b.subarray(7)).reverse() }
let dir = ''
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })

describe('retired chains', () => {
  it('are gone from chains, swaps, tool schemas and page icons', () => {
    expect(RETIRED_CHAINS).toEqual(['blast', 'abstract'])
    for (const id of RETIRED_CHAINS) {
      expect(AGENT_CHAINS.some(c => c.id === id)).toBe(false)
      expect(SWAP_CHAINS).not.toContain(id)
      expect(CHAIN_ICONS[id]).toBeUndefined()
      expect(() => agentChain(id)).toThrow('Unknown chain')
      for (const t of AGENT_WALLET_TOOLS) expect(JSON.stringify(t.inputSchema)).not.toContain(`"${id}"`)
    }
    // BNB Smart Chain is added by the owner as a custom network (the core has no balance reader for the built-in one).
    expect(AGENT_CHAINS.some(c => c.id === 'bsc')).toBe(false)
    expect(AGENT_CHAINS.filter(c => c.family === 'evm')).toHaveLength(16)
  })
  it('old records on them still load, and checking one never reconciles or resends', async () => {
    dir = mkdtempSync(join(tmpdir(), 'agent-retired-'))
    const vault = new AgentWalletVault(dir, sealer)
    await vault.create('correct horse battery', initialState())
    const adapters = { for: vi.fn(() => null), token: vi.fn() }
    const engine = new SendEngine(vault, adapters as never)
    const old: AgentTx = { id: 'o', requestId: 'old-blast', chain: 'blast', path: 'one-step', to: '0x000000000000000000000000000000000000dEaD', payoutId: null, asset: null,
      symbol: 'ETH', decimals: 18, amount: '0.01', amountRaw: '10000000000000000', state: 'submitted', createdAt: 1, updatedAt: 1, plan: null,
      txHash: `0x${'ab'.repeat(32)}`, explorerUrl: null, confirmations: 0, finalized: false, error: null }
    engine.mutate(s => { s.transactions.push(old) })
    const reopened = new SendEngine(vault, adapters as never)
    expect(reopened.load().transactions[0]).toMatchObject({ chain: 'blast', state: 'submitted' })
    expect(knownChainId('blast')).toBe(true)
    expect(await reopened.action({ requestId: 'old-blast' })).toMatchObject({ state: 'submitted' })
    expect(adapters.for).not.toHaveBeenCalled()
    await expect(reopened.send({ requestId: 'new', chain: 'abstract', to: '0x000000000000000000000000000000000000dEaD', amount: '0.01' })).rejects.toThrow('Unknown chain')
  })
})
