import { describe, it, expect } from 'vitest'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { acquireLock, LOCK_HELD, LOCK_FILE } from './lock'
// @ts-expect-error -- untyped ESM release script
import { signRelease, verifyRelease, rawPublicKey, releasePayload, PAYLOAD_PREFIX, packAddon, unpackAddon, packageName } from '../../scripts/agent-wallet-release.mjs'

describe('agent wallet release signing', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const pub = rawPublicKey(publicKey) as string
  const bundle = Buffer.from('// bundle\nconsole.log(1)\n')
  it('signs and verifies; any change to bundle, fields or key is rejected', () => {
    const release = signRelease(bundle, '0.2.0', privateKey)
    expect(release).toMatchObject({ format: 1, name: 'agent-wallet', version: '0.2.0', bundle: 'agent-wallet.mjs', bundleBytes: bundle.length, minNode: 20 })
    expect(verifyRelease(release, bundle, pub)).toBe(true)
    expect(() => verifyRelease(release, Buffer.concat([bundle, Buffer.from(' ')]), pub)).toThrow('does not match')
    expect(() => verifyRelease({ ...release, version: '9.9.9' }, bundle, pub)).toThrow('signature is invalid')
    expect(() => verifyRelease({ ...release, bundle: 'evil.mjs' }, bundle, pub)).toThrow('Not an agent wallet')
    const other = rawPublicKey(generateKeyPairSync('ed25519').publicKey)
    expect(() => verifyRelease(release, bundle, other)).toThrow('different key')
    expect(() => verifyRelease({ ...release, keyId: 'x' }, bundle, pub)).toThrow('different key')
  })
  it('the signed payload is a fixed, versioned string Nebula can rebuild', () => {
    const release = signRelease(bundle, '0.2.0', privateKey)
    const payload = releasePayload(release) as string
    expect(payload.startsWith(PAYLOAD_PREFIX)).toBe(true)
    expect(payload).toBe(`${PAYLOAD_PREFIX}{"format":1,"name":"agent-wallet","version":"0.2.0","bundle":"agent-wallet.mjs","bundleSha256":"${release.bundleSha256}","bundleBytes":${bundle.length},"minNode":20,"keyId":"${release.keyId}"}`)
  })
})

describe('agent wallet single-file add-on package', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const pub = rawPublicKey(publicKey) as string
  const bundle = Buffer.from('// bundle\nconsole.log(2)\n')
  it('packs the signed release and bundle into one file that verifies after unpacking', () => {
    const release = signRelease(bundle, '0.6.0', privateKey)
    expect(packageName('0.6.0')).toBe('agent-wallet-0.6.0.nbaddon')
    const { release: r, bundle: b } = unpackAddon(packAddon(release, bundle))
    expect(Buffer.compare(b, bundle)).toBe(0)
    expect(verifyRelease(r, b, pub)).toBe(true)
  })
  it('a tampered, foreign-key or malformed package is refused', () => {
    const release = signRelease(bundle, '0.6.0', privateKey)
    const pkg = JSON.parse(packAddon(release, bundle))
    const tampered = unpackAddon(JSON.stringify({ ...pkg, bundle: Buffer.from('// evil\n').toString('base64') }))
    expect(() => verifyRelease(tampered.release, tampered.bundle, pub)).toThrow('does not match')
    const other = rawPublicKey(generateKeyPairSync('ed25519').publicKey)
    const ok = unpackAddon(JSON.stringify(pkg))
    expect(() => verifyRelease(ok.release, ok.bundle, other)).toThrow('different key')
    for (const bad of ['not json', '{}', JSON.stringify({ ...pkg, nebulaAddon: 2 }), JSON.stringify({ ...pkg, name: 'other' }), JSON.stringify({ ...pkg, bundle: '<script>' })])
      expect(() => unpackAddon(bad)).toThrow(/add-on package/)
  })
})

describe('agent wallet single-instance lock', () => {
  it('allows one service per folder, replaces a stale lock and releases only its own', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-wallet-lock-'))
    try {
      const release = acquireLock(dir, { pid: 1111, isAlive: () => true })
      expect(readFileSync(join(dir, LOCK_FILE), 'utf8')).toBe('1111')
      expect(() => acquireLock(dir, { pid: 2222, isAlive: () => true })).toThrow(LOCK_HELD)
      const second = acquireLock(dir, { pid: 2222, isAlive: () => false }) // 1111 is gone: stale
      release() // must not remove 2222's lock
      expect(readFileSync(join(dir, LOCK_FILE), 'utf8')).toBe('2222')
      second()
      expect(() => readFileSync(join(dir, LOCK_FILE), 'utf8')).toThrow()
      writeFileSync(join(dir, LOCK_FILE), 'garbage')
      expect(() => acquireLock(dir, { pid: 3333, isAlive: () => false })).toThrow(LOCK_HELD) // unreadable lock: fail closed
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
