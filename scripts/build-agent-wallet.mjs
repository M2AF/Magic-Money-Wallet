#!/usr/bin/env node
/**
 * build-agent-wallet.mjs — bundle the agent wallet add-on service for Node 20.
 *
 *   node scripts/build-agent-wallet.mjs [outDir]          write agent-wallet.mjs + manifest
 *   node scripts/build-agent-wallet.mjs [outDir] --check  exit 1 if outDir is stale
 *
 * outDir defaults to dist-agent-wallet/. Entry: src/agent-wallet/main.ts.
 * The manifest records the SHA-256 of every bundled source and of the bundle,
 * following scripts/build-swap-core.mjs.
 *
 * The add-on is the wallet core's fifth target (docs/AGENT-WALLET.md, revision 4):
 * AGENT_SEAMS swaps the core's storage and privacy modules for the add-on's own
 * (src/agent-wallet/seams/), the way vite.extension.config.ts and
 * vite.capacitor.shared.ts alias them for the other targets.
 *
 * Isolation gate: the add-on must not contain Electron, the Magic Money vault
 * (secure-store, crypto-vault), the real wallet-core, the privacy chains or any
 * UI target. Any bundled input matching FORBIDDEN fails the build.
 */
import { build, version as esbuildVersion } from 'esbuild'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const ENTRY = 'src/agent-wallet/main.ts'
export const BUNDLE = 'agent-wallet.mjs'
export const MANIFEST = 'agent-wallet.manifest.json'
/** Inputs that would break isolation from the owner's Magic Money install. */
export const FORBIDDEN = [
  /(^|\/)node_modules\/electron\//,
  // UI code from any other target. Images under src/renderer/assets are data, not code: the page
  // inlines the Magic Money logo and chain icons (src/agent-wallet/page-assets.ts).
  /^src\/(renderer|preload|extension|capacitor|ios)\/(?!assets\/(chains\/[a-z0-9-]+\.webp|[a-z0-9-]+\.png)$)/,
  /(^|\/)node_modules\/(monero-ts|@midnight-ntwrk)\//,
  /^src\/main\/(secure-store|crypto-vault|wallet-core|chrome-store|capacitor-store|midnight[^/]*|monero[^/]*|zcash[^/]*)\.ts$/,
]
/** src/main module (no extension) -> the add-on's replacement. Applied to every importer. */
export const AGENT_SEAMS = {
  'src/main/secure-store': 'src/agent-wallet/seams/secure-store.ts',
  'src/main/wallet-core': 'src/agent-wallet/seams/wallet-core.ts',
  'src/main/midnight': 'src/agent-wallet/seams/privacy.ts',
  'src/main/monero': 'src/agent-wallet/seams/privacy.ts',
  'src/main/zcash': 'src/agent-wallet/seams/privacy.ts',
  'src/main/monero-pure': 'src/agent-wallet/seams/privacy.ts',
}

/**
 * Seams applied to ONE importer only: the swap executor's network submissions go
 * through the agent's swap gate (src/agent-wallet/swap-gate.ts), so Stop and the
 * exact-approval guard sit in front of every transaction a swap sends. Other
 * importers (the send adapters) keep the real modules. Keyed by importer, then by
 * the import specifier exactly as written.
 */
export const AGENT_SCOPED_SEAMS = {
  'src/main/swap-executor.ts': {
    './tx-sender': 'src/agent-wallet/seams/swap-tx-sender.ts',
    './cardano-cip30': 'src/agent-wallet/seams/swap-cip30.ts',
    '@solana/web3.js': 'src/agent-wallet/seams/swap-solana.ts',
  },
}

const sha256 = data => createHash('sha256').update(data).digest('hex')
const posix = p => p.split('\\').join('/')

