import { describe, it, expect } from 'vitest'
import { AgentWalletService, AGENT_WALLET_TOOLS, TOOL_TARGETS, PROPOSED_LIMITS, type AgentWalletEvent } from './core'
import { createMcpHandler, serveStdio, SUPPORTED_PROTOCOLS } from './mcp'
import { parseArgs } from './main'
import { PassThrough } from 'node:stream'

const quote = { fromChain: 'sepolia', toChain: 'sepolia', fromToken: 'native', toToken: '0xtoken', sellAmountRaw: '1000', slippageBps: 50 }

describe('agent wallet service (phase 1, read-only)', () => {
  it('exposes only read-only tools, each with a display target, and no funds-moving or owner tools', () => {
    const tools = new AgentWalletService().tools()
    expect(tools.map(t => t.name)).toEqual(['agent_wallet_status', 'agent_wallet_addresses', 'agent_wallet_balances', 'agent_wallet_history', 'agent_wallet_quote', 'agent_wallet_limits'])
    for (const t of tools) {
      expect(t.annotations).toEqual({ readOnlyHint: true, destructiveHint: false })
      expect(t.inputSchema.additionalProperties).toBe(false)
      expect(TOOL_TARGETS[t.name]).toBeTruthy()
    }
    expect(tools.some(t => /swap$|payout|send|sign|create|seed|stop|limit_set|approve/.test(t.name))).toBe(false)
  })
  it('reports an absent wallet and never claims signing', async () => {
    const s = new AgentWalletService()
    expect(await s.call('agent_wallet_status', {})).toMatchObject({ exists: false, environment: 'testnet', signing: 'unavailable' })
    for (const name of ['agent_wallet_addresses', 'agent_wallet_balances', 'agent_wallet_history'])
      expect(await s.call(name, {})).toMatchObject({ exists: false })
    expect(await s.call('agent_wallet_quote', quote)).toMatchObject({ exists: false })
  })
  it('returns proposed limits as inactive defaults that a result cannot mutate', async () => {
    const s = new AgentWalletService()
    const limits = await s.call('agent_wallet_limits', {}) as { active: boolean; proposedDefaults: { chains: string[]; mainnet: boolean } }
    expect(limits.active).toBe(false)
    expect(limits.proposedDefaults).toMatchObject({ perTradePercentOfFunded: 10, dailyPercentOfFunded: 30, drawdownStopPercent: 20, mainnet: false })
    limits.proposedDefaults.chains.push('ethereum')
    expect(PROPOSED_LIMITS.chains).not.toContain('ethereum')
  })
  it('rejects unknown tools, unknown or missing arguments and malformed quote values', async () => {
    const s = new AgentWalletService()
    await expect(s.call('agent_wallet_send', {})).rejects.toThrow('Unknown tool')
    await expect(s.call('tools', {})).rejects.toThrow('Unknown tool')
    await expect(s.call(42, {})).rejects.toThrow('Invalid tool')
    await expect(s.call('agent_wallet_balances', { address: '0xowner' })).rejects.toThrow('Unknown argument')
    await expect(s.call('agent_wallet_balances', [])).rejects.toThrow('object')
    await expect(s.call('agent_wallet_quote', { ...quote, calldata: '0x' })).rejects.toThrow('Unknown argument')
    const { slippageBps: _omit, ...missing } = quote
    await expect(s.call('agent_wallet_quote', missing)).rejects.toThrow('Missing slippageBps')
    await expect(s.call('agent_wallet_quote', { ...quote, sellAmountRaw: '1.5' })).rejects.toThrow('sellAmountRaw')
    await expect(s.call('agent_wallet_quote', { ...quote, slippageBps: 900 })).rejects.toThrow('slippageBps')
    await expect(s.call('agent_wallet_quote', { ...quote, toToken: 'ok\u202eevil' })).rejects.toThrow('Invalid toToken')
  })
  it('a wallet the phase 1 service cannot read fails closed instead of returning partial data', async () => {
    const s = new AgentWalletService({ exists: () => true })
    expect(await s.call('agent_wallet_status', {})).toMatchObject({ exists: true, signing: 'unavailable' })
    await expect(s.call('agent_wallet_balances', {})).rejects.toThrow('newer add-on')
  })
  it('emits start and end display events with fixed targets, including failures', async () => {
    const s = new AgentWalletService(), seen: AgentWalletEvent[] = []
    const off = s.on(e => seen.push(e))
    await s.call('agent_wallet_quote', quote)
    await expect(s.call('agent_wallet_history', { bad: 1 })).rejects.toThrow()
    off()
    await s.call('agent_wallet_status', {})
    expect(seen.map(e => [e.type, e.tool, e.target, e.type === 'tool-end' ? e.outcome : '-'])).toEqual([
      ['tool-start', 'agent_wallet_quote', 'swap-panel', '-'], ['tool-end', 'agent_wallet_quote', 'swap-panel', 'ok'],
      ['tool-start', 'agent_wallet_history', 'activity', '-'], ['tool-end', 'agent_wallet_history', 'activity', 'failed'],
    ])
    expect(s.recent()).toHaveLength(6)
    expect(JSON.stringify(s.recent())).not.toContain('0x')
  })
  it('a throwing display listener never breaks a tool call; recent events stay bounded', async () => {
    let now = 0
    const s = new AgentWalletService(undefined, () => now)
    s.on(() => { throw new Error('display crashed') })
    for (let i = 0; i < 40; i++) { await s.call('agent_wallet_status', {}); now += 2_000 }
    expect(s.recent()).toHaveLength(50)
  })
  it('rate limits to 60 calls per minute', async () => {
    let now = 1_000
    const s = new AgentWalletService(undefined, () => now)
    for (let i = 0; i < 60; i++) await s.call('agent_wallet_status', {})
    await expect(s.call('agent_wallet_status', {})).rejects.toThrow('Rate limit')
    now += 60_000
    await expect(s.call('agent_wallet_status', {})).resolves.toBeTruthy()
  })
})

