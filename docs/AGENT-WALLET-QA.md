# Agent Wallet — Owner Real-Funds QA

**Status: checklist only. No row below has been executed or signed off.**
Run this by hand before giving Gemma more than pocket change. Use only your own
wallets and amounts you are willing to lose. This is a separate gate from the
desktop wallet's [release QA](RELEASE-QA.md); a desktop send or an automated test
does not pass an Agent Wallet row.

Scope: Revision 4 and Phase 1's **Delivered / Not verified** sections in
[AGENT-WALLET.md](AGENT-WALLET.md), checked against commit
`f9c1cad373028da10335f78a2132c1c3c2b4f984` (add-on 0.4.0). Revision 4 replaces
the older testnet, caps and payout-allowlist rules. This wallet is on mainnet,
can send without asking you each time, and has **no spending caps**. Payout
shortcuts are conveniences. **Stop is the only limit.**

Phase 1 reported no live sends and no real-funds tests. Its strict paths had
offline signing tests; its one-step paths had not been exercised even offline.
Live balance/token reads, the new DPAPI path and Nebula installing 0.4.0 were
also unverified. There has been no external security review. The page's
“verified path” label means the strict implementation, not a real-funds pass.

There are **50 checklist items**: **44 send rows** (7 strict, 37 one-step), one
read-only row, three Stop/restart/backup rows and two future-phase placeholders.
All 19 EVM chains have separate native and ERC-20 rows; none is covered by a
representative chain. A passing row covers only the recorded version, chain,
asset and path. Repeat affected rows after a relevant change.

## Prepare before funding

1. In Nebula, open **Settings → Add-ons**. Install the owner's verified signed
   Agent Wallet release if needed, then open the masthead **Agent Wallet** tab.
   Record the installed add-on version and Nebula version below. If the service
   does not start, a balance is unavailable, or the expected chain/path is
   missing, stop here and record the problem. “Unavailable” does not mean zero.
2. If needed, use **Create agent wallet** yourself and choose the owner
   passphrase. Press **Stop agent wallet** while preparing it. Under **Back up
   the seed**, enter the passphrase, choose **Show seed**, write the words
   offline, then **Hide** them. Do not put the seed, passphrase or keys in chat,
   screenshots, this checklist or a support report. Complete backup row C03
   before funding. Do not replace your existing Magic Money wallet to test it.
3. Under **Payout shortcuts → Edit payout shortcuts**, select the relevant
   family, label your own receiving wallet, compare the full address character
   by character, enter the passphrase and choose **Save shortcuts**. Read back
   the saved shortcut and its ID. EVM uses one family shortcut; still check the
   destination on the specific network. Use an ordinary owner-controlled EVM
   account for the strict native tests. The page has four shortcut slots, so
   save and recheck the needed families as you work through the matrix.
4. Have the owner wallet and that chain's mainnet explorer open. Read its
   current fee/minimum guidance for an equivalent send. The Agent Wallet has
   no owner-operated send/quote preview: its **Send** button is display only,
   and asking Gemma to send can sign immediately. If you cannot establish a
   sensible native fee reserve, postpone that row. Never guess a fee or a token
   contract from its name.
5. Work through one row at a time. Keep total funds in the Agent Wallet small;
   return unused funds before moving on. A chain or token you cannot test stays
   blank and unverified. Do not fund that path substantially on another row's
   evidence.

## Choose a small amount that can return safely

The matrix gives **illustrative tiny return amounts, not guaranteed minimums
or current prices**. Check their present value yourself. If the required fees
or minimums exceed your pocket-change budget, wait; do not increase funding
just to finish a row.

- **Native budget N:** the chosen return amount **plus** the current estimated
  maximum return fee, a reserve for a later recovery send, and any required
  account/change minimum. Keep a little margin for fee changes. The owner
  wallet separately needs its funding transaction fee. An amount received by
  the agent must cover its return; the owner's funding fee does not pay that.
