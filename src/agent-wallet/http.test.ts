import { describe, it, expect, afterEach } from 'vitest'
import { request } from 'node:http'
import { AgentWalletService } from './core'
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
    for (const target of ['status', 'addresses', 'balances', 'swap-panel', 'limits', 'activity'])
      expect(page.body).toContain(`data-target="${target}"`)
    // Display only: every button on the page is disabled in phase 1.
    expect(page.body.match(/<button[^>]*>/g)?.every(b => b.includes('disabled'))).toBe(true)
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
    const page = await get(server.port, `/${token}/?bg=%23101014&fg=%3C/style%3E`)
    expect(page.body).toContain('--bg:#101014;')
    expect(page.body).not.toContain('--fg:</style>')
    expect(page.body.match(/<\/style>/g)).toHaveLength(1)
  })
})
