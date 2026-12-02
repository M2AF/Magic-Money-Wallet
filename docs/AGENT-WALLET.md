# Agent wallet for Nebula

Status: **revision 3 approved by the owner on 2026-12-01. D1 was changed by the
owner to Windows DPAPI called directly (see "Key protection"); D2 is a new
Ed25519 add-on key; D3 as recommended. Phase 1 (read-only service), phase 2
(agent key, owner controls, Stop, limits and Sepolia ETH payouts) and the
Nebula add-on host are implemented. Phases 3 and 4 are not (revision 4 phase 3, dApps, is delivered; see "Phases").** Nebula cannot
install the add-on until the owner generates the signing key and pins its
public key. Phase 2 is testnet only and has had no external security review.

**Revision 4 (owner decisions, 2026-12-01) supersedes the rules below where they
conflict.** Read this section first. Revision 4 phase 1 (mainnet sends on all
non-privacy chains, no caps) and phase 2 (swaps through the wallet's own routes,
exact approvals only) are implemented but have had no live send or swap; see
"Phases".

## Revision 4: a fully usable agent wallet

The owner wants Gemma to have **full control of its own wallet** on **mainnet**,
across all the wallet's chains, including swaps and dApps in Nebula's built-in
browser, plus a Nebula skill that teaches Gemma to use it.

Owner decisions (2026-12-01):

- **Mainnet, all chains.** No testnet mode. At minimum: Ethereum, Monad,
  Solana, Cardano, Bitcoin; then every other chain the wallet core supports,
  except the privacy chains (Monero, Zcash, Midnight), which stay out.
- **Full use, not read-only.** Gemma can send to any address, swap and use
  dApps from its own wallet without per-transaction approval.
- **No spending caps. Stop is the only limit.** The one-click Stop (no
  passphrase, persists across restarts, works mid-operation) must block every
  signature on every chain. This replaces the payout allowlist and the
  per-payout, daily and total caps of revision 2/3. Payout addresses remain a
  convenience ("pay the owner"), not a restriction.
- **dApps.** Sites in the App Hub list (`src/renderer/data/app-hub.ts`, generated
  from ChainLens data; 432 sites) are trusted. Any other site is suspicious:
  **every connection and every signature it requests waits for the owner's
  approval** in the Agent Wallet tab. Approvals of unlisted sites are per
  request, never remembered silently.
- **Exact approvals only, everywhere.** Unlimited or larger-than-needed token
  approvals, and off-chain permit-style signatures (EIP-2612 Permit, Permit2,
  similar typed data that grants spending), are refused, even on App Hub
  sites. Approvals for an exact trade amount are allowed. Some dApps may not
  work; that is accepted.
- **Separate key, separate storage.** Kept from revisions 2/3: the agent's own
  seed, DPAPI-sealed with add-on entropy, in the add-on's data folder. The
  user's Magic Money vault is never bundled or reachable.
- **Untrusted text, audit log, Stop.** Kept.

### Architecture: the add-on as a fifth target of the wallet core

The desktop wallet core (`src/main/*`) is already shared by four targets through
build-time alias seams. The agent wallet becomes a fifth: its build swaps
`secure-store` (and any other storage/platform seam the chain code needs) for an
**agent store** backed by the agent's DPAPI-sealed seed and its own data
folder. The chain code is reused as is, not forked. The build's isolation check
must keep failing if the real `secure-store`, `crypto-vault`, Electron or the
renderer reach the bundle, and a test must prove the bundled code can only see
the agent's seed. The same derivation paths as the desktop wallet mean the
agent's seed can be imported into Magic Money for inspection or recovery.

Signing paths, strongest first:

- **Split builders** (build, sign, decode and verify, save the hash, broadcast
  once, never resend): EVM (existing `payout.ts` code, chain ids 1 and 143),
  Solana and Cardano (`agent-native-solana.ts` / `agent-native-cardano.ts`,
  aliased so `wallet-core` is not bundled), Bitcoin.
- **One-step wallet send functions** (`tx-sender.ts` and per-chain modules) for
  the other chains. An uncertain outcome is recorded as unknown and is never
  retried automatically.

### Phases (each in its own session)