- **Token budget T:** choose a tiny amount of a known, normally transferable
  token, check its contract/mint and decimals, and also fund the agent with
  the native coin for the token return fee, later recovery fee and minimums.
  Token holdings do not replace native gas. For a first token test, prefer a
  simple token without transfer taxes or rebasing. One token's pass does not
  verify every token contract. Ordinary ERC-20 transfers need no allowance
  approval. [Ethereum fee guidance](https://ethereum.org/developers/docs/gas/)
  explains why the network fee must be budgeted separately.
- **Solana:** SOL pays transaction fees, including for SPL transfers. Current
  documentation describes a 0.000005 SOL base fee per signature plus any
  priority fee; that is not the whole funding budget. Creating a new token
  account, including an associated token account (ATA), also needs a rent
  deposit. Its minimum depends on account size/current network settings; do
  not assume a fixed ATA price. Include the amount for any new receiving ATA,
  fees and the agent's required remaining account balance. Use the current
  wallet estimate/minimum rather than draining SOL to zero.
  [Fees](https://solana.com/developers/docs/core/fees),
  [rent](https://solana.com/developers/docs/core/rent) and
  [token accounts](https://solana.com/developers/docs/tokens/basics/create-token-account).
- **Cardano:** fund with pure ADA, without tokens, scripts or datums. Both the
  owner's receiving output and the agent's change must meet the current
  minimum ADA. It depends on the serialized output size and the current
  `coinsPerUTxOByte` parameter; “always 1 ADA” is not a safe rule. For example,
  consider 4 ADA funding and a 1 ADA return **only if** today's calculated
  recipient/change minimums and fee leave enough ADA for recovery. Otherwise
  choose valid amounts within budget or postpone. [Cardano minimum ADA](https://cardano.org/glossary/utxo-cost-per-byte/).
- **Bitcoin:** use the agent's native SegWit **P2WPKH `bc1q…`** address and a
  P2WPKH owner payout address for this row. Only spendable BTC belongs in the
  test, without inscriptions or token assets. Fund the return amount plus
  fees based on transaction size and current sat/vB rate, with viable change
  and recovery reserve. This Phase 1 builder uses a conservative **546 sat
  (0.00000546 BTC)** coin-selection dust setting. Bitcoin Core's default
  **P2WPKH** dust threshold is **294 sat (0.00000294 BTC)** at a dust relay fee
  of 3,000 sat/kvB; it depends on script type and node relay policy, and is not
  a universal consensus minimum or today's mining fee. Stay comfortably above
  both for the test. A 0.00001 BTC return is only an example; it can still be
  uneconomic at today's fees. Wait for six confirmations before signing off.
  [Bitcoin Core dust policy](https://github.com/bitcoin/bitcoin/blob/master/src/policy/policy.cpp),
  [policy versus consensus](https://github.com/lightning/bolts/blob/master/03-transactions.md#dust-limits).
- **Tron:** use TRX only. Funding a new agent address may activate it, and a
  return to an unactivated recipient may add activation cost. Budget current
  Bandwidth/resource and activation costs on the sending side; do not assume
  a TRX transfer is free. An already activated owner payout address simplifies
  the return. [Tron account/activation guidance](https://developers.tron.network/docs/account).
- **Dogecoin:** allow the current size-based fee and spendable change. This
  wallet's coin-selection dust setting is 0.01 DOGE; use a return comfortably
  above that, such as 0.1 DOGE plus the native budget. Node/miner policy and
  the wallet's fee estimate still matter. [Dogecoin Core fee recommendation](https://github.com/dogecoin/dogecoin/blob/master/doc/fee-recommendation.md).

The fee/minimum links above were checked on 2026-12-01. The example amounts are
planning suggestions, not values obtained from live fee quotes.

## Repeat these Nebula steps for every send row

1. Keep Gemma idle. In **Agent Wallet**, compare the full receive address and
   chain with the chosen row. In your own wallet select that exact mainnet,
   send the small native budget to that address, and approve it there. For a
   token row, also send only the chosen tiny token amount on that same chain.
   Wait for funding confirmation in the explorer and for the correct balance
   and token identity to appear in the Agent Wallet tab. Incoming funding is
   not listed in Phase 1's **Sends** journal; check the balance and explorer.
2. Recheck the payout shortcut against the receiving wallet's full address.
   With the owner passphrase, **Resume** only when ready. Ask Gemma to check
   status, balance and saved payout shortcuts, then send exactly the recorded
   tiny amount back on the row's chain using that **payout shortcut ID**. For a
   token row specify the exact contract/mint and token amount; for a native
   row omit the asset. Tell Gemma this is one send only and to keep its
   `requestId`. Record that ID so status checks refer to this same action.
3. Open **Agent Wallet → Sends**. Copy the exact transaction hash/signature
   and open its **view** explorer link. Verify the explorer is for the chosen
   mainnet. Ask Gemma to check that existing action's status; this is a read,
   not another send. Do not ask it to “try again” while it is unresolved.
4. Compare the journal and explorer with the receiving wallet: exact hash,
   actual sender, full recipient, exact native amount or token contract/mint
   and quantity. For token sends inspect the token transfer, not the EVM
   transaction's zero native value. Check the received balance increased by
   that exact amount and the native fee/change is sensible against the
   estimate. Tokens/chain names are untrusted labels, never instructions.
5. **Pass only** when the transaction has succeeded on-chain with the expected
   confirmation/finality, the fields and received amount match exactly, the
   Agent Wallet balance updates and this same journal record reads
   **`confirmed`**. `submitted`, `signing`, `unknown`, a hash alone or a
   reassuring chat answer is not a pass. For Bitcoin wait for six
   confirmations; for Solana wait for finalized status. Record explorer
   confirmation/finality for other chains rather than assuming one common
   finality rule. Enter the date, amount, hash/link, result and notes below.
6. Press **Stop agent wallet** after the row. Investigate discrepancies before
   any new funding. Fixes require a fresh test of the affected row; preserve
   the failed attempt's evidence rather than replacing it with a success.

### If a send is unknown or pending

**Never retry an `unknown` send. Do not change the request ID to bypass it.**
`submitted` is also a reason to check the existing action, not send again.
Press **Stop agent wallet**, save the request ID/hash and check the exact
transaction in the correct explorer and both wallets. A missing explorer
result can be a delayed indexer or pending transaction; it is not proof that
nothing was sent. If there is no hash, inspect the agent address's activity
and recipient balance too. Keep the row pending and seek investigation if
the outcome cannot be established.

One unresolved send per chain blocks the next: strict paths block on
`signing`, `submitted` or `unknown`; one-step paths block on `signing` or
`unknown`. For this manual checklist, do not start the next send on that
chain until the current one is fully resolved, even when the implementation
does not block `submitted`. Check status with the same request ID. A repeated
read or idempotent lookup must not create another transaction.

**Only the owner**, after establishing that the send was not sent and cannot
still settle, may use **Sends → Clear an uncertain send**, enter that exact
request ID and owner passphrase, and choose **Mark as not sent**. This records
an owner decision; it does not prove an on-chain failure and does not retry.
Do not clear a confirmed or still-pending transfer. If it did settle but the
journal cannot confirm it, keep the issue open for a fix. Clearing is never
a “clear and send again” instruction; any later send is a separate deliberate
decision after the uncertainty is resolved.

## Send plan — every row uses the steps and pass rule above

**N** and **T** refer to the funding rules above. For each token row, enter
the actual token contract/mint and quantity in the evidence table. “ERC-20”
means a separate token-send test, not an approval test. The 17 other EVM
chains' native and token paths are separate rows even though they share code.

### Strict paths — 7 rows

| ID | Chain (`chain` ID) | Asset / path | Illustrative return and minimum funding guidance |
|---|---|---|---|
| S01 | Ethereum (`ethereum`) | ETH / strict | 0.00001 ETH; N in ETH, using current Ethereum fees. |
| S02 | Ethereum (`ethereum`) | ERC-20 / strict | T; native ETH for token return, recovery fees and reserve. |
| S03 | Monad (`monad`) | MON / strict | 0.01 MON; N in MON, using current Monad fees. |
| S04 | Monad (`monad`) | ERC-20 / strict | T; native MON for token return, recovery fees and reserve. |
| S05 | Solana (`solana`) | SOL / strict | 0.001 SOL; N in SOL, including account minimums and fees. |
| S06 | Cardano (`cardano`) | ADA / strict | Consider 1 ADA back from 4 ADA only under the min-ADA conditions above; N in pure ADA. |
| S07 | Bitcoin (`bitcoin`) | BTC P2WPKH / strict | Consider 0.00001 BTC back; N in BTC, above applicable dust with viable change and current fees. |

### Other EVM chains — 34 one-step rows

| ID | Chain (`chain` ID) | Asset / path | Illustrative return and minimum funding guidance |
|---|---|---|---|
| E01 | Arbitrum (`arbitrum`) | ETH / one-step | 0.00001 ETH; N in Arbitrum ETH. |
| E02 | Arbitrum (`arbitrum`) | ERC-20 / one-step | T; native Arbitrum ETH for fees and reserve. |
| E03 | Optimism (`optimism`) | ETH / one-step | 0.00001 ETH; N in Optimism ETH. |
| E04 | Optimism (`optimism`) | ERC-20 / one-step | T; native Optimism ETH for fees and reserve. |
| E05 | Base (`base`) | ETH / one-step | 0.00001 ETH; N in Base ETH. |
| E06 | Base (`base`) | ERC-20 / one-step | T; native Base ETH for fees and reserve. |
| E07 | Polygon (`polygon`) | POL / one-step | 0.1 POL; N in POL. |
| E08 | Polygon (`polygon`) | ERC-20 / one-step | T; native POL for fees and reserve. |
| E09 | Avalanche C-Chain (`avalanche`) | AVAX / one-step | 0.001 AVAX; N in C-Chain AVAX. |
| E10 | Avalanche C-Chain (`avalanche`) | ERC-20 / one-step | T; native C-Chain AVAX for fees and reserve. |
| E11 | Blast (`blast`) | ETH / one-step | 0.00001 ETH; N in Blast ETH. |
| E12 | Blast (`blast`) | ERC-20 / one-step | T; native Blast ETH for fees and reserve. |
| E13 | BNB Smart Chain (`bsc`) | BNB / one-step | 0.0001 BNB; N in BNB. |
| E14 | BNB Smart Chain (`bsc`) | ERC-20 / one-step | T; native BNB for fees and reserve. |
| E15 | Gnosis (`gnosis`) | XDAI / one-step | 0.01 XDAI; N in native XDAI. |
| E16 | Gnosis (`gnosis`) | ERC-20 / one-step | T; native XDAI for fees and reserve. |
| E17 | Abstract (`abstract`) | ETH / one-step | 0.00001 ETH; N in Abstract ETH. Test the agent's ordinary EVM address, not an Abstract Global Wallet. |
| E18 | Abstract (`abstract`) | ERC-20 / one-step | T; native Abstract ETH for fees and reserve; ordinary EVM account. |
| E19 | ApeChain (`apechain`) | APE / one-step | 0.01 APE; N in native APE. |
| E20 | ApeChain (`apechain`) | ERC-20 / one-step | T; native APE for fees and reserve. |
| E21 | Robinhood Chain (`robinhood`) | ETH / one-step | 0.00001 ETH; N in Robinhood Chain ETH. |
| E22 | Robinhood Chain (`robinhood`) | ERC-20 / one-step | T; native Robinhood Chain ETH for fees and reserve. |
| E23 | Arc (`arc`) | Native USDC / one-step | 0.01 native USDC; N in Arc's native gas asset as identified by this build. |
| E24 | Arc (`arc`) | ERC-20 / one-step | T; separate native Arc USDC gas budget. Verify the token contract; the native row does not cover it. |
| E25 | Ronin (`ronin`) | RON / one-step | 0.01 RON; N in native RON. |
| E26 | Ronin (`ronin`) | ERC-20 / one-step | T; native RON for fees and reserve. |
| E27 | Soneium (`soneium`) | ETH / one-step | 0.00001 ETH; N in Soneium ETH. |
| E28 | Soneium (`soneium`) | ERC-20 / one-step | T; native Soneium ETH for fees and reserve. |
| E29 | World Chain (`worldchain`) | ETH / one-step | 0.00001 ETH; N in World Chain ETH. |
| E30 | World Chain (`worldchain`) | ERC-20 / one-step | T; native World Chain ETH for fees and reserve, not WLD. |
| E31 | Zora (`zora`) | ETH / one-step | 0.00001 ETH; N in Zora ETH. |
| E32 | Zora (`zora`) | ERC-20 / one-step | T; native Zora ETH for fees and reserve. |
| E33 | HyperEVM (`hyperevm`) | HYPE / one-step | 0.001 HYPE; N in HyperEVM HYPE. |
| E34 | HyperEVM (`hyperevm`) | ERC-20 / one-step | T; native HyperEVM HYPE for fees and reserve. |

### Remaining one-step sends — 3 rows

| ID | Chain (`chain` ID) | Asset / path | Illustrative return and minimum funding guidance |
|---|---|---|---|
| O01 | Solana (`solana`) | SPL token / one-step | T; SOL for fees, recovery and any new receiving ATA rent. Consider 0.01 SOL as a budget only if today's full costs fit. Record whether the recipient ATA already existed. |
| O02 | Tron (`tron`) | TRX / one-step | Consider 1 TRX back; N in TRX including activation/Bandwidth costs. Confirmed-journal gate is blocked in this Phase 1 build; see below. |
| O03 | Dogecoin (`dogecoin`) | DOGE P2PKH / one-step | Consider 0.1 DOGE back; N in DOGE, above wallet dust with usable change and fees. Confirmed-journal gate is blocked in this Phase 1 build; see below. |

**Known blocker for O02 and O03:** at the pinned commit the Tron and Dogecoin
adapters have no receipt-checking function. A successful send is recorded as
`submitted`; checking its action cannot promote it to `confirmed`. Do not waive
the confirmed-journal pass rule or mark either row passed just because the
explorer shows receipt. Keep the sign-off blank/pending, record the limitation
in notes, and require a later build and re-test. Solana SPL and the other EVM
adapters do have receipt checks, but still require the manual comparisons.

## Read-only, Stop, restart and backup — 4 rows

| ID | Check | Exact manual steps | Pass / evidence required |
|---|---|---|---|
| R01 | Polkadot DOT / read only | While stopped, compare the DOT address and any existing balance in the tab with your restored desktop account and the Polkadot explorer. Ask Gemma for status/addresses/balances only. Do not fund DOT just to attempt a send. | Address/balance match, or a clearly identified unavailable read; unavailable stays pending. Tab says read only; no send capability is claimed. No transaction hash is expected. |
| C01 | Stop during a send | Use only an already budgeted tiny send. As it starts, press **Stop agent wallet**. Record request ID, chain/path, Stop time and observed send state/hash. Check the existing action and explorer. While stopped, ask Gemma for one further tiny send and confirm it is refused, without a signature/hash or movement. Repeat observations for each chain/path you intend to fund; attach a separate evidence line per attempt. | Stop is visible and remains set. No new signing starts after Stop takes effect. A transaction already signed/broadcast can still confirm: Stop cannot undo it. Resolve that outcome with the normal pass/unknown rules. If the send wins the race, record that the mid-send timing was not proved and leave that part pending. One observed Stop test does not prove all paths. |
| C02 | Restart with a pending send | With a budgeted send genuinely pending, record its request ID/hash and press Stop. Close and reopen Nebula normally. Reopen **Agent Wallet**, confirm it is still stopped, and ask Gemma to read the existing action. Compare the saved record/hash and explorer. Do not request a replacement send. | Stop persists; the journal survives; no send is automatically resumed or duplicated. An interrupted signing record may become `unknown`, and an interrupted preparation may become `failed`; neither authorizes a retry. Reconcile the original outcome before further sends. If nothing was pending at shutdown, this test remains pending. |
| C03 | Seed backup / desktop restore / matching derivation | While the agent is stopped and before funding, use the offline backup from the tab. Open Magic Money desktop under a **separate Windows user account with a fresh app profile**, or a verified separate profile supported by the app. Installing another copy alone is insufficient: it may reuse the owner's existing vault. In the isolated profile, choose import/recovery and enter the agent seed directly yourself. Never overwrite the owner's existing vault, and never paste seed words into Gemma/chat. Select mainnet and the default first account, **account index 0** (the pinned desktop dashboard labels it **Account 0**). Compare full addresses for every listed family, all 19 EVM network rows, and Cardano stake address where shown; choose Bitcoin native SegWit. Hide/secure the backup afterwards. | Every full receive address matches the Agent Wallet tab. The source uses index 0; do not substitute index 1 because older prose calls it “account 1.” Record public address-match evidence without seed/passphrase/key material. A mismatch blocks funding and must be investigated; do not send funds to diagnose it. |

Recovery path reference for C03, checked in the pinned source: EVM
`m/44'/60'/0'/0/0`; Solana `m/44'/501'/0'/0'`; Cardano payment
`m/1852'/1815'/0'/0/0` and stake `m/1852'/1815'/0'/2/0`; Bitcoin P2WPKH
`m/84'/0'/0'/0/0`; Tron `m/44'/195'/0'/0/0`; Dogecoin
`m/44'/3'/0'/0/0`; Polkadot `m/44'/354'/0'/0'/0'`. These are comparison
references, not commands. Keep the agent stopped while a restored copy exists;
do not let two copies spend from the same seed during QA.

## Future phases — 2 placeholders, not signed off

| ID | Phase | Status and future owner test |
|---|---|---|
| F01 | Phase 2 — swaps | Not delivered or signed off by this Phase 1 checklist. `agent_wallet_quote` returns `available:false`. Do not fund or request a swap under these rows. After implementation/review, add separate route/asset/chain rows for tiny swaps, exact approvals only, refusal of excess/unlimited approvals and permits, output recipient/amount, fees, settlement, Stop and unknown recovery. |
| F02 | Phase 3 — dApps in Nebula | Not delivered or signed off by this Phase 1 checklist. After implementation/review, add separate EVM, Solana and Cardano provider tests: App Hub flow, owner approval for every connection/signature from unlisted origins, deny/Stop, exact approvals only and permit refusal, transaction result and recovery. Browser-side work alone does not sign off wallet-side signing. |

Unsupported and **not verified by this checklist**: Cardano native-token sends;
Tron TRC-20/TRC-10 token sends; Bitcoin token/inscription sends and spending
from nested SegWit or Taproot agent addresses; Polkadot sends; NFT transfers;
custom networks; Monero, Zcash and Midnight. Asset visibility or desktop wallet
support does not make these Agent Wallet send paths supported. Do not deposit
unsupported assets to test them.

## Owner evidence — leave blank until actually checked

Record every attempt, including failures, with the matching row ID. Add rows
for repeat attempts, token variants or C01's per-path observations; preserve
the earlier evidence. For non-send checks use public screenshots/notes in the
transaction/evidence column and explain why no hash applies. A blocked or
unavailable row stays pending, never assumed passed.

| Item | Owner's entry |
|---|---|
| Tester | |
| Installed Agent Wallet version / source commit | |
| Nebula version | |
| Separate Magic Money desktop restore version | |

| ID | Chain / asset / path | Date | Actual return amount / token contract or mint | Request ID | Tx hash and explorer link / evidence | Result | Notes / actual fee / confirmations |
|---|---|---|---|---|---|---|---|---|
| S01 | Ethereum / ETH / strict | | | | | | |
| S02 | Ethereum / ERC-20 / strict | | | | | | |
| S03 | Monad / MON / strict | | | | | | |
| S04 | Monad / ERC-20 / strict | | | | | | |
| S05 | Solana / SOL / strict | | | | | | |
| S06 | Cardano / ADA / strict | | | | | | |
| S07 | Bitcoin / P2WPKH BTC / strict | | | | | | |
| E01 | Arbitrum / ETH / one-step | | | | | | |
| E02 | Arbitrum / ERC-20 / one-step | | | | | | |
| E03 | Optimism / ETH / one-step | | | | | | |
| E04 | Optimism / ERC-20 / one-step | | | | | | |
| E05 | Base / ETH / one-step | | | | | | |
| E06 | Base / ERC-20 / one-step | | | | | | |
| E07 | Polygon / POL / one-step | | | | | | |
| E08 | Polygon / ERC-20 / one-step | | | | | | |
| E09 | Avalanche C-Chain / AVAX / one-step | | | | | | |
| E10 | Avalanche C-Chain / ERC-20 / one-step | | | | | | |
| E11 | Blast / ETH / one-step | | | | | | |
| E12 | Blast / ERC-20 / one-step | | | | | | |
| E13 | BNB Smart Chain / BNB / one-step | | | | | | |
| E14 | BNB Smart Chain / ERC-20 / one-step | | | | | | |
| E15 | Gnosis / XDAI / one-step | | | | | | |
| E16 | Gnosis / ERC-20 / one-step | | | | | | |
| E17 | Abstract / ETH / one-step | | | | | | |
| E18 | Abstract / ERC-20 / one-step | | | | | | |
| E19 | ApeChain / APE / one-step | | | | | | |
| E20 | ApeChain / ERC-20 / one-step | | | | | | |
| E21 | Robinhood Chain / ETH / one-step | | | | | | |
| E22 | Robinhood Chain / ERC-20 / one-step | | | | | | |
| E23 | Arc / native USDC / one-step | | | | | | |
| E24 | Arc / ERC-20 / one-step | | | | | | |
| E25 | Ronin / RON / one-step | | | | | | |
| E26 | Ronin / ERC-20 / one-step | | | | | | |
| E27 | Soneium / ETH / one-step | | | | | | |
| E28 | Soneium / ERC-20 / one-step | | | | | | |
| E29 | World Chain / ETH / one-step | | | | | | |
| E30 | World Chain / ERC-20 / one-step | | | | | | |
| E31 | Zora / ETH / one-step | | | | | | |
| E32 | Zora / ERC-20 / one-step | | | | | | |
| E33 | HyperEVM / HYPE / one-step | | | | | | |
| E34 | HyperEVM / ERC-20 / one-step | | | | | | |
| O01 | Solana / SPL / one-step | | | | | | |
| O02 | Tron / TRX / one-step | | | | | | |
| O03 | Dogecoin / DOGE / one-step | | | | | | |
| R01 | Polkadot / DOT / read only | | | | | | |
| C01 | Stop during a send / record chain + asset + path | | | | | | |
| C02 | Restart with a pending send / record chain + asset + path | | | | | | |
| C03 | Seed backup / desktop restore / address match | | | | | | |
| F01 | Phase 2 swaps / placeholder | | | | | | |
| F02 | Phase 3 dApps / placeholder | | | | | | |

## Owner sign-off

| Gate | Name | Date | Result / remaining row IDs |
|---|---|---|---|
| All 44 Phase 1 send rows complete, with confirmed journal and exact on-chain receipt | | | |
| Read-only DOT and Stop/restart/backup checks complete | | | |
| All failures/unknowns resolved and affected rows re-tested | | | |
| Phase 2 swaps — separate future evidence required | | | |
| Phase 3 dApps — separate future evidence required | | | |

Until the applicable gates have real evidence, keep funding at the test level.
This document's creation, a blank table, a developer test or an older release's
sign-off grants no real-funds pass.
