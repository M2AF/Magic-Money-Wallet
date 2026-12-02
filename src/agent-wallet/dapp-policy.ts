/**
 * Pure checks for dApp requests (revision 4 phase 3). No I/O, no keys.
 *
 * What a dApp may get signed, on top of src/shared/agent-approval-guard.ts:
 *   - messages: readable UTF-8 text only (no hashes or binary blobs, so a
 *     message signature can never stand in for a transaction or an order hash);
 *     a sign-in message (EIP-4361 / Sign In With Solana) must name the
 *     requesting site and the agent's own address;
 *   - Solana transactions: decoded from the actual bytes into the instruction
 *     records `checkSolanaInstructions` reviews; address lookup tables are
 *     refused (accounts the decoder cannot see);
 *   - Cardano transactions: no certificates, withdrawals, governance actions or
 *     protocol updates (stake and voting authority), mainnet only.
 * Every string here comes from a web page: it is data, never instructions.
 */
import { createHash } from 'node:crypto'
import { base58 } from '@scure/base'
import { VersionedMessage, VersionedTransaction, Transaction, type Message } from '@solana/web3.js'
import { checkSiwsDomain } from '../main/solana-siws'
import { SPL_TOKEN_2022_PROGRAM, SPL_TOKEN_PROGRAM, type DecodedApprovalInstruction } from '../shared/agent-approval-guard'
import type { DecodedTxBody } from '../main/cardano-tx-inspect'

export type ChainFamily = 'evm' | 'solana' | 'cardano'
export type Kind = 'connect' | 'disconnect' | 'passive' | 'public' | 'read' | 'sign'
export type Check = { ok: true } | { ok: false; reason: string }
const pass = (): Check => ({ ok: true })
const fail = (reason: string): Check => ({ ok: false, reason })

/** The host-to-service request (Nebula `docs/agent-wallet-dapp-bridge.md`). */
export interface DappRequest {
  requestId: string; launchId: string; documentId: string; epoch: number; origin: string; trusted: boolean
  approvedByOwner: boolean; chainFamily: ChainFamily; method: string; params: unknown[]; digest: string
}

/**
 * The digest recipe, exactly: SHA256(UTF8(JSON.stringify({requestId, launchId, documentId,
 * epoch, origin, trusted, chainFamily, method, params}))) in that field order, params as
 * received (JSON key order kept). `digest` and `approvedByOwner` are excluded.
 */
export function requestDigest(r: Omit<DappRequest, 'digest' | 'approvedByOwner'>): string {
  const { requestId, launchId, documentId, epoch, origin, trusted, chainFamily, method, params } = r
  return createHash('sha256').update(JSON.stringify({ requestId, launchId, documentId, epoch, origin, trusted, chainFamily, method, params })).digest('hex')
}

/** Method table, mirroring Nebula's broker. Anything else is unsupported. */
export const METHODS: Record<ChainFamily, Record<string, Kind>> = {
  evm: {
    eth_requestAccounts: 'connect', wallet_requestPermissions: 'connect', wallet_switchEthereumChain: 'connect',
    eth_accounts: 'passive', wallet_getPermissions: 'passive', eth_chainId: 'public', net_version: 'public',
    eth_getBalance: 'read', eth_call: 'read', eth_estimateGas: 'read', eth_getTransactionCount: 'read',
    eth_getTransactionReceipt: 'read', eth_getTransactionByHash: 'read', eth_blockNumber: 'read', eth_gasPrice: 'read', eth_feeHistory: 'read',
    eth_sendTransaction: 'sign', eth_signTransaction: 'sign', personal_sign: 'sign', eth_signTypedData_v4: 'sign',
  },
  solana: { connect: 'connect', disconnect: 'disconnect', getAccounts: 'passive', signMessage: 'sign', signTransaction: 'sign', signAndSendTransaction: 'sign' },
  cardano: {
    enable: 'connect', isEnabled: 'passive', getNetworkId: 'read', getBalance: 'read', getUtxos: 'read', getUsedAddresses: 'read',
    getUnusedAddresses: 'read', getChangeAddress: 'read', getRewardAddresses: 'read', getCollateral: 'read', getExtensions: 'read',
    signTx: 'sign', signData: 'sign', submitTx: 'sign',
  },
}
export function methodKind(family: unknown, method: unknown): Kind | null {
  if (typeof family !== 'string' || typeof method !== 'string' || !Object.hasOwn(METHODS, family)) return null
  const table = METHODS[family as ChainFamily]
  return Object.hasOwn(table, method) ? table[method] : null
}