1. **Wallet core target, mainnet:** agent store seam, multi-chain key
   derivation and addresses, balances and tokens for all supported chains,
   sends on all of them (the five above on the strict path), Stop across all
   chains, journal, tools `agent_wallet_send` / status / history, page updated.
   Remove the caps and payout allowlist; keep payout addresses as shortcuts.

   **Delivered 2026-12-01 (add-on 0.4.0, branch `claude/agent-wallet-nebula`):**
   - **Fifth target.** `scripts/build-agent-wallet.mjs` routes the core's
     `secure-store`, `wallet-core`, `midnight`, `monero`, `monero-pure` and
     `zcash` imports to `src/agent-wallet/seams/` (`AGENT_SEAMS`, any
     importer). The agent store has a frozen mainnet config (Worker
     `api.magicmoney.dev`, no user keys, no testnet, privacy or custom chains)
     and in-memory read caches; `loadMnemonic` always throws. The only path from
     the sealed seed to a signer is `vault.withSeed()`. The build fails if the
     real `secure-store`, `crypto-vault`, `wallet-core`, any Midnight, Monero or
     Zcash module, Electron or a UI target is bundled; `chain-config.ts` is now
     allowed. A `createRequire` banner fixes CJS dependencies, and deprecation
     warnings are silenced so the page-URL line stays first on stderr.
   - **Chains** (`chains.ts`): 19 EVM chains (every `tx-sender` entry), Solana,
     Cardano, Bitcoin, Tron, Dogecoin and Polkadot (read only: the core has no
     Polkadot sender). Addresses use the desktop paths (account 1);
     `seams.test.ts` compares every address and signing key with the real
     `wallet-core` for three public test mnemonics.
   - **Reads** (`reads.ts`): `fetchAllBalances` + `fetchAllTokens` with the
     agent config. Token text goes through `cleanText()` (bidi and control
     characters stripped, then `agentText()`); privacy-chain rows are dropped;
     an unavailable balance is reported as unavailable, never zero.
   - **Sends** (`engine.ts`), no caps, Stop only. Strict path: Ethereum and
     Monad, native and ERC-20 (`adapters/evm.ts`, from the revision 3 payout
     code, broadcast once to the primary node with no retry); Solana SOL and
     Cardano ADA through `agent-native-solana/cardano.ts` with the agent seed;
     Bitcoin P2WPKH from the native SegWit address only, through the
     `bitcoin.ts` helpers (now exported: `esploraGet`, `fetchBitcoinUtxos`,
     `feePerVByte`). The same signed bytes go to each Esplora host until one
     accepts, which cannot pay twice. One-step path: the other 17 EVM chains
     (native and ERC-20), Solana SPL tokens, Tron TRX and Dogecoin DOGE, each
     after a read-only fee/balance check. Once the core's send function
     starts, any error is recorded as `unknown`.
   - **Safety:** requestId idempotency; one unresolved send per chain blocks the
     next (strict: signing, submitted or unknown; one-step: signing or
     unknown). Only the owner can clear an `unknown` record (page, passphrase).
     Stop is checked in memory before unsealing, after signing and before
     broadcast, and inside the Solana/Cardano adapters. Revision 3 state
     migrates: payout addresses become EVM shortcuts, caps are dropped, Sepolia
     records are kept read-only (`legacy`).
   - **Tools:** `agent_wallet_send` replaces `agent_wallet_payout`
     ({requestId, chain, to | payoutId, amount, asset?});
     `agent_wallet_limits` is renamed **`agent_wallet_settings`** (payout
     shortcuts, stopped). `status`, `addresses`, `balances`, `history`, `quote`
     (still unavailable) and `action` keep their names.
   - **Page:** every chain's address, balance and send path; tokens with spam
     flags; payout shortcuts per chain family; Stop/Resume; seed backup;
     a sends list with "Clear an uncertain send". The caps form is gone.
     Checked at 1280px and 375px, light and dark, with no horizontal overflow
     and no console errors (in-process page server with fake chain I/O).

   **Not verified in Phase 1:** no transaction was broadcast to any live
   network, and no real funds were used. Strict paths were verified only by
   offline signing against intercepted RPCs with a public test mnemonic.
   One-step paths (17 EVM chains, SPL tokens, Tron, Dogecoin) were never
   exercised, even offline; they are the core's own send functions.
   Not checked live: balance and token reads through the Worker, real DPAPI
   with the new code, and Nebula installing 0.4.0 (it needs a new signed
   release). Cardano native tokens, Tron TRC-20 and Bitcoin token sends are
   not supported. Every chain's send path needs a small real-funds test before
   the owner funds the wallet (`docs/RELEASE-QA.md` style). No external
   security review.
