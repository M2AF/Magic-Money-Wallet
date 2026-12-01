/**
 * Wires the vault, payout engine and Sepolia RPC into the agent-facing
 * WalletAccess and the owner-only controls used by the page.
 *
 * Owner controls are never reachable over MCP. Every change except Stop needs
 * the owner passphrase.
 */
import { createPublicClient, fallback, http } from 'viem'
import { sepolia } from 'viem/chains'
import { agentArgs } from '../main/agent-access-core'
import type { WalletAccess } from './core'
import { PayoutEngine, initialState, type Rpc } from './payout'
import { AgentWalletVault } from './vault'

/** Same public Sepolia endpoints as the wallet's TESTNET_PUBLIC_RPCS (src/main/chain-config.ts). */
export const SEPOLIA_RPCS = ['https://ethereum-sepolia-rpc.publicnode.com', 'https://rpc.sepolia.org']
export function sepoliaRpc(urls: string[] = SEPOLIA_RPCS): Rpc {
  return createPublicClient({ chain: sepolia, transport: fallback(urls.map(u => http(u, { timeout: 10_000, retryCount: 0 }))) }) as unknown as Rpc
}

export interface OwnerControls {
  view(): Record<string, unknown>
  balance(): Promise<string>
  setup(body: unknown): Promise<{ address: string }>
  configure(body: unknown): Promise<Record<string, unknown>>
  stop(): void
  resume(body: unknown): Promise<void>
  reveal(body: unknown): Promise<{ seed: string }>
}

export class AgentWalletRuntime {
  readonly engine: PayoutEngine
  private error: string | null = null
  private opening: Promise<void> | null = null

  constructor(readonly vault: AgentWalletVault, rpc: () => Rpc, now: () => number = Date.now) {
    this.engine = new PayoutEngine(vault, rpc, now)
  }

  /** Open an existing wallet once. Any failure leaves signing disabled with a clear reason. */
  open(): Promise<void> {
    if (!this.vault.exists()) return Promise.resolve()
    this.opening ??= (async () => {
      try { await this.vault.open(); this.engine.load(); this.error = null }
      catch (e) { this.error = e instanceof Error ? e.message : 'Agent wallet could not be opened.' }
    })()
    return this.opening
  }
  private ready(): void {
    if (this.error) throw new Error(this.error)
    if (!this.vault.isOpen()) throw new Error('Agent wallet is still opening. Retry shortly.')
  }

  access(): WalletAccess {
    return {
      exists: () => this.vault.exists(),
      openError: () => this.error ?? (this.vault.exists() && !this.vault.isOpen() ? 'Agent wallet is still opening. Retry shortly.' : null),
      address: () => { this.ready(); return this.vault.address() },
      stopped: () => { this.ready(); return this.engine.stopped() },
      config: () => { this.ready(); return this.engine.snapshot().config },
      remaining: () => { this.ready(); return this.engine.remaining() },
      balance: async () => { this.ready(); return this.engine.balance() },
      history: () => { this.ready(); return this.engine.snapshot().transactions },
      payout: async args => { this.ready(); return this.engine.payout(args) },
      action: async args => { this.ready(); return this.engine.action(args) },
    }
  }

  owner(onChange: () => void): OwnerControls {
    const body = (raw: unknown, keys: string[], required: string[] = keys) => agentArgs(raw, keys, required)
    const changed = <T>(value: T) => { onChange(); return value }
    return {
      view: () => {
        if (!this.vault.exists()) return { exists: false }
        if (this.error || !this.vault.isOpen()) return { exists: true, error: this.error ?? 'Opening…' }
        const s = this.engine.snapshot()
        return { exists: true, address: this.vault.address(), config: s.config, remaining: this.engine.remaining(), stopped: this.engine.stopped(),
          payouts: s.transactions.slice(-20).reverse().map(t => ({ requestId: t.requestId, to: t.to, valueRaw: t.valueRaw, state: t.state, txHash: t.txHash, explorerUrl: t.explorerUrl, error: t.error, createdAt: t.createdAt })) }
      },
      balance: async () => { this.ready(); return this.engine.balance() },
      setup: async raw => {
        const { passphrase } = body(raw, ['passphrase'])
        if (this.vault.exists()) throw new Error('An agent wallet already exists.')
        const address = await this.vault.create(passphrase, initialState())
        this.engine.load(); this.error = null
        return changed({ address })
      },
      configure: async raw => {
        const input = body(raw, ['passphrase', 'payouts', 'perSend', 'daily', 'total', 'maxFee'])
        this.ready()
        await this.vault.verifyOwner(input.passphrase)
        const config = this.engine.configure({ payouts: input.payouts, perSend: input.perSend, daily: input.daily, total: input.total, maxFee: input.maxFee })
        return changed({ config })
      },
      // Stop needs no passphrase: stopping must never be slower than the agent.
      stop: () => { this.ready(); this.engine.stop(); onChange() },
      resume: async raw => {
        const { passphrase } = body(raw, ['passphrase'])
        this.ready()
        await this.vault.verifyOwner(passphrase)
        this.engine.resume(); onChange()
      },
      reveal: async raw => {
        const { passphrase } = body(raw, ['passphrase'])
        this.ready()
        await this.vault.verifyOwner(passphrase)
        return { seed: await this.vault.revealSeed() }
      },
    }
  }
}
