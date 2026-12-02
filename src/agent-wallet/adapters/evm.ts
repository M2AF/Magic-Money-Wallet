/**
 * EVM sends.
 *
 * Strict path (Ethereum 1, Monad 143), generalized from the revision 3 payout
 * engine and mirroring src/main/agent-execution-desktop.ts:
 *   verify the chain id; the agent address has no code; native sends go only to
 *   plain addresses with exactly 21000 gas; token sends call `transfer` on a
 *   contract with code and an estimated gas limit; simulate; recheck nonce and
 *   fee immediately before signing; decode the signed bytes and recover the
 *   sender; broadcast once on one endpoint with no retry.
 *
 * One-step path (every other EVM chain): the core's sendEvmTransaction.
 */
import {
  createPublicClient, decodeFunctionResult, encodeFunctionData, erc20Abi, getAddress, http, keccak256, parseTransaction,
  recoverTransactionAddress, formatUnits, type Hex, type PublicClient, type TransactionSerialized,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { EVM_CHAINS, customEvmSenders, evmReadClient, estimateEvmFee, sendEvmTransaction, type SendAsset } from '../../main/tx-sender'
import { getEvmPrivateKey } from '../seams/wallet-core'
import { agentConfig } from '../seams/secure-store'
import type { AgentChain } from '../chains'
import type { AgentTx, OneStepAdapter, Plan, Receipt, StrictAdapter, TokenInfo } from '../engine'
import { cleanText } from '../text'

export type EvmRpc = Pick<PublicClient, 'getChainId' | 'getCode' | 'getTransactionCount' | 'getBalance' | 'getGasPrice' | 'estimateGas' | 'call'
  | 'getTransactionReceipt' | 'getTransaction' | 'getBlockNumber' | 'getBlock' | 'readContract'>
export type EvmBroadcast = (raw: Hex) => Promise<string>

const NATIVE_GAS = 21000n
const MAX_TOKEN_GAS = 200_000n
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const pad = (address: string) => `0x${address.slice(2).toLowerCase().padStart(64, '0')}`

/** Wallet's own RPC set for a chain (primary node first, then public fallbacks). */
export function evmRpc(chainId: number): EvmRpc {
  const client = evmReadClient(chainId, agentConfig())
  if (!client) throw new Error('Unsupported EVM network.')
  return client as unknown as EvmRpc
}
/** Broadcast once to the chain's primary node: one request, no retry, no fallback. */
export function evmBroadcast(chainKey: string): EvmBroadcast {
  const entry = EVM_CHAINS[chainKey]
  if (!entry) throw new Error('Unsupported EVM network.')
  const client = createPublicClient({ chain: entry.chain, transport: http(entry.rpcUrl(agentConfig()), { timeout: 20_000, retryCount: 0 }) })
  return raw => client.request({ method: 'eth_sendRawTransaction', params: [raw] }, { retryCount: 0 }) as Promise<string>
}

/** Token details read from the contract. The agent supplies only the address. */
export async function evmToken(rpc: EvmRpc, address: string): Promise<TokenInfo> {
  const token = getAddress(address)
  const code = await rpc.getCode({ address: token })
  if (!code || code === '0x') throw new Error('That address is not a token contract.')
  const [decimals, symbol] = await Promise.all([
    rpc.readContract({ address: token, abi: erc20Abi, functionName: 'decimals' }),
    rpc.readContract({ address: token, abi: erc20Abi, functionName: 'symbol' }).catch(() => 'TOKEN'),
  ])
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) throw new Error('Token decimals are invalid.')
  return { address: token, decimals, symbol: cleanText(symbol, 16) }
}

interface EvmCall { to: `0x${string}`; value: bigint; data: Hex }
function callFor(tx: AgentTx): EvmCall {
  if (!tx.asset) return { to: getAddress(tx.to), value: BigInt(tx.amountRaw), data: '0x' }
  return { to: getAddress(tx.asset), value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [getAddress(tx.to), BigInt(tx.amountRaw)] }) }
}

