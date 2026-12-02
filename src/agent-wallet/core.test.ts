import { describe, it, expect, vi } from 'vitest'
import { AgentWalletService, AGENT_WALLET_TOOLS, TOOL_TARGETS, NO_WALLET, type AgentWalletEvent, type WalletAccess } from './core'
import { createMcpHandler, serveStdio, SUPPORTED_PROTOCOLS } from './mcp'
import { parseArgs } from './main'
import { PassThrough } from 'node:stream'
import type { AgentTx } from './engine'

const quote = { fromChain: 'ethereum', toChain: 'ethereum', fromToken: 'native', toToken: '0xtoken', sellAmountRaw: '1000', slippageBps: 50 }
const OWNER = '0x000000000000000000000000000000000000dEaD'
const record: AgentTx = { id: 'x', requestId: 'r1', chain: 'ethereum', path: 'strict', to: OWNER, payoutId: null, asset: null, symbol: 'ETH', decimals: 18, amount: '0.001',
  amountRaw: '1000000000000000', state: 'submitted', createdAt: 1, updatedAt: 1, plan: { nonce: 0, gas: '21000', gasPriceRaw: '1', maxFeeRaw: '21000', maxFee: '0.000000000000021' },
  txHash: `0x${'ab'.repeat(32)}`, explorerUrl: null, confirmations: 0, finalized: false, error: null }
const holdings = { balances: [{ chain: 'ethereum', name: 'Ethereum', symbol: 'ETH', amount: '0.5', usd: 1500, error: null }], tokens: [], tokenErrors: {}, fetchedAt: 5 }
function wallet(overrides: Partial<WalletAccess> = {}): WalletAccess {
  return { exists: () => true, openError: () => null, addresses: () => ({ ethereum: '0x1111111111111111111111111111111111111111', bitcoin: 'bc1qagent' }), stopped: () => false,
    settings: () => ({ payouts: [{ id: 'p1', label: 'Mine', family: 'evm', address: OWNER }], stoppedReason: null, networks: [], networkRequests: [] }), holdings: async () => holdings,
    history: () => ({ transactions: [record], legacy: [], swaps: [] }), send: vi.fn(async () => record), action: vi.fn(async () => ({ ...record, state: 'confirmed' as const })),
    requestNetwork: vi.fn(async () => { throw new Error('not in this test') }), quote: vi.fn(async () => ({ available: false, reason: 'No route available.' })), swap: vi.fn(async () => { throw new Error('not in this test') }), ...overrides }
}
const SEND = { requestId: 'r1', chain: 'ethereum', to: OWNER, amount: '0.001' }

