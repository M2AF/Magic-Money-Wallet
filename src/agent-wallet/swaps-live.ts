/**
 * The real wallet-core swap functions behind the agent's SwapCore interface,
 * always with the agent store's fixed mainnet config, plus the swap session
 * store in the add-on's own data folder.
 *
 * In the add-on bundle, src/main/swap-executor.ts reaches the network only
 * through the swap gate seams (scripts/build-agent-wallet.mjs, AGENT_SCOPED_SEAMS).
 */
import * as nodeFs from 'node:fs'
import { join } from 'node:path'
import { getAddress, type Hex } from 'viem'
import { getCrossSwapStatus, getSwapQuote } from '../main/swap-proxy'
import { executeBoundSwap, SwapPreflightError } from '../main/swap-executor'
import { setSwapSessionPersistence } from '../main/swap-sessions'
import { readJsonObjectFile, writeJsonObjectFileAtomic, type JsonMapFs } from '../main/atomic-json-map-file'
import { agentConfig } from './seams/secure-store'
import { evmRpc, evmToken, type EvmRpc } from './adapters/evm'
import { solanaConnection, splToken } from './adapters/native'
import type { Receipt } from './engine'
import { agentRouteRefusal, type SwapCore } from './swaps'

const UNKNOWN: Receipt = { state: 'unknown', confirmations: 0, finalized: false }

/** Source-chain receipt for a swap transaction sent from `from`. Any doubt is unknown. */
export async function evmSwapReceipt(rpc: EvmRpc, chainId: number, hash: string, from: string): Promise<Receipt> {
  const h = hash as Hex
  const [receipt, tx, height] = await Promise.all([rpc.getTransactionReceipt({ hash: h }), rpc.getTransaction({ hash: h }), rpc.getBlockNumber()])
  if (getAddress(tx.from) !== getAddress(from) || tx.chainId !== chainId || receipt.transactionHash.toLowerCase() !== hash.toLowerCase()) return UNKNOWN
  const canonical = await rpc.getBlock({ blockNumber: receipt.blockNumber })
  if (canonical.hash !== receipt.blockHash || height < receipt.blockNumber) return UNKNOWN
  let finalized = false
  try { finalized = (await rpc.getBlock({ blockTag: 'finalized' })).number! >= receipt.blockNumber } catch { /* inclusion is not finality */ }
  return { state: receipt.status === 'success' ? 'confirmed' : 'reverted', confirmations: Number(height - receipt.blockNumber + 1n), finalized }
}

export function liveSwapCore(): SwapCore {
  return {
    // The agent's exact-approval rules filter candidates before the core picks one.
    quote: req => getSwapQuote(req, agentConfig(), { refuse: agentRouteRefusal(req) }),
    execute: (bound, mnemonic, addresses) => executeBoundSwap(bound, mnemonic, agentConfig(), addresses, false),
    isPreflight: error => error instanceof SwapPreflightError,
    status: req => getCrossSwapStatus(req, agentConfig()),
    async sourceReceipt(chain, hash, from) {
      if (chain.family === 'evm') return evmSwapReceipt(evmRpc(chain.chainId!), chain.chainId!, hash, from)
      if (chain.id === 'solana') {
        const status = (await solanaConnection().getSignatureStatuses([hash], { searchTransactionHistory: true })).value[0]
        if (!status) return UNKNOWN
        if (status.err) return { state: 'reverted', confirmations: status.confirmations ?? 0, finalized: status.confirmationStatus === 'finalized' }
        if (status.confirmationStatus !== 'confirmed' && status.confirmationStatus !== 'finalized') return UNKNOWN
        return { state: 'confirmed', confirmations: status.confirmations ?? 0, finalized: status.confirmationStatus === 'finalized' }
      }
      // Cardano: the order and its fill are read by the core's status reader (destination evidence).
      return UNKNOWN
    },
    async token(chain, address) {
      if (chain.family === 'evm') return evmToken(evmRpc(chain.chainId!), address)
      if (chain.id === 'solana') return splToken(solanaConnection(), address)
      throw new Error(`Token details on ${chain.name} are not supported.`)
    },
  }
}

/**
 * Swap settlement sessions (evidence only: hashes, ids, amounts, states) in the
 * add-on's data folder. Cardano orders require acknowledged persistence before
 * the core submits them, so without this they would be refused.
 */
export function installSwapSessionStore(dir: string, fs: JsonMapFs = nodeFs as unknown as JsonMapFs): void {
  const path = join(dir, 'swap-sessions.json')
  setSwapSessionPersistence({
    load: async () => readJsonObjectFile(fs, path),
    save: map => writeJsonObjectFileAtomic(fs, dir, path, map),
  })
}