export function strictEvmAdapter(chain: AgentChain, rpc: () => EvmRpc, broadcast: () => EvmBroadcast): StrictAdapter {
  const chainId = chain.chainId!
  async function network(): Promise<EvmRpc> {
    const r = rpc()
    let id: number
    try { id = await r.getChainId() } catch { throw new Error('Network unavailable. Check the connection.') }
    if (id !== chainId) throw new Error(`RPC network is not ${chain.name}.`)
    return r
  }
  async function prepare(tx: AgentTx, fromRaw: string): Promise<Plan> {
    const r = await network()
    const from = getAddress(fromRaw), call = callFor(tx)
    const [fromCode, targetCode, nonce, balance, gasPrice] = await Promise.all([
      r.getCode({ address: from }), r.getCode({ address: call.to }), r.getTransactionCount({ address: from, blockTag: 'pending' }),
      r.getBalance({ address: from, blockTag: 'pending' }), r.getGasPrice(),
    ]).catch(() => { throw new Error('Network checks unavailable.') })
    if (fromCode && fromCode !== '0x') throw new Error('The agent wallet address has contract code; refusing to sign.')
    if (gasPrice <= 0n || !Number.isSafeInteger(nonce) || nonce < 0) throw new Error('Invalid fee or nonce from the network.')
    let gas: bigint
    if (!tx.asset) {
      if (targetCode && targetCode !== '0x') throw new Error('Native sends go only to plain wallet addresses, not contracts.')
      gas = NATIVE_GAS
    } else {
      if (!targetCode || targetCode === '0x') throw new Error('Token contract has no code.')
      let estimate: bigint
      try { estimate = await r.estimateGas({ account: from, to: call.to, value: 0n, data: call.data }) } catch { throw new Error('Token transfer simulation failed (balance or token rules).') }
      gas = (estimate * 12n) / 10n
      if (gas > MAX_TOKEN_GAS) throw new Error('Token transfer needs unusually high gas; refusing.')
    }
    const maxFee = gas * gasPrice
    if (balance < call.value + maxFee) throw new Error(`Not enough ${chain.symbol} for the amount plus the maximum network fee.`)
    let result: Hex | undefined
    try { result = (await r.call({ account: from, to: call.to, value: call.value, data: call.data, gas, gasPrice })).data } catch { throw new Error('Simulation failed. Nothing was sent.') }
    if (tx.asset && result && result !== '0x' && decodeFunctionResult({ abi: erc20Abi, functionName: 'transfer', data: result }) !== true) throw new Error('Token transfer simulation returned false.')
    return { nonce, gas: gas.toString(), gasPriceRaw: gasPrice.toString(), maxFeeRaw: maxFee.toString(), maxFee: formatUnits(maxFee, 18) }
  }
  return {
    kind: 'strict',
    prepare,
    async sign(tx, plan, fromRaw, mnemonic, assertRunning) {
      // Revalidate immediately before signing: nonce, fee ceiling and simulation.
      const fresh = await prepare(tx, fromRaw)
      if (fresh.nonce !== plan.nonce || BigInt(fresh.gasPriceRaw as string) > BigInt(plan.gasPriceRaw as string) || fresh.gas !== plan.gas) throw new Error('Nonce or fee changed. Nothing was sent; use a new requestId.')
      assertRunning()
      const account = privateKeyToAccount(await getEvmPrivateKey(mnemonic))
      if (!same(account.address, fromRaw)) throw new Error('Signing identity mismatch.')
      const call = callFor(tx), gas = BigInt(plan.gas as string), gasPrice = BigInt(plan.gasPriceRaw as string), nonce = plan.nonce as number
      const raw = await account.signTransaction({ chainId, type: 'legacy', to: call.to, value: call.value, data: call.data === '0x' ? undefined : call.data, nonce, gas, gasPrice })
      assertRunning()
      const decoded = parseTransaction(raw)
      const sender = await recoverTransactionAddress({ serializedTransaction: raw as TransactionSerialized })
      if (!same(sender, fromRaw) || decoded.chainId !== chainId || decoded.nonce !== nonce || !same(decoded.to ?? '', call.to) || (decoded.value ?? 0n) !== call.value
        || decoded.gas !== gas || decoded.gasPrice !== gasPrice || (decoded.data ?? '0x') !== call.data) throw new Error('Signed transaction failed verification.')
      return { hash: keccak256(raw), raw }
    },
    broadcast: (_tx, raw) => broadcast()(raw as Hex),
    async receipt(tx, fromRaw): Promise<Receipt> {
      const unknown: Receipt = { state: 'unknown', confirmations: 0, finalized: false }
      try {
        const r = await network(), hash = tx.txHash as Hex, call = callFor(tx), plan = tx.plan!
        const [receipt, transaction, height] = await Promise.all([r.getTransactionReceipt({ hash }), r.getTransaction({ hash }), r.getBlockNumber()])
        const canonical = await r.getBlock({ blockNumber: receipt.blockNumber })
        if (!same(transaction.from, fromRaw) || !same(transaction.to ?? '', call.to) || transaction.value !== call.value || transaction.nonce !== plan.nonce
          || transaction.chainId !== chainId || !same(receipt.transactionHash, hash) || canonical.hash !== receipt.blockHash || height < receipt.blockNumber
          || receipt.gasUsed > BigInt(plan.gas as string) || (transaction.input ?? '0x') !== call.data || receipt.effectiveGasPrice > BigInt(plan.gasPriceRaw as string)) return unknown
        if (tx.asset && receipt.status === 'success') {
          const moved = receipt.logs.some(l => same(l.address, call.to) && l.topics[0] === TRANSFER_TOPIC && same(l.topics[1] ?? '', pad(fromRaw)) && same(l.topics[2] ?? '', pad(tx.to)) && BigInt(l.data) === BigInt(tx.amountRaw))
          if (!moved) return unknown
        }
        let finalized = false
        try { finalized = (await r.getBlock({ blockTag: 'finalized' })).number! >= receipt.blockNumber } catch { /* inclusion is not finality */ }
        return { state: receipt.status === 'success' ? 'confirmed' : 'reverted', confirmations: Number(height - receipt.blockNumber + 1n), finalized }
      } catch { return unknown }
    },
  }
}

