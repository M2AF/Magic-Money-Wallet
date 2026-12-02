import { describe, it, expect, afterEach } from 'vitest'
import { request } from 'node:http'
import { Script } from 'node:vm'
import { AgentWalletService, TOOL_TARGETS } from './core'
import { startPageServer, type PageServer } from './http'
import { parseTheme } from './page'

type Reply = { status: number; headers: Record<string, string | string[] | undefined>; body: string }
function get(port: number, path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers: { Host: `127.0.0.1:${port}`, ...headers } }, res => {
      let body = ''
      res.on('data', c => { body += c }); res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }))
    })
    req.on('error', reject); req.end()
  })
}

const token = 'a'.repeat(48)
let server: PageServer | null = null
afterEach(async () => { await server?.close(); server = null })

describe('agent wallet page server', () => {
  it('binds to loopback with a path token and serves the page with a strict CSP', async () => {
    const service = new AgentWalletService()
    server = await startPageServer(service, { token })
    expect(server.url).toBe(`http://127.0.0.1:${server.port}/${token}/`)
    const page = await get(server.port, `/${token}/`)
    expect(page.status).toBe(200)
    expect(page.headers['content-security-policy']).toMatch(/default-src 'none'; script-src 'nonce-[^']+'/)
    expect(page.headers['access-control-allow-origin']).toBeUndefined()
    expect(page.headers['cache-control']).toBe('no-store')
    expect(page.body).toContain('Agent Wallet')
    for (const target of new Set(Object.values(TOOL_TARGETS)))
      expect(page.body).toContain(`data-target="${target}"`)
    // Display-only controls the cursor points at are never clickable.
    for (const target of ['swap-button', 'send-button'])
      expect(page.body).toMatch(new RegExp(`<button[^>]*disabled[^>]*data-target="${target}"`))
    // The inline script must parse (escapes inside the template string are easy to lose).
    const script = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(page.body)![1]
    expect(() => new Script(script)).not.toThrow()
    expect(script).toContain(String.raw`/^https:\/\/[a-z0-9.-]+\/[^\s"'<>]*$/i`)
  })
  it('denies wrong tokens, hosts, origins, cross-site fetches and non-GET methods', async () => {
    server = await startPageServer(new AgentWalletService(), { token })
    const p = server.port
    expect((await get(p, `/${'b'.repeat(48)}/`)).status).toBe(404)
    expect((await get(p, '/')).status).toBe(404)
    expect((await get(p, `/${token}/state/extra`)).status).toBe(404)
    expect((await get(p, `/${token}/`, { Host: `localhost:${p}` })).status).toBe(421)
    expect((await get(p, `/${token}/state`, { Origin: 'https://evil.example' })).status).toBe(403)
    expect((await get(p, `/${token}/state`, { 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403)
    expect((await get(p, `/${token}/state`, {}, 'POST')).status).toBe(405)
    expect((await get(p, `/${token}/state`, { Origin: `http://127.0.0.1:${p}` })).status).toBe(200)
  })
  it('state returns status and recent events; events stream pushes live tool calls', async () => {
    const service = new AgentWalletService()
    server = await startPageServer(service, { token })
    await service.call('agent_wallet_status', {})
    const state = JSON.parse((await get(server.port, `/${token}/state`)).body)
    expect(state.status).toMatchObject({ exists: false })
    expect(state.recent).toHaveLength(2)
    const port = server.port
    const received = await new Promise<string>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path: `/${token}/events`, headers: { Host: `127.0.0.1:${port}` } }, res => {
        expect(res.headers['content-type']).toBe('text/event-stream')
        let text = ''
        res.on('data', c => {
          text += c
          if (text.includes(': connected')) void service.call('agent_wallet_balances', {})
          if (text.includes('"tool-end"')) { req.destroy(); resolve(text) }
        })
      })
      req.on('error', e => { if ((e as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(e) }); req.end()
    })
    const events = received.split('\n').filter(l => l.startsWith('data: ')).map(l => JSON.parse(l.slice(6)))
    expect(events.map(e => [e.type, e.target])).toEqual([['tool-start', 'balances'], ['tool-end', 'balances']])
  })
  it('rejects malformed tokens and accepts only #rrggbb theme colours', async () => {
    await expect(startPageServer(new AgentWalletService(), { token: 'short' })).rejects.toThrow('token')
    expect(parseTheme(new URLSearchParams('bg=%23101014&fg=red&accent=%23abc&muted=%2399aabb;x'))).toEqual({ bg: '#101014' })
    server = await startPageServer(new AgentWalletService(), { token })
    // Nebula's colours only pick light or dark; the Magic Money palette is the page's own.
    const page = await get(server.port, `/${token}/?bg=%23101014&fg=%3C/style%3E`)
    expect(page.body).toContain('<html lang="en" data-tone="dark">')
    expect(page.body).not.toContain('</style>;')
    expect(page.body.match(/<\/style>/g)).toHaveLength(1)
    expect((await get(server.port, `/${token}/?bg=%23f4f6fa`)).body).toContain('data-tone="light"')
    expect((await get(server.port, `/${token}/`)).body).toContain('<html lang="en">')
  })
})

describe('agent wallet owner endpoints', () => {
  function post(port: number, path: string, body: string, headers: Record<string, string>): Promise<Reply> {
    return new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path, method: 'POST', headers: { Host: `127.0.0.1:${port}`, ...headers } }, res => {
        let text = ''
        res.on('data', c => { text += c }); res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text }))
      })
      req.on('error', reject); req.end(body)
    })
  }
  function fakeOwner() {
    const calls: Array<[string, unknown]> = []
    const owner = {
      view: () => ({ exists: true, address: '0xagent' }),
      holdings: async () => ({ balances: [{ chain: 'ethereum', name: 'Ethereum', symbol: 'ETH', amount: '5', usd: null, error: null }], tokens: [], tokenErrors: {}, fetchedAt: 1 }),
      setup: async (b: unknown) => { calls.push(['setup', b]); return { address: '0xagent' } },
      payouts: async (b: unknown) => { calls.push(['payouts', b]); throw new Error('Owner passphrase is incorrect.') },
      resolve: async (b: unknown) => { calls.push(['resolve', b]); return { send: null } },
      stop: () => { calls.push(['stop', null]) },
      resume: async (b: unknown) => { calls.push(['resume', b]) },
      reveal: async (b: unknown) => { calls.push(['reveal', b]); return { seed: 'seed words' } },
      network: async (b: unknown) => { calls.push(['network', b]); return { declined: true } },
      restore: async (b: unknown) => { calls.push(['restore', b]); return { address: '0x1' } },
      replace: async (b: unknown) => { calls.push(['replace', b]); return { address: '0x1', backup: 'b' } },
    }
    return { owner, calls }
  }
  it('accepts only same-origin JSON POSTs to known owner actions', async () => {
    const { owner, calls } = fakeOwner()
    server = await startPageServer(new AgentWalletService(), { token, owner })
    const p = server.port, origin = `http://127.0.0.1:${p}`
    const json = { 'Content-Type': 'application/json', Origin: origin }
    expect((await post(p, `/${token}/owner/stop`, '{}', { 'Content-Type': 'application/json' })).status).toBe(403) // no Origin
    expect((await post(p, `/${token}/owner/stop`, '{}', { 'Content-Type': 'text/plain', Origin: origin })).status).toBe(403) // form-style
    expect((await post(p, `/${token}/owner/stop`, '{}', { 'Content-Type': 'application/json', Origin: 'https://evil.example' })).status).toBe(403)
    expect((await post(p, `/${'b'.repeat(48)}/owner/stop`, '{}', json)).status).toBe(404)
    expect((await post(p, `/${token}/owner/sign`, '{}', json)).status).toBe(404)
    expect((await post(p, `/${token}/state`, '{}', json)).status).toBe(405)
    expect(calls).toEqual([])
    const stop = await post(p, `/${token}/owner/stop`, '', json)
    expect(stop.status).toBe(200); expect(JSON.parse(stop.body)).toEqual({ ok: true, result: null })
    expect(JSON.parse((await post(p, `/${token}/owner/setup`, '{"passphrase":"long enough pass"}', json)).body)).toEqual({ ok: true, result: { address: '0xagent' } })
    const bad = await post(p, `/${token}/owner/payouts`, '{"passphrase":"x"}', json)
    expect(bad.status).toBe(400); expect(JSON.parse(bad.body)).toEqual({ ok: false, error: 'Owner passphrase is incorrect.' })
    expect((await post(p, `/${token}/owner/resume`, 'not json', json)).status).toBe(400)
    expect((await post(p, `/${token}/owner/reveal`, JSON.stringify({ passphrase: 'x'.repeat(9000) }), json)).status).toBe(400)
    expect(JSON.parse((await post(p, `/${token}/owner/resolve`, '{"requestId":"r1","passphrase":"x"}', json)).body)).toEqual({ ok: true, result: { send: null } })
    expect((await post(p, `/${token}/owner/configure`, '{}', json)).status).toBe(404) // revision 3 caps form is gone
    expect(calls.map(c => c[0])).toEqual(['stop', 'setup', 'payouts', 'resolve'])
  })
  it('state includes the owner view; holdings come from the owner controls; no owner means no owner routes', async () => {
    const { owner } = fakeOwner()
    server = await startPageServer(new AgentWalletService(), { token, owner })
    expect(JSON.parse((await get(server.port, `/${token}/state`)).body).owner).toEqual({ exists: true, address: '0xagent' })
    expect(JSON.parse((await get(server.port, `/${token}/holdings`)).body)).toMatchObject({ ok: true, balances: [{ chain: 'ethereum', amount: '5' }] })
    expect((await get(server.port, `/${token}/balance`)).status).toBe(404)
    await server.close()
    server = await startPageServer(new AgentWalletService(), { token })
    expect((await get(server.port, `/${token}/holdings`)).status).toBe(404)
    const origin = `http://127.0.0.1:${server.port}`
    expect((await post(server.port, `/${token}/owner/stop`, '{}', { 'Content-Type': 'application/json', Origin: origin })).status).toBe(404)
  })
})
