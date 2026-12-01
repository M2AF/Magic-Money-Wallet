/**
 * Agent wallet seam for src/main/wallet-core.ts.
 *
 * The add-on build aliases every `./wallet-core` import in the chain code to this
 * module, so the real wallet-core (and with it the Midnight and Monero loaders)
 * never reaches the bundle. Derivation paths are the desktop wallet's exactly,
 * so the agent's seed opens the same addresses when imported into Magic Money.
 * wallet-core.parity.test.ts compares every address with the real wallet-core.
 *
 * Privacy chains (Monero, Zcash, Midnight) are deliberately absent.
 */
import * as bip39 from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english'
import { HDKey } from '@scure/bip32'
import { derivePath } from 'ed25519-hd-key'
import { Keypair } from '@solana/web3.js'
import { privateKeyToAccount } from 'viem/accounts'
import { sha256 } from '@noble/hashes/sha256'
import { ripemd160 } from '@noble/hashes/ripemd160'
import { blake2b } from '@noble/hashes/blake2b'
import { keccak_256 } from '@noble/hashes/sha3'
import { ed25519 } from '@noble/curves/ed25519'
import { secp256k1 } from '@noble/curves/secp256k1'
import { base58 } from '@scure/base'
import * as btc from '@scure/btc-signer'
import { deriveCardanoAddress, deriveCardanoStakeAddress } from '../../main/cardano-pure'

export type { WalletAddresses, TestnetAddresses, PrivacyAddresses, MnemonicWordCount } from '../../main/wallet-core'
import type { WalletAddresses } from '../../main/wallet-core'

export function normalizeMnemonic(phrase: string): string {
  return phrase.trim().toLowerCase().replace(/\s+/g, ' ')
}
export function validateMnemonic(phrase: string): boolean {
  return bip39.validateMnemonic(normalizeMnemonic(phrase), wordlist)
}

const seedOf = async (mnemonic: string) => {
  const cleaned = normalizeMnemonic(mnemonic)
  if (!validateMnemonic(cleaned)) throw new Error('Invalid BIP-39 mnemonic phrase')
  return bip39.mnemonicToSeed(cleaned)
}
function base58check(payload: Uint8Array): string {
  const checksum = sha256(sha256(payload)).slice(0, 4)
  return base58.encode(new Uint8Array([...payload, ...checksum]))
}
function ss58Encode(pubkey: Uint8Array, networkPrefix = 0): string {
  const payload = new Uint8Array([networkPrefix, ...pubkey])
  const checksum = blake2b(new Uint8Array([...Buffer.from('SS58PRE'), ...payload]), { dkLen: 64 }).slice(0, 2)
  return base58.encode(new Uint8Array([...payload, ...checksum]))
}
function tronAddress(privateKey: Uint8Array): string {
  const hash = keccak_256(secp256k1.getPublicKey(privateKey, false).slice(1))
  return base58check(new Uint8Array([0x41, ...hash.slice(-20)]))
}
const dogeAddress = (pub: Uint8Array) => base58check(new Uint8Array([0x1e, ...ripemd160(sha256(pub))]))
function node(seed: Uint8Array, path: string) {
  const n = HDKey.fromMasterSeed(seed).derive(path)
  if (!n.privateKey || !n.publicKey) throw new Error('Key derivation failed')
  return { privateKey: n.privateKey, publicKey: n.publicKey }
}

