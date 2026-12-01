/**
 * Agent wallet seam for the `@solana/web3.js` import of src/main/swap-executor.ts
 * ONLY. The executor broadcasts (and re-broadcasts) Solana swaps with
 * `connection.sendRawTransaction`; every call first passes the active swap gate
 * (Stop, planned message bytes). Every other export is web3.js itself.
 */
import { Connection as BaseConnection, type SendOptions, type TransactionSignature } from '@solana/web3.js'
import { gateSolanaRaw } from '../swap-gate'

export * from '@solana/web3.js'
export class Connection extends BaseConnection {
  override sendRawTransaction(raw: Buffer | Uint8Array | Array<number>, options?: SendOptions): Promise<TransactionSignature> {
    try { gateSolanaRaw(raw) } catch (e) { return Promise.reject(e) }
    return super.sendRawTransaction(raw, options)
  }
}
