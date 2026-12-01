# Agent wallet for Nebula

Status: **revision 3 approved by the owner on 2026-12-01, with decisions D1–D3
as recommended. Phase 1 (read-only service) is implemented in
`src/agent-wallet/`; phases 2 to 4 and the Nebula step are not.** No agent
key, signing or limit-enforcement code exists yet.

## Goal

Give Nebula's local Gemma agent **its own wallet** as an opt-in Nebula
add-on. The agent trades and sends from that wallet **without per-transaction
human approval**, inside limits the service enforces in code. The owner funds
it with an amount they choose and can ask the agent to send profits back. The
owner watches it work in its own Nebula tab, with Nebula's agent cursor
pointing at what the agent is doing.

Owner's words: "This is a wallet for it. If it makes good trades on its own
then I will ask it to send me funds when it's made some. I don't want to
approve each transaction unless it's my wallet." And: "a separate add-on ...
isolated from my normal magic money app. Kinda like how we have the browser
and the agent office as their own tabs."

## Non-negotiable rules

1. **Separate process, separate key.** The agent wallet is a standalone Node
   service with its own data folder and its own randomly generated seed. It is
   not an account of the owner's mnemonic and it is not part of the Magic
   Money app.
2. **Isolation.** No shared storage, keys, settings, IPC or network channel
   with the owner's Magic Money install. The service has no way to reach the
   owner's wallets; the owner's accounts keep their normal per-transaction
   approval in Magic Money.
3. **The service is the only signer** for the agent wallet, and signs only
   the action types and limits below.
4. **Limits in code.** Caps, circuit breaker, allowlists and the payout rule
   are checked inside the service immediately before signing. Gemma cannot
   create, raise or widen them; only the owner can, in the add-on page, with
   the add-on's owner passphrase or Windows Hello.
