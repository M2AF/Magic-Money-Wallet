import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'
import { APP_HUB_HOSTS } from './app-hub-hosts'

const require = createRequire(import.meta.url)
const { generateAppHubHosts, hostnameForWebsite, readCommittedApps } = require('../../scripts/generate-app-hub-hosts.cjs')

describe('generated App Hub host list', () => {
  it('matches regeneration from the committed App Hub website snapshot', () => {
    const { source, hosts } = generateAppHubHosts(readCommittedApps())
    expect(readFileSync(resolve(__dirname, 'app-hub-hosts.ts'), 'utf8').replace(/\r\n/g, '\n')).toBe(source)
    expect(APP_HUB_HOSTS).toEqual(hosts)
  })

  it('is frozen, sorted, deduplicated and ASCII', () => {
    expect(Object.isFrozen(APP_HUB_HOSTS)).toBe(true)
    expect(APP_HUB_HOSTS).toEqual([...new Set(APP_HUB_HOSTS)].sort())
    for (const host of APP_HUB_HOSTS) {
      expect(host).toMatch(/^[a-z0-9.-]+$/)
      expect(host.startsWith('www.')).toBe(false)
    }
  })

  it('normalizes case, www and IDNA without widening listed subdomains', () => {
    const { hosts } = generateAppHubHosts([
      { website: 'https://WWW.UNISWAP.ORG/swap' },
      { website: 'http://uniswap.org' },
      { website: 'https://app.uniswap.org' },
      { website: 'https://bücher.example' },
    ])
    expect(hosts).toEqual(['app.uniswap.org', 'uniswap.org', 'xn--bcher-kva.example'])
  })

  it.each([
    'https://http://island.theplooshies.com',
    'https://localhost',
    'https://app.localhost',
    'https://host.local',
    'https://127.1',
    'https://[::1]',
    'https://uniswap.org.',
    'https://user@uniswap.org',
    'https://@uniswap.org',
    'https://%75niswap.org',
    'https://uniswap.org:8443',
    'https://uniswap.org\\evil.com',
    ' https://uniswap.org',
    'file://uniswap.org',
    'not a URL',
    null,
    {},
  ])('excludes unsafe source website %#', website => {
    expect(hostnameForWebsite(website)).toBe(null)
  })

  it('documents malformed entries rather than silently trusting their parsed host', () => {
    const { hosts, rejected } = generateAppHubHosts([
      { id: 'bad', website: 'https://http://island.theplooshies.com' },
      { id: 'good', website: 'https://uniswap.org' },
    ])
    expect(hosts).toEqual(['uniswap.org'])
    expect(rejected).toEqual(['bad'])
  })
})
