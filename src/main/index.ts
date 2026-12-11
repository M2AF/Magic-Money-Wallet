import { app, BrowserWindow, shell, session, net, Tray, Menu, nativeImage, ipcMain } from 'electron'
import { join } from 'path'
import { registerIpcHandlers } from './ipc-handlers'
import { setSwapFetch } from './swap-proxy'
import { setMainWindow, initMagicGuard, initBrowserDownloads, openBrowserWithUrl, openBrowserWindow } from './browser-manager'
import { initWalletConnect } from './wc-client'
import { startUpdateCheck } from './update-manager'
import { stopManagedTor } from './tor-manager'
import { installWorkerReadCache } from './worker-read-cache'
import { WORKER_HOSTS } from './worker-endpoint'
import { registerAgentAccess } from './agent-access'
import { installIpcSenderGuard } from './ipc-sender-guard'

// Must run before ANY ipcMain handler or listener is registered: every one of
// them is wrapped so that web content in the built-in browser (any session
// other than the wallet's own default session) can reach only the dApp
// provider channels. See ipc-sender-guard.ts.
installIpcSenderGuard(ipcMain, (sender) => !!sender && sender.session === session.defaultSession)

// Short read cache + de-duplication in front of the Worker (free plan: every request counts).
installWorkerReadCache()

// Force HTTP/2 (TCP) instead of QUIC (UDP) — prevents ERR_QUIC_PROTOCOL_ERROR
// when loading IPFS gateway images in Electron's Chromium engine
app.commandLine.appendSwitch('disable-quic')
// Prevent WebRTC from sending UDP outside the configured browser SOCKS proxy.
// This is process-wide because Chromium exposes the policy only as a startup flag.
app.commandLine.appendSwitch('force-webrtc-ip-handling-policy', 'disable_non_proxied_udp')

// Force hardware-accelerated rendering for canvas/WebGL-heavy dApps in the built-in
// browser (e.g. nad.fun's TradingView charts). Chromium frequently blocklists the
// GPU on Windows and falls back to slow software rasterization; these override that.
// Verify with chrome://gpu inside the in-app browser ("Canvas: Hardware accelerated").
app.commandLine.appendSwitch('ignore-gpu-blocklist')
app.commandLine.appendSwitch('enable-gpu-rasterization')
app.commandLine.appendSwitch('enable-zero-copy')

// Strict CSP for the packaged wallet renderer (closes C-2: no inline scripts, no
// arbitrary connect targets). Enforced as a response header — stronger than the
// <meta> tag and, unlike the meta, it can be scoped so it does NOT apply to the
// dApp browser's https pages (which need their own CSP). Dev keeps the looser meta
// in index.html so Vite's HMR websocket + react-refresh inline script still work.
const WALLET_CSP =
  "default-src 'self'; " +
  "script-src 'self'; " +
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
  "font-src 'self' https://fonts.gstatic.com; " +
  `connect-src 'self' ${WORKER_HOSTS.map(h => `https://${h}`).join(' ')}; ` +
  "img-src 'self' data: https: ipfs: ar:; " +
  "object-src 'none'; base-uri 'self'; frame-ancestors 'none'"

function installRendererCsp(): void {
  // IMPORTANT: scope the listener with a URL filter to file:// ONLY. The dApp
  // browser (WebContentsView) shares this default session and is extremely chatty
  // (RPC polling, websockets, charts). Without the filter the listener fired for
  // every one of those requests, loading the main process and making the wallet
  // UI sluggish. With the filter, dApp https traffic bypasses this entirely and
  // only the wallet's own documents (loaded from file:// when packaged) are seen.
  session.defaultSession.webRequest.onHeadersReceived(
    { urls: ['file:///*'] },
    (details, callback) => {
      if (details.resourceType === 'mainFrame') {
        const headers = { ...details.responseHeaders }
        // Drop any existing CSP header variants before setting ours.
        for (const k of Object.keys(headers)) {
          if (k.toLowerCase() === 'content-security-policy') delete headers[k]
        }
        headers['Content-Security-Policy'] = [WALLET_CSP]
        callback({ responseHeaders: headers })
      } else {
        callback({ responseHeaders: details.responseHeaders })
      }
    }
  )
}

