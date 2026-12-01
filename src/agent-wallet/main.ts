/**
 * Agent wallet add-on entry point (Node 20+).
 *
 *   node agent-wallet.mjs --data-dir DIR [--no-page]
 *
 * stdout carries MCP only. The page URL is reported on stderr as one JSON line:
 *   {"agentWallet":"page","url":"http://127.0.0.1:PORT/TOKEN/"}
 * The URL contains a per-launch secret; Nebula opens it in its tab and must not log it.
 */
import { mkdirSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { AgentWalletService, PHASE1_STORE } from './core'
import { createMcpHandler, serveStdio } from './mcp'
import { startPageServer, type PageServer } from './http'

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
  // Phase 1 only ensures its own folder exists; it never creates or reads a key.
  mkdirSync(options.dataDir, { recursive: true, mode: 0o700 })
  const service = new AgentWalletService(PHASE1_STORE)
  let page: PageServer | null = null
  if (options.page) {
    page = await startPageServer(service)
    process.stderr.write(`${JSON.stringify({ agentWallet: 'page', url: page.url })}\n`)
  }
  const fatal = (reason: string) => { process.stderr.write(`${reason}\n`); process.exit(1) }
  await serveStdio(createMcpHandler(service), process.stdin, process.stdout, fatal)
  await page?.close()
}

const invoked = process.argv[1] ?? ''
if (/agent-wallet\.m?js$/.test(invoked)) {
  run(process.argv.slice(2)).catch(error => {
    process.stderr.write(`Agent wallet failed: ${error instanceof Error ? error.message : 'unknown error'}\n`)
    process.exitCode = 1
  })
}
