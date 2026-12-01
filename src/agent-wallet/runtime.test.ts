import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { keccak256, type Hex } from 'viem'
import { AgentWalletRuntime } from './runtime'
import { AgentWalletVault } from './vault'
import { AgentWalletService } from './core'
import { SEPOLIA, type Rpc } from './payout'
import type { Sealer } from './dpapi'

const sealer: Sealer = { seal: async p => Buffer.concat([Buffer.from('s:'), p]), unseal: async b => Buffer.from(b.subarray(2)) }
const PASS = 'owner passphrase 1'
const OWNER = '0x000000000000000000000000000000000000dEaD'
const rpc = {
  getChainId: async () => SEPOLIA, getCode: async () => '0x', getTransactionCount: async () => 0, getBalance: async () => 10n ** 17n,
  getGasPrice: async () => 10n ** 9n, estimateGas: async () => 21000n, call: async () => ({ data: '0x' }),
  request: vi.fn(async ({ params }: { params: [string] }) => keccak256(params[0] as Hex)),
} as unknown as Rpc

let dir = ''
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'agent-wallet-rt-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

describe('agent wallet runtime and owner controls', () => {
  it('owner sets up, configures with the passphrase, and the agent can then pay out only within limits', async () => {
    const runtime = new AgentWalletRuntime(new AgentWalletVault(dir, sealer), () => rpc)
    const changed = vi.fn()
    const service = new AgentWalletService(runtime.access())
    const owner = runtime.owner(changed)
    expect(await service.call('agent_wallet_status', {})).toMatchObject({ exists: false })
    await expect(owner.setup({ passphrase: 'short' })).rejects.toThrow('12')
    const { address } = await owner.setup({ passphrase: PASS })
    await expect(owner.setup({ passphrase: PASS })).rejects.toThrow('already exists')
    expect(await service.call('agent_wallet_status', {})).toMatchObject({ exists: true, address, signing: 'not-configured' })
    const limits = { payouts: [{ label: 'Mine', address: OWNER }], perSend: '0.01', daily: '0.03', total: '0.1', maxFee: '0.001' }
    await expect(owner.configure({ ...limits, passphrase: 'wrong passphrase' })).rejects.toThrow('incorrect')
    await expect(owner.configure({ ...limits })).rejects.toThrow('Missing passphrase')
    await owner.configure({ ...limits, passphrase: PASS })
    expect(await service.call('agent_wallet_limits', {})).toMatchObject({ active: true, payouts: [{ payoutId: 'p1', address: OWNER }] })
    expect(await service.call('agent_wallet_payout', { requestId: 'a', chain: 'sepolia', payoutId: 'p1', amount: '0.001' })).toMatchObject({ state: 'submitted', to: OWNER })
    expect(changed).toHaveBeenCalledTimes(2)
  }, 30_000)
  it('Stop needs no passphrase; resume and seed reveal do', async () => {
    const runtime = new AgentWalletRuntime(new AgentWalletVault(dir, sealer), () => rpc)
    const owner = runtime.owner(() => {}), service = new AgentWalletService(runtime.access())
    await owner.setup({ passphrase: PASS })
    owner.stop()
    expect(await service.call('agent_wallet_status', {})).toMatchObject({ stopped: true, signing: 'stopped' })
    await expect(owner.resume({ passphrase: 'not the passphrase' })).rejects.toThrow('incorrect')
    await owner.resume({ passphrase: PASS })
    expect(await service.call('agent_wallet_status', {})).toMatchObject({ stopped: false })
    await expect(owner.reveal({ passphrase: 'not the passphrase' })).rejects.toThrow('incorrect')
    expect((await owner.reveal({ passphrase: PASS })).seed.split(' ')).toHaveLength(24)
    await expect(owner.reveal({ passphrase: PASS, extra: 1 })).rejects.toThrow('Unknown argument')
  }, 30_000)
  it('a wallet whose key cannot be unsealed opens with signing disabled and a clear reason', async () => {
    await new AgentWalletRuntime(new AgentWalletVault(dir, sealer), () => rpc).owner(() => {}).setup({ passphrase: PASS })
    const broken: Sealer = { seal: sealer.seal, unseal: async () => { throw new Error('Windows key protection (DPAPI through PowerShell) is unavailable.') } }
    const runtime = new AgentWalletRuntime(new AgentWalletVault(dir, broken), () => rpc)
    await runtime.open()
    const service = new AgentWalletService(runtime.access())
    expect(await service.call('agent_wallet_status', {})).toMatchObject({ exists: true, signing: 'unavailable', message: expect.stringContaining('DPAPI') })
    await expect(service.call('agent_wallet_payout', { requestId: 'a', chain: 'sepolia', payoutId: 'p1', amount: '0.001' })).rejects.toThrow('DPAPI')
    expect(() => runtime.owner(() => {}).stop()).toThrow('DPAPI')
  }, 30_000)
})
