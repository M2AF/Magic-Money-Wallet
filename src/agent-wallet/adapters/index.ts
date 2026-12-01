/** Chain → send adapter routing for the agent wallet. */
import type { Connection } from '@solana/web3.js'
import type { AgentChain } from '../chains'
import type { Adapter, Adapters, TokenInfo } from '../engine'
import { evmBroadcast, evmRpc, evmToken, oneStepEvmAdapter, strictEvmAdapter, type EvmBroadcast, type EvmRpc } from './evm'
import { bitcoinIo, bitcoinStrictAdapter, cardanoStrictAdapter, dogecoinAdapter, solanaConnection, solanaStrictAdapter, solanaTokenAdapter, splToken, tronAdapter, type BitcoinIo } from './native'

/** Network access, injectable so tests never reach a live node. */
export interface ChainIo {
  evmRpc(chainId: number): EvmRpc
  evmBroadcast(chainKey: string): EvmBroadcast
  solana(): Connection
  cardanoFetch: typeof fetch
  bitcoin: BitcoinIo
  now(): number
}
export const LIVE_IO: ChainIo = { evmRpc, evmBroadcast, solana: solanaConnection, cardanoFetch: (...a) => fetch(...a), bitcoin: bitcoinIo, now: Date.now }

export function chainAdapters(io: ChainIo = LIVE_IO): Adapters {
  return {
    for(chain: AgentChain, asset: TokenInfo | null): Adapter | null {
      switch (chain.family) {
        case 'evm': {
          const rpc = () => io.evmRpc(chain.chainId!)
          return chain.path === 'strict' ? strictEvmAdapter(chain, rpc, () => io.evmBroadcast(chain.id)) : oneStepEvmAdapter(chain, rpc)
        }
        case 'solana': return asset ? solanaTokenAdapter(() => io.solana()) : solanaStrictAdapter(() => io.solana(), io.now)
        case 'cardano': return asset ? null : cardanoStrictAdapter(io.cardanoFetch, io.now)
        case 'bitcoin': return asset ? null : bitcoinStrictAdapter(io.bitcoin)
        case 'tron': return asset ? null : tronAdapter()
        case 'dogecoin': return asset ? null : dogecoinAdapter()
        default: return null
      }
    },
    async token(chain: AgentChain, asset: string): Promise<TokenInfo> {
      if (chain.family === 'evm') return evmToken(io.evmRpc(chain.chainId!), asset)
      if (chain.family === 'solana') return splToken(io.solana(), asset)
      throw new Error(`Token sends on ${chain.name} are not supported yet.`)
    },
  }
}
