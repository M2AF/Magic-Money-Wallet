import { describe, it, expect } from 'vitest'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createDpapiSealer, dpapiArgs, DPAPI_SCRIPT, DPAPI_UNAVAILABLE, AGENT_WALLET_ENTROPY, type SpawnFn } from './dpapi'

type Launch = { command: string; args: readonly string[]; env: Record<string, string | undefined> }
/** Real spawn, recording exactly what each child process was started with. */
function recordingSpawn(launches: Launch[]): SpawnFn {
  return (command, args, options) => {
    launches.push({ command, args: [...args], env: { ...(options.env ?? {}) } })
    return spawn(command, args, options) as ReturnType<SpawnFn>
  }
}
const onWindows = process.platform === 'win32'

describe('DPAPI sealer', () => {
  it.runIf(onWindows)('seals and unseals over stdin/stdout; the key never appears in any command line or environment', async () => {
    const launches: Launch[] = []
    const sealer = createDpapiSealer({ spawn: recordingSpawn(launches) })
    const secret = Buffer.from(`abandon ${randomBytes(16).toString('hex')} zoo`, 'utf8')
    const original = Buffer.from(secret)
    const sealed = await sealer.seal(secret)
    expect(sealed.length).toBeGreaterThan(secret.length)
    expect(sealed.includes(original)).toBe(false)
    const opened = await sealer.unseal(sealed)
    expect(opened.equals(original)).toBe(true)
    expect(launches).toHaveLength(2)
    const forms = [original.toString('utf8'), original.toString('base64'), original.toString('hex'), sealed.toString('base64')]
    for (const launch of launches) {
      const line = [launch.command, ...launch.args].join(' ')
      const decodedScript = Buffer.from(launch.args[launch.args.length - 1], 'base64').toString('utf16le')
      const env = JSON.stringify(launch.env)
      for (const form of forms) {
        expect(line).not.toContain(form)
        expect(decodedScript).not.toContain(form)
        expect(env).not.toContain(form)
      }
      expect(launch.args).toEqual(dpapiArgs()) // the same fixed arguments every time
      expect(decodedScript).toBe(DPAPI_SCRIPT)
      expect(launch.command.toLowerCase()).toMatch(/\\windows\\system32\\windowspowershell\\v1\.0\\powershell\.exe$/)
    }
  }, 60_000)
  it.runIf(onWindows)('a blob sealed with the add-on entropy cannot be unsealed with other entropy', async () => {
    const sealed = await createDpapiSealer().seal(Buffer.from('agent seed words'))
    await expect(createDpapiSealer({ entropy: Buffer.from('another-program') }).unseal(sealed)).rejects.toThrow(DPAPI_UNAVAILABLE)
    expect((await createDpapiSealer().unseal(sealed)).toString()).toBe('agent seed words')
  }, 60_000)
  it('fails closed when PowerShell is missing or blocked', async () => {
    const sealer = createDpapiSealer({ powershell: 'C:\\does-not-exist\\powershell.exe', platform: 'win32' })
    await expect(sealer.seal(Buffer.from('x'))).rejects.toThrow(DPAPI_UNAVAILABLE)
    const blocked: SpawnFn = () => { throw new Error('blocked by policy') }
    await expect(createDpapiSealer({ spawn: blocked, platform: 'win32' }).unseal(Buffer.from('x'))).rejects.toThrow(DPAPI_UNAVAILABLE)
  })
  it('fails closed on non-Windows platforms instead of storing a key unprotected', async () => {
    await expect(createDpapiSealer({ platform: 'linux' }).seal(Buffer.from('x'))).rejects.toThrow(DPAPI_UNAVAILABLE)
  })
  it('the fixed script reads secrets from stdin only and has no secret, argument or environment input', () => {
    expect(DPAPI_SCRIPT).toContain('[Console]::In.ReadLine()')
    expect(DPAPI_SCRIPT).not.toMatch(/\$args|\$env:|param\s*\(/i)
    expect(DPAPI_SCRIPT).toContain("DataProtectionScope]::CurrentUser")
    expect(AGENT_WALLET_ENTROPY.toString()).toBe('MagicMoney.AgentWallet.v1/DPAPI')
    expect(() => createDpapiSealer({ entropy: Buffer.alloc(0) })).toThrow('entropy')
  })
})