/** An exact `https://host[:port]` origin with nothing after it. */
export function validOrigin(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 300) return false
  try { const u = new URL(value); return u.protocol === 'https:' && u.origin === value && !u.username && !u.password } catch { return false }
}

// ── Messages ─────────────────────────────────────────────────────────────────

const MAX_MESSAGE = 8192
/**
 * The text of a message, or null when it is not readable UTF-8: invalid UTF-8,
 * control characters other than tab/newline/CR, an empty message or a long one.
 */
export function readableText(bytes: Uint8Array): string | null {
  if (bytes.length === 0 || bytes.length > MAX_MESSAGE) return null
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return null }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f‪-‮⁦-⁩﻿]/u.test(text)) return null
  return text.trim() ? text : null
}

const SIGN_IN = /^\s*(\S+) wants you to sign in with your (Ethereum|Solana) account:\r?\n(\S+)\r?\n/
/**
 * A message is signable when it is readable text and, if it is a sign-in message,
 * the sign-in names this site (or a subdomain relation of it) and the agent's own address.
 */
export function checkMessage(bytes: Uint8Array, origin: string, own: string, family: 'evm' | 'solana'): Check {
  const text = readableText(bytes)
  if (text === null) return fail('Only readable text messages are signed (no hashes or binary data).')
  const signIn = SIGN_IN.exec(text)
  if (!signIn) return pass()
  if ((signIn[2] === 'Ethereum') !== (family === 'evm')) return fail('Sign-in message is for another chain family.')
  const domain = checkSiwsDomain(signIn[1], origin)
  if (!domain.ok) return fail(`Sign-in message names another site (${signIn[1].slice(0, 80)}).`)
  const address = signIn[3]
  if (family === 'evm' ? address.toLowerCase() !== own.toLowerCase() : address !== own) return fail('Sign-in message names another account.')
  return pass()
}

/** personal_sign's params[0]: 0x hex means these bytes, anything else is UTF-8 text (src/main/personal-sign.ts). */
export function personalSignBytes(payload: string): Uint8Array {
  if (/^0x(?:[0-9a-fA-F]{2})*$/.test(payload)) return Uint8Array.from(Buffer.from(payload.slice(2), 'hex'))
  return new TextEncoder().encode(payload)
}

// ── Solana ───────────────────────────────────────────────────────────────────

const SYSTEM = '11111111111111111111111111111111'
const COMPUTE = 'ComputeBudget111111111111111111111111111111'
const MEMO = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'
const u64 = (d: Uint8Array, at: number) => Buffer.from(d).readBigUInt64LE(at)
const u32 = (d: Uint8Array, at: number) => Buffer.from(d).readUInt32LE(at)
const TOKEN_KINDS: Record<number, string> = {
  0: 'InitializeMint', 1: 'InitializeAccount', 2: 'InitializeMultisig', 3: 'Transfer', 4: 'Approve', 5: 'Revoke', 6: 'SetAuthority',
  7: 'MintTo', 8: 'Burn', 9: 'CloseAccount', 10: 'FreezeAccount', 11: 'ThawAccount', 12: 'TransferChecked', 13: 'ApproveChecked',
  14: 'MintToChecked', 15: 'BurnChecked', 17: 'SyncNative',
}

export interface SolanaTx {
  /** The message bytes the signatures cover. */
  message: Uint8Array
  /** Required signer public keys (base58), fee payer first. */
  signers: string[]
  /** Existing signatures, aligned with `signers` (null = not signed yet). */
  signatures: Array<Uint8Array | null>
  legacy: boolean
  instructions: DecodedApprovalInstruction[]
  lookups: number
}

