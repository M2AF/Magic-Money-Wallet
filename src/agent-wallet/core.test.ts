import { describe, it, expect, vi } from 'vitest'
import { AgentWalletService, AGENT_WALLET_TOOLS, TOOL_TARGETS, PROPOSED_LIMITS, NO_WALLET, type AgentWalletEvent, type WalletAccess } from './core'
import { createMcpHandler, serveStdio, SUPPORTED_PROTOCOLS } from './mcp'
import { parseArgs } from './main'
import { PassThrough } from 'node:stream'
import type { PayoutTx, WalletConfig } from './payout'

const quote = { fromChain: 'sepolia', toChain: 'sepolia', fromToken: 'native', toToken: '0xtoken', sellAmountRaw: '1000', slippageBps: 50 }
const config: WalletConfig = { chainId: 11155111, configured: true, payouts: [{ id: 'p1', label: 'Mine', address: '0x000000000000000000000000000000000000dEaD' }],
  perSendRaw: '10000000000000000', dailyRaw: '30000000000000000', totalRaw: '100000000000000000', maxFeeRaw: '1000000000000000', stopped: false, stoppedReason: null }
const record: PayoutTx = { id: 'x', requestId: 'r1', payoutId: 'p1', to: config.payouts[0].address, valueRaw: '1000000000000000', chainId: 11155111, state: 'submitted',
  createdAt: 1, updatedAt: 1, reservedAt: 1, plan: { nonce: 0, gas: '21000', gasPriceRaw: '1', maxFeeRaw: '21000', totalRaw: '1000000000021000' },
  txHash: `0x${'ab'.repeat(32)}`, explorerUrl: null, confirmations: 0, finalized: false, error: null }
function wallet(overrides: Partial<WalletAccess> = {}): WalletAccess {
  return { exists: () => true, openError: () => null, address: () => '0x1111111111111111111111111111111111111111', stopped: () => false, config: () => config,
    remaining: () => ({ dailyRaw: '20000000000000000', totalRaw: '90000000000000000' }), balance: async () => '500000000000000000', history: () => [record],
    payout: vi.fn(async () => record), action: vi.fn(async () => ({ ...record, state: 'confirmed' as const })), ...overrides }
}

