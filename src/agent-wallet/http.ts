/**
 * Local page server: 127.0.0.1 only, ephemeral port, per-launch path token,
 * exact Host, no CORS, browser cross-site requests rejected, GET only.
 * Mirrors the rules of src/main/agent-access-http.ts.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import type { AgentWalletService } from './core'
import { parseTheme, renderPage } from './page'

export interface PageServer { url: string; port: number; close(): Promise<void> }
const MAX_STREAMS = 4

export async function startPageServer(service: AgentWalletService, options: { port?: number; token?: string } = {}): Promise<PageServer> {
  const token = options.token ?? randomBytes(24).toString('hex')
  if (!/^[a-f0-9]{32,128}$/.test(token)) throw new Error('Invalid page token.')
  const tokenBytes = Buffer.from(token)
  const streams = new Set<ServerResponse>()
  let port = 0

  const deny = (res: ServerResponse, status: number) => { res.writeHead(status, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }); res.end() }
  const tokenMatches = (candidate: string) => {
    const bytes = Buffer.from(candidate)
    return bytes.length === tokenBytes.length && timingSafeEqual(bytes, tokenBytes)
  }

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.headers.host !== `127.0.0.1:${port}`) return deny(res, 421)
    const origin = req.headers.origin
    if ((origin !== undefined && origin !== `http://127.0.0.1:${port}`) || req.headers['sec-fetch-site'] === 'cross-site') return deny(res, 403)
    if (req.method !== 'GET') return deny(res, 405)
    let url: URL
    try { url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`) } catch { return deny(res, 400) }
    const [, first, rest = '', ...extra] = url.pathname.split('/')
    if (!first || extra.length || !tokenMatches(first)) return deny(res, 404)
    const base = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' }
    if (rest === '') {
      const nonce = randomBytes(16).toString('base64')
      res.writeHead(200, { ...base, 'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'` })
      return res.end(renderPage(nonce, parseTheme(url.searchParams)))
    }
    if (rest === 'state') {
      res.writeHead(200, { ...base, 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ status: service.status(), recent: service.recent() }))
    }
    if (rest === 'events') {
      if (streams.size >= MAX_STREAMS) return deny(res, 429)
      res.writeHead(200, { ...base, 'Content-Type': 'text/event-stream', Connection: 'keep-alive' })
      res.write(': connected\n\n')
      streams.add(res)
      const unsubscribe = service.on(event => { res.write(`data: ${JSON.stringify(event)}\n\n`) })
      const heartbeat = setInterval(() => res.write(': ping\n\n'), 15_000)
      const end = () => { clearInterval(heartbeat); unsubscribe(); streams.delete(res) }
      req.on('close', end); res.on('error', end)
      return
    }
    return deny(res, 404)
  })
  server.headersTimeout = 10_000
  server.requestTimeout = 15_000
  server.maxConnections = 16

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port ?? 0, '127.0.0.1', () => { server.off('error', reject); resolve() })
  })
  port = (server.address() as AddressInfo).port
  return {
    url: `http://127.0.0.1:${port}/${token}/`,
    port,
    close: () => new Promise<void>(resolve => {
      for (const res of streams) res.end()
      streams.clear()
      server.close(() => resolve())
      server.closeAllConnections?.()
    }),
  }
}
