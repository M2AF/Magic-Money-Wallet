#!/usr/bin/env node
/**
 * agent-wallet-release.mjs — sign the agent wallet add-on for Nebula (decision D2, 2026-12-01).
 *
 *   node scripts/agent-wallet-release.mjs keygen --out <private folder outside any repo>
 *   node scripts/agent-wallet-release.mjs sign --key <private.pem> [--dist dist-agent-wallet]
 *   node scripts/agent-wallet-release.mjs verify --public-key <base64> [--dist dist-agent-wallet]
 *
 * keygen writes an Ed25519 private key (PEM, created exclusively, mode 0600) and prints the PUBLIC key
 * (base64 of the raw 32 bytes) that Nebula pins. The private key must stay on the owner's PC, outside every
 * repository. sign checks the bundle is current (build:agent-wallet) and writes agent-wallet.release.json
 * beside it. Nebula rebuilds the exact payload below and verifies it before installing anything.
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign as edSign, verify as edVerify } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, statSync } from 'node:fs'
import { dirname, join, resolve, relative, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const RELEASE_FILE = 'agent-wallet.release.json'
export const PAYLOAD_PREFIX = 'magicmoney-addon-release/v1\n'
const sha256 = data => createHash('sha256').update(data).digest('hex')

/** Public key (raw 32 bytes, base64) from a KeyObject. */
export function rawPublicKey(publicKey) {
  return Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64')
}
export function publicKeyFromRaw(base64) {
  const raw = Buffer.from(String(base64), 'base64')
  if (raw.length !== 32) throw new Error('The public key must be 32 bytes, base64.')
  return createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') }, format: 'jwk' })
}
export const keyIdOf = base64 => sha256(Buffer.from(String(base64), 'base64')).slice(0, 16)

/** The exact bytes that are signed. Field order is fixed; Nebula builds the same string. */
export function releasePayload(f) {
  return PAYLOAD_PREFIX + JSON.stringify({ format: 1, name: f.name, version: f.version, bundle: f.bundle, bundleSha256: f.bundleSha256, bundleBytes: f.bundleBytes, minNode: f.minNode, keyId: f.keyId })
}

export function signRelease(bundle, version, privateKey) {
  const keyId = keyIdOf(rawPublicKey(createPublicKey(privateKey)))
  const fields = { format: 1, name: 'agent-wallet', version, bundle: 'agent-wallet.mjs', bundleSha256: sha256(bundle), bundleBytes: bundle.length, minNode: 20, keyId }
  return { ...fields, signature: edSign(null, Buffer.from(releasePayload(fields)), privateKey).toString('base64') }
}

export function verifyRelease(release, bundle, publicKeyBase64) {
  if (!release || release.format !== 1 || release.name !== 'agent-wallet' || release.bundle !== 'agent-wallet.mjs') throw new Error('Not an agent wallet release.')
  if (release.keyId !== keyIdOf(publicKeyBase64)) throw new Error('Release is signed by a different key.')
  const ok = edVerify(null, Buffer.from(releasePayload(release)), publicKeyFromRaw(publicKeyBase64), Buffer.from(String(release.signature), 'base64'))
  if (!ok) throw new Error('Release signature is invalid.')
  if (bundle.length !== release.bundleBytes || sha256(bundle) !== release.bundleSha256) throw new Error('Bundle does not match the signed release.')
  return true
}

/** Refuse to write a private key into any git checkout. */
function insideRepo(dir) {
  let current = resolve(dir)
  for (;;) {
    if (existsSync(join(current, '.git'))) return true
    const parent = dirname(current)
    if (parent === current) return false
    current = parent
  }
}

function addonVersion() {
  const match = /export const ADDON_VERSION = '([0-9]+\.[0-9]+\.[0-9]+)'/.exec(readFileSync(join(root, 'src/agent-wallet/core.ts'), 'utf8'))
  if (!match) throw new Error('ADDON_VERSION not found in src/agent-wallet/core.ts.')
  return match[1]
}

async function main() {
  const [command, ...rest] = process.argv.slice(2)
  const opt = name => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : undefined }
  const dist = resolve(root, opt('--dist') ?? 'dist-agent-wallet')
  if (command === 'keygen') {
    const out = opt('--out')
    if (!out || !isAbsolute(out)) throw new Error('Use --out with an absolute folder outside any repository.')
    if (!relative(root, resolve(out)).startsWith('..') || insideRepo(out)) throw new Error('Refusing to write a private key inside a git repository. Choose a private folder.')
    if (!existsSync(out) || !statSync(out).isDirectory()) throw new Error('The --out folder must exist.')
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const path = join(out, 'agent-wallet-signing.key.pem')
    writeFileSync(path, privateKey.export({ format: 'pem', type: 'pkcs8' }), { flag: 'wx', mode: 0o600 })
    const pub = rawPublicKey(publicKey)
    console.log(`Private key written to ${path}. Keep it private and backed up; never commit it.`)
    console.log(`Public key (pin this in Nebula): ${pub}`)
    console.log(`Key id: ${keyIdOf(pub)}`)
    return
  }
  if (command === 'sign') {
    const keyPath = opt('--key')
    if (!keyPath) throw new Error('Use --key <private.pem>.')
    const { generateAgentWallet, BUNDLE } = await import('./build-agent-wallet.mjs')
    const bundlePath = join(dist, BUNDLE)
    const { bundle: fresh } = await generateAgentWallet()
    if (!existsSync(bundlePath) || readFileSync(bundlePath, 'utf8') !== fresh) throw new Error('Bundle is missing or stale. Run npm run build:agent-wallet first.')
    const release = signRelease(readFileSync(bundlePath), addonVersion(), createPrivateKey(readFileSync(keyPath)))
    writeFileSync(join(dist, RELEASE_FILE), `${JSON.stringify(release, null, 2)}\n`)
    console.log(`Signed agent wallet ${release.version} (key ${release.keyId}). Release folder: ${dist}`)
    return
  }
  if (command === 'verify') {
    const pub = opt('--public-key')
    if (!pub) throw new Error('Use --public-key <base64>.')
    verifyRelease(JSON.parse(readFileSync(join(dist, RELEASE_FILE), 'utf8')), readFileSync(join(dist, 'agent-wallet.mjs')), pub)
    console.log('Release signature and bundle hash are valid.')
    return
  }
  throw new Error('Usage: agent-wallet-release.mjs keygen --out DIR | sign --key PEM [--dist DIR] | verify --public-key B64 [--dist DIR]')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exit(1) })
}