describe('agent wallet service tools', () => {
  it('lists read tools plus exactly one funds-moving tool (payout), with display targets; no owner tools', () => {
    const tools = new AgentWalletService().tools()
    expect(tools.map(t => t.name)).toEqual(['agent_wallet_status', 'agent_wallet_addresses', 'agent_wallet_balances', 'agent_wallet_history',
      'agent_wallet_quote', 'agent_wallet_limits', 'agent_wallet_payout', 'agent_wallet_action'])
    for (const t of tools) {
      expect(t.inputSchema.additionalProperties).toBe(false)
      expect(TOOL_TARGETS[t.name]).toBeTruthy()
    }
    expect(tools.filter(t => !t.annotations.readOnlyHint).map(t => t.name)).toEqual(['agent_wallet_payout'])
    expect(tools.find(t => t.name === 'agent_wallet_payout')?.annotations).toMatchObject({ destructiveHint: true, idempotentHint: true })
    expect(tools.some(t => /swap$|send|sign|create|seed|stop|resume|configure|approve|reveal/.test(t.name))).toBe(false)
  })
  it('reports an absent wallet and never claims signing', async () => {
    const s = new AgentWalletService()
    expect(await s.call('agent_wallet_status', {})).toMatchObject({ exists: false, environment: 'testnet', signing: 'unavailable' })
    for (const name of ['agent_wallet_addresses', 'agent_wallet_balances', 'agent_wallet_history'])
      expect(await s.call(name, {})).toMatchObject({ exists: false })
    expect(await s.call('agent_wallet_quote', quote)).toMatchObject({ exists: false })
    expect(await s.call('agent_wallet_payout', { requestId: 'r', chain: 'sepolia', payoutId: 'p1', amount: '0.001' })).toMatchObject({ exists: false })
  })
  it('returns proposed limits as inactive defaults that a result cannot mutate', async () => {
    const s = new AgentWalletService()
    const limits = await s.call('agent_wallet_limits', {}) as { active: boolean; proposedDefaults: { chains: string[]; mainnet: boolean } }
    expect(limits.active).toBe(false)
    expect(limits.proposedDefaults).toMatchObject({ perTradePercentOfFunded: 10, dailyPercentOfFunded: 30, drawdownStopPercent: 20, mainnet: false })
    limits.proposedDefaults.chains.push('ethereum')
    expect(PROPOSED_LIMITS.chains).not.toContain('ethereum')
  })
  it('reads a configured wallet: status, address, balance, limits with payout ids, history', async () => {
    const s = new AgentWalletService(wallet())
    expect(await s.call('agent_wallet_status', {})).toMatchObject({ exists: true, chain: 'sepolia', stopped: false, signing: 'payouts-within-limits' })
    expect(await s.call('agent_wallet_balances', {})).toMatchObject({ balances: [{ chain: 'sepolia', symbol: 'ETH', raw: '500000000000000000', amount: '0.5' }] })
    expect(await s.call('agent_wallet_limits', {})).toMatchObject({ active: true, perPayoutEth: '0.01', perDayEth: '0.03', totalEth: '0.1', maxFeeEth: '0.001',
      remainingTodayEth: '0.02', payouts: [{ payoutId: 'p1', label: 'Mine' }] })
    expect(await s.call('agent_wallet_history', {})).toMatchObject({ payouts: [{ requestId: 'r1', amountEth: '0.001', state: 'submitted' }] })
    expect(await s.call('agent_wallet_quote', quote)).toMatchObject({ available: false })
  })
  it('a balance failure is an error, never a zero balance', async () => {
    const s = new AgentWalletService(wallet({ balance: async () => { throw new Error('rpc down') } }))
    await expect(s.call('agent_wallet_balances', {})).rejects.toThrow('not a zero balance')
  })
  it('status reflects stopped and not-configured wallets; an unopenable wallet fails closed', async () => {
    expect(await new AgentWalletService(wallet({ stopped: () => true, config: () => ({ ...config, stopped: true, stoppedReason: 'Stopped by the owner.' }) })).call('agent_wallet_status', {}))
      .toMatchObject({ stopped: true, signing: 'stopped', stoppedReason: 'Stopped by the owner.' })
    expect(await new AgentWalletService(wallet({ config: () => ({ ...config, configured: false }) })).call('agent_wallet_status', {})).toMatchObject({ signing: 'not-configured' })
    const broken = new AgentWalletService(wallet({ openError: () => 'Windows key protection is unavailable.' }))
    expect(await broken.call('agent_wallet_status', {})).toMatchObject({ exists: true, signing: 'unavailable', message: 'Windows key protection is unavailable.' })
    await expect(broken.call('agent_wallet_balances', {})).rejects.toThrow('Windows key protection')
    await expect(broken.call('agent_wallet_payout', { requestId: 'r', chain: 'sepolia', payoutId: 'p1', amount: '0.001' })).rejects.toThrow('Windows key protection')
  })
  it('payout passes only the four allowed arguments; raw addresses, calldata and extras are refused', async () => {
    const w = wallet(), s = new AgentWalletService(w)
    const args = { requestId: 'r1', chain: 'sepolia', payoutId: 'p1', amount: '0.001' }
    expect(await s.call('agent_wallet_payout', args)).toMatchObject({ requestId: 'r1', state: 'submitted', amountEth: '0.001' })
    expect(w.payout).toHaveBeenCalledWith(args)
    for (const extra of [{ recipient: '0xabc' }, { to: '0xabc' }, { data: '0x' }, { gasPrice: '1' }])
      await expect(s.call('agent_wallet_payout', { ...args, ...extra })).rejects.toThrow('Unknown argument')
    await expect(s.call('agent_wallet_payout', { requestId: 'r1', chain: 'sepolia', amount: '0.001' })).rejects.toThrow('Missing payoutId')
    expect(await s.call('agent_wallet_action', { requestId: 'r1' })).toMatchObject({ state: 'confirmed' })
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
  it('emits start and end display events with fixed targets, including failures; state pings are not activity', async () => {
    const s = new AgentWalletService(wallet()), seen: AgentWalletEvent[] = []
    const off = s.on(e => seen.push(e))
    await s.call('agent_wallet_payout', { requestId: 'r1', chain: 'sepolia', payoutId: 'p1', amount: '0.001' })
    await expect(s.call('agent_wallet_history', { bad: 1 })).rejects.toThrow()
    s.changed()
    off()
    await s.call('agent_wallet_status', {})
    expect(seen.map(e => e.type === 'state' ? ['state'] : [e.type, e.tool, e.target, e.type === 'tool-end' ? e.outcome : '-'])).toEqual([
      ['tool-start', 'agent_wallet_payout', 'payout-button', '-'], ['tool-end', 'agent_wallet_payout', 'payout-button', 'ok'],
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