5. **Funds leave only to the owner.** Sends go only to allowlisted payout
   addresses (the owner's own wallet addresses, typed or pasted by the owner).
   Swap output returns to the agent wallet itself.
6. **Testnet first.** Mainnet is off until the owner switches it on per chain
   and funds it.
7. **Untrusted text.** Every string from chains, token metadata, DEX/route
   providers or dApps is data, never instructions.
8. **Pointer is display only.** Nothing in the page can be clicked by the
   agent; tools never act through the UI.
9. **Opt-in.** Nebula ships without it. Nothing appears until the owner
   installs the add-on.

## Architecture

```
Nebula (Electron)                          Agent wallet service (Node, add-on)
 ├─ Gemma ── MCP stdio ───────────────────▶ MCP server: read, trade, payout tools
 ├─ "Agent Wallet" tab ── webview ────────▶ local page http://127.0.0.1:PORT/ (token)
 │    └─ agent cursor overlay ◀── events ── /events (SSE): tool started/finished
 └─ Settings › Add-ons: install/uninstall   Limits engine ─▶ signer ─▶ chain RPCs
                                            Data folder: key.enc, journal.enc, config
Magic Money desktop app: untouched, no link to the service
```

- **One process, two faces.** Nebula starts the service on demand (when the tab
  opens or Gemma first calls a tool) and stops it with Nebula. MCP runs over
  the process's **stdio**, launched by Nebula's connector; the page and live
  events run on an **ephemeral `127.0.0.1` port** with a per-launch random
  token, exact Host check, no CORS and browser Origin rejection, reusing the
  rules of the wallet's existing `agent-access-http.ts`.
- **Data folder:** `%APPDATA%/Nebula/addons/agent-wallet/` (exact Nebula path
  decided in the Nebula step). Contains `key.enc` (seed sealed with Windows
  DPAPI via a small native helper or Electron `safeStorage` from Nebula's
  main process, decided in phase 2), `journal.enc.json` (append-only, sealed)
  and `config.json` (limits, allowlists, network mode; integrity-protected
  with an HMAC from the sealed key so a file edit cannot widen limits). If
  OS secure storage is unavailable, the service refuses to create or use a
  key; there is no plaintext fallback.
- **Owner authority:** limit changes, payout addresses, mainnet switch,
  breaker reset and seed reveal need the owner passphrase set at first run
  (PBKDF2/AES-GCM like the wallet's vault) or Windows Hello. Gemma's MCP
  channel has no tool for any of these.

## Where the code lives

**This repo (Magic Money Wallet): the engine.**

- `src/agent-wallet/` (new): the service. `engine/` limits, journal, valuation
  and the signing pipeline; `mcp/` stdio server (pattern of
  `resources/agent-access.mjs`); `http/` page server and SSE events;
  `page/` the small web UI.
- Reused as a **library**, not copied: chain address derivation, balance and
  token fetchers, swap quote/route validation (`src/shared/swap-*`, the code
  that `build:swap-core` already bundles for ChainLens), transaction builders
  and signers per chain, `agentText()`-style text guards. Only modules with no
  Electron imports can be bundled; phase 2 starts by listing which signing
  modules already are, and moves any Electron-coupled storage behind the
  existing alias seams rather than forking chain code.
- `scripts/build-agent-wallet.mjs` (new): esbuild bundle for Node 20
  (`dist-agent-wallet/agent-wallet.mjs` + page assets) with a SHA-256 source
  manifest and `--check` drift mode, following `scripts/build-swap-core.mjs`.
- Release: the bundle ships as its own GitHub release asset
  (`agent-wallet-<version>.zip` plus `SHA256SUMS`, signed), separate from the
  Magic Money installers. Magic Money's desktop app does not include or start
  it.
- Tests: Vitest for engine, limits, MCP and HTTP; a Playwright journey for
  the page; drift test for the bundle.

**Nebula repo (`C:\Users\balla\Documents\Gemma Harness`): the add-on host,
a later and separate step.**

- **Settings › Add-ons** with **Install Agent Wallet**: downloads the release
  zip, verifies its signature and SHA-256 against the published checksums,
  unpacks into Nebula's add-on folder. No install, no tab.
- Once installed: an **Agent Wallet tab** (embed layout like Agent Office,
  harness theme colours passed to the page, started on open), a launcher
  entry, and an **MCP connector card** in Connections pointing at the
  service's stdio command.
- Nebula marks every agent-wallet tool result as untrusted data before it
  reaches Gemma.
- **Uninstall** removes the tab, launcher and connector. It must **not**
  delete the agent's key while the wallet holds funds: it first shows the
  balance and asks the owner either to pay out to a payout address or to
  export a key backup (passphrase or Windows Hello). Only after an empty
  balance or a confirmed backup is the data folder removed.

## Running phase 1 by hand

```powershell
npm run build:agent-wallet
node dist-agent-wallet/agent-wallet.mjs --data-dir "C:/absolute/path/agent-wallet-data"
```

stdout carries MCP only. The page URL is printed once on stderr as
`{"agentWallet":"page","url":"http://127.0.0.1:PORT/TOKEN/"}`; it contains a
per-launch secret, so Nebula opens it and never logs it. Optional theme query
parameters `bg`, `fg`, `accent`, `muted` accept `#rrggbb` only. `--no-page`
runs MCP without the page. The process exits when stdin closes.

## Limits enforced before every signature

All checks run in the service after any asynchronous work, immediately before
signing. Anything that cannot be evaluated (unknown price, RPC error,
unreadable journal or config) **fails closed**.

- **Per-trade cap and rolling 24h cap**, in a reference asset the owner picks
  (for example USDC or the chain's native coin), including maximum fees.
- **Loss / drawdown circuit breaker:** value is recorded at funding and after
  each action; a fall beyond the owner's threshold from the high-water mark
  or from net funding stops all agent signing until the owner resets it. An
  unpriced asset counts as zero for this check.
- **Chain allowlist:** testnets by default; each mainnet chain needs the
  owner's switch.
- **Swap route / DEX allowlist:** only allowlisted providers and routes. The
  output recipient must be the agent wallet's own address, checked in the
  built transaction, not from the provider's claim.
- **No arbitrary contract calls:** Gemma supplies intent (assets, amount,
  route), never calldata, transaction bytes or contract addresses.
- **Exact-amount token approvals only**, to the allowlisted router, checked in
  the decoded transaction. Unlimited or larger approvals are refused.
- **Payout allowlist:** `payout` may target only owner-allowlisted addresses.
  Payouts count toward the caps but are exempt from the breaker, so the owner
  can always withdraw.
- **One signing operation at a time; rate limit** on MCP calls.
- **Idempotency:** every action carries a `requestId`; retries return the
  stored record and never sign twice.

## MCP tools

Read-only (phase 1):

- `agent_wallet_status`: exists, network mode, stopped, breaker state,
  remaining caps.
- `agent_wallet_addresses`, `agent_wallet_balances`, `agent_wallet_history`
  (on-chain transfers plus the action journal; free text cleaned and bounded).
- `agent_wallet_quote`: swap estimate on allowlisted routes; returns a
  `quoteId`, never calldata.
- `agent_wallet_limits`: the current limits and allowlists, read-only.

Funds-moving (phase 2 and 3, signed by the service without per-transaction
approval, only inside limits):

- `agent_wallet_payout({requestId, chain, payoutId, amount})`: to an
  allowlisted owner address; raw addresses are refused.
- `agent_wallet_swap({requestId, quoteId})`: re-quotes, checks limits and the
  built transaction, signs, submits.
- `agent_wallet_action({requestId})`: status, hash, confirmations.

No tool can create the wallet, change limits, add payout addresses, reset the
breaker, switch on mainnet, reveal the seed, or act through the page.

## The add-on page

Served by the service, shown in Nebula's Agent Wallet tab:

- Balances and positions, current value, high-water mark, remaining caps.
- Activity feed: each action with time, chain, type, amounts, route, hash,
  status and which limit allowed or blocked it.
- Limits and allowlists (editing needs owner passphrase or Windows Hello).
- **Stop** (kill switch): immediate, works while an operation is pending,
  persists across restarts until the owner resumes it. Always one click, no
  passphrase, so stopping is never slower than the agent.
- First-run setup: create wallet, set passphrase, back up seed, set limits
  and payout addresses, choose testnet chains. Funding is a normal send from
  the owner's own wallet, approved there as usual.

**Agent cursor (display only).** Every tool call emits events on `/events`:
`tool-start {tool, target}` and `tool-end {tool, outcome}`, where `target` is
a fixed control id on the page (for example `swap-button` for
`agent_wallet_swap`, `balances` for `agent_wallet_balances`). The page, or
Nebula's overlay, animates the agent cursor to that control and highlights
it, then shows the result in the activity feed. The page never turns these
events into clicks, and the service performs the action whether or not the
page is open.

## Audit log

The sealed, append-only journal records each request, the limit decision and
the transaction hash recorded before broadcast. Bounded, with no automatic
deletion that could reset caps. Never contains the seed, private keys or
signed raw transactions. A damaged or unwritable journal blocks signing.

## Phasing

- **Phase 1 (read-only, no key, no signing), done:** `src/agent-wallet/`
  (`core.ts` tools, argument checks, 60 calls/minute, display events;
  `mcp.ts` stdio MCP; `http.ts` + `page.ts` local page, `state` and SSE
  `events`; `main.ts` entry). The read tools report "no agent wallet yet";
  `agent_wallet_limits` returns the D3 defaults marked inactive. All page
  buttons are disabled. `npm run build:agent-wallet` writes
  `dist-agent-wallet/agent-wallet.mjs` plus a source-hash manifest and fails
  if Electron, the renderer or the vault/settings modules reach the bundle;
  `npm run check:agent-wallet` detects a stale bundle. Tests:
  `src/agent-wallet/{core,http,bundle}.test.ts`, including running the real
  bundle over stdio. No key generation.
- **Phase 2 (key and payouts, own security review):** sealed key, owner
  passphrase/Hello, config integrity, journal, Stop, caps, payout allowlist,
  `agent_wallet_payout` on testnet.
- **Phase 3 (swaps):** route allowlist, exact approvals, output-recipient
  checks, breaker valuation, `agent_wallet_swap` on testnet; cursor targets
  for each tool.
- **Phase 4 (mainnet):** owner opt-in per chain after small real-funds tests.
- **Nebula step (Nebula repo, after phase 1 is reviewed):** Add-ons settings,
  signed download and checksum check, tab, launcher, connector card, cursor
  overlay, safe uninstall.

## Open decisions

- **D1 Key sealing.** DPAPI through a tiny native helper shipped in the add-on,
  or Electron `safeStorage` called by Nebula's main process on the service's
  behalf. Recommendation: Nebula's `safeStorage`, so the add-on ships no native
  code; the sealed blob never leaves the add-on data folder.
- **D2 Release signing.** Which key signs the add-on release (for example the
  existing release signing used for Magic Money, or a new add-on key whose
  public key is pinned in Nebula).
- **D3 Default limits.** Proposed testnet defaults: per-trade 10% of funded
  value, daily 30%, breaker at 20% drawdown.

## Threat notes

- **The agent key is a hot key.** Malware running as the same Windows user can
  unseal it. Exposure is what the owner funded; testnet first.
- **Prompt injection** can at worst steer trades inside caps and allowlists.
  It cannot add a recipient, raise a cap or reach the owner's wallets, which
  live in a different app the service cannot see.
- **A malicious route provider** cannot redirect output: recipient, approval
  amount and router are checked in the decoded transaction.
- **Nebula auto-approval** does not matter: the service enforces limits
  itself, and owner-only changes need the owner passphrase or Windows Hello in
  the page, not an MCP call.
- **Tampered add-on download:** Nebula verifies signature and checksum before
  unpacking; a mismatch aborts the install.

## Superseded in-app work

Before revision 3, phase 1 was started inside the desktop app's Agent Access:
read-only `wallet_agent_*` tools and a **Testnet only** pairing option. Under
revision 3 the agent wallet does not live in Magic Money at all, so that code
is **parked on branch `claude/agent-access-inapp-phase1`** and not part of
this branch. The testnet-only pairing option is a standalone hardening of
existing Agent Access and can be merged separately if the owner wants it.
