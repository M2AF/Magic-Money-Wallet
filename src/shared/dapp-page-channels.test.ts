import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { DAPP_PAGE_INVOKE_CHANNELS } from './dapp-page-channels'

// Drift guard: the allow-list must cover every channel the injected providers
// and the passkey shim call, and must not grow beyond them.
const root = join(__dirname, '..')
const sources = [
  readFileSync(join(root, 'preload/web3-inject.ts'), 'utf8'),
  readFileSync(join(root, 'shared/passkey-shim.ts'), 'utf8'),
].join('\n')

const NAMESPACES = /'((?:web3|cardano|bitcoin|midnight|passkey):[a-z-]+)'/g
const used = new Set([...sources.matchAll(NAMESPACES)].map(m => m[1]))
used.delete('passkey:shim-source') // sync preload fetch, not a bridge call
used.delete('web3:event')          // main→page event, received not invoked

describe('dApp page channel allow-list', () => {
  it('covers every provider channel the injected code calls', () => {
    for (const ch of used) expect(DAPP_PAGE_INVOKE_CHANNELS.has(ch), ch).toBe(true)
  })
  it('allows nothing the injected code does not call', () => {
    for (const ch of DAPP_PAGE_INVOKE_CHANNELS) expect(used.has(ch), ch).toBe(true)
  })
  it('never exposes a wallet, password, swap or settings channel', () => {
    for (const ch of DAPP_PAGE_INVOKE_CHANNELS) {
      expect(ch).not.toMatch(/^(wallet|passwords|swap|settings|config|agent|browser|update):/)
    }
  })
})
