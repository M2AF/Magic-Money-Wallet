/**
 * Pure approval-policy checks. Intent/expectedApproval MUST come from the service's
 * own validated trade, never from dApp-supplied metadata. Amounts are raw units.
 *
 * An ok call is only clear of the DIRECT approval patterns checked here. It is
 * NOT proof that arbitrary bytecode cannot spend/delegate via calls/CPI. The
 * signing service still needs verified builders, complete nested-call decoding,
 * simulation, origin binding and its last-moment Stop check. Known opaque batch
 * envelopes are refused here; don't unwrap them using page-supplied descriptions.
 * ERC-20 approve shares a selector with ERC-721: the service must establish the
 * token's actual standard before providing an ERC-20 expectedApproval.
 */
import { base58 } from '@scure/base'
import { decodeFunctionData, encodeFunctionData, hashTypedData, parseAbi, toFunctionSelector } from 'viem'

export type ApprovalCheck = { ok: true } | { ok: false; reason: string }
export type ApprovalAmount = bigint | number | string
export interface EvmExpectedApproval { token: string; spender: string; amount: ApprovalAmount }
export interface EvmApprovalContext { expectedApproval?: EvmExpectedApproval }
export interface EvmApprovalCall { chainId: ApprovalAmount; to: string; data: string; value?: ApprovalAmount }

// A conservative raw-unit approval ceiling, not a transfer/spending budget. In
// particular, refuse uint128/160/256 sentinels even when the claimed intent agrees.
// Raising it needs policy review; there is deliberately no fiat valuation here.
export const MAX_EXACT_EVM_APPROVAL = (1n << 128n) - 2n
const MAX_UINT256 = (1n << 256n) - 1n
const MAX_UINT64 = (1n << 64n) - 1n
const PERMIT2_ADDRESSES = new Set([
  '0x000000000022d473030f116ddee9f6b43ac78ba3',
  '0x0000000000225e31d15943971f47ad3022f714fa', // zkSync deployment
])
const approvalAbi = parseAbi([
  'function approve(address spender, uint256 amount)',
  'function increaseAllowance(address spender, uint256 amount)',
  'function setApprovalForAll(address operator, bool approved)',
])
const APPROVE = '0x095ea7b3'
const INCREASE = '0x39509351'
const APPROVE_ALL = '0xa22cb465'
const forbiddenEnvelopes = new Set<string>([
  'multicall(bytes[])', 'multicall(uint256,bytes[])',
  'aggregate((address,bytes)[])', 'tryAggregate(bool,(address,bytes)[])',
  'aggregate3((address,bool,bytes)[])', 'aggregate3Value((address,bool,uint256,bytes)[])',
  'execute(bytes,bytes[])', 'execute(bytes,bytes[],uint256)',
  // ERC-1363 grants allowance and invokes a callback; it cannot bypass intent
  // checking by using a different selector. Historical additive alias likewise.
  'approveAndCall(address,uint256)', 'approveAndCall(address,uint256,bytes)',
  'increaseApproval(address,uint256)',
  'authorizeOperator(address)', // ERC-777: unrestricted operator authority
  'permit(address,address,uint256,uint256,uint8,bytes32,bytes32)',
  'permit(address,address,uint256,uint256,bool,uint8,bytes32,bytes32)',
].map(signature => toFunctionSelector(signature)))
const pass = (): ApprovalCheck => ({ ok: true })
const fail = (reason: string): ApprovalCheck => ({ ok: false, reason })
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const evmAddress = (value: unknown): value is string =>
  typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value)

function uint(value: unknown, max = MAX_UINT256): bigint | undefined {
  if (typeof value === 'number' && (!Number.isSafeInteger(value) || value < 0)) return
  if (typeof value !== 'bigint' && typeof value !== 'number' &&
      !(typeof value === 'string' && value.length <= 78 && /^(?:0|[1-9][0-9]*|0x[0-9a-fA-F]+)$/.test(value))) return
  const parsed = BigInt(value)
  return parsed >= 0n && parsed <= max ? parsed : undefined
}

