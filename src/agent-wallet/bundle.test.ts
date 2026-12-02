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
    // Fifth target of the wallet core: the chain code is shared, storage and privacy modules are the add-on's own.
    for (const shared of ['src/main/tx-sender.ts', 'src/main/balance-fetcher.ts', 'src/main/token-fetcher.ts', 'src/main/bitcoin.ts', 'src/main/chain-config.ts',
      'src/main/agent-native-solana.ts', 'src/main/agent-native-cardano.ts', 'src/main/tron.ts', 'src/main/dogecoin.ts'])
      expect(inputs).toContain(shared)
    for (const seam of ['src/agent-wallet/seams/secure-store.ts', 'src/agent-wallet/seams/wallet-core.ts', 'src/agent-wallet/seams/privacy.ts']) expect(inputs).toContain(seam)
    // Swaps: the core executor ships only behind the agent's swap gate seams.
    for (const swap of ['src/main/swap-proxy.ts', 'src/main/swap-executor.ts', 'src/main/swap-intent.ts', 'src/shared/agent-approval-guard.ts', 'src/agent-wallet/swap-gate.ts',
      'src/agent-wallet/seams/swap-tx-sender.ts', 'src/agent-wallet/seams/swap-cip30.ts', 'src/agent-wallet/seams/swap-solana.ts']) expect(inputs).toContain(swap)
    for (const absent of ['src/main/secure-store.ts', 'src/main/wallet-core.ts', 'src/main/crypto-vault.ts', 'src/main/midnight.ts', 'src/main/monero.ts', 'src/main/zcash.ts', 'src/main/monero-pure.ts'])
      expect(inputs).not.toContain(absent)
    expect(inputs.some(i => /node_modules\/(electron|monero-ts|@midnight-ntwrk)\//.test(i))).toBe(false)
    // The only UI-target inputs allowed are Magic Money's images (logo, chain icons), inlined as data.
    const uiInputs = inputs.filter(i => /^src\/(renderer|preload|extension|capacitor|ios)\//.test(i))
    expect(uiInputs.length).toBeGreaterThan(0)
    for (const i of uiInputs) expect(i).toMatch(/^src\/renderer\/assets\/(chains\/[a-z0-9-]+\.webp|logo-mark\.png)$/)
    expect(inputs.some(i => i.startsWith('..'))).toBe(false)
    expect(Object.keys(manifest.sources)).toEqual(inputs)
    expect(manifest.bundleSha256).toMatch(/^[a-f0-9]{64}$/)
  }, 60_000)
  it('the forbidden list catches vault, settings and Electron paths', () => {
    for (const path of ['src/renderer/assets/evil.ts', 'src/renderer/assets/chains/x.js', 'src/renderer/lib/chain-icons.ts']) expect(FORBIDDEN.some((re: RegExp) => re.test(path))).toBe(true)
    expect(FORBIDDEN.some((re: RegExp) => re.test('src/renderer/assets/chains/solana.webp'))).toBe(false)
    for (const path of ['src/main/secure-store.ts', 'src/main/crypto-vault.ts', 'src/main/wallet-core.ts', 'src/main/midnight.ts', 'src/main/midnight-send.ts', 'src/main/monero-pure.ts',
      'src/main/zcash.ts', 'node_modules/electron/index.js', 'node_modules/monero-ts/dist/index.js', 'src/renderer/App.tsx', 'src/extension/background.ts'])
      expect(FORBIDDEN.some((re: RegExp) => re.test(path))).toBe(true)
    // chain-config only has type-only secure-store imports and is safe to bundle.
    expect(FORBIDDEN.some((re: RegExp) => re.test('src/main/chain-config.ts'))).toBe(false)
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
        { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'agent_wallet_send', arguments: { requestId: 'r', chain: 'solana', to: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM', amount: '1' } } },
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
      expect(replies.map(r => r.id)).toEqual([1, 2, 3, 4])
      expect(replies[1].result.tools).toHaveLength(10)
      expect(JSON.parse(replies[2].result.content[0].text)).toMatchObject({ exists: false, environment: 'mainnet', signing: 'unavailable' })
      expect(JSON.parse(replies[3].result.content[0].text)).toMatchObject({ exists: false })
      expect(replies[1].result.tools.map((t: { name: string }) => t.name)).toContain('agent_wallet_send')
      expect(stderr).not.toMatch(/Dynamic require|is not defined|Error/)
      expect(JSON.parse(stderr.trim().split('\n')[0])).toMatchObject({ agentWallet: 'page', url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}\/$/) })
      expect(existsSync(data)).toBe(true)
      expect(existsSync(join(data, 'key.enc'))).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }, 60_000)
})
