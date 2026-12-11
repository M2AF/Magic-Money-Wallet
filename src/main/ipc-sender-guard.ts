/**
 * ipc-sender-guard.ts — refuse privileged IPC from untrusted web content.
 *
 * `ipcMain` answers EVERY webContents, including the dApp tabs and auth popups
 * of the built-in browser, which run arbitrary third-party JavaScript. Almost
 * none of the ~270 handlers check `event.sender`, so without this guard a page
 * that reaches IPC (through the preload bridge, or a renderer exploit) could
 * call wallet:send-*, swap:execute, passwords:*, wallet:delete, settings, the
 * auto-lock keep-alive and so on with no prompt.
 *
 * Installed once at startup, BEFORE any handler is registered, it wraps
 * ipcMain.handle / handleOnce / on / once so that every handler — existing and
 * future — gets the same check:
 *
 *   - a sender in the app's own session (the wallet window, the browser
 *     toolbar, approval / passkey / eyedropper windows) is unaffected;
 *   - any other sender (the dApp browser session, or any session added later)
 *     may only use the page channels in shared/dapp-page-channels.ts. Every
 *     other invoke is rejected and every other send is dropped.
 *
 * Deny-by-default on purpose: a new privileged handler is protected without
 * anyone remembering to add a check, and a new page-facing provider channel
 * fails loudly until it is added to the allow-list on purpose.
 */

import type { IpcMain, IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron'
import { DAPP_PAGE_INVOKE_CHANNELS, DAPP_PAGE_SEND_CHANNELS } from '../shared/dapp-page-channels'

export const UNTRUSTED_SENDER_ERROR = 'This wallet method is not available to web pages'

type AnyListener = (...args: any[]) => unknown // eslint-disable-line @typescript-eslint/no-explicit-any
type Sender = Pick<WebContents, 'session'> | null | undefined

/** True when the sender is the wallet's own UI (and so may use any channel). */
export type TrustedSenderCheck = (sender: Sender) => boolean

let _installed = false

export function installIpcSenderGuard(ipc: IpcMain, isTrustedSender: TrustedSenderCheck): void {
  if (_installed) return
  _installed = true

  const allowed = (sender: Sender, channel: string, pageChannels: ReadonlySet<string>): boolean => {
    try {
      if (isTrustedSender(sender)) return true
    } catch { /* a destroyed/odd sender is not trusted */ }
    return pageChannels.has(channel)
  }

  const refuse = (channel: string, sender: Sender): void => {
    let url = ''
    try { url = (sender as WebContents | undefined)?.getURL?.() ?? '' } catch { /* destroyed */ }
    console.warn(`[ipc-guard] refused '${channel}' from untrusted sender ${url ? new URL(url).origin : '(unknown)'}`)
  }

  // ── invoke handlers ──────────────────────────────────────────────────────
  const guardHandler = (channel: string, handler: AnyListener): AnyListener =>
    (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      if (!allowed(event?.sender, channel, DAPP_PAGE_INVOKE_CHANNELS)) {
        refuse(channel, event?.sender)
        throw new Error(UNTRUSTED_SENDER_ERROR)
      }
      return handler(event, ...args)
    }

  const origHandle = ipc.handle.bind(ipc)
  const origHandleOnce = ipc.handleOnce.bind(ipc)
  ipc.handle = ((channel: string, handler: AnyListener) =>
    origHandle(channel, guardHandler(channel, handler))) as IpcMain['handle']
  ipc.handleOnce = ((channel: string, handler: AnyListener) =>
    origHandleOnce(channel, guardHandler(channel, handler))) as IpcMain['handleOnce']

  // ── send / sendSync listeners ────────────────────────────────────────────
  // Wrapped listeners are remembered per channel so removeListener/off with
  // the ORIGINAL function still finds and removes the wrapper.
  const wrapped = new Map<string, WeakMap<AnyListener, AnyListener>>()
  const wrapListener = (channel: string, listener: AnyListener): AnyListener => {
    let byListener = wrapped.get(channel)
    if (!byListener) { byListener = new WeakMap(); wrapped.set(channel, byListener) }
    const existing = byListener.get(listener)
    if (existing) return existing
    const guarded: AnyListener = (event: IpcMainEvent, ...args: unknown[]) => {
      if (!allowed(event?.sender, channel, DAPP_PAGE_SEND_CHANNELS)) {
        refuse(channel, event?.sender)
        // A sendSync caller blocks until returnValue is set; never hang it.
        try { if (event) event.returnValue = null } catch { /* not a sync message */ }
        return
      }
      return listener(event, ...args)
    }
    byListener.set(listener, guarded)
    return guarded
  }
  const lookup = (channel: string | symbol, listener: AnyListener): AnyListener =>
    (typeof channel === 'string' ? wrapped.get(channel)?.get(listener) : undefined) ?? listener

  const origOn = ipc.on.bind(ipc)
  const origOnce = ipc.once.bind(ipc)
  const origAddListener = ipc.addListener.bind(ipc)
  const origRemoveListener = ipc.removeListener.bind(ipc)
  const origOff = ipc.off.bind(ipc)

  ipc.on = ((channel: string, listener: AnyListener) => {
    origOn(channel, wrapListener(channel, listener)); return ipc
  }) as IpcMain['on']
  ipc.addListener = ((channel: string, listener: AnyListener) => {
    origAddListener(channel, wrapListener(channel, listener)); return ipc
  }) as IpcMain['addListener']
  ipc.once = ((channel: string, listener: AnyListener) => {
    // Not cached: a once-wrapper must not be reused by a later on().
    origOnce(channel, (event: IpcMainEvent, ...args: unknown[]) => {
      if (!allowed(event?.sender, channel, DAPP_PAGE_SEND_CHANNELS)) {
        refuse(channel, event?.sender)
        try { if (event) event.returnValue = null } catch { /* not a sync message */ }
        return
      }
      return listener(event, ...args)
    }); return ipc
  }) as IpcMain['once']
  ipc.removeListener = ((channel: string, listener: AnyListener) => {
    origRemoveListener(channel, lookup(channel, listener)); return ipc
  }) as IpcMain['removeListener']
  ipc.off = ((channel: string, listener: AnyListener) => {
    origOff(channel, lookup(channel, listener)); return ipc
  }) as IpcMain['off']
}

/** Test-only: allow a fresh install against a fresh fake ipcMain. */
export function _resetIpcSenderGuardForTests(): void {
  _installed = false
}
