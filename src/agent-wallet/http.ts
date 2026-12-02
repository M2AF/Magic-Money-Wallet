/**
 * Local page server: 127.0.0.1 only, ephemeral port, per-launch path token,
 * exact Host, no CORS, browser cross-site requests rejected.
 * Mirrors the rules of src/main/agent-access-http.ts.
 *
 * GET  {token}/            page
 * GET  {token}/state       status, recent tool events, owner view
 * GET  {token}/holdings    balances and tokens on every agent chain
 * GET  {token}/events      SSE display events
 * POST {token}/owner/{setup|payouts|stop|resume|reveal|resolve}
 *      Same-origin JSON only (Origin must equal this page's origin), 8KB max.
 *      Every action except stop requires the owner passphrase.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import type { AgentWalletService } from './core'
import type { OwnerControls } from './runtime'
import { parseTheme, renderPage } from './page'

export interface PageServer { url: string; port: number; close(): Promise<void> }
const MAX_STREAMS = 4
const MAX_BODY = 8192
const OWNER_ACTIONS = ['setup', 'payouts', 'stop', 'resume', 'reveal', 'resolve', 'network', 'restore', 'replace'] as const

export async function startPageServer(service: AgentWalletService, options: { port?: number; token?: string; owner?: OwnerControls } = {}): Promise<PageServer> {
  const token = options.token ?? randomBytes(24).toString('hex')
  if (!/^[a-f0-9]{32,128}$/.test(token)) throw new Error('Invalid page token.')
  const tokenBytes = Buffer.from(token)
  const streams = new Set<ServerResponse>()
  const owner = options.owner
  let port = 0

  const base = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' }
  const deny = (res: ServerResponse, status: number) => { res.writeHead(status, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }); res.end() }
  const json = (res: ServerResponse, status: number, value: unknown) => { res.writeHead(status, { ...base, 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)) }
  const tokenMatches = (candidate: string) => {
    const bytes = Buffer.from(candidate)
    return bytes.length === tokenBytes.length && timingSafeEqual(bytes, tokenBytes)
  }
  const readBody = (req: IncomingMessage) => new Promise<unknown>((resolve, reject) => {
    const chunks: Buffer[] = []; let size = 0
    // Over the limit: keep draining (bounded by requestTimeout) so the client gets a clear 400.
    req.on('data', (c: Buffer) => { size += c.length; if (size <= MAX_BODY) chunks.push(c) })
    req.on('end', () => {
      if (size > MAX_BODY) { chunks.forEach(c => c.fill(0)); reject(new Error('Request too large.')); return }
      const text = Buffer.concat(chunks).toString('utf8'); chunks.forEach(c => c.fill(0))
      try { resolve(text ? JSON.parse(text) : {}) } catch { reject(new Error('Invalid JSON.')) }
    })
    req.on('error', reject)
  })

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.headers.host !== `127.0.0.1:${port}`) return deny(res, 421)
    const origin = req.headers.origin
    if ((origin !== undefined && origin !== `http://127.0.0.1:${port}`) || req.headers['sec-fetch-site'] === 'cross-site') return deny(res, 403)
    let url: URL
    try { url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`) } catch { return deny(res, 400) }
    const [, first, rest = '', action, ...extra] = url.pathname.split('/')
    if (!first || extra.length || !tokenMatches(first)) return deny(res, 404)

    if (req.method === 'POST') {
      if (rest !== 'owner') return deny(res, 405)
      if (!owner || !OWNER_ACTIONS.includes(action as typeof OWNER_ACTIONS[number])) return deny(res, 404)
      // A same-origin fetch always carries Origin on POST; requiring it blocks forms and other pages.
      if (origin !== `http://127.0.0.1:${port}` || !/^application\/json\b/.test(req.headers['content-type'] ?? '')) return deny(res, 403)
      void readBody(req).then(async body => {
        const result = action === 'setup' ? await owner.setup(body)
          : action === 'payouts' ? await owner.payouts(body)
          : action === 'resolve' ? await owner.resolve(body)
          : action === 'resume' ? await owner.resume(body)
          : action === 'reveal' ? await owner.reveal(body)
          : action === 'network' ? await owner.network(body)
          : action === 'restore' ? await owner.restore(body)
          : action === 'replace' ? await owner.replace(body)
          : owner.stop()
        json(res, 200, { ok: true, result: result ?? null })
      }).catch((error: unknown) => {
        // Errors are fixed strings written in this add-on; never echo request bodies.
        json(res, 400, { ok: false, error: error instanceof Error && error.message.length <= 200 ? error.message : 'Request failed.' })
      })
      return
    }
    if (req.method !== 'GET') return deny(res, 405)
    if (action !== undefined) return deny(res, 404)
    if (rest === '') {
      const nonce = randomBytes(16).toString('base64')
      res.writeHead(200, { ...base, 'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'` })
      return res.end(renderPage(nonce, parseTheme(url.searchParams), !!owner))
    }
    if (rest === 'state') return json(res, 200, { status: service.status(), recent: service.recent(), owner: owner?.view() ?? null })
    if (rest === 'holdings') {
      if (!owner) return deny(res, 404)
      void owner.holdings().then(value => json(res, 200, { ok: true, ...value }), () => json(res, 200, { ok: false, error: 'Balances unavailable right now.' }))
      return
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