2. **Swaps** through the wallet's own swap routes (`swap-proxy`,
   `swap-executor`, swap safety checks), exact approvals only.

   **Delivered 2026-12-01 (add-on 0.5.0, branch `claude/agent-wallet-nebula`):**
   - **Reuse, not a fork.** Quotes come from the core's `getSwapQuote` (Worker
     candidates, keyless LI.FI, Jupiter, Minswap/SundaeSwap/Danogo, NEAR
     Intents into and out of Cardano, the shared candidate filter and routing
     policy) with the agent store config. Execution is the core's
     `bindSwapIntent` + `executeBoundSwap` (policy gate, structural checks,
     simulation, pinned nonces, Cardano re-validation, settlement sessions);
     status is the core's `getCrossSwapStatus`. One core change, behaviour
     preserving for the other four targets: `getSwapQuote` takes an optional
     `{ refuse }` host rule, applied to each EVM/Solana candidate after the
     shared safety filter and before route selection. Without it, live quotes
     showed the core picking Uniswap (Permit2 / `execute` batch router) for
     ETH↔USDC, which the agent must refuse, hiding the 0x/1inch routes it can
     sign. No other target passes the option.
     Swap settlement sessions (hashes and states only) are kept in the add-on's
     data folder (`swap-sessions.json`), which Cardano orders require.
   - **Swap gate** (`src/agent-wallet/swap-gate.ts`). The add-on build routes
     three imports of `src/main/swap-executor.ts` only (`./tx-sender`,
     `./cardano-cip30`, `@solana/web3.js`) to seams
     (`AGENT_SCOPED_SEAMS` in `scripts/build-agent-wallet.mjs`), so every
     transaction a swap hands to a network first passes the gate: the owner's
     Stop, then "is this a planned step" (the exact approval, its zero reset,
     the planned swap call or Solana message, or a NEAR Intents deposit of
     exactly the sell amount), then `checkEvmCall` from
     `agent-approval-guard.ts` with the exact token, spender and amount. With
     no active swap the seams refuse. The build fails if the executor is
     bundled without its seams. Send adapters keep the real modules.
   - **Exact approvals.** Every provider asks for an unlimited approval; the
     agent rewrites it to `approve(spender, sell amount)` before binding, and
     only that is ever signed. The spender must be the contract the swap
     calls. Routes needing Permit2 or a permit step, opaque batch envelopes
     (including Uniswap's `execute(bytes,bytes[],uint256)` and `multicall`),
     `increaseAllowance`, a call to Permit2, or a top-level Solana SPL
     `Approve`/`ApproveChecked`/`SetAuthority` (checked with
     `checkSolanaInstructions`) are refused. So Uniswap routes do not work for
     the agent, as accepted by the owner.
   - **Tools.** `agent_wallet_quote` {fromChain, toChain, fromToken, toToken,
     sellAmountRaw, slippageBps} returns an estimate, minimum received, the
     exact approval (if any), recipient and a `quoteId` (valid 5 minutes,
     single use), never calldata; refused routes come back as
     `available:false` with the reason. `agent_wallet_swap` {requestId,
     quoteId} re-quotes, refuses unless the fresh estimate is no worse than
     the quoted one beyond `slippageBps` and the fresh route's minimum is
     within `slippageBps` (+1 bp for provider rounding) of its estimate (so
     the floor is at most about two slippages below the quote), checks the output goes to the agent's own
     address on the destination chain (and NEAR Intents names the agent as
     recipient and refund address), binds and executes. `agent_wallet_action`
     and `agent_wallet_history` now cover swaps; a swap's `destination` holds
     the core's delivery evidence (state, measured or provider-reported
     amount, destination hash), never a figure from the quote. Tokens are
     `"native"` or an address (EVM contract, Solana mint, curated Cardano
     unit), never a symbol; curated tokens (`swap-curated-tokens.ts`) are
     resolved first, others have decimals read on chain. Token and route text
     passes `cleanText`.
   - **Safety (same as sends):** requestId idempotency (a swap and a send can
     never share one); one unresolved operation (send or swap) per chain
     blocks the next; Stop checked before the fresh quote, before unsealing,
     inside the seed callback and at every network submission; the record is
     "signing" before the seed is unsealed, an interrupted swap reloads as
     unknown; "failed" only when the gate saw no swap transaction leave
     (exact approvals that did leave are listed in `handed`), anything else
     uncertain is "unknown", never retried, cleared only by the owner.
   - **Chains.** Source and destination: the 19 EVM chains, Solana and
     Cardano (same chain or cross-chain, whatever routes the core offers).
     Bitcoin, Tron and Dogecoin are not swap chains: the core's swap identity
     names only EVM, Solana and Cardano addresses.
   - **Page.** A Swaps list with state, provider, exact-approval marker,
     delivery evidence and source/destination explorer links. The Swap button
     is display only; the agent cursor points at it for `agent_wallet_swap`.

   **Live read-only quotes (2026-12-01, through the agent store config and the
   Worker `api.magicmoney.dev` with only its public client tag; no secret was
   added; nothing signed):** with the agent's filter, ETH→USDC on Ethereum and
   Base came from 0x, USDC→ETH on Ethereum from 1inch with an exact approval
   to the 1inch router, Arbitrum ETH→Base ETH from Relay, and SOL→USDC from
   Jupiter (for a fresh unfunded address; the public test mnemonics' Solana
   token accounts have been hijacked on mainnet, which Jupiter rejects). All
   were accepted by the agent's rules. LI.FI direct was rate limited at the
   time. ADA→MIN on Cardano returned no usable Minswap/Danogo/Sundae route.

   **Not verified in Phase 2:** no swap was executed or broadcast on any live
   network and no real funds were used. Execution was tested offline only:
   the real core executor (EVM path) with intercepted chain I/O and the
   public Hardhat test mnemonic, plus the gate on its own for Solana.
   Solana, Cardano and NEAR Intents swaps were never executed, even offline;
   EVM cross-chain status was tested with a fake status reader. The swap
   calldata of EVM and Solana routes is the provider's: the core binds,
   checks and simulates it but does not decode the router's recipient, so
   "output to the agent's own address" relies on the route's stated
   recipient (`toAddress`, the taker) plus simulation, except Cardano
   (validated from the transaction) and NEAR Intents (signed quote terms).
   Stop is checked immediately before each core send call; the core signs
   and broadcasts inside that one call. Each swap route needs a small
   real-funds test before the owner relies on it. No external security
   review.

   **Restore and the "still opening" page (2026-12-01):** the page used to load
   its state once, while the wallet was still opening (about a second after
   start), and stayed on "still opening" until a tool ran; the wallet itself
   was fine. The service now announces when opening finishes and the page
   re-checks every 1.5 s while opening. New owner controls: **Restore from a
   seed phrase** (12-24 words, valid checksum, same derivation and DPAPI
   sealing as a new wallet; only into an empty folder) and, for a wallet that
   cannot be opened (for example DPAPI on a new Windows account), **Replace**:
   the current passphrase is checked against `owner.json` (no unsealing), the
   new seed and passphrase are validated first, then the old files move to
   `replaced-<time>/` inside the data folder (never deleted) and the wallet is
   restored from the seed. A working wallet cannot be replaced. There is no
   passphrase "login": Windows unseals the wallet for this user; the
   passphrase guards owner actions, and the seed phrase is the recovery.

   **Custom EVM networks (owner decision 2026-12-01, add-on 0.6.0):** any EVM
   chain can be added, user initiated only. Gemma can call
   `agent_wallet_request_network` {name, chainId, rpcUrl, nativeSymbol,
   explorerUrl?} when the owner tells it to; the request does nothing until the
   owner clicks Approve in the tab (no passphrase: Gemma cannot click the
   page, so the click is the proof the owner wanted it). The owner can also add
   or remove networks there. The wallet cannot tell an owner instruction from
   a web page's, which is why approval is the gate. Every add or approval
   checks: https RPC without credentials; the RPC's live `eth_chainId` equals
   the stated id; chain ids the wallet knows (built-in or retired) are refused,
   so a "new chain" can never be an existing one in disguise (a test send on it
   would be a real transaction on that chain). Networks live in the
   authenticated state (`config.networks`, `config.networkRequests`) and are
   installed into the agent store (`setAgentCustomChains` / `agentConfig()`),
   so the core's own custom-network support gives balances, tokens, sends
   (one-step path, 18-decimal native coin, ERC-20) and swaps (the numeric chain
   id is sent to the providers; routes exist only where they support the chain).
   A one-step send refuses, before signing, a chain key the core cannot resolve
   to that exact chain id (the core would otherwise fall back to Ethereum).
   Removing a network waits for any unresolved send or swap on it; its records
   stay. BNB Smart Chain is no longer a built-in agent chain (the core can send
   on it but has no balance reader); add it as a custom network (chain id 56).
   Tested offline with a fake chain-id reader; no live network was added.

   **Retired chains (owner decision 2026-12-01):** Blast and Abstract are
   sunsetting or already shut down, so the agent wallet no longer uses them
   (`RETIRED_CHAINS` in `src/agent-wallet/chains.ts`): 16 built-in EVM chains remain (BNB is now a custom network, see above)
   for sends and swaps. Old journal records on a retired chain still load and
   are shown, but are never reconciled or resent. The desktop wallet's own
   chain list is not changed by this.

   **Page look (2026-12-01, after Phase 2):** the page now uses Magic Money's
   own look (the desktop wallet's default Moonlight palette and a light
   variant, glass cards, its logo and chain icons) and shows a total value
   (balances plus tokens not flagged as spam; unavailable chains are not
   counted and are named). The logo and chain icons are inlined into the
   bundle as data: URLs; the isolation gate admits only `.png`/`.webp` files
   under `src/renderer/assets`, never renderer code. Nebula's colour
   parameters now only choose light or dark. Still display only.

   **Dogecoin send receipts (2026-12-01, after Phase 2):** Dogecoin sends now
   have a read-only receipt check (`dogecoinReceipt` in
   `src/agent-wallet/adapters/native.ts`), so `agent_wallet_action` can move a
   submitted DOGE send to `confirmed`. It reads the transaction from the same
   keyless BlockCypher API the core sends through and confirms only when the
   transaction is in a block, is not a double spend, every input is the
   agent's address, the recipient got exactly the recorded amount and every
   other output is change to the agent; anything else, or a failed read, stays
   unknown. `finalized` is reported at 6 confirmations (a convention).
   Verified offline and with one live read of a public transaction; never
   with an agent send. This clears the code side of QA row O03
   (`docs/AGENT-WALLET-QA.md` on `codex/agent-wallet-qa`). Tron sends still
   have no receipt check (owner decision: not needed), so QA row O02 stays
   blocked.