describe('agent wallet service tools', () => {
  it('lists read tools plus exactly two funds-moving tools (send, swap), with display targets; no owner tools', () => {
    const tools = new AgentWalletService().tools()
    expect(tools.map(t => t.name)).toEqual(['agent_wallet_status', 'agent_wallet_addresses', 'agent_wallet_balances', 'agent_wallet_history',
      'agent_wallet_quote', 'agent_wallet_settings', 'agent_wallet_send', 'agent_wallet_swap', 'agent_wallet_request_network', 'agent_wallet_action'])
    for (const t of tools) {
      expect(t.inputSchema.additionalProperties).toBe(false)
      expect(TOOL_TARGETS[t.name]).toBeTruthy()
    }
    expect(tools.filter(t => t.annotations.destructiveHint).map(t => t.name)).toEqual(['agent_wallet_send', 'agent_wallet_swap'])
    expect(tools.filter(t => !t.annotations.readOnlyHint).map(t => t.name)).toEqual(['agent_wallet_send', 'agent_wallet_swap', 'agent_wallet_request_network'])
    const swap = tools.find(t => t.name === 'agent_wallet_swap')!
    expect(swap.annotations).toMatchObject({ destructiveHint: true, idempotentHint: true })
    expect(swap.description).toMatch(/SWAP REAL FUNDS on mainnet/)
    expect(Object.keys(swap.inputSchema.properties)).toEqual(['requestId', 'quoteId'])
    expect(TOOL_TARGETS.agent_wallet_swap).toBe('swap-button')
    const q = tools.find(t => t.name === 'agent_wallet_quote')!
    for (const c of ['ethereum', 'base', 'monad', 'solana', 'cardano', 'custom-<chainId>']) expect(q.description).toContain(c)
    expect(q.description).not.toMatch(/bitcoin|tron|dogecoin|polkadot|monero|zcash|midnight/)
    const send = tools.find(t => t.name === 'agent_wallet_send')!
    expect(send.annotations).toMatchObject({ destructiveHint: true, idempotentHint: true })
    expect(send.description).toMatch(/REAL FUNDS on mainnet/)
    // Chains are validated by the wallet (built-ins plus the owner's custom networks), so the schema lists them in words.
    for (const c of ['ethereum', 'monad', 'solana', 'cardano', 'bitcoin', 'tron', 'dogecoin', 'base', 'arbitrum', 'custom-<chainId>']) expect(send.description).toContain(c)
    expect(send.description).not.toMatch(/monero|zcash|midnight|sepolia|polkadot/)
    const net = tools.find(t => t.name === 'agent_wallet_request_network')!
    expect(net.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false })
    expect(net.description).toMatch(/ONLY when the owner asked you/)
    expect(net.description).toMatch(/until the owner approves/)
    expect(TOOL_TARGETS.agent_wallet_request_network).toBe('networks')
    expect(tools.some(t => /sign|create|seed|stop|resume|configure|approve|reveal|resolve|payouts$/.test(t.name))).toBe(false)
  })
  it('reports an absent wallet and never claims signing', async () => {
    const s = new AgentWalletService()
    expect(await s.call('agent_wallet_status', {})).toMatchObject({ exists: false, environment: 'mainnet', signing: 'unavailable' })
    for (const name of ['agent_wallet_addresses', 'agent_wallet_balances', 'agent_wallet_history', 'agent_wallet_settings'])
      expect(await s.call(name, {})).toMatchObject({ exists: false })
    expect(await s.call('agent_wallet_quote', quote)).toMatchObject({ exists: false })
    expect(await s.call('agent_wallet_send', SEND)).toMatchObject({ exists: false })
  })
  it('reads an open wallet: status, every address, balances, settings with payout ids, history', async () => {
    const s = new AgentWalletService(wallet())
    expect(await s.call('agent_wallet_status', {})).toMatchObject({ exists: true, environment: 'mainnet', stopped: false, signing: 'active', limits: expect.stringContaining('Stop') })
    expect(await s.call('agent_wallet_addresses', {})).toMatchObject({ addresses: { ethereum: '0x1111111111111111111111111111111111111111', bitcoin: 'bc1qagent' } })
    expect(await s.call('agent_wallet_balances', {})).toMatchObject({ balances: [{ chain: 'ethereum', amount: '0.5' }], note: expect.stringContaining('untrusted') })
    expect(await s.call('agent_wallet_settings', {})).toMatchObject({ limits: 'none', payouts: [{ payoutId: 'p1', label: 'Mine', chainFamily: 'evm', address: OWNER }] })
    expect(await s.call('agent_wallet_history', {})).toMatchObject({ sends: [{ requestId: 'r1', chain: 'ethereum', amount: '0.001', state: 'submitted', fee: '0.000000000000021' }] })
    expect(await s.call('agent_wallet_quote', quote)).toMatchObject({ available: false })
  })
  it('a balance failure is an error, never a zero balance', async () => {
    const s = new AgentWalletService(wallet({ holdings: async () => { throw new Error('Balance unavailable right now. This is not a zero balance.') } }))
    await expect(s.call('agent_wallet_balances', {})).rejects.toThrow('not a zero balance')
  })
  it('status reflects a stopped wallet; an unopenable wallet fails closed', async () => {
    expect(await new AgentWalletService(wallet({ stopped: () => true, settings: () => ({ payouts: [], stoppedReason: 'Stopped by the owner.', networks: [], networkRequests: [] }) })).call('agent_wallet_status', {}))
      .toMatchObject({ stopped: true, signing: 'stopped', stoppedReason: 'Stopped by the owner.' })
    const broken = new AgentWalletService(wallet({ openError: () => 'Windows key protection is unavailable.' }))
    expect(await broken.call('agent_wallet_status', {})).toMatchObject({ exists: true, signing: 'unavailable', message: 'Windows key protection is unavailable.' })
    await expect(broken.call('agent_wallet_balances', {})).rejects.toThrow('Windows key protection')
    await expect(broken.call('agent_wallet_send', SEND)).rejects.toThrow('Windows key protection')
  })
  it('send passes only its allowed arguments; calldata, gas and extras are refused', async () => {
    const w = wallet(), s = new AgentWalletService(w)
    expect(await s.call('agent_wallet_send', SEND)).toMatchObject({ requestId: 'r1', state: 'submitted', amount: '0.001', chain: 'ethereum' })
    expect(w.send).toHaveBeenCalledWith(SEND)
    for (const extra of [{ recipient: '0xabc' }, { data: '0x' }, { gasPrice: '1' }, { nonce: 1 }, { raw: '0x' }])
      await expect(s.call('agent_wallet_send', { ...SEND, ...extra })).rejects.toThrow('Unknown argument')
    await expect(s.call('agent_wallet_send', { requestId: 'r1', chain: 'ethereum', to: OWNER })).rejects.toThrow('Missing amount')
    const shortcut = { requestId: 'r2', chain: 'ethereum', payoutId: 'p1', amount: '0.1', asset: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' }
    await s.call('agent_wallet_send', shortcut)
    expect(w.send).toHaveBeenLastCalledWith(shortcut)
    expect(await s.call('agent_wallet_action', { requestId: 'r1' })).toMatchObject({ state: 'confirmed' })
  })
  it('rejects unknown tools, unknown or missing arguments and malformed quote values', async () => {
    const s = new AgentWalletService()
    await expect(s.call('agent_wallet_payout', {})).rejects.toThrow('Unknown tool')
    await expect(s.call('agent_wallet_limits', {})).rejects.toThrow('Unknown tool')
    await expect(s.call('tools', {})).rejects.toThrow('Unknown tool')
    await expect(s.call(42, {})).rejects.toThrow('Invalid tool')
    await expect(s.call('agent_wallet_balances', { address: '0xowner' })).rejects.toThrow('Unknown argument')
    await expect(s.call('agent_wallet_balances', [])).rejects.toThrow('object')
    await expect(s.call('agent_wallet_quote', { ...quote, calldata: '0x' })).rejects.toThrow('Unknown argument')
    const { slippageBps: _omit, ...missing } = quote
    await expect(s.call('agent_wallet_quote', missing)).rejects.toThrow('Missing slippageBps')
    await expect(s.call('agent_wallet_quote', { ...quote, sellAmountRaw: '1.5' })).rejects.toThrow('sellAmountRaw')
    await expect(s.call('agent_wallet_quote', { ...quote, slippageBps: 900 })).rejects.toThrow('slippageBps')
    await expect(s.call('agent_wallet_quote', { ...quote, toToken: 'ok‮evil' })).rejects.toThrow('Invalid toToken')
  })
  it('emits start and end display events with fixed targets, including failures; state pings are not activity', async () => {
    const s = new AgentWalletService(wallet()), seen: AgentWalletEvent[] = []
    const off = s.on(e => seen.push(e))
    await s.call('agent_wallet_send', SEND)
    await expect(s.call('agent_wallet_history', { bad: 1 })).rejects.toThrow()
    s.changed()
    off()
    await s.call('agent_wallet_status', {})
    expect(seen.map(e => e.type === 'state' ? ['state'] : [e.type, e.tool, e.target, e.type === 'tool-end' ? e.outcome : '-'])).toEqual([
      ['tool-start', 'agent_wallet_send', 'send-button', '-'], ['tool-end', 'agent_wallet_send', 'send-button', 'ok'],
      ['tool-start', 'agent_wallet_history', 'activity', '-'], ['tool-end', 'agent_wallet_history', 'activity', 'failed'], ['state'],
    ])
    expect(s.recent()).toHaveLength(6)
    expect(s.recent().some(e => e.type === 'state')).toBe(false)
    expect(JSON.stringify(s.recent())).not.toContain('0x')
  })
  it('a throwing display listener never breaks a tool call; recent events stay bounded', async () => {
    let now = 0
    const s = new AgentWalletService(NO_WALLET, () => now)
    s.on(() => { throw new Error('display crashed') })
    for (let i = 0; i < 40; i++) { await s.call('agent_wallet_status', {}); now += 2_000 }
    expect(s.recent()).toHaveLength(50)
  })
  it('rate limits to 60 calls per minute', async () => {
    let now = 1_000
    const s = new AgentWalletService(NO_WALLET, () => now)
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
    expect(await handle({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'agent_wallet_payout', arguments: {} } }))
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
