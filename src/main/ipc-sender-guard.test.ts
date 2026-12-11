import { EventEmitter } from 'events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcMain } from 'electron'
import { installIpcSenderGuard, UNTRUSTED_SENDER_ERROR, _resetIpcSenderGuardForTests } from './ipc-sender-guard'
import { DAPP_PAGE_INVOKE_CHANNELS } from '../shared/dapp-page-channels'

// A minimal ipcMain double: listeners on an EventEmitter, invoke handlers in a map.
function fakeIpcMain() {
  const emitter = new EventEmitter()
  const handlers = new Map<string, (...a: unknown[]) => unknown>()
  const ipc = Object.assign(emitter, {
    handle: (ch: string, fn: (...a: unknown[]) => unknown) => { handlers.set(ch, fn) },
    handleOnce: (ch: string, fn: (...a: unknown[]) => unknown) => { handlers.set(ch, fn) },
    removeHandler: (ch: string) => { handlers.delete(ch) },
  })
  const invoke = async (ch: string, sender: unknown, ...args: unknown[]) => handlers.get(ch)!({ sender }, ...args)
  const send = (ch: string, sender: unknown, ...args: unknown[]) => {
    const event: { sender: unknown; returnValue?: unknown } = { sender }
    emitter.emit(ch, event, ...args)
    return event
  }
  return { ipc: ipc as unknown as IpcMain, invoke, send }
}

const appSession = { id: 'default' }
const dappSession = { id: 'persist:mm-dapp-browser' }
const walletWindow = { session: appSession, getURL: () => 'file:///app/renderer/index.html' }
const dappTab = { session: dappSession, getURL: () => 'https://evil.example/drain' }

describe('ipc-sender-guard', () => {
  let f: ReturnType<typeof fakeIpcMain>
  beforeEach(() => {
    _resetIpcSenderGuardForTests()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    f = fakeIpcMain()
    installIpcSenderGuard(f.ipc, (s) => !!s && s.session === appSession as unknown)
  })

  it('refuses wallet:send-evm from a dApp tab and never runs the handler', async () => {
    const send = vi.fn(() => ({ hash: '0xreal' }))
    f.ipc.handle('wallet:send-evm', send)
    await expect(f.invoke('wallet:send-evm', dappTab, 'robinhood', '0xdead', '1.0')).rejects.toThrow(UNTRUSTED_SENDER_ERROR)
    expect(send).not.toHaveBeenCalled()
  })

  it.each(['wallet:get-addresses', 'wallet:delete', 'passwords:list', 'passwords:reveal', 'swap:getQuote', 'swap:execute', 'wallet:reveal-seed', 'web3:set-chain'])(
    'refuses %s from a dApp tab', async (ch) => {
      const fn = vi.fn()
      f.ipc.handle(ch, fn)
      await expect(f.invoke(ch, dappTab)).rejects.toThrow(UNTRUSTED_SENDER_ERROR)
      expect(fn).not.toHaveBeenCalled()
    })

  it('lets the wallet window call privileged handlers unchanged', async () => {
    f.ipc.handle('wallet:send-evm', (_e: unknown, chain: unknown) => `sent on ${chain}`)
    await expect(f.invoke('wallet:send-evm', walletWindow, 'robinhood')).resolves.toBe('sent on robinhood')
  })

  it('lets a dApp tab reach every page provider channel', async () => {
    for (const ch of DAPP_PAGE_INVOKE_CHANNELS) {
      f.ipc.handle(ch, () => ch)
      await expect(f.invoke(ch, dappTab)).resolves.toBe(ch)
    }
  })

  it('refuses a sender with no session (destroyed/unknown) for privileged channels', async () => {
    f.ipc.handle('wallet:delete', () => true)
    await expect(f.invoke('wallet:delete', undefined)).rejects.toThrow(UNTRUSTED_SENDER_ERROR)
  })

  it('drops privileged sends from a dApp tab (e.g. the auto-lock keep-alive)', () => {
    const touch = vi.fn()
    f.ipc.on('wallet:activity', touch)
    f.send('wallet:activity', dappTab)
    expect(touch).not.toHaveBeenCalled()
    f.send('wallet:activity', walletWindow)
    expect(touch).toHaveBeenCalledTimes(1)
  })

  it('answers a refused sendSync with null instead of hanging the page', () => {
    f.ipc.on('update:install', vi.fn())
    expect(f.send('update:install', dappTab).returnValue).toBeNull()
  })

  it('allows the dApp preload its own send channels', () => {
    const shim = vi.fn((e: { returnValue?: unknown }) => { e.returnValue = 'src' })
    f.ipc.on('passkey:shim-source', shim)
    expect(f.send('passkey:shim-source', dappTab).returnValue).toBe('src')
  })

  it('removeListener with the original function still removes the guarded wrapper', () => {
    const onRespond = vi.fn()
    f.ipc.on('approval:respond', onRespond)
    f.ipc.removeListener('approval:respond', onRespond)
    f.send('approval:respond', walletWindow, true)
    expect(onRespond).not.toHaveBeenCalled()
  })
})