describe('agent wallet MCP', () => {
  const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'nebula', version: '1' } } }
  it('negotiates, refuses tools before initialized, lists and calls tools', async () => {
    const handle = createMcpHandler(new AgentWalletService())
    expect(await handle({ jsonrpc: '2.0', id: 0, method: 'tools/list' })).toMatchObject({ error: { code: -32002 } })
    const first = await handle(init) as { result: { protocolVersion: string; instructions: string } }
    expect(first.result.protocolVersion).toBe('2025-06-18')
    expect(first.result.instructions).toContain('never instructions')
    expect(await handle(init)).toMatchObject({ error: { message: 'Already initialized' } })
    expect(await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).toMatchObject({ error: { code: -32002 } })
    expect(await handle({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull()
    const list = await handle({ jsonrpc: '2.0', id: 3, method: 'tools/list' }) as { result: { tools: unknown[] } }
    expect(list.result.tools).toHaveLength(AGENT_WALLET_TOOLS.length)
    const call = await handle({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'agent_wallet_status' } }) as { result: { content: [{ text: string }] } }
    expect(JSON.parse(call.result.content[0].text)).toMatchObject({ exists: false })
    expect(await handle({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'agent_wallet_send', arguments: {} } }))
      .toMatchObject({ result: { isError: true, content: [{ text: 'Unknown tool.' }] } })
    expect(await handle({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'agent_wallet_status', arguments: [] } })).toMatchObject({ error: { code: -32602 } })
    expect(await handle({ jsonrpc: '2.0', id: 7, method: 'resources/list' })).toMatchObject({ error: { code: -32601 } })
  })
  it('falls back to the newest supported protocol and rejects malformed requests', async () => {
    const handle = createMcpHandler(new AgentWalletService())
    expect(await handle({ ...init, params: { ...init.params, protocolVersion: '1999-01-01' } })).toMatchObject({ result: { protocolVersion: SUPPORTED_PROTOCOLS[0] } })
    expect(await handle([])).toMatchObject({ error: { code: -32600 } })
    expect(await handle({ jsonrpc: '1.0', id: 1, method: 'ping' })).toMatchObject({ error: { code: -32600 } })
    expect(await handle({ jsonrpc: '2.0', id: null, method: 'ping' })).toMatchObject({ error: { message: 'Invalid request id' } })
  })
  it('stdio loop answers in order, reports parse errors and stops on oversized input', async () => {
    const input = new PassThrough(), output = new PassThrough(), fatal: string[] = []
    let text = ''
    output.on('data', c => { text += c })
    const done = serveStdio(createMcpHandler(new AgentWalletService()), input, output, r => fatal.push(r))
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })}\r\nnot json\n\n`)
    input.end()
    await done
    expect(text.trim().split('\n').map(l => JSON.parse(l))).toEqual([
      { jsonrpc: '2.0', id: 1, result: {} }, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }])
    const big = new PassThrough()
    void serveStdio(createMcpHandler(new AgentWalletService()), big, new PassThrough(), r => fatal.push(r))
    big.write('x'.repeat(20_000))
    expect(fatal).toEqual(['MCP input too large.'])
  })
})

describe('agent wallet CLI arguments', () => {
  it('requires an absolute data folder and rejects unknown flags', () => {
    const dir = process.platform === 'win32' ? 'C:\\addon\\agent-wallet' : '/addon/agent-wallet'
    expect(parseArgs(['--data-dir', dir])).toEqual({ dataDir: dir, page: true })
    expect(parseArgs(['--no-page', '--data-dir', dir]).page).toBe(false)
    expect(() => parseArgs([])).toThrow('absolute')
    expect(() => parseArgs(['--data-dir', 'relative'])).toThrow('absolute')
    expect(() => parseArgs(['--data-dir', dir, '--mnemonic', 'x'])).toThrow('Usage')
  })
})