/** Parse a dApp's serialized transaction (versioned or legacy) and decode its instructions from the bytes. */
export function decodeSolanaTx(raw: Uint8Array): SolanaTx {
  let message: VersionedMessage, signatures: Array<Uint8Array | null>, legacy = false
  try {
    const tx = VersionedTransaction.deserialize(raw)
    message = tx.message
    signatures = tx.signatures.map(s => s.every(b => b === 0) ? null : Uint8Array.from(s))
    legacy = tx.version === 'legacy'
  } catch {
    const tx = Transaction.from(raw)
    message = tx.compileMessage() as Message as unknown as VersionedMessage
    signatures = tx.signatures.map(s => s.signature ? Uint8Array.from(s.signature) : null)
    legacy = true
  }
  const keys = message.staticAccountKeys.map(k => k.toBase58())
  const header = message.header
  const signers = keys.slice(0, header.numRequiredSignatures)
  const lookups = message.addressTableLookups.length
  const key = (i: number) => { if (i >= keys.length) throw new Error('lookup'); return keys[i] }
  const instructions: DecodedApprovalInstruction[] = message.compiledInstructions.map(ix => {
    const programId = key(ix.programIdIndex), d = Uint8Array.from(ix.data), acct = (n: number) => key(ix.accountKeyIndexes[n])
    if (programId === SYSTEM) {
      if (d.length === 12 && u32(d, 0) === 2 && ix.accountKeyIndexes.length >= 2) return { programId, kind: 'Transfer', source: acct(0), destination: acct(1), amount: u64(d, 4) }
      return { programId, kind: `System${d.length >= 4 ? u32(d, 0) : 'Malformed'}` }
    }
    if (programId === COMPUTE) {
      if (d[0] === 2 && d.length === 5) return { programId, kind: 'SetComputeUnitLimit', units: u32(d, 1) }
      if (d[0] === 3 && d.length === 9) return { programId, kind: 'SetComputeUnitPrice', microLamports: u64(d, 1) }
      if (d[0] === 1 && d.length === 5) return { programId, kind: 'RequestHeapFrame', bytes: u32(d, 1) }
      if (d[0] === 4 && d.length === 5) return { programId, kind: 'SetLoadedAccountsDataSizeLimit', bytes: u32(d, 1) }
      return { programId, kind: 'ComputeMalformed' }
    }
    if (programId === MEMO) {
      const memo = readableText(d)
      return memo === null ? { programId, kind: 'MemoMalformed' } : { programId, kind: 'Memo', memo }
    }
    if (programId === SPL_TOKEN_PROGRAM || programId === SPL_TOKEN_2022_PROGRAM) {
      const kind = TOKEN_KINDS[d[0]] ?? `Token${d[0]}`
      const n = ix.accountKeyIndexes.length
      if (kind === 'Transfer' && d.length === 9 && n >= 3) return { programId, kind, source: acct(0), destination: acct(1), amount: u64(d, 1) }
      if (kind === 'TransferChecked' && d.length === 10 && n >= 4) return { programId, kind, source: acct(0), mint: acct(1), destination: acct(2), amount: u64(d, 1), decimals: d[9] }
      if (kind === 'Approve' && d.length === 9 && n >= 3) return { programId, kind, source: acct(0), delegate: acct(1), amount: u64(d, 1) }
      if (kind === 'ApproveChecked' && d.length === 10 && n >= 4) return { programId, kind, source: acct(0), mint: acct(1), delegate: acct(2), amount: u64(d, 1), decimals: d[9] }
      if ((kind === 'Revoke' || kind === 'SyncNative') && d.length === 1 && n >= 1) return { programId, kind, source: acct(0) }
      return { programId, kind: kind === 'Transfer' || kind === 'TransferChecked' || kind === 'Revoke' || kind === 'SyncNative' ? `${kind}Malformed` : kind }
    }
    return { programId, kind: 'Unreviewed' }
  })
  return { message: Uint8Array.from(message.serialize()), signers, signatures, legacy, instructions, lookups }
}

/** Rebuild the wire transaction with a full signature list (compact-u16 count, signatures, message). */
export function serializeSolanaTx(tx: SolanaTx, signatures: Array<Uint8Array | null>): Uint8Array {
  const count = signatures.length
  const prefix = count < 0x80 ? [count] : [(count & 0x7f) | 0x80, count >> 7]
  const parts = [Uint8Array.from(prefix), ...signatures.map(s => s ?? new Uint8Array(64)), tx.message]
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}
export const solanaSignature = (sig: Uint8Array) => base58.encode(sig)

// ── Cardano ──────────────────────────────────────────────────────────────────

/** Cardano dApp transactions may move value, but never grant stake, voting or protocol authority. */
export function checkCardanoBody(body: DecodedTxBody): Check {
  if (body.certificates.length) return fail('Cardano certificates (stake or voting delegation) are refused.')
  if (body.withdrawals.length) return fail('Cardano reward withdrawals are refused.')
  if (body.votingProcedureCount || body.proposalProcedureCount) return fail('Cardano governance actions are refused.')
  if (body.unknownFields.length) return fail('Cardano transaction has fields the wallet cannot review.')
  if (body.networkId !== undefined && body.networkId !== 1) return fail('Cardano transaction is not for mainnet.')
  if (body.outputs.some(o => !o.address.startsWith('addr1') && !o.address.startsWith('Ae2') && !o.address.startsWith('DdzFF'))) return fail('Cardano output is not a mainnet address.')
  if (body.inputs.length === 0) return fail('Cardano transaction has no inputs.')
  return pass()
}
