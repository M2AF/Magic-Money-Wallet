/**
 * Agent wallet add-on entry point (Node 20+).
 *
 *   node agent-wallet.mjs --data-dir DIR [--no-page]
 *
 * stdout carries MCP only. The page URL is reported on stderr as one JSON line:
 *   {"agentWallet":"page","url":"http://127.0.0.1:PORT/TOKEN/"}
 * The URL contains a per-launch secret; Nebula opens it in its tab and must not log it.
 * The dApp host channel (host.ts) is announced the same way and is a per-launch secret too:
 *   {"agentWallet":"host","pipe":"<named pipe>","key":"<64 hex>"}
 */
import { mkdirSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { AgentWalletService } from './core'
import { createMcpHandler, serveStdio } from './mcp'
import { startPageServer, type PageServer } from './http'
import { createDpapiSealer } from './dpapi'
import { AgentWalletVault } from './vault'
import { AgentWalletRuntime } from './runtime'
import { acquireLock } from './lock'
import { installSwapSessionStore } from './swaps-live'
import { startHostServer, type HostServer } from './host'

export interface CliOptions { dataDir: string; page: boolean }

export function parseArgs(argv: string[]): CliOptions {
  let dataDir: string | undefined, page = true
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--data-dir' && argv[i + 1] && !dataDir) dataDir = argv[++i]
    else if (arg === '--no-page') page = false
    else throw new Error('Usage: agent-wallet --data-dir DIR [--no-page]')
  }
  if (!dataDir || !isAbsolute(dataDir)) throw new Error('--data-dir must be an absolute path.')
  return { dataDir: resolve(dataDir), page }
}

export async function run(argv: string[]): Promise<void> {
  const options = parseArgs(argv)
  mkdirSync(options.dataDir, { recursive: true, mode: 0o700 })
  // One service per folder, so two processes can never keep separate send journals.
  const release = acquireLock(options.dataDir)
  process.once('exit', release)
  // The key lives only in this add-on's data folder, sealed with Windows DPAPI.
  // Chains are mainnet, through the wallet core with the agent store's fixed config.
  // Swap settlement evidence (hashes and states, never transactions) lives in this folder too.
  installSwapSessionStore(options.dataDir)
  const runtime = new AgentWalletRuntime(new AgentWalletVault(options.dataDir, createDpapiSealer()))
  const service = new AgentWalletService(runtime.access())
  // A failure leaves signing disabled with a reason in agent_wallet_status. Either way, tell
  // open pages: Nebula shows the tab before the wallet has finished opening.
  void runtime.open().then(() => service.changed())
  let page: PageServer | null = null
  if (options.page) {
    page = await startPageServer(service, { owner: runtime.owner(() => service.changed()) })
    process.stderr.write(`${JSON.stringify({ agentWallet: 'page', url: page.url })}\n`)
  }
  // dApp requests from Nebula's browser arrive only on the host channel, never over MCP or the page.
  const host: HostServer = await startHostServer(runtime.dapp(undefined, () => service.changed()))
  process.stderr.write(`${host.line()}\n`)
  const fatal = (reason: string) => { process.stderr.write(`${reason}\n`); process.exit(1) }
  await serveStdio(createMcpHandler(service), process.stdin, process.stdout, fatal)
  await page?.close()
  await host.close()
  release()
}

const invoked = process.argv[1] ?? ''
if (/agent-wallet\.m?js$/.test(invoked)) {
  run(process.argv.slice(2)).catch(error => {
    process.stderr.write(`Agent wallet failed: ${error instanceof Error ? error.message : 'unknown error'}\n`)
    process.exitCode = 1
  })
}
