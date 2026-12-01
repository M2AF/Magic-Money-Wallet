/**
 * Windows DPAPI (CurrentUser) sealing through the built-in PowerShell
 * ProtectedData class. No native code ships with the add-on.
 *
 * Rules (owner decision, 2026-12-01):
 * - Secrets and sealed blobs travel ONLY over the child's stdin/stdout. They are
 *   never command-line arguments, environment variables or part of the script.
 * - The script is a fixed constant with no secrets, so PowerShell script-block
 *   logging can never record key material.
 * - An add-on-specific DPAPI "entropy" value is required, so another program
 *   unsealing as the same user cannot unseal these blobs by accident.
 * - If PowerShell is missing, blocked or fails, sealing fails closed.
 */
import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio } from 'node:child_process'
import { join } from 'node:path'

export interface Sealer { seal(plain: Buffer): Promise<Buffer>; unseal(blob: Buffer): Promise<Buffer> }
export type SpawnFn = (command: string, args: readonly string[], options: SpawnOptionsWithoutStdio) => ChildProcessWithoutNullStreams

/** Domain separator for this add-on's blobs. Not a secret; it must never change once keys exist. */
export const AGENT_WALLET_ENTROPY = Buffer.from('MagicMoney.AgentWallet.v1/DPAPI', 'utf8')
export const DPAPI_UNAVAILABLE = 'Windows key protection (DPAPI through PowerShell) is unavailable. The agent wallet cannot create, read or sign with its key.'

/**
 * Fixed script. Reads three base64 lines from stdin (mode, entropy, data) and
 * writes one base64 line to stdout. Contains no secret and takes no arguments.
 */
export const DPAPI_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -AssemblyName System.Security',
  '$mode = [Console]::In.ReadLine()',
  '$entropy = [Convert]::FromBase64String([Console]::In.ReadLine())',
  '$data = [Convert]::FromBase64String([Console]::In.ReadLine())',
  "$scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser",
  "if ($mode -eq 'seal') { $out = [System.Security.Cryptography.ProtectedData]::Protect($data, $entropy, $scope) }",
  "elseif ($mode -eq 'unseal') { $out = [System.Security.Cryptography.ProtectedData]::Unprotect($data, $entropy, $scope) }",
  'else { exit 2 }',
  '[Array]::Clear($data, 0, $data.Length)',
  '[Console]::Out.Write([Convert]::ToBase64String($out))',
  '[Array]::Clear($out, 0, $out.Length)',
].join('\n')

/** Absolute path to Windows PowerShell 5.1, never resolved through PATH. */
export function windowsPowerShellPath(env: NodeJS.ProcessEnv = process.env): string {
  const root = env.SystemRoot || env.windir || 'C:\\Windows'
  return join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

/** Arguments are fixed: the script is passed encoded, and it contains no secret. */
export function dpapiArgs(): string[] {
  return ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(DPAPI_SCRIPT, 'utf16le').toString('base64')]
}

export function createDpapiSealer(options: { entropy?: Buffer; spawn?: SpawnFn; powershell?: string; platform?: string; timeoutMs?: number } = {}): Sealer {
  const entropy = options.entropy ?? AGENT_WALLET_ENTROPY
  if (!entropy.length) throw new Error('DPAPI entropy is required.')
  const spawn = options.spawn ?? (nodeSpawn as unknown as SpawnFn)
  const platform = options.platform ?? process.platform
  const timeoutMs = options.timeoutMs ?? 20_000

  function run(mode: 'seal' | 'unseal', data: Buffer): Promise<Buffer> {
    if (platform !== 'win32') return Promise.reject(new Error(DPAPI_UNAVAILABLE))
    return new Promise<Buffer>((resolve, reject) => {
      let child: ChildProcessWithoutNullStreams
      // A minimal environment: nothing secret is ever placed here either.
      const env = { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows', windir: process.env.windir ?? 'C:\\Windows' }
      try { child = spawn(options.powershell ?? windowsPowerShellPath(), dpapiArgs(), { windowsHide: true, env, stdio: 'pipe' } as SpawnOptionsWithoutStdio) }
      catch { reject(new Error(DPAPI_UNAVAILABLE)); return }
      const chunks: Buffer[] = []
      let settled = false
      const finish = (error: Error | null, value?: Buffer) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (error) { chunks.forEach(c => c.fill(0)); reject(error) } else resolve(value!)
      }
      const timer = setTimeout(() => { child.kill(); finish(new Error(DPAPI_UNAVAILABLE)) }, timeoutMs)
      child.on('error', () => finish(new Error(DPAPI_UNAVAILABLE)))
      child.stdout.on('data', (c: Buffer) => chunks.push(c))
      child.stderr.resume() // never echo: PowerShell errors could quote input on some versions
      child.on('close', code => {
        const text = Buffer.concat(chunks)
        chunks.forEach(c => c.fill(0))
        if (code !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text.toString('latin1').trim())) { text.fill(0); finish(new Error(DPAPI_UNAVAILABLE)); return }
        const out = Buffer.from(text.toString('latin1').trim(), 'base64')
        text.fill(0)
        if (!out.length) { finish(new Error(DPAPI_UNAVAILABLE)); return }
        finish(null, out)
      })
      const input = Buffer.from(`${mode}\n${entropy.toString('base64')}\n${data.toString('base64')}\n`, 'latin1')
      child.stdin.on('error', () => finish(new Error(DPAPI_UNAVAILABLE)))
      child.stdin.end(input, () => input.fill(0))
    })
  }
  return { seal: plain => run('seal', plain), unseal: blob => run('unseal', blob) }
}