/**
 * Hand a link to the OS. Only reached for schemes the wallet genuinely cannot
 * render itself (mailto:, tel:, …) — http(s) always goes to the BUILT-IN browser
 * via openBrowserWithUrl, so no part of the wallet UI can bounce the user out to
 * Brave/Edge/Chrome.
 */
function openExternalSafe(url: string): void {
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'mailto:' || parsed.protocol === 'tel:' || parsed.protocol === 'sms:') {
      shell.openExternal(parsed.toString())
    }
  } catch {
    // Ignore malformed or unsupported external URLs.
  }
}

/** Route a link opened from the wallet UI: web pages in-app, everything else to the OS. */
function openLink(url: string): void {
  if (/^https?:\/\//i.test(url)) openBrowserWithUrl(url)
  else openExternalSafe(url)
}

/**
 * First http(s) URL in a process argv. Windows appends it when it launches the
 * registered default browser ("MagicMoney.exe" "https://…"); Chromium/Electron
 * switches (--foo=…) and file paths are skipped.
 */
function urlFromArgv(argv: string[]): string | null {
  for (const arg of argv.slice(1)) {
    if (/^https?:\/\//i.test(arg)) return arg
  }
  return null
}

// Prevent multiple instances
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) app.quit()

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
// Closing the wallet window hides it to the tray so the app keeps running in the
// background. This flag flips when the user actually chooses to exit (tray menu,
// auto-update restart, macOS Cmd+Q) so the close is allowed through.
let isQuitting = false
let stopAgentAccess: (() => void) | undefined

/** Show the wallet window, recreating it if it was somehow destroyed. */
function showWallet(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  } else {
    createWindow()
  }
}

function createTray(): void {
  const icon = nativeImage.createFromPath(join(__dirname, '../../resources/icon.png'))
  tray = new Tray(process.platform === 'darwin' ? icon.resize({ width: 18, height: 18 }) : icon)
  tray.setToolTip('MagicMoney Wallet')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Wallet', click: () => showWallet() },
    { label: 'Open Browser', click: () => openBrowserWindow() },
    { type: 'separator' },
    { label: 'Exit MagicMoney', click: () => { isQuitting = true; app.quit() } }
  ]))
  // Left-click (Windows/Linux) brings the wallet back; macOS opens the menu itself.
  tray.on('click', () => { if (process.platform !== 'darwin') showWallet() })
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 420,
    height: 900,
    minWidth: 380,
    minHeight: 700,
    frame: false,          // custom titlebar
    transparent: false,
    backgroundColor: '#060b18',
    titleBarStyle: 'hidden',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,       // renderer in sandbox — cannot access Node.js directly
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false
    },
    icon: join(__dirname, '../../resources/icon.png'),
    show: false            // prevent white flash on load
  })

  // Open DevTools in development
  if (!app.isPackaged) {
    mainWindow.webContents.openDevTools({ mode: 'detach' })
  }

  // Graceful show after paint
  mainWindow.once('ready-to-show', () => mainWindow?.show())

  // Links from the wallet UI open in MagicMoney's own browser — never the OS one.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openLink(url)
    return { action: 'deny' }
  })

  // Same rule for in-place navigations: an <a href> without target must never
  // replace the wallet UI with a web page — send it to the browser instead.
  // Same-origin is left alone so the dev server (http://localhost:5173) and its
  // HMR navigations keep working; packaged the renderer is file:// anyway.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!/^https?:\/\//i.test(url)) return
    let sameOrigin = false
    try { sameOrigin = new URL(url).origin === new URL(mainWindow!.webContents.getURL()).origin } catch { /* file:// → not same origin */ }
    if (sameOrigin) return
    event.preventDefault()
    openBrowserWithUrl(url)
  })

  // Load the renderer
  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  // Register main window for web3 signing dialogs
  mainWindow.once('ready-to-show', () => {
    if (mainWindow) setMainWindow(mainWindow)
  })

  // Hide to the system tray instead of closing — the wallet keeps running in the
  // background until "Exit MagicMoney" is chosen from the tray (or the app quits
  // for an update). The browser popup is unaffected: closing it still tears down
  // its dApp tabs (see browser-manager) and it can be reopened from the tray.
  mainWindow.on('close', (event) => {
    if (isQuitting) return
    event.preventDefault()
    mainWindow?.hide()
  })

  // Window controls via IPC — target the sender window so the popup
  // browser closes itself rather than closing the main wallet window
  const { ipcMain } = require('electron')
  ipcMain.on('window:minimize', (event: Electron.IpcMainEvent) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize()
  })
  ipcMain.on('window:close', (event: Electron.IpcMainEvent) => {
    BrowserWindow.fromWebContents(event.sender)?.close()
  })
}