export function checkEvmCall(call: unknown, context: EvmApprovalContext = {}): ApprovalCheck {
  try {
    if (!record(call) || !record(context) || !evmAddress(call.to) ||
        !uint(call.chainId) || typeof call.data !== 'string' || call.data.length > 2_000_002 ||
        !/^0x(?:[0-9a-fA-F]{2})*$/.test(call.data) ||
        (call.data !== '0x' && call.data.length < 10)) return fail('Malformed EVM call')
    const value = call.value === undefined ? 0n : uint(call.value)
    if (value === undefined) return fail('Malformed native value')
    const token = call.to.toLowerCase()
    if (PERMIT2_ADDRESSES.has(token)) return fail('Permit2 calls are refused')
    const selector = call.data.slice(0, 10).toLowerCase()
    if (forbiddenEnvelopes.has(selector)) return fail('Permit or opaque batch call requires a verified builder and is refused here')
    if (![APPROVE, INCREASE, APPROVE_ALL].includes(selector)) return pass()
    if (value !== 0n) return fail('Approval calls cannot carry native value')
    const decoded = decodeFunctionData({ abi: approvalAbi, data: call.data as `0x${string}` })
    // viem decodes a prefix; require canonical ABI so trailing/dirty bytes cannot
    // be interpreted differently by the actual target.
    const canonical = encodeFunctionData({ abi: approvalAbi, ...decoded })
    if (canonical.toLowerCase() !== call.data.toLowerCase()) return fail('Noncanonical approval calldata')
    if (decoded.functionName === 'setApprovalForAll') {
      return decoded.args[1] ? fail('Operator-wide approval is refused') : pass()
    }
    const [spender, amount] = decoded.args
    if (PERMIT2_ADDRESSES.has(spender.toLowerCase())) return fail('Approval to Permit2 is refused')
    if (amount > MAX_EXACT_EVM_APPROVAL) return fail('Unlimited or huge approval is refused')
    const expected = context.expectedApproval
    if (!record(expected) || !evmAddress(expected.token) || !evmAddress(expected.spender)) {
      return fail('Approval has no valid service-generated exact intent')
    }
    const expectedAmount = uint(expected.amount)
    if (expected.token.toLowerCase() !== token || expected.spender.toLowerCase() !== spender.toLowerCase() ||
        expectedAmount !== amount) return fail('Approval differs from the exact token, spender or amount')
    // increaseAllowance encodes an increment, not the final allowance. This API
    // intentionally has no allowance read; a matching increment proves nothing.
    if (decoded.functionName === 'increaseAllowance') return fail('Cannot prove resulting allowance; use approve of the exact amount')
    return pass()
  } catch { return fail('Malformed EVM approval input') }
}

/**
 * Deliberately allowlist simple login/message schemas rather than trying to
 * prove arbitrary EIP-712 semantics from a blacklist. Unknown schemas, nested
 * structs, arrays, opaque bytes and extra message fields fail closed. Permits,
 * transfer authorizations and orders are not login messages. A Seaport
 * OrderComponents signature is NOT a permit, but can authorize asset transfers
 * using existing approvals, so it is refused as spending authorization.
 *
 * Supported primary types: Login, SignIn, Authentication, Authenticate, Message.
 * Only the fields below, at least message/statement plus nonce. Text values are
 * data: no keyword scanning or following instructions inside the signed text.
 * This syntactic gate cannot certify a custom verifier's semantics; the service
 * must also bind the origin/domain and use a reviewed authentication protocol.
 */
const loginFields: Record<string, readonly string[]> = {
  wallet: ['address'], address: ['address'], account: ['address'],
  message: ['string'], statement: ['string'], nonce: ['string', 'uint256'],
  issuedAt: ['string', 'uint256'], expirationTime: ['string', 'uint256'],
  notBefore: ['string', 'uint256'], uri: ['string'], domain: ['string'],
  version: ['string'], chainId: ['uint256'], requestId: ['string'],
}
const domainFields: Record<string, string> = {
  name: 'string', version: 'string', chainId: 'uint256', verifyingContract: 'address', salt: 'bytes32',
}
const loginTypes = new Set(['Login', 'SignIn', 'Authentication', 'Authenticate', 'Message'])
const spendingName = /permit|approv|allowance|spender|transfer|authoriz|delegat|order|offer|consideration|operator|conduit|payment/i

