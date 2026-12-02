/**
 * Wires the vault, send engine, chain adapters and read fetchers into the
 * agent-facing WalletAccess and the owner-only controls used by the page.
 *
 * Owner controls are never reachable over MCP. Every change except Stop needs
 * the owner passphrase.
 */
import { agentArgs } from '../main/agent-access-core'
import type { WalletAccess } from './core'
import { allChains, ownAddress } from './chains'
import { knownNameFor, liveChainId, type ChainIdReader } from './networks'
import { SendEngine, dappUnresolved, initialState, unresolved, type Adapters, type TxState } from './engine'
import { SwapEngine, swapView, type SwapCore } from './swaps'
import { liveSwapCore } from './swaps-live'
import { chainAdapters } from './adapters'
import { readHoldings, type Fetchers, type Holdings } from './reads'
import { AgentWalletVault, checkPassphrase, checkSeed } from './vault'
import { DappService, type DappNet } from './dapp'
import { liveDappNet } from './dapp-live'

export interface OwnerControls {
  view(): Record<string, unknown>
  holdings(): Promise<Holdings>
  setup(body: unknown): Promise<{ address: string }>
  /** Restore from the seed phrase into an empty folder. */
  restore(body: unknown): Promise<{ address: string }>
  /** For a wallet that cannot open: check the current passphrase, move its files to a backup folder, restore from the seed phrase. */
  replace(body: unknown): Promise<{ address: string; backup: string }>
  payouts(body: unknown): Promise<Record<string, unknown>>
  stop(): void
  resume(body: unknown): Promise<void>
  reveal(body: unknown): Promise<{ seed: string }>
  /** Custom networks: add, approve or decline Gemma's request, remove. A click in the owner page; no passphrase (Gemma cannot click). */
  network(body: unknown): Promise<Record<string, unknown>>
  resolve(body: unknown): Promise<Record<string, unknown>>
}

const HOLDINGS_TTL = 20_000

export class AgentWalletRuntime {
  readonly engine: SendEngine
  readonly swaps: SwapEngine
  private error: string | null = null
  private opening: Promise<void> | null = null
  private cache: { at: number; value: Promise<Holdings> } | null = null