/** Core one-step sender for the other EVM chains (native coin or ERC-20). */
export function oneStepEvmAdapter(chain: AgentChain, rpc: () => EvmRpc): OneStepAdapter {
  const asset = (tx: AgentTx): SendAsset | undefined => tx.asset ? { kind: 'token', contractAddress: tx.asset, decimals: tx.decimals, symbol: tx.symbol } : undefined
  return {
    kind: 'one-step',
    async prepare(tx, from) {
      // The core's sendEvmTransaction falls back to Ethereum for a chain key it does not
      // know. Refuse here, before signing, unless the key resolves to this exact chain id.
      const entry = customEvmSenders(agentConfig())[chain.id] ?? EVM_CHAINS[chain.id]
      if (!entry || entry.chain.id !== chain.chainId) throw new Error(`${chain.name} is not a network the wallet can send on right now.`)
      const r = rpc()
      if (await r.getChainId() !== chain.chainId) throw new Error(`RPC network is not ${chain.name}.`)
      const fee = await estimateEvmFee(from, tx.to, tx.amount, agentConfig(), chain.id, asset(tx))
      const balance = await r.getBalance({ address: getAddress(from) })
      if (!tx.asset && balance < BigInt(tx.amountRaw)) throw new Error(`Not enough ${chain.symbol}.`)
      if (tx.asset) {
        const held = await r.readContract({ address: getAddress(tx.asset), abi: erc20Abi, functionName: 'balanceOf', args: [getAddress(from)] })
        if (held < BigInt(tx.amountRaw)) throw new Error(`Not enough ${tx.symbol}.`)
      }
      return { estimatedFee: cleanText(fee.fee, 40), feeSymbol: chain.symbol }
    },
    async send(tx, _from, mnemonic) {
      const result = await sendEvmTransaction(mnemonic, tx.to, tx.amount, agentConfig(), chain.id, 0, asset(tx))
      return { hash: result.txHash, explorerUrl: result.explorerUrl }
    },
    async receipt(tx, from): Promise<Receipt> {
      const r = rpc(), hash = tx.txHash as Hex
      const [receipt, transaction, height] = await Promise.all([r.getTransactionReceipt({ hash }), r.getTransaction({ hash }), r.getBlockNumber()])
      if (!same(transaction.from, from) || transaction.chainId !== chain.chainId) return { state: 'unknown', confirmations: 0, finalized: false }
      return { state: receipt.status === 'success' ? 'confirmed' : 'reverted', confirmations: Number(height - receipt.blockNumber + 1n), finalized: false }
    },
  }
}