export function checkEvmTypedData(typedDataJson: unknown): ApprovalCheck {
  try {
    if (typeof typedDataJson !== 'string' || typedDataJson.length > 65_536) return fail('Expected bounded typed-data JSON')
    const typed: unknown = JSON.parse(typedDataJson)
    if (!record(typed) || !record(typed.types) || !record(typed.domain) || !record(typed.message) ||
        typeof typed.primaryType !== 'string' ||
        Object.keys(typed).some(key => !['types', 'domain', 'message', 'primaryType'].includes(key))) return fail('Malformed typed data')
    if (evmAddress(typed.domain.verifyingContract) && PERMIT2_ADDRESSES.has(typed.domain.verifyingContract.toLowerCase())) {
      return fail('Permit2 typed data is refused')
    }
    for (const [name, fields] of Object.entries(typed.types)) {
      if (spendingName.test(name)) return fail('Typed data grants spending or transfer authority')
      if (!Array.isArray(fields) || fields.length > 32) return fail('Malformed typed-data fields')
      for (const field of fields) {
        if (!record(field) || typeof field.name !== 'string' || typeof field.type !== 'string' ||
            spendingName.test(field.name) || spendingName.test(field.type)) return fail('Unsafe or malformed typed-data field')
      }
    }
    if (!loginTypes.has(typed.primaryType) ||
        Object.keys(typed.types).some(name => name !== typed.primaryType && name !== 'EIP712Domain')) {
      return fail('Unreviewed typed-data schema; only simple login/messages are allowed')
    }
    const fields = typed.types[typed.primaryType]
    if (!Array.isArray(fields) || fields.length === 0) return fail('Missing login fields')
    const names = new Set<string>()
    for (const field of fields) {
      if (!record(field) || typeof field.name !== 'string' || typeof field.type !== 'string' ||
          Object.keys(field).some(key => !['name', 'type'].includes(key)) ||
          !Object.hasOwn(loginFields, field.name) || !loginFields[field.name].includes(field.type) || names.has(field.name)) {
        return fail('Unreviewed or duplicate login field')
      }
      names.add(field.name)
      const value = typed.message[field.name]
      if ((field.type === 'string' && (typeof value !== 'string' || value.length === 0 || value.length > 8192)) ||
          (field.type === 'address' && !evmAddress(value)) ||
          (field.type === 'uint256' && uint(value) === undefined)) return fail('Malformed login value')
    }
    if (!names.has('nonce') || (!names.has('message') && !names.has('statement')) ||
        Object.keys(typed.message).length !== names.size || Object.keys(typed.message).some(name => !names.has(name))) {
      return fail('Login needs nonce and message/statement with no undeclared fields')
    }
    for (const [name, value] of Object.entries(typed.domain)) {
      if (!Object.hasOwn(domainFields, name)) return fail('Unknown domain field')
      if ((domainFields[name] === 'string' && (typeof value !== 'string' || value.length === 0 || value.length > 1024)) ||
          (name === 'chainId' && !uint(value)) || (name === 'verifyingContract' && !evmAddress(value)) ||
          (name === 'salt' && (typeof value !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(value)))) return fail('Malformed domain')
    }
    if (typeof typed.domain.name !== 'string') return fail('Login domain name is required')
    const declaredDomain = typed.types.EIP712Domain
    if (declaredDomain !== undefined) {
      if (!Array.isArray(declaredDomain) || declaredDomain.length !== Object.keys(typed.domain).length) return fail('Domain schema mismatch')
      const domainNames = new Set<string>()
      for (const field of declaredDomain) {
        if (!record(field) || typeof field.name !== 'string' ||
            Object.keys(field).some(key => !['name', 'type'].includes(key)) || domainNames.has(field.name) ||
            !Object.hasOwn(typed.domain, field.name) || !Object.hasOwn(domainFields, field.name) ||
            field.type !== domainFields[field.name]) return fail('Domain schema mismatch')
        domainNames.add(field.name)
      }
    }
    // Exercise the same encoder the signer uses; errors remain policy failures.
    hashTypedData(typed as unknown as Parameters<typeof hashTypedData>[0])
    return pass()
  } catch { return fail('Malformed typed-data JSON or encoding') }
}

