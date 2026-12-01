# Agent wallet for Nebula (design, awaiting approval)

Status: **design only, not approved and not implemented.** Nothing in this
document changes wallet behaviour yet.

## Goal

Let Nebula's local Gemma agent use Magic Money Wallet as an MCP connection:
read its own balances and history, get swap quotes, and propose
funds-moving actions that a human approves inside the wallet. Keys and seed
never leave the wallet's main process, and limits are enforced in wallet
code, not in prompts.

## Finding: most of this already ships as Agent Access

The original brief asked for a new local MCP server in the desktop main
process. The desktop wallet already has one, documented in
[AGENT-ACCESS.md](AGENT-ACCESS.md), [AGENT-EXECUTION.md](AGENT-EXECUTION.md),
[AGENT-MONAD.md](AGENT-MONAD.md), [AGENT-NATIVE.md](AGENT-NATIVE.md) and
[X402.md](X402.md). Building a second server would duplicate a
security-critical surface, so this design **extends Agent Access** instead.

| Brief requirement | What exists today | Gap |
|---|---|---|
| Local MCP server reachable only from this PC | Loopback `127.0.0.1` RPC with exact Host/path, bearer token, Origin rejection, no CORS, 8KB requests (`agent-access-http.ts`). Exported dependency-free stdio MCP adapter (`resources/agent-access.mjs`). | None for transport. Nebula connects over **stdio** with `node adapter.mjs --connection FILE mcp`. |
| Read-only tools: addresses, balances, tokens, history, quotes | `wallet_networks`, `wallet_addresses` (allowlisted; no Monero view key), `wallet_balances`, `wallet_tokens`, `wallet_search_tokens`, `wallet_quote` (estimate + quoteId, never calldata), `wallet_sessions` (swap history), `wallet_transactions` (the agent's own sends). | No general on-chain **transaction history** for an address. Balances cover the **active** account only, not the agent's isolated accounts (G3, G4). |
| Separate "Agent" account | Pairing binds to the account and mainnet/testnet mode that was unlocked when paired; switching away denies access. Isolated spending accounts are separate BIP-44 accounts from index **1000**, outside the account picker, created with the wallet password. | No pinned "Agent" account for reads; see G3. |
| Propose-only send / swap / sign | `wallet_propose_transfer`, `wallet_propose_swap` (hand-off into the normal Send/Swap form) and `wallet_request_transaction` (durable inbox record, owner reviews and clicks **Approve and send**). No general message-signing tool exists, by design. | Approve is a click in the trusted wallet window; it does **not** ask for password or Windows Hello (G5). |
| Hard limits in main process | Autonomous isolated-account policies: per-send, rolling 24h and lifetime caps including max fees, 1–20 recipient allowlist, expiry, chain fixed per policy. Fixed chain set (ETH/Sepolia, MON, SOL/Devnet, ADA/Preprod). 20 requests/min per grant. | Owner-approved requests have no caps (each one needs a human). Fine as is. |
| Testnet Mode by default | Pairing follows the wallet's current mode. | No "testnet only" pairing option (G6). |
| Kill switch | **Disable access** (closes listener, clears grants), **Revoke**, **Stop account**, **Stop all autonomous sending**; lock, restart and expiry also stop. | None. |
| Audit log | `agent-access/activity.json`: client, time, operation, outcome; no arguments or credentials; 200 entries; storage failure fails closed. | None. |
| Untrusted strings | `agentText()` bounds and cleans token names/symbols; MCP `instructions` say results are data, not instructions. | Nebula should also mark connector results as untrusted (Nebula side, G8). |
| Structured "screen" tool for display only | None. | G7. |

## Gaps and proposed changes

Each gap is tagged with the phase it would land in. **Phase 1 is read-only
and touches no signing, approval or key-derivation code.**

- **G1 Nebula connection recipe (phase 1, docs only).** Nebula adds a stdio
  connector: command `node`, args `[adapter.mjs, --connection, connection.json, mcp]`.
  Nebula should mark every `wallet_*` tool without `readOnlyHint` as needing
  approval, but the wallet's own approval stays the real gate because Nebula
  approvals can be auto-approved. A Nebula gallery entry lives in the Nebula
  repo and is a separate change.
- **G2 Pairing does not survive a wallet restart (decision needed).** Today a
  restart invalidates the exported files and pairings last at most 8 hours, so
  Nebula's connector breaks after every restart. Options:
  (a) keep it as is: re-pair after restart (safest, most friction);
  (b) a **remembered read-only pairing**: the hashed credential is sealed with
  OS secure storage, survives restart, stays bound to account and mode, still
  needs the wallet unlocked, never covers proposals or execution, revocable.
  Recommendation: (b), read-only only.
- **G3 Agent account (decision needed).** Two ways to give the agent its own
  money:
  (a) **use isolated spending accounts as the agent wallet** (recommended).
  They already exist, are separate accounts backed by the same seed, have
  caps, allowlists, Stop and recovery, and the agent cannot create or widen
  them. Phase 1 adds a read-only tool `wallet_agent_balances` that returns
  balances for the agent's own isolated-account addresses (addresses come
  from the existing policy records; no derivation).
  (b) a normal account (for example index 9) named "Agent" pinned to the
  pairing. Reading it while another account is active means deriving its
  addresses in the main process, which touches key-derivation code, and its
  spending would have no policy limits. Not recommended.
