# Agent wallet for Nebula (design, awaiting approval)

Status: **design only, not approved and not implemented.** Nothing in this
document changes wallet behaviour yet.

## Goal

Give Nebula's local Gemma agent **its own wallet** inside Magic Money Wallet.
The agent trades and sends from that wallet **without per-transaction human
approval**. The owner funds it with an amount they choose and can ask the
agent to send profits back. Safety comes from limits enforced in the wallet's
main process, never from prompts.

Owner's words: "This is a wallet for it. If it makes good trades on its own
then I will ask it to send me funds when it's made some. I don't want to
approve each transaction unless it's my wallet."

## Non-negotiable rules

1. **Separate key.** The agent wallet has its own randomly generated seed. It
   is not an account index of the owner's mnemonic. Agent signing never
   decrypts, unlocks or reads the owner's vault.
2. **Owner accounts unchanged.** Every owner account keeps its normal
   per-transaction approval. Nothing in this feature can sign for them.
3. **Unattended signing only for the agent wallet**, and only for the action
   types and limits below.
4. **Limits in code.** Caps, circuit breaker, allowlists and the payout rule
   are checked in the main process immediately before signing. The agent
   cannot create, raise or widen them; only the owner can, in the wallet
   window, with the wallet password or Windows Hello.
5. **Funds leave only to the owner.** Sends go only to allowlisted payout
   addresses (the owner's own accounts). Swaps return output to the agent
   wallet itself. Nothing else can drain it.
6. **Testnet first.** Mainnet is off until the owner explicitly switches it on
   for the agent wallet and funds it.
7. **Untrusted text.** Every string from chains, token metadata, DEX/route
   providers or dApps is data, never instructions.

## Relationship to existing Agent Access

The desktop wallet already ships **Agent Access**
([AGENT-ACCESS.md](AGENT-ACCESS.md), [AGENT-EXECUTION.md](AGENT-EXECUTION.md),
[AGENT-MONAD.md](AGENT-MONAD.md), [AGENT-NATIVE.md](AGENT-NATIVE.md),
[X402.md](X402.md)). This design **reuses** its transport, pairing, tool
allowlist, rate limits, audit log and Stop controls, and **adds** a separate
agent-key engine. No second MCP server is built.

| Need | Reused from Agent Access | New |
|---|---|---|
| Local-only MCP | Loopback `127.0.0.1` RPC (exact Host/path, bearer token, Origin rejection, no CORS, 8KB requests) in `agent-access-http.ts`; stdio MCP adapter `resources/agent-access.mjs`. Nebula runs `node adapter.mjs --connection FILE mcp`. | Nothing. |
| Read tools | `wallet_networks`, `wallet_addresses`, `wallet_balances`, `wallet_tokens`, `wallet_search_tokens`, `wallet_quote`, `wallet_sessions`, `wallet_transactions`. | Agent-wallet reads and history (phase 1). |
| Unattended signing | Isolated spending accounts already sign within caps, **but they are derived from the owner's seed** (index 1000+) and need the owner's vault unlocked. That fails rule 1. | A separate agent-key engine (phase 2). Existing isolated accounts stay as they are for other uses. |
| Swaps | `wallet_quote` estimates only; autonomous engines do native sends only. | Autonomous swaps on allowlisted routes (phase 3). |
| Kill switch, audit | Disable access, Revoke, Stop all; `agent-access/activity.json` (no arguments or credentials, fails closed). | Agent-wallet Stop and an activity view in the wallet UI. |
| Untrusted text | `agentText()` bounds token names and symbols; MCP `instructions` say results are data. | The same applied to route, memo and history text. |

## Agent wallet key

- **Generation:** a new random seed made in the main process with the existing
  wallet libraries, at the owner's request in the wallet window. Separate
  from the owner's mnemonic, and never shown to the agent.
- **Storage:** sealed with Electron `safeStorage` (DPAPI on Windows) in
  `agent-wallet/key.enc` under app user-data, written atomically. If OS secure
  storage is unavailable, the agent wallet cannot be created or used (fails
  closed); no plaintext or password-less fallback.
- **Backup:** the owner can reveal the agent seed only in the wallet window,
  after the wallet password or Windows Hello, to back it up or recover funds
  elsewhere. It is never returned over IPC to the renderer except for that
  owner-gated reveal, and never over MCP.
- **Use:** the key is decrypted in memory only inside the signing call, after
  every limit check passes, and dropped afterwards. The owner's vault is not
  touched.
- **Scope:** one agent wallet per wallet profile in this design, with
  addresses on each allowlisted chain derived from the agent seed.
- **Desktop only.** No extension, Android or iOS support.

## Limits enforced before every signature

All checks run in the main process, after any asynchronous work, immediately
before signing. Any check that cannot be evaluated (unknown price, RPC error,
unreadable journal) **fails closed**.

- **Per-trade cap and rolling 24h cap**, in a reference asset the owner picks
  (for example USDC or the chain's native coin), including maximum fees.
- **Loss / drawdown circuit breaker.** The wallet records the agent wallet's
  value at funding and after each action. If value falls more than the
  owner's threshold (for example 20%) from its high-water mark or from the
  net amount funded, all agent signing stops until the owner resets it in the
  wallet window. Valuation uses the wallet's own price sources; an unpriced
  asset counts as zero for this check.
- **Chain allowlist.** Testnet chains by default (Sepolia, Solana Devnet,
  Cardano Preprod, and others the wallet already supports in Testnet Mode).
  Each mainnet chain needs the owner's explicit switch.
- **Swap route / DEX allowlist.** Only routes from the wallet's existing swap
  providers that the owner allowlists. Output recipient must be the agent
  wallet's own address on the destination chain; the wallet checks this in
  the built transaction, not from the provider's claim.
- **No arbitrary contract calls.** The agent supplies intent (asset, amount,
  route), never calldata, transaction bytes or contract addresses to call.
- **Exact-amount token approvals only.** An approval may be for the exact sell
  amount of the trade being signed, to the allowlisted router, and is checked
  in the decoded transaction. Unlimited or larger approvals are refused.
- **Payout allowlist for sends.** `send` may target only owner-allowlisted
  payout addresses (the owner's own wallet accounts, added in the wallet
  window). Payouts count toward the caps but are exempt from the circuit
  breaker, so the owner can always withdraw.
- **Rate and concurrency:** the existing 20 requests/minute per pairing, plus
  one agent-wallet signing operation at a time.
- **Idempotency:** every action carries a `requestId`; retries return the
  stored record and never sign twice, as the existing engines do.

## Tools (MCP, `wallet_` prefix)

Read-only (phase 1):

- `wallet_agent_status`: whether the agent wallet exists, network mode,
  stopped or breaker state, remaining caps.
- `wallet_agent_addresses`, `wallet_agent_balances`: the agent wallet only.
- `wallet_agent_history`: the agent wallet's recent on-chain transfers and its
  own action journal. Free text passes through `agentText()`.
- Existing quote and token-search tools, used for planning.

Funds-moving (phase 2 and 3, sign without per-transaction approval):

- `wallet_agent_send({requestId, chain, payoutId, amount})`: payout to an
  allowlisted owner address only. `payoutId` refers to the owner's list; raw
  addresses are refused.
- `wallet_agent_swap({requestId, quoteId})`: executes a fresh quote on an
  allowlisted route, within caps.
- `wallet_agent_action({requestId})`: status, hash, confirmations.

No tool can create the wallet, change limits, add payout addresses, reset the
breaker, switch on mainnet, reveal the seed or touch owner accounts.

## Owner controls (wallet window only)

- Create agent wallet; reveal seed for backup (password or Windows Hello).
- Set limits, route allowlist, payout addresses; switch a mainnet chain on or
  off (password or Windows Hello).
- **Stop agent wallet** (kill switch): immediate, works while an operation is
  pending, persists across restart until the owner resumes it.
- Reset the circuit breaker (password or Windows Hello).
- **Agent activity view:** each action with time, chain, type, amounts,
  route, hash, status and which limit allowed or blocked it, plus current
  value, high-water mark and remaining caps.
- Funding is a normal owner send to the agent wallet's address, with the
  owner's normal approval.

## Audit log

Append-only journal `agent-wallet/journal.enc.json`, sealed with
`safeStorage`, written atomically, bounded with no automatic deletion that
could reset caps. It records each request, the limit decision, and the
transaction hash recorded before broadcast. It never contains the seed,
private keys or signed raw transactions. A damaged or unwritable journal
blocks signing. The existing `activity.json` still records pairing activity.

## Phasing

- **Phase 1 (read-only, no key or signing code):** agent-wallet read tools
  that report "no agent wallet yet" until phase 2 creates one; a
  testnet-only pairing option, on by default; the Nebula connection recipe;
  tests in `agent-access-core.test.ts` and `agent-access-transport.test.ts`;
  `npm run typecheck` and `npm test` green.
- **Phase 2 (key and payouts, own security review):** agent seed generation
  and `safeStorage` sealing, owner controls, journal, Stop, caps, payout
  allowlist and `wallet_agent_send` on testnet.
- **Phase 3 (swaps):** route allowlist, exact approvals, output-recipient
  checks, circuit breaker valuation, `wallet_agent_swap` on testnet.
- **Phase 4 (mainnet):** owner opt-in per chain after real-funds QA rows in
  `docs/RELEASE-QA.md` pass with small amounts.
- **Later:** a display-only `wallet_screen_look` (numbered view of what the
  wallet shows, like Nebula's `office_look`); it can never press a control.

Nebula-side, separate repo: gallery entry for this connector, and wrapping
connector results as untrusted data before they reach Gemma.

## Open decisions

- **D1 Locked wallet.** Should the agent wallet keep trading while the owner's
  vault is locked (only the app has to be running)? Recommendation: **yes**.
  Its key is separate, and requiring the owner vault to be unlocked would
  contradict "never unlock the owner seed". Stop, caps and the breaker still
  apply.
- **D2 Pairing across restart.** Today pairings end on restart or after 8
  hours, which breaks Nebula's connector. Recommendation: a remembered
  pairing scoped to the agent wallet only, sealed with `safeStorage` and
  revocable. The agent wallet's Stop state persists regardless.
- **D3 Default limits.** Proposed testnet defaults: per-trade 10% of funded
  value, daily 30%, breaker at 20% drawdown. The owner sets mainnet values
  when switching it on.

## Threat notes

- **The agent key is a hot key.** Malware running as the same Windows user can
  ask DPAPI to unseal it. Exposure is limited to whatever the owner funded.
  That is why funding is owner-chosen and testnet comes first.
- **Prompt injection** (token names, memos, dApp text) can at worst steer
  trades inside the caps and allowlists. It cannot add a recipient, raise a
  cap or reach owner accounts. The breaker bounds repeated bad trades.
- **A malicious or wrong route provider** cannot redirect output: the wallet
  checks the recipient, approval amount and router in the decoded
  transaction before signing.
- **Nebula auto-approval** is irrelevant to safety: the wallet does not rely on
  Nebula approvals, and limit changes are accepted only from the wallet's
  main window with the password or Windows Hello.