export const SPL_TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
export const SPL_TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
export interface SolanaExpectedApproval {
  /** SPL token ACCOUNT being delegated, not its mint. */
  source: string; delegate: string; amount: ApprovalAmount
  /** Required for ApproveChecked; authenticated by the decoder against the account. */
  mint?: string; decimals?: number
}
export interface SolanaApprovalContext { expectedApproval?: SolanaExpectedApproval }
/** Normalized from actual bytes by the service, never from page-provided labels. */
export interface DecodedApprovalInstruction {
  programId: string
  kind: string
  source?: string; delegate?: string; amount?: ApprovalAmount; mint?: string; decimals?: number
  destination?: string; units?: number; microLamports?: ApprovalAmount; bytes?: number; memo?: string
}
function solanaAddress(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 32 || value.length > 44) return false
  try { return base58.decode(value).length === 32 } catch { return false }
}

export function checkSolanaInstructions(instructions: unknown, context: SolanaApprovalContext = {}): ApprovalCheck {
  try {
    if (!Array.isArray(instructions) || instructions.length === 0 || instructions.length > 256 || !record(context)) {
      return fail('Malformed decoded instructions')
    }
    let approvals = 0
    for (const instruction of instructions) {
      if (!record(instruction) || !solanaAddress(instruction.programId) || typeof instruction.kind !== 'string') return fail('Malformed decoded instruction')
      if (/authority|delegat|permit/i.test(instruction.kind)) return fail('Authority changes are refused')
      const tokenProgram = instruction.programId === SPL_TOKEN_PROGRAM || instruction.programId === SPL_TOKEN_2022_PROGRAM
      if (!tokenProgram) {
        // Only well-defined non-authority instructions; opaque programs need a
        // separate reviewed decoder/simulation path, never a friendly label.
        const valid = instruction.programId === '11111111111111111111111111111111'
          ? instruction.kind === 'Transfer' && validTransfer(instruction)
          : instruction.programId === 'ComputeBudget111111111111111111111111111111'
            ? (instruction.kind === 'SetComputeUnitLimit' && validU32(instruction.units)) ||
              (instruction.kind === 'SetComputeUnitPrice' && uint(instruction.microLamports, MAX_UINT64) !== undefined) ||
              (['RequestHeapFrame', 'SetLoadedAccountsDataSizeLimit'].includes(instruction.kind) && validU32(instruction.bytes))
            : instruction.programId === 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr' &&
              instruction.kind === 'Memo' && typeof instruction.memo === 'string' && instruction.memo.length <= 1024
        if (!valid) return fail('Unreviewed or malformed Solana program/instruction')
        continue
      }
      if (instruction.kind !== 'Approve' && instruction.kind !== 'ApproveChecked') {
        const valid = instruction.kind === 'Transfer' ? validTransfer(instruction)
          : instruction.kind === 'TransferChecked' ? validTransfer(instruction) && validMint(instruction)
            : ['Revoke', 'SyncNative'].includes(instruction.kind) && solanaAddress(instruction.source)
        if (!valid) return fail('Unreviewed or malformed SPL instruction')
        continue
      }
      if (++approvals > 1) return fail('Multiple approvals need separate exact intents')
      const expected = context.expectedApproval
      const amount = uint(instruction.amount, MAX_UINT64)
      if (!record(expected) || !solanaAddress(expected.source) || !solanaAddress(expected.delegate) ||
          !solanaAddress(instruction.source) || !solanaAddress(instruction.delegate) ||
          amount === undefined || amount === MAX_UINT64 || uint(expected.amount, MAX_UINT64) !== amount ||
          instruction.source !== expected.source || instruction.delegate !== expected.delegate) return fail('SPL approval differs from exact account, delegate or amount')
      if (instruction.kind === 'ApproveChecked' &&
          (!solanaAddress(instruction.mint) || !solanaAddress(expected.mint) || instruction.mint !== expected.mint ||
           !Number.isInteger(instruction.decimals) || (instruction.decimals as number) < 0 || (instruction.decimals as number) > 255 ||
           instruction.decimals !== expected.decimals)) return fail('SPL checked approval differs from exact mint or decimals')
    }
    return pass()
  } catch { return fail('Malformed decoded Solana input') }
}

function validTransfer(instruction: Record<string, unknown>): boolean {
  return solanaAddress(instruction.source) && solanaAddress(instruction.destination) && uint(instruction.amount, MAX_UINT64) !== undefined
}
function validU32(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 0xffff_ffff
}
function validMint(instruction: Record<string, unknown>): boolean {
  return solanaAddress(instruction.mint) && Number.isInteger(instruction.decimals) &&
    (instruction.decimals as number) >= 0 && (instruction.decimals as number) <= 255
}
