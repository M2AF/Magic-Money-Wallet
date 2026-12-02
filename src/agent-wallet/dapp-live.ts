/**
 * Live chain I/O for dApp requests, through the wallet core with the agent
 * store's fixed mainnet config (the same nodes the agent's sends use).
 * Broadcasts are one request with no retry: an uncertain outcome stays unknown.
 */
import { createPublicClient, http, type Hex } from 'viem'
import { EVM_CHAINS, customEvmSenders, evmReadClient } from '../main/tx-sender'
import { cip30GetBalance, cip30GetCollateral, cip30GetUtxos, cip30SubmitTx } from '../main/cardano-cip30'
import { agentConfig } from './seams/secure-store'
import { solanaConnection } from './adapters/native'
import type { AgentChain } from './chains'
import type { DappNet, EvmDappRpc } from './dapp'

export function liveDappNet(): DappNet {
  return {
    evm(chain: AgentChain) {
      const config = agentConfig()
      const read = evmReadClient(chain.chainId!, config)
      const entry = customEvmSenders(config)[chain.id] ?? EVM_CHAINS[chain.id]
      if (!read || !entry || entry.chain.id !== chain.chainId) throw new Error(`${chain.name} is not a network the wallet can use right now.`)
      const primary = createPublicClient({ chain: entry.chain, transport: http(entry.rpcUrl(config), { timeout: 20_000, retryCount: 0 }) })
      return {
        rpc: read as unknown as EvmDappRpc,
        broadcast: (raw: Hex) => primary.request({ method: 'eth_sendRawTransaction', params: [raw] }, { retryCount: 0 }) as Promise<string>,
      }
    },
    solana: {
      async simulate(raw) {
        const result = await solanaConnection().simulateTransaction(
          (await import('@solana/web3.js')).VersionedTransaction.deserialize(raw), { sigVerify: true, commitment: 'confirmed' })
        if (result.value.err) throw new Error('the transaction fails on chain')
      },
      send: raw => solanaConnection().sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }),
    },
    cardano: {
      balance: address => cip30GetBalance(address, agentConfig()),
      utxos: address => cip30GetUtxos(address, agentConfig()),
      collateral: (address, amount) => cip30GetCollateral(address, agentConfig(), amount),
      submit: tx => cip30SubmitTx(tx, agentConfig()),
    },
  }
}