  constructor(readonly vault: AgentWalletVault, adapters: Adapters = chainAdapters(), private fetchers?: Fetchers, private now: () => number = Date.now,
    swapCore: SwapCore = liveSwapCore(), private readChainId: ChainIdReader = liveChainId) {
    this.engine = new SendEngine(vault, adapters, now)
    this.swaps = new SwapEngine(this.engine, swapCore, () => {
      const a = this.vault.addresses()
      return { evm: a.evm, solana: a.solana, cardano: a.cardano, accountIndex: 0, all: this.addressMap() }
    }, now)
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
  private addressMap(): Record<string, string> {
    const a = this.vault.addresses()
    return Object.fromEntries(allChains().map(c => [c.id, ownAddress(a, c.family)]))
  }
  /** Shared, short-lived cache so the page and the agent do not hammer the providers. */
  private holdings(): Promise<Holdings> {
    this.ready()
    if (!this.cache || this.now() - this.cache.at > HOLDINGS_TTL) {
      const value = readHoldings(this.vault.addresses(), this.fetchers, this.now)
      this.cache = { at: this.now(), value }
      value.catch(() => { this.cache = null })
    }
    return this.cache.value
  }

  access(): WalletAccess {
    return {
      exists: () => this.vault.exists(),
      openError: () => this.error ?? (this.vault.exists() && !this.vault.isOpen() ? 'Agent wallet is still opening. Retry shortly.' : null),
      addresses: () => { this.ready(); return this.addressMap() },
      stopped: () => { this.ready(); return this.engine.stopped() },
      settings: () => { this.ready(); const c = this.engine.snapshot().config; return { payouts: c.payouts, stoppedReason: c.stoppedReason, networks: c.networks, networkRequests: c.networkRequests } },
      requestNetwork: async args => { this.ready(); return this.engine.requestNetwork(args, this.readChainId) },
      holdings: () => this.holdings(),
      history: () => { this.ready(); const s = this.engine.snapshot(); return { transactions: s.transactions, legacy: s.legacy, swaps: s.swaps, dapp: s.dapp } },
      send: async args => { this.ready(); const tx = await this.engine.send(args); this.cache = null; return tx },
      quote: async args => { this.ready(); return this.swaps.quote(args) },
      swap: async args => { this.ready(); const w = await this.swaps.swap(args); this.cache = null; return w },
      action: async args => {
        this.ready()
        const swap = await this.swaps.action(String(args.requestId ?? ''))
        return swap ?? this.engine.action(args)
      },
    }
  }

  /** The dApp service (revision 4 phase 3), reached only over the host channel. */
  dapp(net: DappNet = liveDappNet(), onChange: () => void = () => {}): DappService {
    const engine = this.engine
    return new DappService({
      ready: () => this.ready(),
      addresses: () => this.vault.addresses(),
      engine: {
        snapshot: () => engine.snapshot(),
        mutate: change => { engine.mutate(change); this.cache = null; onChange() },
        exclusive: op => engine.exclusive(op),
        epoch: () => engine.epoch(),
        assertRunning: epoch => engine.assertRunning(epoch),
        stopped: () => engine.stopped(),
        withSeed: use => engine.withSeed(use),
      },
    }, net, this.now)
  }

  owner(onChange: () => void): OwnerControls {
    const body = (raw: unknown, keys: string[], required: string[] = keys) => agentArgs(raw, keys, required)
    const changed = <T>(value: T) => { onChange(); return value }
    return {
      view: () => {
        if (!this.vault.exists()) return { exists: false }
        if (this.error || !this.vault.isOpen()) return { exists: true, error: this.error ?? 'Opening…' }
        const s = this.engine.snapshot()
        return { exists: true, address: this.vault.address(), addresses: this.addressMap(), chains: allChains().map(c => ({ id: c.id, name: c.name, symbol: c.symbol, path: c.path, custom: !!c.custom })),
          networks: s.config.networks, networkRequests: s.config.networkRequests.map(r => ({ ...r, knownAs: knownNameFor(r.chainId) })),
          payouts: s.config.payouts, stopped: this.engine.stopped(), stoppedReason: s.config.stoppedReason,
          sends: s.transactions.slice(-30).reverse().map(t => ({ requestId: t.requestId, chain: t.chain, to: t.to, amountRaw: t.amountRaw, decimals: t.decimals, symbol: t.symbol,
            state: t.state, txHash: t.txHash, explorerUrl: t.explorerUrl, error: t.error, createdAt: t.createdAt, unresolved: unresolved(t) }))
            .concat(s.dapp.filter(d => d.kind === 'tx').slice(-30).reverse().map(d => ({ requestId: d.requestId, chain: d.chain, to: d.to ?? d.origin,
              amountRaw: d.valueRaw ?? '0', decimals: d.family === 'evm' ? 18 : d.family === 'solana' ? 9 : 6, symbol: `dApp ${d.method} · ${d.origin.replace(/^https:\/\//, '')}`,
              state: d.state as TxState, txHash: d.txHash, explorerUrl: d.explorerUrl, error: d.error, createdAt: d.createdAt, unresolved: dappUnresolved(d) })))
            .sort((x, y) => y.createdAt - x.createdAt).slice(0, 30),
          swaps: s.swaps.slice(-30).reverse().map(swapView),
          legacy: s.legacy.length }
      },
      holdings: () => this.holdings(),
      setup: async raw => {
        const { passphrase } = body(raw, ['passphrase'])
        if (this.vault.exists()) throw new Error('An agent wallet already exists.')
        const address = await this.vault.create(passphrase, initialState())
        this.engine.load(); this.error = null
        return changed({ address })
      },
      restore: async raw => {
        const { passphrase, seed } = body(raw, ['passphrase', 'seed'])
        if (this.vault.exists()) throw new Error('An agent wallet already exists.')
        const address = await this.vault.restore(passphrase, seed, initialState())
        this.engine.load(); this.error = null; this.cache = null
        return changed({ address })
      },
      replace: async raw => {
        const { currentPassphrase, passphrase, seed } = body(raw, ['currentPassphrase', 'passphrase', 'seed'])
        if (!this.vault.exists() || !this.error) throw new Error('Replacing is only for a wallet that cannot be opened. This wallet is working.')
        // Check the new seed and passphrase BEFORE moving anything, so a typo never empties the folder.
        checkSeed(seed); checkPassphrase(passphrase)
        const backup = await this.vault.archiveForReplace(currentPassphrase)
        const address = await this.vault.restore(passphrase, seed, initialState())
        this.engine.reset(); this.engine.load(); this.error = null; this.opening = null; this.cache = null
        return changed({ address, backup })
      },
      payouts: async raw => {
        const input = body(raw, ['passphrase', 'payouts'])
        this.ready()
        await this.vault.verifyOwner(input.passphrase)
        return changed({ payouts: this.engine.setPayouts(input.payouts) })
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
      network: async raw => {
        const input = body(raw, ['action', 'requestId', 'network', 'name', 'chainId', 'rpcUrl', 'nativeSymbol', 'explorerUrl'], ['action'])
        this.ready()
        const fields = Object.fromEntries(Object.entries(input).filter(([k]) => ['name', 'chainId', 'rpcUrl', 'nativeSymbol', 'explorerUrl'].includes(k)))
        let result: Record<string, unknown>
        switch (input.action) {
          case 'add': result = { network: await this.engine.addNetwork(fields, this.readChainId) }; break
          case 'approve': result = { network: await this.engine.approveNetwork(input.requestId, this.readChainId) }; break
          case 'decline': this.engine.declineNetwork(input.requestId); result = { declined: true }; break
          case 'remove': this.engine.removeNetwork(input.network); result = { removed: true }; break
          default: throw new Error('Unknown network action.')
        }
        this.cache = null
        return changed(result)
      },
      resolve: async raw => {
        const input = body(raw, ['passphrase', 'requestId'])
        this.ready()
        await this.vault.verifyOwner(input.passphrase)
        return changed({ send: this.engine.resolve(input.requestId) })
      },
    }
  }
}