- **G4 Transaction history (phase 1).** Add `wallet_history` (read-only):
  recent transfers for the paired account, or for one of the agent's own
  isolated addresses, from the wallet's existing history provider, with every
  free-text field passed through `agentText()`. If an existing main-process
  history fetcher cannot be reused cleanly, this moves to phase 2 rather than
  adding a new provider.
- **G5 Password or Windows Hello on approval (phase 2, signing-adjacent).**
  `agent-execution:approve` / `agent-native:approve` / `agent-x402:approve`
  currently need only a click in the trusted window. Phase 2 would require
  the existing password gate (`passwordGate`) or Windows Hello before
  **Approve and send**. Touches the approval path, so it gets its own review.
- **G6 Testnet-only pairing (phase 1).** A pairing option, on by default for
  new pairings: the grant is valid only while the wallet is in Testnet Mode.
  Enforced in `AgentAccessCore` when authorizing each request.
- **G7 Display-only screen tool (phase 3).** `wallet_screen_look` returns a
  numbered list of what the wallet window shows (view name, visible balances,
  pending inbox items), like Nebula's `office_look`. A matching
  `wallet_screen_focus(n)` may only navigate between views or open an inbox
  item for the **human** to review. It can never press Approve, Reject,
  Stop, Send or any password field; those controls are excluded from the
  numbering in the main process, not by prompt.
- **G8 Untrusted text in Nebula (Nebula repo).** Nebula wraps MCP tool
  results in an untrusted-data envelope before they reach Gemma.
- **G9 Autonomous sending vs. "every move needs a human" (decision needed).**
  Existing autonomous policies sign within owner-set caps without a per-send
  approval. The brief says every funds-moving action needs the wallet's human
  approval. Options: leave autonomous policies available (owner opt-in with
  password, wallet-enforced caps; Nebula cannot create them), or hide
  execution tools from pairings marked "Nebula/approval-only". Recommendation:
  leave available but off by default, since nothing is autonomous until the
  owner creates a policy.

## Proposed phase 1 scope

Read-only, desktop only, no signing, approval or derivation code touched:

1. `wallet_agent_balances` (G3a).
2. `wallet_history` (G4), or deferred if no reusable fetcher exists.
3. Testnet-only pairing flag, default on (G6), with a checkbox in the
   pairing form.
4. Remembered read-only pairing (G2b) **only if approved**.
5. This document plus the Nebula recipe (G1).
6. Unit tests in `agent-access-core.test.ts` / `agent-access-transport.test.ts`;
   `npm run typecheck` and `npm test` green; `verify:ci` before hand-off.

Phase 2: G5 (password/Hello on approve). Phase 3: G7 (screen tool).
Nebula-side: G1 gallery entry, G8.

## Threat notes

- A local process running as the same OS user can read the connection file;
  read-only pairing exposes balances and addresses, nothing that moves funds.
- Prompt injection through token names, memos or dApp strings can at worst
  make the agent **propose** something; the wallet shows full recipient and
  amount from its own stored copy, and the human decides.
- Nebula auto-approval cannot approve anything in the wallet: approval IPC is
  accepted only from the wallet's main window and main frame.