/** Public addresses of every non-privacy chain. Private keys are transient. */
export async function deriveAddresses(mnemonic: string, accountIndex = 0): Promise<WalletAddresses> {
  const seed = await seedOf(mnemonic)
  const seedHex = Buffer.from(seed).toString('hex')
  const evm = privateKeyToAccount(`0x${Buffer.from(node(seed, `m/44'/60'/${accountIndex}'/0/0`).privateKey).toString('hex')}`).address
  const solana = Keypair.fromSeed(derivePath(`m/44'/501'/${accountIndex}'/0'`, seedHex).key).publicKey.toBase58()
  const entropy = bip39.mnemonicToEntropy(normalizeMnemonic(mnemonic), wordlist)
  const btcNative = node(seed, `m/84'/0'/${accountIndex}'/0/0`).publicKey
  const btcNested = node(seed, `m/49'/0'/${accountIndex}'/0/0`).publicKey
  const btcTaproot = node(seed, `m/86'/0'/${accountIndex}'/0/0`).publicKey
  const dot = ed25519.getPublicKey(derivePath(`m/44'/354'/${accountIndex}'/0'/0'`, seedHex).key)
  return {
    evm,
    solana,
    cardano: deriveCardanoAddress(entropy, accountIndex),
    cardanoStake: deriveCardanoStakeAddress(entropy, accountIndex),
    bitcoin: btc.p2wpkh(btcNative).address!,
    bitcoinNested: btc.p2sh(btc.p2wpkh(btcNested)).address!,
    bitcoinTaproot: btc.p2tr(btcTaproot.slice(1)).address!,
    polkadot: ss58Encode(dot, 0),
    tron: tronAddress(node(seed, `m/44'/195'/${accountIndex}'/0/0`).privateKey),
    dogecoin: dogeAddress(node(seed, `m/44'/3'/${accountIndex}'/0/0`).publicKey),
    accountIndex,
  }
}

export async function getEvmPrivateKey(mnemonic: string, accountIndex = 0): Promise<`0x${string}`> {
  return `0x${Buffer.from(node(await seedOf(mnemonic), `m/44'/60'/${accountIndex}'/0/0`).privateKey).toString('hex')}`
}
export async function getSolanaKeypair(mnemonic: string, accountIndex = 0): Promise<Keypair> {
  const seed = await seedOf(mnemonic)
  return Keypair.fromSeed(derivePath(`m/44'/501'/${accountIndex}'/0'`, Buffer.from(seed).toString('hex')).key)
}
/** Mainnet only: the agent wallet has no testnet mode. */
const mainnetOnly = (testnet: boolean) => { if (testnet) throw new Error('The agent wallet is mainnet only.') }
export async function getBitcoinKey(mnemonic: string, accountIndex = 0, testnet = false) {
  mainnetOnly(testnet); return node(await seedOf(mnemonic), `m/84'/0'/${accountIndex}'/0/0`)
}
export async function getBitcoinNestedKey(mnemonic: string, accountIndex = 0, testnet = false) {
  mainnetOnly(testnet); return node(await seedOf(mnemonic), `m/49'/0'/${accountIndex}'/0/0`)
}
export async function getBitcoinTaprootKey(mnemonic: string, accountIndex = 0, testnet = false) {
  mainnetOnly(testnet); return node(await seedOf(mnemonic), `m/86'/0'/${accountIndex}'/0/0`)
}
export async function getPolkadotKey(mnemonic: string, accountIndex = 0) {
  const privateKey = derivePath(`m/44'/354'/${accountIndex}'/0'/0'`, Buffer.from(await seedOf(mnemonic)).toString('hex')).key
  return { privateKey, publicKey: ed25519.getPublicKey(privateKey) }
}
export async function getTronKey(mnemonic: string, accountIndex = 0) {
  const { privateKey } = node(await seedOf(mnemonic), `m/44'/195'/${accountIndex}'/0/0`)
  return { privateKey, publicKey: secp256k1.getPublicKey(privateKey, false), address: tronAddress(privateKey) }
}
export async function getDogecoinKey(mnemonic: string, accountIndex = 0) {
  const k = node(await seedOf(mnemonic), `m/44'/3'/${accountIndex}'/0/0`)
  return { ...k, address: dogeAddress(k.publicKey) }
}

const unsupported = async (): Promise<never> => { throw new Error('Privacy chains are not part of the agent wallet.') }
export const derivePrivacyAddresses = unsupported
export const deriveTestnetAddresses = unsupported
export const getMoneroKeys = unsupported
export const getZcashKey = unsupported
