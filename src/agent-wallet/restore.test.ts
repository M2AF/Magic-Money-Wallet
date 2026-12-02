/**
 * Restore from the seed phrase (owner request 2026-12-01: "the seed phrase is the
 * ultimate way to preserve the wallet"). Public BIP-39 test vectors only.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentWalletVault } from './vault'
import { initialState } from './engine'
import { deriveAddresses } from './seams/wallet-core'
import { AgentWalletRuntime } from './runtime'
import type { Sealer } from './dpapi'

const TWELVE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const TWENTY_FOUR = 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo vote'
const PASS = 'correct horse battery'
const sealer = (): Sealer => ({ seal: async p => Buffer.concat([Buffer.from('sealed:'), Buffer.from(p).reverse()]), unseal: async b => Buffer.from(b.subarray(7)).reverse() })
/** DPAPI on another Windows account: refuses to unseal. */
const brokenSealer = (): Sealer => ({ seal: sealer().seal, unseal: async () => { throw new Error('Key protection refused to unseal on this account.') } })
const noAdapters = { for: () => null, token: async () => { throw new Error('no') } }

let dir = ''
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'agent-restore-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

describe('restore from a seed phrase', () => {
  it('restores 12- and 24-word phrases to exactly the desktop wallet\'s addresses, sealed like a new wallet', async () => {
    for (const seed of [TWELVE, TWENTY_FOUR]) {
      const d = mkdtempSync(join(tmpdir(), 'agent-restore-'))
      try {
        const vault = new AgentWalletVault(d, sealer())
        await vault.restore(PASS, `  ${seed.toUpperCase().replace(/ /g, '   ')}\n`, initialState())
        expect(vault.addresses()).toEqual(await deriveAddresses(seed))
        expect(await vault.withSeed(async m => m)).toBe(seed)
        const reopened = new AgentWalletVault(d, sealer())
        await reopened.open()
        expect(reopened.addresses()).toEqual(vault.addresses())
      } finally { rmSync(d, { recursive: true, force: true }) }
    }
  })
  it('refuses invalid phrases and writes nothing', async () => {
    const vault = new AgentWalletVault(dir, sealer())
    for (const [seed, msg] of [['abandon abandon about', '12, 15, 18, 21 or 24'], [TWELVE.replace(/about$/, 'abandon'), 'not valid'], ['x'.repeat(500), '12 or 24 words'], [42, '12 or 24 words']] as const)
      await expect(vault.restore(PASS, seed, initialState())).rejects.toThrow(msg)
    await expect(vault.restore('short', TWELVE, initialState())).rejects.toThrow('passphrase')
    expect(readdirSync(dir)).toEqual([])
  })
  it('never restores over existing wallet files', async () => {
    const vault = new AgentWalletVault(dir, sealer())
    await vault.create(PASS, initialState())
    await expect(new AgentWalletVault(dir, sealer()).restore(PASS, TWELVE, initialState())).rejects.toThrow('already exist')
  })
})

describe('replacing a wallet that cannot be opened', () => {
  async function brokenWallet() {
    await new AgentWalletVault(dir, sealer()).restore(PASS, TWELVE, initialState())
    const runtime = new AgentWalletRuntime(new AgentWalletVault(dir, brokenSealer()), noAdapters)
    await runtime.open()
    return runtime
  }
  it('checks the current passphrase and the new seed before moving anything', async () => {
    const runtime = await brokenWallet()
    expect(runtime.owner(() => {}).view()).toMatchObject({ exists: true, error: expect.stringContaining('refused to unseal') })
    const owner = runtime.owner(() => {})
    await expect(owner.replace({ currentPassphrase: 'wrong passphrase!!', passphrase: PASS, seed: TWELVE })).rejects.toThrow('incorrect')
    await expect(owner.replace({ currentPassphrase: PASS, passphrase: PASS, seed: 'abandon abandon about' })).rejects.toThrow('12, 15, 18, 21 or 24')
    expect(['key.dpapi', 'owner.json', 'state.json'].every(f => existsSync(join(dir, f)))).toBe(true)
    expect(readdirSync(dir).some(f => f.startsWith('replaced-'))).toBe(false)
  })
  it('moves the old files to a backup folder (never deleted) and restores from the seed phrase', async () => {
    // The restored wallet needs a working sealer: swap it in as Windows would after a fix.
    const runtime = await brokenWallet()
    ;(runtime.vault as unknown as { sealer: Sealer }).sealer = sealer()
    const result = await runtime.owner(() => {}).replace({ currentPassphrase: PASS, passphrase: 'a brand new passphrase', seed: TWENTY_FOUR })
    expect(result.address).toBe((await deriveAddresses(TWENTY_FOUR)).evm)
    expect(existsSync(join(result.backup, 'key.dpapi')) && existsSync(join(result.backup, 'owner.json')) && existsSync(join(result.backup, 'state.json'))).toBe(true)
    expect(runtime.access().openError()).toBeNull()
    expect(runtime.access().addresses().ethereum).toBe(result.address)
    await runtime.vault.verifyOwner('a brand new passphrase')
  })
  it('a working wallet cannot be replaced', async () => {
    await new AgentWalletVault(dir, sealer()).restore(PASS, TWELVE, initialState())
    const runtime = new AgentWalletRuntime(new AgentWalletVault(dir, sealer()), noAdapters)
    await runtime.open()
    await expect(runtime.owner(() => {}).replace({ currentPassphrase: PASS, passphrase: PASS, seed: TWENTY_FOUR })).rejects.toThrow('This wallet is working')
    await expect(runtime.owner(() => {}).restore({ passphrase: PASS, seed: TWENTY_FOUR })).rejects.toThrow('already exists')
  })
})
