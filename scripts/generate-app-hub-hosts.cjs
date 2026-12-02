// Build-time only: the Node add-on imports the generated list, never the renderer.
const fs = require('node:fs')
const path = require('node:path')
const { isIP } = require('node:net')

const rendererPath = path.join(__dirname, '../src/renderer/data/app-hub.ts')
const hostsPath = path.join(__dirname, '../src/shared/app-hub-hosts.ts')

function hostnameForWebsite(website) {
  if (typeof website !== 'string' || /[\s\\]/u.test(website)) return null
  const authority = /^https?:\/\/([^/?#]+)/i.exec(website)?.[1]
  if (!authority || /[@%]/u.test(authority)) return null
  try {
    // WHATWG URL converts international domain names to ASCII (punycode).
    const url = new URL(website)
    const host = url.hostname.toLowerCase().replace(/^www\./, '')
    if (url.port && url.port !== '443' && url.port !== '80') return null
    if (!validPublicHostname(host)) return null
    return host
  } catch {
    return null
  }
}

function validPublicHostname(host) {
  return host.length <= 253 && host.includes('.') && !isIP(host) &&
    !host.endsWith('.localhost') && !host.endsWith('.local') &&
    host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
}

function generateAppHubHosts(apps) {
  if (!Array.isArray(apps)) throw new Error('App Hub apps must be an array')
  const hosts = new Set()
  const rejected = []
  for (const app of apps) {
    const host = hostnameForWebsite(app?.website)
    if (host) hosts.add(host)
    else rejected.push(app?.id || '(unknown app)')
  }
  const sorted = [...hosts].sort()
  const source = '// AUTO-GENERATED — do not edit by hand.\n' +
    '// Source: App Hub website URLs (ChainLens_Files/app-hub-data.js).\n' +
    '// Regenerate: node scripts/convert-apphub.js (or node scripts/generate-app-hub-hosts.cjs).\n' +
    '// Malformed, local and IP website hosts are excluded; entries are ASCII and www-stripped.\n\n' +
    'export const APP_HUB_HOSTS: readonly string[] = Object.freeze(' + JSON.stringify(sorted, null, 2) + ')\n'
  return { hosts: sorted, rejected, source }
}

function readCommittedApps() {
  const source = fs.readFileSync(rendererPath, 'utf8')
  // This is the JSON snapshot emitted by convert-apphub.js, not executable input.
  const json = /const APP_HUB: AppHubData = (\{[\s\S]*\})\s*export default APP_HUB\s*$/.exec(source)?.[1]
  if (!json) throw new Error('Cannot find the generated App Hub JSON snapshot')
  return JSON.parse(json).apps
}

function writeAppHubHosts(apps = readCommittedApps()) {
  const result = generateAppHubHosts(apps)
  fs.writeFileSync(hostsPath, result.source, 'utf8')
  console.log(`Generated ${result.hosts.length} App Hub hosts; excluded ${result.rejected.length} invalid websites.`)
  if (result.rejected.length) console.warn(`Excluded app IDs: ${result.rejected.join(', ')}`)
  return result
}

module.exports = { generateAppHubHosts, hostnameForWebsite, readCommittedApps, writeAppHubHosts }
if (require.main === module) writeAppHubHosts()
