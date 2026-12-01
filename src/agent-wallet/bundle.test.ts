/**
 * The shipped add-on is a generated bundle. These checks build it in memory,
 * prove it contains no Electron or Magic Money vault/settings code, and run the
 * real bundle over stdio.
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
// @ts-expect-error -- untyped ESM build script
import { generateAgentWallet, FORBIDDEN } from '../../scripts/build-agent-wallet.mjs'

describe('agent wallet bundle', () => {
  it('is isolated from Electron and the owner wallet storage', async () => {
    const { inputs, manifest } = await generateAgentWallet() as { inputs: string[]; manifest: { sources: Record<string, string>; bundleSha256: string } }
    expect(inputs).toContain('src/agent-wallet/main.ts')
    for (const input of inputs) expect(FORBIDDEN.some((re: RegExp) => re.test(input))).toBe(false)
    // Only these electron-free wallet modules may be shared with the add-on.
    expect(inputs.filter(i => i.startsWith('src/main/') || i.startsWith('src/shared/'))).toEqual([
      'src/main/agent-access-core.ts', 'src/main/agent-emogotchi.ts', 'src/main/agent-execution-core.ts', 'src/main/atomic-json-map-file.ts', 'src/shared/agent-execution.ts'])
    expect(inputs.some(i => i.startsWith('..'))).toBe(false)
    expect(Object.keys(manifest.sources)).toEqual(inputs)
    expect(manifest.bundleSha256).toMatch(/^[a-f0-9]{64}$/)
  })
  it('the forbidden list catches vault, settings and Electron paths', () => {
    for (const path of ['src/main/secure-store.ts', 'src/main/crypto-vault.ts', 'src/main/chain-config.ts', 'node_modules/electron/index.js', 'src/renderer/App.tsx'])
      expect(FORBIDDEN.some((re: RegExp) => re.test(path))).toBe(true)
  })
  it('runs as a standalone Node process and answers MCP over stdio', async () => {
    const { bundle } = await generateAgentWallet() as { bundle: string }
    const dir = mkdtempSync(join(tmpdir(), 'agent-wallet-'))
    try {
      const file = join(dir, 'agent-wallet.mjs'), data = join(dir, 'data')
      writeFileSync(file, bundle)
      const lines = [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 2, method: 'tools/list' },
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'agent_wallet_status', arguments: {} } },
      ].map(l => JSON.stringify(l)).join('\n') + '\n'
      const { code, stdout, stderr } = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
        const proc = spawn(process.execPath, [file, '--data-dir', data], { stdio: 'pipe' })
        let stdout = '', stderr = ''
        proc.stdout.on('data', c => { stdout += c }); proc.stderr.on('data', c => { stderr += c })
        proc.once('error', reject); proc.once('close', code => resolve({ code, stdout, stderr }))
        proc.stdin.end(lines)
      })
      expect(code).toBe(0)
      const replies = stdout.trim().split('\n').map(l => JSON.parse(l))
      expect(replies.map(r => r.id)).toEqual([1, 2, 3])
      expect(replies[1].result.tools).toHaveLength(8)
      expect(JSON.parse(replies[2].result.content[0].text)).toMatchObject({ exists: false, signing: 'unavailable' })
      expect(JSON.parse(stderr.trim().split('\n')[0])).toMatchObject({ agentWallet: 'page', url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}\/$/) })
      expect(existsSync(data)).toBe(true)
      expect(existsSync(join(data, 'key.enc'))).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }, 30_000)
})
