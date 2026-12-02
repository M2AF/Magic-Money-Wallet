/**
 * The agent wallet's own key and state, in the add-on's data folder only.
 *
 *   key.dpapi   the agent's 24-word seed, sealed with Windows DPAPI (+ add-on entropy)
 *   owner.json  PBKDF2-SHA256 (600k) verifier for the owner passphrase; no key material
 *   state.json  config + payout journal, authenticated with an HMAC whose key is
 *               derived from the seed (so a file edit cannot widen limits or reset caps)
 *
 * The seed is unsealed once at open (to derive the addresses and MAC key) and again
 * inside each signing call (`withSeed`). Neither the seed nor any key is kept between calls.
 */
import * as nodeFs from 'node:fs'
import { join } from 'node:path'
import { createHmac, hkdfSync, pbkdf2, randomBytes, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import * as bip39 from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english'
import { HDKey } from '@scure/bip32'
import { privateKeyToAccount } from 'viem/accounts'
import { getAddress, type Hex } from 'viem'
import { readJsonObjectFile, writeJsonObjectFileAtomic, type JsonMapFs } from '../main/atomic-json-map-file'
import type { Sealer } from './dpapi'
import { deriveAddresses, type WalletAddresses } from './seams/wallet-core'

const pbkdf2Async = promisify(pbkdf2)
export const PBKDF2_ITERATIONS = 600_000
export const EVM_PATH = "m/44'/60'/0'/0/0"
export const MIN_PASSPHRASE = 12

/** EVM key for the agent seed at the standard first-account path (same as the wallet's account 1). */
export function deriveEvm(mnemonic: string): { address: string; privateKey: Hex } {
  if (!bip39.validateMnemonic(mnemonic, wordlist)) throw new Error('Invalid agent seed.')
  const node = HDKey.fromMasterSeed(bip39.mnemonicToSeedSync(mnemonic)).derive(EVM_PATH)
  if (!node.privateKey) throw new Error('Key derivation failed.')
  const privateKey = `0x${Buffer.from(node.privateKey).toString('hex')}` as Hex
  node.privateKey.fill(0)
  return { address: privateKeyToAccount(privateKey).address, privateKey }
}
function macKeyFor(mnemonic: string): Buffer {
  const seed = bip39.mnemonicToSeedSync(mnemonic)
  try { return Buffer.from(hkdfSync('sha256', seed, Buffer.alloc(0), 'magicmoney-agent-wallet/state-mac/v1', 32)) }
  finally { seed.fill(0) }
}

export class AgentWalletVault {
  readonly keyPath: string
  readonly ownerPath: string
  readonly statePath: string
  private macKey: Buffer | null = null
  private address_: string | null = null
  private addresses_: WalletAddresses | null = null
  private failures = 0
  private lockedUntil = 0

  constructor(readonly dir: string, private sealer: Sealer, private fs: JsonMapFs = nodeFs as unknown as JsonMapFs, private now: () => number = Date.now) {
    this.keyPath = join(dir, 'key.dpapi'); this.ownerPath = join(dir, 'owner.json'); this.statePath = join(dir, 'state.json')
  }

  exists(): boolean { return this.fs.existsSync(this.keyPath) }
  isOpen(): boolean { return !!this.macKey }
  address(): string { if (!this.address_) throw new Error('Agent wallet is not open.'); return this.address_ }
  /** Public addresses on every agent chain (same derivation as the desktop wallet, account 1). */
  addresses(): WalletAddresses { if (!this.addresses_) throw new Error('Agent wallet is not open.'); return { ...this.addresses_ } }

  /** First run. Refuses if any wallet file is already present: existing files are evidence and are never overwritten. */
  async create(passphrase: unknown, initialState: unknown): Promise<string> {
    return this.install(checkPassphrase(passphrase), bip39.generateMnemonic(wordlist, 256), initialState)
  }

  /**
   * Restore an agent wallet from its seed phrase (the owner's backup): the same
   * derivation and protection as create, with the owner's words. Only into an
   * empty folder (see archiveForReplace for a wallet that can no longer open).
   */
  async restore(passphrase: unknown, seed: unknown, initialState: unknown): Promise<string> {
    return this.install(checkPassphrase(passphrase), checkSeed(seed), initialState)
  }

  /**
   * Owner-only, for a wallet that cannot be opened (for example DPAPI refuses on a
   * new Windows account): after the CURRENT owner passphrase is checked (owner.json
   * needs no unsealing), move the wallet files into a dated backup folder inside the
   * data folder. Nothing is deleted. The caller then restores from the seed phrase.
   */
  async archiveForReplace(passphrase: unknown): Promise<string> {
    await this.verifyOwner(passphrase)
    const folder = join(this.dir, `replaced-${new Date(this.now()).toISOString().replace(/[:.]/g, '-')}`)
    this.fs.mkdirSync(folder, { recursive: true })
    for (const name of ['key.dpapi', 'owner.json', 'state.json', 'swap-sessions.json']) {
      const from = join(this.dir, name)
      if (this.fs.existsSync(from)) this.fs.renameSync(from, join(folder, name))
    }
    this.macKey = null; this.address_ = null; this.addresses_ = null
    return folder
  }

  private async install(pass: string, mnemonic: string, initialState: unknown): Promise<string> {
    if ([this.keyPath, this.ownerPath, this.statePath].some(p => this.fs.existsSync(p))) throw new Error('Agent wallet files already exist in this folder. Preserve them; they were not changed.')
    const plain = Buffer.from(mnemonic, 'utf8')
    let sealed: Buffer
    try { sealed = await this.sealer.seal(plain) } finally { plain.fill(0) }
    // Round-trip before writing anything, so a broken sealer can never strand funds.
    const check = await this.sealer.unseal(sealed)
    try { if (check.toString('utf8') !== mnemonic) throw new Error('Key protection self-check failed. Nothing was written.') } finally { check.fill(0) }
    const { address } = deriveEvm(mnemonic)
    const addresses = await deriveAddresses(mnemonic)
    const salt = randomBytes(16)
    const hash = await pbkdf2Async(pass, salt, PBKDF2_ITERATIONS, 32, 'sha256')
    this.macKey = macKeyFor(mnemonic); this.address_ = address; this.addresses_ = addresses
    // Key file last: exists() means the wallet is complete.
    this.writeState(initialState)
    writeJsonObjectFileAtomic(this.fs, this.dir, this.ownerPath, { version: 1, kdf: 'pbkdf2-sha256', iterations: PBKDF2_ITERATIONS, salt: salt.toString('base64'), hash: hash.toString('base64'), address })
    writeJsonObjectFileAtomic(this.fs, this.dir, this.keyPath, { version: 1, scheme: 'dpapi-currentuser+entropy', sealed: sealed.toString('base64'), address })
    return address
  }

  /** Unseal once to derive the address and state MAC key. Fails closed on any mismatch or missing file. */
  async open(): Promise<void> {
    const key = readJsonObjectFile(this.fs, this.keyPath)
    if (key.version !== 1 || typeof key.sealed !== 'string' || typeof key.address !== 'string') throw new Error('Agent key file is invalid; it was left untouched.')
    if (!this.fs.existsSync(this.statePath) || !this.fs.existsSync(this.ownerPath)) throw new Error('Agent wallet state is missing. Do not delete wallet files; restore them from backup.')
    const plain = await this.sealer.unseal(Buffer.from(key.sealed, 'base64'))
    try {
      const mnemonic = plain.toString('utf8')
      const { address } = deriveEvm(mnemonic)
      if (getAddress(key.address) !== address) throw new Error('Agent key does not match its recorded address.')
      this.addresses_ = await deriveAddresses(mnemonic)
      this.macKey = macKeyFor(mnemonic); this.address_ = address
    } finally { plain.fill(0) }
    this.readState() // authenticate now, not at first use
  }

  readState(): Record<string, unknown> {
    if (!this.macKey) throw new Error('Agent wallet is not open.')
    const file = readJsonObjectFile(this.fs, this.statePath)
    if (file.version !== 1 || typeof file.body !== 'string' || typeof file.mac !== 'string') throw new Error('Agent wallet state is invalid; it was left untouched.')
    const expected = createHmac('sha256', this.macKey).update(file.body).digest()
    const given = Buffer.from(file.mac, 'hex')
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new Error('Agent wallet state failed authentication. Signing is disabled; preserve the files.')
    return JSON.parse(file.body) as Record<string, unknown>
  }
  writeState(state: unknown): void {
    if (!this.macKey) throw new Error('Agent wallet is not open.')
    const body = JSON.stringify(state)
    writeJsonObjectFileAtomic(this.fs, this.dir, this.statePath, { version: 1, body, mac: createHmac('sha256', this.macKey).update(body).digest('hex') })
  }

  /**
   * Unseal the agent's seed for one signing operation and hand it to `use`.
   * The identity is checked against the opened wallet first; nothing is retained.
   * This is the only path from the sealed key to a signer.
   */
  async withSeed<T>(use: (mnemonic: string) => Promise<T>): Promise<T> {
    const key = readJsonObjectFile(this.fs, this.keyPath)
    if (typeof key.sealed !== 'string') throw new Error('Agent key file is invalid.')
    const plain = await this.sealer.unseal(Buffer.from(key.sealed, 'base64'))
    let mnemonic: string
    try { mnemonic = plain.toString('utf8') } finally { plain.fill(0) }
    if (deriveEvm(mnemonic).address !== this.address()) throw new Error('Signing identity mismatch.')
    return use(mnemonic)
  }

  /** Owner check with a slow KDF and a lockout after repeated failures. */
  async verifyOwner(passphrase: unknown): Promise<void> {
    if (this.now() < this.lockedUntil) throw new Error('Too many wrong passphrases. Wait a minute and try again.')
    const owner = readJsonObjectFile(this.fs, this.ownerPath)
    if (owner.version !== 1 || owner.iterations !== PBKDF2_ITERATIONS || typeof owner.salt !== 'string' || typeof owner.hash !== 'string') throw new Error('Owner file is invalid; it was left untouched.')
    const pass = typeof passphrase === 'string' && passphrase.length <= 1024 ? passphrase : ''
    const hash = await pbkdf2Async(pass, Buffer.from(owner.salt, 'base64'), PBKDF2_ITERATIONS, 32, 'sha256')
    const expected = Buffer.from(owner.hash, 'base64')
    if (!pass || expected.length !== hash.length || !timingSafeEqual(hash, expected)) {
      if (++this.failures >= 5) { this.failures = 0; this.lockedUntil = this.now() + 60_000 }
      throw new Error('Owner passphrase is incorrect.')
    }
    this.failures = 0
  }

  /** Owner-only seed reveal for backup. Caller must have verified the passphrase. */
  async revealSeed(): Promise<string> {
    const key = readJsonObjectFile(this.fs, this.keyPath)
    if (typeof key.sealed !== 'string') throw new Error('Agent key file is invalid.')
    const plain = await this.sealer.unseal(Buffer.from(key.sealed, 'base64'))
    try { return plain.toString('utf8') } finally { plain.fill(0) }
  }
}

/** A BIP-39 phrase (12-24 English words, valid checksum), normalized the way the desktop wallet does. */
export function checkSeed(value: unknown): string {
  if (typeof value !== 'string' || value.length > 400) throw new Error('Enter the 12 or 24 words of the seed phrase.')
  const words = value.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (![12, 15, 18, 21, 24].includes(words.length)) throw new Error('A seed phrase has 12, 15, 18, 21 or 24 words.')
  const mnemonic = words.join(' ')
  if (!bip39.validateMnemonic(mnemonic, wordlist)) throw new Error('That seed phrase is not valid (a word is misspelled or out of order).')
  return mnemonic
}

export function checkPassphrase(value: unknown): string {
  if (typeof value !== 'string' || value.length < MIN_PASSPHRASE || value.length > 1024) throw new Error(`Choose an owner passphrase of at least ${MIN_PASSPHRASE} characters.`)
  return value
}