3. **dApps in Nebula's browser:** inject the agent wallet's providers
   (EIP-1193/EIP-6963, Solana wallet standard, CIP-30) into Nebula's built-in
   browser, reusing the desktop wallet's dApp injection. Requests go to the
   service. App Hub sites run without prompts; unlisted sites raise an
   owner-approval card in the Agent Wallet tab for every connection and
   signature. Exact-approval and permit rules are enforced by decoding each
   request (ERC-20 `approve`, `increaseAllowance`, Permit/Permit2 typed data and
   their equivalents on other chains).

   **Delivered 2026-12-01 (add-on 0.7.0, branch `claude/agent-wallet-nebula`;
   Nebula branch `claude/wallet-dapp-host`, which merges Codex's
   `codex/wallet-dapp-bridge`):**
   - **Split of work.** Nebula owns the page boundary: the providers
     (EIP-1193 + EIP-6963 "Nebula Agent Wallet", Solana Wallet Standard, CIP-30
     `window.cardano.nebulaAgent`; no MetaMask flags), the origin/document-bound
     broker, App Hub classification and the per-request owner cards (Codex's
     `docs/agent-wallet-dapp-bridge.md`). The wallet (`src/agent-wallet/dapp.ts`)
     is the final authority and re-checks everything. The extension's
     `provider-core.ts` is page-side code that the isolation gate keeps out of
     the bundle; Nebula's preload is its adaptation. The wallet side reuses the
     core's `cardano-cip30.ts` (CIP-8 `signData`, `signTx` witnesses, CIP-30
     reads, submit), `cardano-tx-inspect.ts`, `solana-siws.ts` (domain check),
     `tx-sender.ts` clients and the approval guard.
   - **Host channel** (`src/agent-wallet/host.ts`, Nebula
     `wallet-host-client.mjs`): a named pipe and a per-launch 32-byte key printed
     once on stderr (Nebula redacts it like the page URL). A web page cannot open
     a named pipe, and the channel is not MCP or the loopback page. Mutual HMAC
     handshake with fresh nonces, then MAC'd frames with sequence numbers (no
     injection, replay or reordering), one session per broker `launchId` (a new
     session drops every document connection), `cancel` on the broker's abort,
     and a `check` round trip to the broker's `isCurrent()` before every
     signature and before any broadcast (no answer in 10 s = not current).
   - **Checks on every request:** exact field set, recomputed digest, `launchId`
     of the authenticated session, HTTPS origin, the wallet's own App Hub
     classification (must equal the host's), the owner's approval of this one
     request for unlisted connect/sign, and a connection made in this wallet for
     this document before any read or signature.
   - **EVM:** `eth_requestAccounts`/`wallet_requestPermissions`, per-document
     `wallet_switchEthereumChain` (agent chains only, else 4902), reads proxied to
     the wallet's own nodes. `personal_sign` on readable UTF-8 text only (no
     hashes or binary); an EIP-4361 sign-in must name this site and the agent's
     address. `eth_signTypedData_v4` only through `checkEvmTypedData` (login
     schemas; Permit, Permit2, Seaport orders refused). `eth_sendTransaction`
     through `checkEvmCall` with **no exact intent**, so every dApp token
     approval is refused (the wallet cannot know the exact trade amount), then
     estimate + `eth_call` simulation, a legacy EIP-155 transaction signed,
     decoded and verified, hash saved, one broadcast to the primary node.
     `eth_signTransaction` is refused (the wallet broadcasts its own).
   - **Solana:** `connect`, `signMessage` (readable text; Sign In With Solana
     must name this site and account), `signTransaction` (released to the dApp;
     only the signature is journaled) and `signAndSendTransaction` (complete
     transactions only, simulated, one broadcast). Instructions are decoded from
     the bytes for `checkSolanaInstructions`; address lookup tables are refused.
     In practice only System transfers, SPL transfers/revokes, compute budget and
     memos pass: swaps and other programs are refused by the guard.
   - **Cardano:** `enable`, reads, `signData` (payment address, readable text),
     `signTx` (no certificates, withdrawals, governance, unknown body fields;
     mainnet; witness set returned) and `submitTx` (journaled, one submission).
   - **Journal and Stop:** dApp records in the authenticated state
     (`state.dapp`). requestId is idempotent (same digest = stored outcome, a
     different digest is refused). Broadcasts follow the send rules: "signing"
     before unsealing, hash saved before broadcast, uncertain = `unknown`, never
     retried, blocks that chain, cleared only by the owner ("Clear an uncertain
     send" now lists dApp transactions). Stop is checked before the request,
     at the host check, inside the seed callback and after signing; a Stop or
     stale document after signing drops the signed bytes. `agent_wallet_history`
     lists dApp records (no signatures).
   - **Tests:** `dapp.test.ts` (14: connect, login, typed-data refusals,
     exact-approval transactions, Stop at four points, idempotency, uncertain
     outcomes, unlisted owner gate, digest/trust/session/cross-origin/stale
     refusals, Solana, Cardano), `host.test.ts` (4). Nebula:
     `wallet-host-client.test.mjs` (3) and `wallet-host-e2e.test.mjs`, which
     drives Codex's real broker through the client into the built add-on (real
     DPAPI, public test seed): passed. A Nebula Electron dev smoke with the real
     add-on (test-signed, throwaway profile, routed inert pages) passed:
     OpenSea-origin connect and SIWE login without a card, unlisted connect and
     signature cards, Deny 4001, Allow returns a real signature. Screenshots:
     `.local-artifacts/agent-dapps/owner-card-{connect,sign}.png`.

   **Live OpenSea, read only (2026-12-01):** on the real opensea.io the page
   receives the EIP-6963 announcement "Nebula Agent Wallet", but **OpenSea's
   "More Wallet Options" list is a fixed set** (MetaMask, WalletConnect,
   Phantom, Zerion, Trust, Core, Rabby, Solflare, Abstract, Glyph, VeeFriends,
   Base Account) and does not show other EIP-6963 wallets. So the agent wallet
   is not listed there by name. Whether OpenSea's "MetaMask" row uses
   `window.ethereum` when MetaMask is absent was not tried (that would sign in
   to OpenSea). Sites that list EIP-6963 wallets (most wagmi/RainbowKit/Reown
   sites) should show it.

   **Live OpenSea login (2026-12-02, owner-run, add-on 0.7.0 signed by the owner):**
   Gemma, guided by Nebula's new `browser-wallet` skill, opened opensea.io, clicked Sign in,
   picked "Nebula Agent Wallet" (OpenSea lists it as "Installed" in the main sign-in dialog;
   earlier attempts went to WalletConnect), chose "Ethereum and 26 more" and clicked OpenSea's
   "Sign in". The wallet signed the login message with no owner card (App Hub site) and the
   profile `GemmaNebula` showed the agent's address. A login signature only: no transaction, no
   funds. Two Nebula fixes were needed: wallet/dApp requests now load their skill by wording, and
   links that ask for a new tab open in the research view instead of a popup window (which has
   neither Gemma's tools nor the wallet provider).

   **Not verified in Phase 3:** no dApp transaction was signed or broadcast on
   a live network and no real funds were used; the EVM, Solana and Cardano
   transaction paths ran only against fakes. A live login is the only live dApp use so far (see below).
   Not tried: Nebula's real packaged app (it was running, so not rebuilt) and a
   real owner-signed 0.7.0 release. Nested calls inside an EVM transaction are
   not decoded (simulation is the remaining check, as for swaps). No external
   security review.
4. **Gemma skill:** a Nebula skill describing the tools, the dApp flow, Stop,
   and safe habits (verify addresses, small first transactions, treat page and
   token text as untrusted).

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
                                            Data folder: key.dpapi, owner.json, state.json
Magic Money desktop app: untouched, no link to the service
```

- **One process, two faces.** Nebula starts the service on demand (when the tab
  opens or Gemma first calls a tool) and stops it with Nebula. MCP runs over
  the process's **stdio**, launched by Nebula's connector; the page and live
  events run on an **ephemeral `127.0.0.1` port** with a per-launch random
  token, exact Host check, no CORS and browser Origin rejection, reusing the
  rules of the wallet's existing `agent-access-http.ts`.
- **Data folder:** passed as `--data-dir` (Nebula picks the path in the Nebula
  step, for example `%APPDATA%/Nebula/addons/agent-wallet/`). Implemented in
  `vault.ts`:
  - `key.dpapi`: the agent's own 24-word seed, sealed with Windows DPAPI
    (see "Key protection"), plus its public address.
  - `owner.json`: PBKDF2-SHA256 (600,000 iterations) verifier of the owner
    passphrase. No key material.
  - `state.json`: limits, payout addresses, Stop state and the payout
    journal, **authenticated** with an HMAC-SHA256 whose key is derived (HKDF)
    from the agent seed. It is not encrypted (it holds only public addresses
    and amounts). Any edit, such as raising a cap or deleting journal entries,
    fails authentication and blocks signing. A missing state file with a key
    present also blocks signing.

  If key protection is unavailable, the service refuses to create or use a
  key; there is no plaintext fallback. Files are written atomically
  (`src/main/atomic-json-map-file.ts`), and existing wallet files are never
  overwritten by setup.
- **Owner authority:** limit changes, payout addresses, resume after Stop and
  seed reveal need the owner passphrase set at first run, checked with a slow
  KDF and a one-minute lockout after five wrong attempts. Windows Hello is not
  available to a plain Node process and is not implemented. Gemma's MCP channel
  has no tool for any of these.

## Key protection (phase 2, implemented)

`dpapi.ts` calls Windows DPAPI (CurrentUser scope) through the built-in
PowerShell `ProtectedData` class; no native code ships with the add-on. Rules
set by the owner on 2026-12-01, all enforced and tested:

- The key and the sealed blob travel **only over the child's stdin and
  stdout**, never as command-line arguments or environment variables, and are
  never written into the script. The child gets a minimal environment
  (`SystemRoot`, `windir`).
- The script is a **fixed constant** passed as `-EncodedCommand`, identical on
  every call, with no secrets, so PowerShell script-block logging can never
  record key material. PowerShell is run from its absolute System32 path,
  never through `PATH`.
- An add-on-specific DPAPI **entropy** value (`MagicMoney.AgentWallet.v1/DPAPI`)
  is required, so another program unsealing as the same user cannot unseal
  these blobs by accident. It must never change once keys exist.
- If PowerShell is missing, blocked, times out or fails, sealing **fails
  closed**: no wallet creation and no signing, with a clear error in
  `agent_wallet_status`. Non-Windows platforms fail closed the same way.
- Tests (`dpapi.test.ts`) seal and unseal for real, check that the key and blob
  never appear in the command line, script or environment, and check that
  other entropy cannot unseal.

The seed is unsealed once at startup (to derive the address and the state MAC
key) and again inside each signing call; the private key is not kept between
calls. JavaScript strings cannot be wiped, so copies of the seed may remain in
process memory until garbage collection; buffers are zeroed where possible.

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

## Running the service by hand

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
- **Phase 2 (key and payouts), done, Sepolia ETH only:**
  - `dpapi.ts`: key protection as above.
  - `vault.ts`: seed generation, the sealed key, the owner verifier and the
    HMAC-authenticated state.
  - `payout.ts`: the payout engine. Payouts are signed without per-transaction
    approval, only to owner payout addresses (chosen by `payoutId`; raw
    addresses are refused), and only within per-payout, rolling-24-hour,
    lifetime and maximum-fee caps that include the maximum network fee.
  - `runtime.ts`: wiring and owner controls.
  - `agent_wallet_payout` and `agent_wallet_action` tools.
  - Page owner controls: create, limits, Stop/Resume, seed backup.

  The engine follows `agent-execution-core.ts`: budget is reserved before
  signing and stays charged on any failure; the hash is saved before
  broadcast; nothing is ever resent; one unresolved payout blocks the next;
  the same `requestId` is idempotent. Stop is applied in memory first,
  persists across restarts and needs the passphrase to resume. Prepare and
  sign mirror `agent-execution-desktop.ts`:
  - verify the chain ID;
  - neither side may have contract code;
  - exactly 21000 gas;
  - simulate the transfer;
  - recheck the nonce and fee immediately before signing;
  - decode the signed bytes and recover the sender;
  - broadcast with no retry.

  Receipts are accepted only when every field matches. The Sepolia RPCs are the
  wallet's public testnet endpoints. Tests:
  `src/agent-wallet/{dpapi,payout,runtime}.test.ts`.
  The page was checked against the real runtime: real DPAPI and live Sepolia
  balance reads, setup, limits, Stop, and Stop surviving a restart. No payout
  has been signed against a live network yet.
- **Phase 3 (swaps):** route allowlist, exact approvals, output-recipient
  checks, breaker valuation, `agent_wallet_swap` on testnet; cursor targets
  for each tool.
- **Phase 4 (mainnet):** owner opt-in per chain after small real-funds tests.
- **Nebula step, done (Nebula branch `claude/eager-hawking-c8e3c5`, commit
  `8014ca6`):**
  - **Settings › Add-ons → Install Agent Wallet…** takes a signed release
    folder, verifies the Ed25519 signature against the key pinned in
    `addons.mjs` and the bundle SHA-256, and copies the bundle into
    `<userData>/addons/agent-wallet/app`. Wallet data lives apart in
    `addons/agent-wallet-data`, so updates keep the wallet.
  - **After install:** the Agent Wallet masthead button, the tab (the
    service page in a view locked to its per-launch origin, in the harness
    colours) and the `agent-wallet` stdio connector appear. Before install,
    none of them exist.
  - **Start-up check:** before any connector starts, Nebula matches the
    connector to the installed add-on; a missing or changed bundle is never
    launched.
  - **Page address:** read from the service's stderr and redacted from every
    error message.
  - **Uninstall:** removes the tab and the connector. It deletes the wallet
    folder only when no wallet exists, the balance is zero, or the owner
    confirms they paid out or saved the seed; otherwise it can keep the files.
  - **Cursor:** the page draws the agent cursor itself; Nebula adds no
    overlay.
  - **Download:** from GitHub Releases is later (owner decision); install
    takes a local folder for now.
- **Service lock:** one service per data folder (`lock.ts`), so a reconnect
  can never run two copies with separate payout journals.

## Releasing the add-on

```powershell
npm run release:agent-wallet -- --key "C:/PRIVATE/agent-wallet-signing.key.pem"
node scripts/agent-wallet-release.mjs verify --public-key "<base64 public key>"
```

`release:agent-wallet` builds and signs in one step, and writes the one file
users need: **`dist-agent-wallet/agent-wallet-<version>.nbaddon`** (the signed
release record and the bundle together; attach it to the release). A user drops
it into Nebula's **Add-ons** folder (`%APPDATA%\Gemma Harness\Add-ons`, opened by
Settings, Add-ons, "Open Add-ons folder") or picks it with "Install add-on
file...". Nebula installs it only if the signature verifies against the pinned
key and it is newer than what is installed (or the same version with a new
build); never an older one, never while Gemma is working; the wallet's data is
kept. `dist-agent-wallet/` also remains a release folder Nebula can install from. After the first install from that
folder, the **refresh button** beside the × in the Agent Wallet tab installs the
next signed build from the same folder (its signature is verified against the
pinned key; an unsigned or changed build is never installed, the service is
just restarted and the tab says why), or simply restarts the wallet. It is
refused while Gemma is working. The wallet's data folder is never touched by an
update. Nebula never signs: signing stays a deliberate owner step. First
time only:

```powershell
node scripts/agent-wallet-release.mjs keygen --out "C:/PRIVATE"
```

keygen refuses any folder inside a git checkout and never overwrites a key.
Pin the printed public key in Nebula's `addons.mjs` (`agentWalletPublicKey`).
Until it is pinned, Nebula refuses to install anything.

## Open decisions

- **D1 Key sealing, decided 2026-12-01:** Windows DPAPI called directly through
  PowerShell over stdin/stdout, with add-on entropy (see "Key protection").
  This replaces the earlier Nebula `safeStorage` recommendation, which needed
  a Nebula channel that does not exist.
- **D2 Release signing, decided 2026-12-01:** a new Ed25519 add-on key made
  by the owner with `agent-wallet-release.mjs keygen`. Only its public key is
  pinned in Nebula. Install is from a local signed folder now, and from
  GitHub Releases later.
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
  itself, and owner-only changes need the owner passphrase in the page, not an
  MCP call.
- **The page URL is a credential.** Anyone with the per-launch URL can press
  Stop. Every other owner action also needs the passphrase. Owner POSTs must be
  same-origin JSON, so other web pages and form posts cannot reach them.
- **Same-user malware** can call DPAPI as the user, read the page URL from
  Nebula's process, or brute-force the passphrase file offline; exposure is
  what the owner funded. The HMAC stops casual or accidental edits of limits,
  not an attacker who can already unseal the key.
- **Tampered add-on download:** Nebula verifies signature and checksum before
  unpacking; a mismatch aborts the install.

## Superseded in-app work

Before revision 3, phase 1 was started inside the desktop app's Agent Access:
read-only `wallet_agent_*` tools and a **Testnet only** pairing option. Under
revision 3 the agent wallet does not live in Magic Money at all, so that code
is **parked on branch `claude/agent-access-inapp-phase1`** and not part of
this branch. The testnet-only pairing option is a standalone hardening of
existing Agent Access and can be merged separately if the owner wants it.
