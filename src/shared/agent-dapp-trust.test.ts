import { describe, expect, it } from 'vitest'
import { dappTrust } from './agent-dapp-trust'
import { APP_HUB_HOSTS } from './app-hub-hosts'

describe('agent dApp App Hub trust', () => {
  it.each([
    'https://uniswap.org',
    'https://app.uniswap.org/swap?chain=mainnet#swap',
    'https://deep.app.uniswap.org/',
    'https://www.uniswap.org/',
    'HTTPS://UNISWAP.ORG/',
    'https://uniswap.org:443/',
    'https://uniswap.org/path/@evil.com?next=https://evil.com',
  ])('trusts a listed HTTPS site or its subdomain: %s', url => {
    expect(dappTrust(url)).toMatchObject({ trusted: true, host: new URL(url).hostname.toLowerCase() })
  })

  it.each([
    'https://uniswap.org.evil.com',
    'https://uniswap-org.com',
    'https://eviluniswap.org',
    'https://uniѕwap.org', // Cyrillic small dze
    'https://xn--uniwap-sqf.org',
    'https://Ｕｎｉｓｗａｐ.org',
    'https://uniswap。org',
    'https://uniswap.org.',
    'https://app.uniswap.org.',
    'https://uniswap.org..',
    'http://uniswap.org',
    'http://uniswap.org:443',
    'https://uniswap.org:80',
    'https://uniswap.org:444',
    'https://uniswap.org:',
    'https://uniswap.org:0443',
    'https://uniswap.org@evil.com',
    'https://evil.com@uniswap.org',
    'https://user:password@uniswap.org',
    'https://@uniswap.org',
    'https://uniswap.org%2eevil.com',
    'https://%75niswap.org',
    'https://%75niswap.org%2e',
    'https://uniswap.org\\@evil.com',
    'https://uniswap.org\t.evil.com',
    'https://uni\nswap.org',
    'https://localhost',
    'https://app.localhost',
    'https://uniswap.local',
    'https://127.0.0.1',
    'https://127.1',
    'https://2130706433',
    'https://0x7f000001',
    'https://192.168.1.1',
    'https://[::1]',
    'https://[::ffff:127.0.0.1]',
    'https://http://island.theplooshies.com',
    'https://-bad.uniswap.org',
    'https://bad_.uniswap.org',
    `https://${'x'.repeat(64)}.uniswap.org`,
    `https://${Array(5).fill('x'.repeat(60)).join('.')}.uniswap.org`,
    'https://evil.com/?site=uniswap.org',
    'javascript:https://uniswap.org',
    'data:text/html,https://uniswap.org',
    'file://uniswap.org/',
    'https:uniswap.org',
    'https:///uniswap.org',
    '//uniswap.org',
    'uniswap.org',
    '/relative',
    ' https://uniswap.org',
    'https://uniswap.org ',
    'https://uniswap.org/\u0000',
    'https://[invalid',
    '',
  ])('requires owner approval for unsafe or unlisted URL: %s', url => {
    const result = dappTrust(url)
    expect(result.trusted).toBe(false)
    expect(typeof result.host).toBe('string')
    expect(result.reason.length).toBeGreaterThan(0)
  })

  it.each([null, undefined, 7, {}, [], new URL('https://uniswap.org'), { toString: () => { throw new Error('do not coerce') } }].map((input): [unknown] => [input]))(
    'fails closed on non-string input %#', input => expect(dappTrust(input).trusted).toBe(false),
  )

  it('rejects overlong input without parsing', () => {
    expect(dappTrust(`https://uniswap.org/${'x'.repeat(8192)}`).trusted).toBe(false)
  })

  it('includes the canonical ASCII hostname for an unlisted punycode site', () => {
    const url = 'https://uniѕwap.org'
    expect(dappTrust(url)).toMatchObject({ trusted: false, host: new URL(url).hostname })
  })

  it('trusts every generated host and subdomain and rejects hostname suffix attacks', () => {
    for (const host of APP_HUB_HOSTS) {
      expect(dappTrust(`https://${host}`).trusted, host).toBe(true)
      expect(dappTrust(`https://child.${host}`).trusted, host).toBe(true)
      expect(dappTrust(`https://${host}.attacker.invalid`).trusted, host).toBe(false)
    }
  })
})
