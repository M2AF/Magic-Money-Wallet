/**
 * Host channel (revision 4 phase 3): the only way Nebula's main process reaches
 * the dApp service. Not MCP (Gemma's tools), not the 127.0.0.1 page (a browser
 * can reach loopback HTTP): a named pipe (Windows) / Unix socket that a web page
 * cannot open, authenticated with a per-launch key.
 *
 * The key (32 random bytes) and the pipe name are printed once on stderr, which
 * only Nebula's main process reads (it redacts the line like the page URL):
 *   {"agentWallet":"host","pipe":"\\\\.\\pipe\\nebula-agent-wallet-<hex>","key":"<64 hex>"}
 *
 * Protocol v1, newline-delimited JSON:
 *   S→H {"t":"hello","v":1,"sn":<32-byte hex nonce>}
 *   H→S {"t":"auth","hn":<nonce>,"launchId":<uuid>,"proof":HMAC(key,"nebula-agent-wallet/host/v1|"+sn+"|"+hn+"|"+launchId)}
 *   S→H {"t":"ready","proof":HMAC(key,"nebula-agent-wallet/service/v1|"+sn+"|"+hn+"|"+launchId)}
 * Mutual proof, so a squatting pipe instance can neither impersonate the service
 * nor reuse a host proof (fresh nonces both ways). Then every frame is
 *   {"seq":n,"body":"<json text>","mac":HMAC(session,dir+"|"+seq+"|"+body)}
 * with session = HMAC(key,"nebula-agent-wallet/session/v1|"+sn+"|"+hn+"|"+launchId),
 * dir "h2s" or "s2h", seq starting at 1 and +1 per frame per direction. A relay
 * cannot inject, reorder, replay or alter frames; it can only drop them.
 * Bodies: H→S request {t,request} (the walletDappRequest contract), cancel
 * {t,requestId}, current {t,checkId,current}; S→H result {t,requestId,ok,result|error},
 * check {t,requestId,checkId} (asks the host's isCurrent before a signature).
 * One authenticated host at a time; a newer one ends the older session.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DappError, type DappLifecycle } from './dapp'

export const HOST_PROTOCOL = 1
const MAX_LINE = 256 * 1024
const HANDSHAKE_MS = 5_000
const CHECK_MS = 10_000
const MAX_ACTIVE = 32

export interface HostHandler {
  handle(request: unknown, launchId: string, life: DappLifecycle): Promise<unknown>
  revokeAll(): void
}
export interface HostServer { pipe: string; key: string; close(): Promise<void>; line(): string }

const hmac = (key: Buffer | string, text: string) => createHmac('sha256', key).update(text).digest('hex')
const equalHex = (a: unknown, b: string) => typeof a === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))
const NONCE = /^[0-9a-f]{64}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function hostProofs(key: string, sn: string, hn: string, launchId: string) {
  const k = Buffer.from(key, 'hex'), tail = `|${sn}|${hn}|${launchId}`
  return { host: hmac(k, `nebula-agent-wallet/host/v1${tail}`), service: hmac(k, `nebula-agent-wallet/service/v1${tail}`), session: Buffer.from(hmac(k, `nebula-agent-wallet/session/v1${tail}`), 'hex') }
}
export function frameMac(session: Buffer, dir: 'h2s' | 's2h', seq: number, body: string): string { return hmac(session, `${dir}|${seq}|${body}`) }

export function defaultPipeName(id = randomBytes(16).toString('hex')): string {
  return process.platform === 'win32' ? `\\\\.\\pipe\\nebula-agent-wallet-${id}` : join(tmpdir(), `nebula-agent-wallet-${id}.sock`)
}

/** Split a socket's bytes into bounded lines. Returns false (and destroys) on an oversized line. */
function lines(socket: Socket, onLine: (line: string) => void): void {
  let buffer = ''
  socket.setEncoding('utf8')
  socket.on('data', (chunk: string) => {
    buffer += chunk
    if (buffer.length > MAX_LINE && !buffer.includes('\n')) { socket.destroy(); return }
    let at: number
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at); buffer = buffer.slice(at + 1)
      if (line.length > MAX_LINE) { socket.destroy(); return }
      if (line.trim()) onLine(line)
    }
  })
}

interface Session {
  socket: Socket; launchId: string; key: Buffer; inSeq: number; outSeq: number
  active: Map<string, AbortController>; checks: Map<string, (current: boolean) => void>
}