/** esbuild plugin: route the core's seam modules to the add-on's own, by resolved path from any importer. */
export const agentSeamPlugin = {
  name: 'agent-wallet-seams',
  setup(b) {
    b.onResolve({ filter: /.*/ }, args => {
      if (!args.importer) return undefined
      const scoped = AGENT_SCOPED_SEAMS[posix(relative(root, args.importer))]
      const seam = scoped && Object.hasOwn(scoped, args.path) ? scoped[args.path] : undefined
      return seam ? { path: join(root, seam) } : undefined
    })
    b.onResolve({ filter: /^\.{1,2}\// }, args => {
      if (!args.importer) return undefined
      const target = posix(relative(root, resolve(dirname(args.importer), args.path))).replace(/\.(ts|js)$/, '')
      const seam = AGENT_SEAMS[target]
      return seam ? { path: join(root, seam) } : undefined
    })
  },
}

export async function generateAgentWallet() {
  const result = await build({
    absWorkingDir: root,
    entryPoints: [ENTRY],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    write: false,
    metafile: true,
    legalComments: 'none',
    charset: 'utf8',
    external: ['electron'],
    plugins: [agentSeamPlugin],
    // Page artwork (page-assets.ts) becomes data: URLs inside the bundle.
    loader: { '.png': 'dataurl', '.webp': 'dataurl' },
    // Some dependencies (@solana/web3.js and friends) are CJS and require() Node
    // built-ins; an ESM bundle has no require() unless one is created.
    // Deprecation notices from dependencies (punycode) must not reach stderr, where
    // Nebula reads the page URL line.
    banner: { js: "import { createRequire as __agentCreateRequire } from 'node:module'; const require = __agentCreateRequire(import.meta.url); process.noDeprecation = true;" },
    // Keep manifest paths repo-relative when node_modules is a link (worktrees).
    preserveSymlinks: true,
  })
  const inputs = Object.keys(result.metafile.inputs).map(posix).sort()
  const imports = Object.values(result.metafile.inputs).flatMap(i => i.imports.map(x => x.path))
  const violations = [...inputs, ...imports.map(posix)].filter(p => FORBIDDEN.some(re => re.test(p)) || p === 'electron')
  if (violations.length) throw new Error(`Agent wallet bundle breaks isolation: ${[...new Set(violations)].join(', ')}`)
  // A bundled swap executor without its gate seams could reach a network ungated.
  for (const [importer, seams] of Object.entries(AGENT_SCOPED_SEAMS)) {
    if (!inputs.includes(importer)) continue
    const graph = result.metafile.inputs[importer]?.imports.map(x => posix(x.path)) ?? []
    const missing = Object.values(seams).filter(seam => !graph.includes(seam))
    if (missing.length) throw new Error(`Agent wallet bundle: ${importer} is missing its seams: ${missing.join(', ')}`)
  }
  const sources = {}
  for (const input of inputs) sources[input] = sha256(readFileSync(join(root, input)))
  const header = [
    '// agent-wallet.mjs — GENERATED by Magic Money Wallet scripts/build-agent-wallet.mjs. Do not edit.',
    `// Entry: ${ENTRY}. Source hashes: ${MANIFEST}.`,
    '',
  ].join('\n')
  const bundle = header + result.outputFiles[0].text
  const manifest = { entry: ENTRY, esbuild: esbuildVersion, bundle: BUNDLE, bundleSha256: sha256(bundle), sources }
  return { bundle, manifest, inputs }
}

async function main() {
  const args = process.argv.slice(2)
  const check = args.includes('--check')
  const outDir = resolve(root, args.find(a => !a.startsWith('--')) ?? 'dist-agent-wallet')
  const { bundle, manifest } = await generateAgentWallet()
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`
  const bundlePath = join(outDir, BUNDLE), manifestPath = join(outDir, MANIFEST)
  if (check) {
    const stale = !existsSync(bundlePath) || !existsSync(manifestPath)
      || readFileSync(bundlePath, 'utf8') !== bundle || readFileSync(manifestPath, 'utf8') !== manifestText
    if (stale) { console.error(`Agent wallet bundle in ${outDir} is stale. Run npm run build:agent-wallet.`); process.exit(1) }
    console.log('Agent wallet bundle is up to date.')
    return
  }
  mkdirSync(outDir, { recursive: true })
  writeFileSync(bundlePath, bundle)
  writeFileSync(manifestPath, manifestText)
  console.log(`Wrote ${bundlePath} (${bundle.length} bytes) and ${MANIFEST}.`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exit(1) })
}
