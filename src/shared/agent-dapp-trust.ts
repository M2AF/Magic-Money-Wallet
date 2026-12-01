import { isIP } from 'node:net'
import { APP_HUB_HOSTS } from './app-hub-hosts'

export interface DappTrust {
  trusted: boolean
  /** Canonical ASCII hostname, or empty when the URL cannot be parsed. */
  host: string
  reason: string
}

/**
 * Pure origin classification, not signing permission. Untrusted sites require
 * owner approval for every request; trust never bypasses Stop or approval guards.
 * Call with the browser-verified current frame URL, never a page-supplied origin.
 * No DNS lookup is performed, so this is not a DNS rebinding / network firewall.
 */
export function dappTrust(input: unknown): DappTrust {
  const refuse = (reason: string, host = ''): DappTrust => ({ trusted: false, host, reason })
  if (typeof input !== 'string' || !input || input.length > 8192 || /[\s\\\u0000-\u001f\u007f]/u.test(input)) {
    return refuse('Malformed URL; owner approval required')
  }
  // Reject ambiguous raw authority before WHATWG parsing normalizes controls,
  // encoded hosts, backslashes, fullwidth letters or Unicode dot lookalikes.
  const authority = /^https:\/\/([^/?#]+)/i.exec(input)?.[1]
  if (!authority) return refuse('Only explicit HTTPS URLs are trusted')
  let url: URL
  try { url = new URL(input) } catch { return refuse('Malformed URL; owner approval required') }
  const host = url.hostname.toLowerCase()
  if (/[^\x21-\x7e]/u.test(authority)) return refuse('Use an ASCII hostname; Unicode authorities are untrusted', host)
  if (authority.includes('@') || url.username || url.password) return refuse('Userinfo is untrusted', host)
  if (authority.includes('%')) return refuse('Encoded hostname is untrusted', host)
  if (url.protocol !== 'https:') return refuse('Only HTTPS origins are trusted', host)
  // Explicit :443 is normalized to an empty URL.port. Inspect the raw port too
  // so malformed empty ports cannot become trusted through normalization.
  if (url.port || (authority.includes(':') && !authority.endsWith(':443'))) {
    return refuse('Only port 443 is trusted', host)
  }
  if (host.endsWith('.')) return refuse('Trailing-dot hostnames are untrusted', host)
  if (isIP(host) || host.startsWith('[') || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    return refuse('IP and local hostnames are untrusted', host)
  }
  if (host.length > 253 || !host.includes('.') || !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    return refuse('Malformed hostname; owner approval required', host)
  }
  const listed = APP_HUB_HOSTS.some(allowed => host === allowed || host.endsWith(`.${allowed}`))
  return listed
    ? { trusted: true, host, reason: 'App Hub hostname or its subdomain' }
    : refuse('Unlisted hostname; owner approval required for every request', host)
}
