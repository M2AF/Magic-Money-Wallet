import { describe, it, expect, vi, afterEach } from 'vitest'
import { connect, type Socket } from 'node:net'
import { randomBytes, randomUUID } from 'node:crypto'
import { frameMac, hostProofs, startHostServer, type HostHandler, type HostServer } from './host'
import { DappError } from './dapp'

let server: HostServer | null = null
afterEach(async () => { await server?.close(); server = null })

/** A minimal host side of protocol v1 (Nebula's client implements the same). */
async function host(pipe: string, key: string, opts: { launchId?: string; badProof?: boolean; onCheck?: (body: Record<string, unknown>) => boolean } = {}) {
  const socket: Socket = connect(pipe)
  socket.setEncoding('utf8')
  const launchId = opts.launchId ?? randomUUID(), hn = randomBytes(32).toString('hex')
  let buffer = '', session: Buffer | null = null, outSeq = 0, inSeq = 0
  const results = new Map<string, (v: Record<string, unknown>) => void>()
  const frames: Record<string, unknown>[] = []
  let ready: (ok: boolean) => void
  const handshake = new Promise<boolean>(r => { ready = r })
  const closed = new Promise<void>(r => socket.on('close', () => { r(); ready(false) }))
  const send = (body: Record<string, unknown>, tamper = false, seq = ++outSeq) => {
    const text = JSON.stringify(body)
    socket.write(`${JSON.stringify({ seq, body: text, mac: tamper ? '0'.repeat(64) : frameMac(session!, 'h2s', seq, text) })}\n`)
  }
  let sn = ''
  socket.on('data', (chunk: string) => {
    buffer += chunk
    let at: number
    while ((at = buffer.indexOf('\n')) >= 0) {
      const frame = JSON.parse(buffer.slice(0, at)); buffer = buffer.slice(at + 1)
      if (frame.t === 'hello') {
        sn = frame.sn
        const p = hostProofs(key, sn, hn, launchId)
        socket.write(`${JSON.stringify({ t: 'auth', hn, launchId, proof: opts.badProof ? '0'.repeat(64) : p.host })}\n`)
      } else if (frame.t === 'ready') {
        const p = hostProofs(key, sn, hn, launchId)
        session = p.session
        ready(frame.proof === p.service)
      } else {
        expect(frame.seq).toBe(++inSeq)
        expect(frame.mac).toBe(frameMac(session!, 's2h', frame.seq, frame.body))
        const body = JSON.parse(frame.body)
        frames.push(body)
        if (body.t === 'check') send({ t: 'current', checkId: body.checkId, current: opts.onCheck ? opts.onCheck(body) : true })
        if (body.t === 'result') results.get(body.requestId)?.(body)
      }
    }
  })
  const request = (r: Record<string, unknown>) => new Promise<Record<string, unknown>>(resolve => { results.set(String(r.requestId), resolve); send({ t: 'request', request: r }) })
  return { socket, launchId, handshake, closed, send, request, frames }
}

const echo = (): HostHandler & { calls: Array<{ request: unknown; launchId: string }> } => {
  const calls: Array<{ request: unknown; launchId: string }> = []
  return {
    calls,
    revokeAll: vi.fn(),
    async handle(request, launchId, life) {
      calls.push({ request, launchId })
      const r = request as Record<string, unknown>
      if (r.method === 'wait') {
        return new Promise((resolve, reject) => {
          life.signal.addEventListener('abort', () => reject(new DappError(4100, 'cancelled')))
          setTimeout(() => resolve('late'), 5_000)
        })
      }
      if (r.method === 'check') return (await life.isCurrent()) ? 'current' : 'stale'
      if (r.method === 'fail') throw new DappError(4001, 'no')
      return { echoed: r.method }
    },
  }
}

describe('agent wallet host channel', () => {
  it('mutual handshake, MAC-bound frames, the session launchId reaches the handler, errors keep their codes', async () => {
    const handler = echo()
    server = await startHostServer(handler)
    expect(JSON.parse(server.line())).toEqual({ agentWallet: 'host', pipe: server.pipe, key: server.key })
    const h = await host(server.pipe, server.key)
    expect(await h.handshake).toBe(true)
    expect(await h.request({ requestId: 'r1', method: 'ping' })).toMatchObject({ ok: true, result: { echoed: 'ping' } })
    expect(handler.calls[0].launchId).toBe(h.launchId)
    expect(await h.request({ requestId: 'r2', method: 'fail' })).toMatchObject({ ok: false, error: { code: 4001, message: 'no' } })
    expect(await h.request({ requestId: 'r3', method: 'check' })).toMatchObject({ result: 'current' })
    expect(h.frames.some(f => f.t === 'check' && f.requestId === 'r3')).toBe(true)
    h.socket.destroy()
  })

  it('refuses a host without the key, a forged frame and a replayed sequence number', async () => {
    const handler = echo()
    server = await startHostServer(handler)
    const wrongKey = await host(server.pipe, randomBytes(32).toString('hex'))
    expect(await wrongKey.handshake).toBe(false)
    const badProof = await host(server.pipe, server.key, { badProof: true })
    expect(await badProof.handshake).toBe(false)
    const forged = await host(server.pipe, server.key)
    expect(await forged.handshake).toBe(true)
    forged.send({ t: 'request', request: { requestId: 'x', method: 'ping' } }, true)
    await forged.closed
    const replay = await host(server.pipe, server.key)
    expect(await replay.handshake).toBe(true)
    replay.send({ t: 'request', request: { requestId: 'a', method: 'ping' } }, false, 1)
    replay.send({ t: 'request', request: { requestId: 'b', method: 'ping' } }, false, 1)
    await replay.closed
    expect(handler.calls.map(c => (c.request as { requestId: string }).requestId)).toEqual(['a'])
  })

  it('cancel aborts the request; a stale document check answers false; a newer host ends the older session', async () => {
    const handler = echo()
    server = await startHostServer(handler)
    const h = await host(server.pipe, server.key, { onCheck: () => false })
    await h.handshake
    expect(await h.request({ requestId: 's', method: 'check' })).toMatchObject({ result: 'stale' })
    const pending = h.request({ requestId: 'w', method: 'wait' })
    await new Promise(r => setTimeout(r, 50))
    h.send({ t: 'cancel', requestId: 'w' })
    expect(await pending).toMatchObject({ ok: false, error: { code: 4100 } })
    const next = await host(server.pipe, server.key)
    expect(await next.handshake).toBe(true)
    await h.closed
    expect(handler.revokeAll).toHaveBeenCalled()
    expect(await next.request({ requestId: 'n', method: 'ping' })).toMatchObject({ ok: true })
    next.socket.destroy()
  })

  it('closing the host connection aborts its in-flight requests', async () => {
    const handler = echo()
    let aborted = false
    handler.handle = async (_r, _l, life) => new Promise(resolve => { life.signal.addEventListener('abort', () => { aborted = true; resolve(null) }) })
    server = await startHostServer(handler)
    const h = await host(server.pipe, server.key)
    await h.handshake
    void h.request({ requestId: 'z', method: 'x' })
    await new Promise(r => setTimeout(r, 50))
    h.socket.destroy()
    await new Promise(r => setTimeout(r, 50))
    expect(aborted).toBe(true)
  })
})