export async function startHostServer(handler: HostHandler, options: { pipe?: string; key?: string } = {}): Promise<HostServer> {
  const key = options.key ?? randomBytes(32).toString('hex')
  const pipe = options.pipe ?? defaultPipeName()
  let session: Session | null = null
  const sockets = new Set<Socket>()

  const end = (s: Session) => {
    if (session === s) { session = null; handler.revokeAll() }
    for (const c of s.active.values()) c.abort()
    for (const resolve of s.checks.values()) resolve(false)
    s.active.clear(); s.checks.clear()
    s.socket.destroy()
  }
  const send = (s: Session, body: Record<string, unknown>) => {
    if (s.socket.destroyed) return
    const text = JSON.stringify(body), seq = ++s.outSeq
    s.socket.write(`${JSON.stringify({ seq, body: text, mac: frameMac(s.key, 's2h', seq, text) })}\n`)
  }

  const server: Server = createServer(socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => socket.destroy())
    const sn = randomBytes(32).toString('hex')
    let s: Session | null = null
    const timer = setTimeout(() => { if (!s) socket.destroy() }, HANDSHAKE_MS)
    timer.unref?.()
    socket.write(`${JSON.stringify({ t: 'hello', v: HOST_PROTOCOL, sn })}\n`)
    socket.on('close', () => { clearTimeout(timer); if (s) end(s) })
    lines(socket, line => {
      let frame: Record<string, unknown>
      try { frame = JSON.parse(line) } catch { socket.destroy(); return }
      if (!s) {
        if (frame.t !== 'auth' || typeof frame.hn !== 'string' || !NONCE.test(frame.hn) || frame.hn === sn || typeof frame.launchId !== 'string' || !UUID.test(frame.launchId)) { socket.destroy(); return }
        const proofs = hostProofs(key, sn, frame.hn, frame.launchId)
        if (!equalHex(frame.proof, proofs.host)) { socket.destroy(); return }
        clearTimeout(timer)
        if (session) end(session)
        handler.revokeAll()
        s = { socket, launchId: frame.launchId, key: proofs.session, inSeq: 0, outSeq: 0, active: new Map(), checks: new Map() }
        session = s
        socket.write(`${JSON.stringify({ t: 'ready', proof: proofs.service })}\n`)
        return
      }
      const cur = s
      // Authenticated frames only: exact next sequence number and a valid MAC, else the session ends.
      if (typeof frame.seq !== 'number' || frame.seq !== cur.inSeq + 1 || typeof frame.body !== 'string' || !equalHex(frame.mac, frameMac(cur.key, 'h2s', frame.seq, frame.body))) { end(cur); return }
      cur.inSeq = frame.seq
      let body: Record<string, unknown>
      try { body = JSON.parse(frame.body) } catch { end(cur); return }
      if (body.t === 'cancel' && typeof body.requestId === 'string') { cur.active.get(body.requestId)?.abort(); return }
      if (body.t === 'current' && typeof body.checkId === 'string') {
        const resolve = cur.checks.get(body.checkId)
        cur.checks.delete(body.checkId)
        resolve?.(body.current === true)
        return
      }
      if (body.t !== 'request' || !body.request || typeof body.request !== 'object') { end(cur); return }
      const requestId = String((body.request as Record<string, unknown>).requestId ?? '')
      if (!requestId || requestId.length > 64) { end(cur); return }
      if (cur.active.has(requestId) || cur.active.size >= MAX_ACTIVE) {
        send(cur, { t: 'result', requestId, ok: false, error: { code: 4100, message: cur.active.has(requestId) ? 'Duplicate request in flight.' : 'Too many wallet requests.' } })
        return
      }
      const controller = new AbortController()
      cur.active.set(requestId, controller)
      const isCurrent = () => new Promise<boolean>(resolve => {
        if (controller.signal.aborted || session !== cur) { resolve(false); return }
        const checkId = randomBytes(12).toString('hex')
        const t = setTimeout(() => { cur.checks.delete(checkId); resolve(false) }, CHECK_MS)
        cur.checks.set(checkId, current => { clearTimeout(t); resolve(current && !controller.signal.aborted) })
        send(cur, { t: 'check', requestId, checkId })
      })
      let outcome: Promise<unknown>
      try { outcome = handler.handle(body.request, cur.launchId, { signal: controller.signal, isCurrent }) } catch (error) { outcome = Promise.reject(error) }
      outcome.then(
        result => send(cur, { t: 'result', requestId, ok: true, result: result === undefined ? null : result }),
        error => send(cur, { t: 'result', requestId, ok: false, error: wireError(error) }),
      ).finally(() => cur.active.delete(requestId))
    })
  })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(pipe, () => { server.off('error', reject); resolve() }) })
  return {
    pipe, key,
    line: () => JSON.stringify({ agentWallet: 'host', pipe, key }),
    close: () => new Promise<void>(resolve => {
      if (session) end(session)
      for (const socket of sockets) socket.destroy()
      server.close(() => resolve())
    }),
  }
}

function wireError(error: unknown): { code: number; message: string } {
  if (error instanceof DappError) return { code: error.code, message: error.message.slice(0, 300) }
  const m = error instanceof Error && error.message.length <= 200 ? error.message : 'Agent Wallet request failed.'
  return { code: -32603, message: m }
}