// F12 opens a detached DevTools for whichever webContents has keyboard focus.
// This covers both the wallet UI and any WebContentsView (dApp browser) windows.
app.on('web-contents-created', (_event, contents) => {
  // A dApp page's beforeunload handler must never veto an app-wide quit: the
  // veto is silent, so the app would just stay alive and the auto-updater's
  // NSIS installer would abort with "cannot be closed". preventDefault() here
  // means "let the unload proceed". Normal browsing keeps the veto so a dApp
  // can still warn before a single tab is closed.
  contents.on('will-prevent-unload', (event) => {
    if (isQuitting) event.preventDefault()
  })

  contents.on('before-input-event', (_e, input) => {
    if (
      input.type === 'keyDown' &&
      (input.key === 'F12' ||
        (input.control && input.shift && input.key.toUpperCase() === 'I'))
    ) {
      if (contents.isDevToolsOpened()) {
        contents.closeDevTools()
      } else {
        contents.openDevTools({ mode: 'detach' })
      }
    }
  })
})

app.whenReady().then(() => {
  // Confirm hardware acceleration is actually active (the in-app browser can't
  // easily reach chrome://gpu). In the terminal, look for "gpu_compositing",
  // "rasterization" and "webgl" = "enabled". If they read "disabled_software" /
  // "unavailable_software", the GPU is being software-rendered (the real cause of
  // slow canvas/WebGL dApps) and the slowness is NOT something the wallet can fix.
  console.log('[GPU] feature status:', app.getGPUFeatureStatus())

  // Route swap/LI.FI fetches through Chromium's network stack (net.fetch). Node's
  // undici fetch can hang on some hosts in the main process; net.fetch matches the
  // (working) renderer/extension behaviour.
  setSwapFetch((input, init) => net.fetch(input, init))

  // Harden the renderer with a strict CSP in packaged builds (see WALLET_CSP).
  if (app.isPackaged) installRendererCsp()
  registerIpcHandlers()
  // Before the browser can open, per MAGIC_GUARD_IMPLEMENTATION_PLAN.md's Batch B
  // initialization-point guidance — attaches the dApp-session request listener
  // and starts loading the bundled filter lists (deferred; see initMagicGuard doc).
  initMagicGuard()
  // Same one-listener-per-session rule as Magic Guard: register the dApp
  // browser's download handler once, before any browser window can open.
  initBrowserDownloads()
  createTray()
  createWindow()
  stopAgentAccess = registerAgentAccess(() => mainWindow)
  initWalletConnect().catch(e => console.error('[WC] startup error:', e))

  // Cold start as the system's default browser: Windows launched us with the URL
  // in argv. Open it once the wallet window exists so the browser popup can be
  // positioned/parented normally.
  const launchUrl = urlFromArgv(process.argv)
  if (launchUrl) openBrowserWithUrl(launchUrl)

  // Passive check on launch so Settings can show "update available" before the
  // user clicks. The in-app Settings button (update-manager) drives the actual
  // download + restart — no forced native dialog. No-op in dev (unpackaged).
  startUpdateCheck({ silent: true })

  app.on('activate', () => showWallet())
})

// The tray keeps the app alive in the background — closing every window no longer
// exits. Quitting happens only via the tray's "Exit MagicMoney", Cmd+Q, or the
// auto-updater's restart, all of which go through before-quit.
app.on('window-all-closed', () => {
  /* stay resident in the tray */
})

app.on('before-quit', () => {
  isQuitting = true   // let the wallet window's close-to-tray interceptor through
  stopManagedTor()
  stopAgentAccess?.()
})

// Already running and Windows hands us another URL to open (single-instance lock
// forwards the second process's argv here instead of starting a new app).
app.on('second-instance', (_event, argv) => {
  const url = urlFromArgv(argv)
  if (url) { openBrowserWithUrl(url); return }
  showWallet()
})

// macOS delivers URLs as an event rather than argv. Registration there is
// best-effort (see default-browser.ts), but honour the handoff if it happens.
app.on('open-url', (event, url) => {
  event.preventDefault()
  openBrowserWithUrl(url)
})
