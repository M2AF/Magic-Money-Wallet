/**
 * The add-on's seams: same keys as the desktop wallet, and an agent store that
 * can never hand out a seed or the owner's config.
 */
import { describe, it, expect } from 'vitest'
import * as real from '../main/wallet-core'
import * as seam from './seams/wallet-core'
import * as store from './seams/secure-store'
import * as privacy from './seams/privacy'
import { AGENT_CHAINS, ownAddress } from './chains'
// @ts-expect-error -- untyped ESM build script
import { AGENT_SEAMS } from '../../scripts/build-agent-wallet.mjs'

// Public BIP-39 test vectors. Never funded on purpose; never use for real funds.
const MNEMONICS = [
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
  'legal winner thank year wave sausage worth useful legal winner thank yellow',
  'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo vote',
]

describe('agent wallet-core seam', () => {
  it('derives exactly the desktop wallet addresses on every non-privacy chain', async () => {
    for (const m of MNEMONICS) {
      for (const account of [0, 1]) {
        const mine = await seam.deriveAddresses(m, account), theirs = await real.deriveAddresses(m, account)
        expect(mine).toEqual(theirs)
      }
    }
  })
  it('signing keys match the desktop wallet', async () => {
    const m = MNEMONICS[1]
    expect(await seam.getEvmPrivateKey(m)).toBe(await real.getEvmPrivateKey(m))
    expect((await seam.getSolanaKeypair(m)).publicKey.toBase58()).toBe((await real.getSolanaKeypair(m)).publicKey.toBase58())
    for (const fn of ['getBitcoinKey', 'getBitcoinNestedKey', 'getBitcoinTaprootKey', 'getPolkadotKey', 'getTronKey', 'getDogecoinKey'] as const) {
      const a = await seam[fn](m), b = await real[fn](m)
      expect(Buffer.from(a.privateKey).toString('hex')).toBe(Buffer.from(b.privateKey).toString('hex'))
      expect(Buffer.from(a.publicKey).toString('hex')).toBe(Buffer.from(b.publicKey).toString('hex'))
    }
  })
  it('is mainnet only and has no privacy chains', async () => {
    await expect(seam.getBitcoinKey(MNEMONICS[0], 0, true)).rejects.toThrow('mainnet only')
    await expect(seam.derivePrivacyAddresses()).rejects.toThrow('Privacy chains')
    await expect(seam.getMoneroKeys()).rejects.toThrow('Privacy chains')
    const { validateZcashTransparent, validateMoneroAddress, ...excluded } = privacy
    for (const fn of Object.values(excluded)) await expect(fn()).rejects.toThrow('Privacy chains')
    expect(validateZcashTransparent('t1abc') || validateMoneroAddress('4abc')).toBe(false)
    expect(AGENT_CHAINS.map(c => c.id)).not.toEqual(expect.arrayContaining(['monero']))
    expect(AGENT_CHAINS.some(c => /monero|zcash|midnight/.test(c.id))).toBe(false)
  })
  it('every agent chain has an address from the seam', async () => {
    const a = await seam.deriveAddresses(MNEMONICS[0])
    for (const c of AGENT_CHAINS) expect(ownAddress(a, c.family)).toMatch(/^[0-9A-Za-z]{20,110}$/)
  })
})

describe('agent store seam', () => {
  it('never returns a seed and exposes no owner wallet functions', () => {
    expect(() => store.loadMnemonic()).toThrow('holds no seed')
    expect(store.walletExists()).toBe(false)
    expect(store.isUnlocked()).toBe(false)
    // The real secure-store's vault, unlock and key functions do not exist here at all.
    for (const name of ['saveMnemonic', 'unlock', 'verifyPassword', 'unlockWithHello', 'mnemonicFromPasskeyBackup', 'loadAgwSignerKey', 'loadAddresses', 'saveAddresses'])
      expect(name in store).toBe(false)
  })
  it('config is fixed mainnet with no user keys, custom chains or testnet', () => {
    const c = store.loadConfig()
    expect(c).toMatchObject({ testnetMode: false, privacyMode: false, customChains: [], customTokens: [], alchemyKey: '', heliusKey: '' })
    expect(c.swapProxyUrl).toBe('https://api.magicmoney.dev')
    expect(Object.isFrozen(c)).toBe(true)
    expect(() => store.saveConfig({ testnetMode: true })).toThrow('fixed')
    expect(store.loadConfig().testnetMode).toBe(false)
  })
  it('caches are bounded and copy on read', async () => {
    store.saveTokenMetaCache(Object.fromEntries(Array.from({ length: 2100 }, (_, i) => [`k${i}`, { symbol: 'X' } as never])))
    const cache = await store.loadTokenMetaCache()
    expect(Object.keys(cache)).toHaveLength(2000)
    delete cache.k2099
    expect(Object.keys(await store.loadTokenMetaCache())).toHaveLength(2000)
  })
  it('the build routes the core storage, wallet-core and privacy modules to these seams', () => {
    expect(AGENT_SEAMS).toEqual({
      'src/main/secure-store': 'src/agent-wallet/seams/secure-store.ts',
      'src/main/wallet-core': 'src/agent-wallet/seams/wallet-core.ts',
      'src/main/midnight': 'src/agent-wallet/seams/privacy.ts',
      'src/main/monero': 'src/agent-wallet/seams/privacy.ts',
      'src/main/zcash': 'src/agent-wallet/seams/privacy.ts',
  'src/main/monero-pure': 'src/agent-wallet/seams/privacy.ts',
    })
  })
})
