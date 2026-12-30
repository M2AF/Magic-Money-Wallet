# Handoff journal — Magic Money Wallet
<!-- Append-only. Never edit or delete entries; correct with a new `correction` entry.
     Header: ### <iso-time> · <agent> · <kind> · <head> <clean|dirty N>. Use handoff.py log. -->

### 2026-10-26T21:48-03:00 · codex · handoff · 22c10e1 (main) dirty 5
- SOL cross-chain pre-offer simulation and bounded bridge fallback complete locally; full gate passes. Retry preserved. Generated assets restored. No jobs, signing, broadcasting, commits, deployment or install.
- next: Use rebuilt local wallet to receive source-route fix; owner controls packaging/commit/push. Verify matching feature-SHA GitHub CI after authorized push; real-funds delivery remains separate QA.

### 2026-10-26T21:52-03:00 · codex · claim · 22c10e1 (main) dirty 5
- task: Native SOL and ADA agent approval/autonomous isolated accounts, recovery and chain-specific receipts; preserve Base x402
- lease until 2026-10-27T00:52-03:00

### 2026-10-26T22:00-03:00 · codex · checkpoint · 22c10e1 (main) dirty 5
- Scope expanded by owner: x402 must accompany every agent execution network, including Solana and Cardano. Official x402 exact SVM/Cardano specs pinned at57e703e5dbb5e5cfdbeaaaa3ff6cde5dca0f0b93 under .local-artifacts/agent-non-evm. Research only so far; preserve unrelated SOL cross-chain dirty work. Next implement explicit network-bound x402 limits and chain-specific constrained payment builders; no real funds.
- next: Implement network-bound x402 EVM expansion plus SOL/ADA execution/payment adapters with separate ledgers and canonical receipts; full verify:ci before claiming implementation validated.

### 2026-10-26T22:10-03:00 · codex · checkpoint · 22c10e1 (main) dirty 17
- Implementation in progress, NOT validated: new agent-native shared/core/desktop and strict Solana/Cardano payment adapters, new AgentNativePanel, broker/IPC/preload routing. EVM x402 supports Ethereum/Sepolia/Monad with explicit network budgets preserving legacy Base permissions. Native SOL/ADA account derivations/recovery, pure-ADA input selection/TTL, sponsor-paid SPL USDC partial signatures, exact requirements. Source compilation passed node after API fixes; web requires shared include being fixed. Need security tests, provider receipt schema confirmation, Electron fixtures, all-target TS/full verify:ci. No live funding/signing/broadcast. Current baseline generated assets backed up.
- next: Finish native journal validation/security tests and offline Electron journeys; validate provider schemas, review UI; full verify:ci and asset restoration before completion.

### 2026-10-26T22:27-03:00 · codex · checkpoint · 22c10e1 (main) dirty 24
- Native milestone: actual disposable-key SOL/ADA adapter signatures, restricted transaction construction and canonical receipt tests pass. Offline Electron native journey passed17.9s: both chain native approval/autonomy/status, separate x402 rules, automatic/owner-exception issuance, independent facilitator signature checks/replay, Stop all. Reviewed400/768/1200 captures for both; accessibility label fixed. Native expired-policy recovery corrected and tests added. Ethereum/Sepolia/Monad/Base explicit EVM network limits and signer tests pass. No live funds. Beginning required CI=1 npm run verify:ci, log .local-artifacts/agent-non-evm/verify-ci.log;1231 generated assets backed up for restoration.
- next: Run full verify:ci, fix any regressions, inspect current exception screenshots, restore asset hashes, update docs/board with exact SHA and local versus remote results.

### 2026-10-26T22:29-03:00 · codex · correction · 22c10e1 (main) dirty 24
- Preflight found Vite dynamic-import parsing failure after adapter .mjs was rewritten with CRLF; native Node import/CLI worked. Restored LF in resources/agent-access.mjs; isolated transport5tests now pass. No test weakened. Full verify:ci starts after this correction; prior focused log retained as diagnostic.
- next: Run final full gate with fresh Electron and native exceptions/recovery tests; preserve/restore generated asset backups.

### 2026-10-26T22:31-03:00 · codex · checkpoint · 22c10e1 (main) dirty 24
- Security review added internal assertSigningAuthority after provider/key awaits inside both native signers, in addition to outer post-sign discard. Stopped only this verification process tree during preflight to ensure a clean final gate covers the new guard; diagnostic preserved verify-ci-preflight-stopped.log. Added tests proving stopped authority prevents mnemonic loading. Native Electron17.9s prior build positive; final rerun includes new guards and before-approval screenshots. MJS LF transport regression fixed with5test pass.
- next: Final CI=1 verify:ci -> restore1231 asset hashes -> current UI review/docs/exact-SHA handoff.

### 2026-10-26T22:34-03:00 · codex · checkpoint · 22c10e1 (main) dirty 24
- Final security preflight complete:216focused tests in9files pass. Native Stop now denies in memory even if disk persistence fails (same model as existing EVM); global Stop attempts native stop even if EVM stop throws. Native expired-policy owner recovery tested. Signer inner authority guards tested before mnemonic loading. Earlier full gate intentionally stopped during preflight/units for these safety fixes; logs diagnostic only. Starting final CI=1 verify:ci now against current sources.
- next: Await final verify-ci.log/exitcode; review fresh native exception screenshots; restore all1231 assets; update exact-SHA docs and release lease.

### 2026-10-26T22:38-03:00 · codex · checkpoint · 22c10e1 (main) dirty 24
- Final native SOL repeated-send review: distinct requests in one recent-blockhash window now include a wallet-generated Memo identity, preventing silent identical hashes; retries retain original message. Solana input/message locks use message digest. Regression test verifies distinct hashes and identical retry.217focused tests/9files pass. No source edits planned during final gate. Previous stopped logs diagnostic only.
- next: Run final complete verify:ci; then asset hash restoration, fresh exception screenshot review and final docs/handoff.

### 2026-10-26T22:41-03:00 · codex · claim · 22c10e1 (main) dirty 24
- task: SOL/ADA agent execution and network-bound x402 on every agent execution network
- lease until 2026-10-27T01:41-03:00

### 2026-10-26T22:53-03:00 · codex · correction · 22c10e1 (main) dirty 49
- Full gate191files2859unit and5TS passed; all prior agent journeys passed, new native journey hit broker20/minute rate limit on added fixture calls. Test clock override did not affect captured broker clock. Removed fake-clock override and redundant broker calls (no production limit changes); isolated native journey now passes21.4s including both actual signatures/facilitators, current source, inner guards and strict20-call budget. Added OS-storage rejection/restart/default-off native tests and Linux no-secure-storage denial branch. Earlier gate stopped after repeated fixture failure; verify-ci-native-failure.log diagnostic.
- next: Run final full verify:ci against final current tree; restore1231 generated assets and inspect new exception screenshots; record exact local/remote status.

### 2026-10-27T01:59-03:00 · codex · claim · 22c10e1 (main) dirty 53
- task: Finalize verified SOL/ADA execution and all-agent-network x402 handoff
- lease until 2026-10-27T04:59-03:00

### 2026-10-27T02:01-03:00 · codex · verify · 22c10e1 (main) dirty 24
- verified: SOL/ADA agents and all-agent-network x402 locally verified at22c10e1 plus shared dirty tree: CI=1 verify:ci exit0; fiveTS,192files2862unit,220focused, fresh desktop/extension/injection,106browser first-pass+1existing skip, no retries. Audit0critical5high4moderate;1231asset hashes verified and29generated PNGs restored; diff-check passes. GitHub feature CI pending uncommitted/unpushed; base CI success40254402500. No real funds/deploy/install.
- Evidence .local-artifacts/agent-non-evm/verify-ci.log, verify-ci.exitcode, generated-restoration.json, native screenshots and github-base-ci.json. All5agent journeys first attempt; native14.7s, fullbrowser18.6m. Current docs record chain-specific expiry and recovery limits. No implementation changes after final complete gate; only verification docs/board updated.
- next: Owner controls commit/push/install; check matching-SHA main CI after authorized push, with any live-funds QA separately authorized.

### 2026-10-27T02:02-03:00 · codex · handoff · 22c10e1 (main) dirty 24
- SOL/ADA native approval/autonomy/recovery/receipts and x402 on all current agent execution networks locally complete and verified. CI=1 verify:ci exit0:5TS,192files2862unit,106browser first-pass+1existing skip,220focused pass. All5agent journeys first attempt. Audit0critical5high4moderate unchanged deps.1231asset hashes verified,29generated PNGs archived/restored; diff-check pass. docs/AGENT-NATIVE.md and docs/X402.md record exact scope/limits/evidence. No jobs, real funds, commit/push/install/deploy. GitHub feature CI pending uncommitted/unpushed; base22c10e1 CI success40254402500.
- next: Owner controls commit/push/install. After authorized push, verify matching-feature-SHA CI on main; any live-funds QA remains separately authorized.

### 2026-10-28T20:21-03:00 · claude · claim · 22c10e1 (main) dirty 24
- task: Record IOG USDCx SDK API findings
- lease until 2026-10-28T21:21-03:00

### 2026-10-28T20:21-03:00 · claude · checkpoint · 22c10e1 (main) dirty 25
- IOG published USDCx SDK API: health/store-datum/register-withdrawal; key works (health 200); no builder on SDK host (404). Documented in USDCX-BURN-BUILD-PROBE.md.

### 2026-10-28T20:21-03:00 · claude · handoff · 22c10e1 (main) dirty 25
- SDK findings recorded; no code changes
- next: User decides: implement Worker-held key + register-withdrawal client (unwired from burn), and ask IOG about building

### 2026-10-28T20:38-03:00 · claude · claim · 22c10e1 (main) dirty 25
- task: Cardano -> Solana/EVM swaps via NEAR Intents 1Click in DEX Swap (ADA origin)
- lease until 2026-10-29T00:38-03:00

### 2026-10-28T21:15-03:00 · claude · verify · 22c10e1 (main) dirty 35
- verified: typecheck 0; vitest 195 files/2891 pass; desktop/extension/capacitor/iOS-bundle builds 0; e2e cardano-swap 10/10 (workers=1); 11/11 mutations killed; live read-only quote + executable-quote checks pass
- Cardano -> Solana/EVM via NEAR Intents 1Click built: client (signature/binding/deposit checks), quote+status in swap-proxy, executor (exact ADA payment, record before submit, no resend), UI disclosure; shared types + ChainLens swap-core bundle regenerated

### 2026-10-28T21:15-03:00 · claude · handoff · 22c10e1 (main) dirty 35
- NEAR Intents Cardano exit route built; uncommitted; awaiting user real-funds QA
- next: User: small ADA -> SOL swap in app; then partner key

### 2026-10-28T21:25-03:00 · claude · claim · 22c10e1 (main) dirty 35
- task: NEAR Intents partner key via Worker route (+ fee wiring pending NEAR account)
- lease until 2026-10-29T00:25-03:00

### 2026-10-28T21:30-03:00 · claude · checkpoint · 22c10e1 (main) dirty 36
- 1Click partner key (distribution_channel, partner chainlens, expires 2027-10-29) uploaded as Worker secret ONE_CLICK_API_KEY on magicmoney-swap-proxy; key verified (+0.19% output). New route cloudflare-worker/near-intents.js (POST /near-intents/quote, GET /near-intents/status; Cardano-ADA only; appFees only to NEAR_FEE_ACCOUNT at NEAR_FEE_BPS). Client uses route with keyless fallback. NOT deployed yet.
- next: User approves 'npx wrangler deploy'; provide NEAR fee account for Magic Money fee

### 2026-10-28T22:11-03:00 · claude · checkpoint · 22c10e1 (main) dirty 43
- verified: typecheck 5 targets; vitest 196 files 2905 tests (before +1 test); builds electron/extension/capacitor/swap-core; e2e cardano-swap 11/11 --workers=1; chained-swap 15/15 with 3 mutants killed
- Multi-step Cardano token -> other-chain swaps wired on all targets (chained-swap.ts/handler/ChainedSwapPanel)
- Fixed: execute error + unreadable swap record no longer resends (needs-review); test + mutant added
- Live read-only: ADA->BONK plans NEAR+Jupiter; SNEK refused (Minswap V1 liquidity, needs V1 validator)
- next: Reverse direction Solana/EVM -> Cardano via NEAR; user: wrangler deploy approval + NEAR fee account

### 2026-10-28T22:48-03:00 · claude · checkpoint · 22c10e1 (main) dirty 49
- verified: typecheck 5 targets; vitest 197 files 2919 tests; builds; e2e cardano-swap 12/12 (--workers=1); 6 validator mutants killed
- SundaeSwap V3 orders added as 3rd Cardano route: sundae-v3-order.ts + cardano-sundae-validate.ts; V2 validator unchanged
- Script fa6a58bb pinned from sundae-contracts plutus.json; agg stake f217f435 pinned; fixtures __fixtures__/sundae (live unsigned builds, public addr)
- Live read-only: ADA->SNEK pipeline selects SundaeSwap V3 and passes pre-sign check
- next: User real-funds QA: small ADA->SNEK (SundaeSwap); then reverse direction Solana/EVM -> Cardano

### 2026-10-29T03:02-03:00 · claude · checkpoint · 22c10e1 (main) dirty 51
- verified: typecheck; vitest 198 files 2934 tests; builds; e2e cardano-swap 14/14 + picker 4/4 + token-swap-button; mutants killed (reserve rules, ERC-20 amount, retry)
- Cardano <-> 9 NEAR chains both ways (single + multi-step), swap history, card fixes
- Into Cardano: quoteNearIntentsToCardano, executeNearIntentsDeposit (wallet-built transfer), measureCardanoCredit, planIntoCardano with planning estimate
- Abstract and Gnosis excluded (1Click refuses EOA / no liquidity)
- next: User real-funds QA of a small into-Cardano swap; Worker deploy approval; NEAR fee account

### 2026-10-30T20:26-03:00 · codex · claim · 1118b17 (main) dirty 1
- task: Prepare next GitHub release; diagnose current CI and iOS blockers
- lease until 2026-10-30T23:26-03:00

### 2026-10-30T20:34-03:00 · codex · checkpoint · 1118b17 (main) dirty 10
- Prepared v0.11.3/versionCode29; user excludes iOS from release. Removed iOS release builder and asset requirement; CI and Release now use verify:ci with fresh desktop and one worker.
- Starting CI=1 npm run verify:ci; log .local-artifacts/release-prep/verify-ci.log. Current main1118b17 CI failure40830192318 (Sappy Cancel click timeout); no tag/push/publication.
- next: Finish local verification, inspect failures, then stage release for review and GitHub validation.

### 2026-10-30T21:00-03:00 · codex · checkpoint · 1118b17 (main) dirty 10
- Local typecheck all5 and unit suite198files/2934tests pass for release0.11.3. verify:ci continues builds/e2e/audit; .local-artifacts/release-prep/verify-ci.log.
- Starting Android bundle plus actual Gradle assembleDebug for version metadata validation; no installation or release signing. Log .local-artifacts/release-prep/android-build.log.

### 2026-10-30T21:17-03:00 · codex · verify · 1118b17 (main) dirty 10
- verified: CI=1 verify:ci exit0; all5TS/198files2934unit/fresh builds/108e2e+2flaky retry passes+2skips; audit0critical5high4moderate. Log .local-artifacts/release-prep/verify-ci.log; Android native local blocked missing JDK24.
- User grants full control; next commit/push release setup then exact-head main CI before tag. No iOS release. Generated screenshots archived/restored.

### 2026-10-30T21:35-03:00 · codex · checkpoint · 6e982a1 (main) dirty 1
- User switches to Claude. Stopped publisher session79984; current remote main6e982a15fb9c99e11fc320a4a72937614a206e0b, matching CI41149492331 running, no v0.11.3 tag/release. Pickup .local-artifacts/release-prep/CLAUDE-PICKUP.md.
- next: Claude claim lease; gh run watch41149492331 --repo M2AF/Magic-Money-Wallet --exit-status; require exact main SHA success, then tag verified6e982a1 asv0.11.3 and push only that tag; monitor Release and all11non-iOS asset gates. Do not bump again.

### 2026-10-30T21:35-03:00 · codex · handoff · 6e982a1 (main) dirty 3
- Handed release0.11.3 to Claude; publisher stopped; main6e982a1 pushed, exact-head CI running; no tag/release. Full pickup and evidence in .local-artifacts/release-prep/CLAUDE-PICKUP.md.
- next: Claude claim; watch CI41149492331 for6e982a15fb9c99e11fc320a4a72937614a206e0b; on success tag existing versionv0.11.3, push tag, watch Release and verify11non-iOS asset patterns. Do not run version bump again.

### 2026-11-07T00:00-03:00 · claude · verify · 6e982a1 (main) dirty
- Picked up 0.11.3. Main CI was red on 6e982a1 (19 failures) because CI/Release ran `verify:ci`, which builds the desktop app BEFORE e2e on Linux, so the Electron specs (Windows electron.exe, Hello stubs) stopped self-skipping. Restored CI/Release to: typecheck, unit, extension e2e `--workers=1` BEFORE any build, critical audit (CI then builds). AGENTS.md corrected: `verify:ci` is a LOCAL Windows gate, never the workflow step.
- Real bug fixed: Sappy Seals `.portfolio-controls-region` (margin-top:-32px) intercepted clicks on the header toolbar (Settings). Region now pointer-events:none with its non-seal children re-enabled. The old "Sappy Settings/Cancel timeout" was this bug, not load.
- Local verify:ci exit 0 (2934 unit, 111 e2e, audit). nft-gallery mosaic full-page screenshot crashed once (5.5s, page closed); 16/16 reruns pass — rare Chromium screenshot crash, CI retries cover it.

### 2026-12-01T03:51-04:00 · codex · claim · 57208c6 (codex/agent-approval-guard) clean
- scoped lease approval-guard: Exact approval guard module and tests
- resources: checkout/c:/users/balla/.codex/worktrees/agent-approval-guard/magic money wallet, src/shared/agent-approval-guard.test.ts, src/shared/agent-approval-guard.ts
- until: 2026-12-01T06:51-04:00

### 2026-12-01T03:51-04:00 · codex · claim · 57208c6 (codex/agent-dapp-trust) clean
- scoped lease dapp-trust: Generate App Hub hosts and classify agent dApp trust
- resources: checkout/c:/users/balla/.codex/worktrees/agent-dapp-trust/magic money wallet, scripts/convert-apphub.js, scripts/generate-app-hub-hosts.cjs, src/shared/agent-dapp-trust.test.ts, src/shared/agent-dapp-trust.ts, src/shared/app-hub-hosts-drift.test.ts, src/shared/app-hub-hosts.ts
- until: 2026-12-01T06:51-04:00

### 2026-12-01T03:54-04:00 · codex · checkpoint · 57208c6 (codex/agent-dapp-trust) dirty 2
- scoped lease: dapp-trust
- Implemented generated 429-host App Hub list from432 apps excluding1malformed plooshy-island URL; tsc.node and93targeted tests pass. Starting npm.cmd run verify:ci in isolated checkout; log .local-artifacts/dapp-trust/verify-ci.log. GitHub CI pending unpushed changes.
- next: Inspect full verify:ci results, then commit trust module/generator/tests/config in isolated branch.

### 2026-12-01T03:56-04:00 · codex · checkpoint · 57208c6 (codex/agent-approval-guard) dirty 1
- scoped lease: approval-guard
- Pure guard implemented in isolated worktree; 143 targeted Vitest tests pass. EVM exact approval, Permit2/permits/batches, bounded login-only EIP712, Seaport transfer authority refusal, SPL exact account/delegate/amount and malformed decoded instructions covered. Node TS retry after Set selector type correction; full verify:ci waits for other isolated suite. No secret reads, no pushes.
- next: Finish node TS and adversarial review; run serialized verify:ci then commit.

### 2026-12-01T03:58-04:00 · codex · checkpoint · 57208c6 (codex/agent-dapp-trust) dirty 5
- scoped lease: dapp-trust
- All5TypeScript targets pass; full unit suite207files3075passed5skipped; fresh Electron/extension/injection builds pass. Full verify:ci is running112Playwright tests with1worker; audit follows. Initial mixed-array Vitest it.each TS overload fixed with explicit unknown tuple rows. Log isolated .local-artifacts/dapp-trust/verify-ci.log.
- next: Read Playwright/audit result, preserve generated evidence, commit scoped code and own isolated journal note.

### 2026-12-01T03:59-04:00 · codex · checkpoint · 57208c6 (codex/agent-approval-guard) dirty 3
- scoped lease: approval-guard
- Node TS passes. Targeted guard suite now147pass after cross-review adds ERC1363 approval callbacks and ERC777 operator authorization refusal. Remaining full5target typecheck underway; verify:ci serialized behind AppHub trust suite. Imported MJS kept LF locally per prompt; no semantic changes to those files.
- next: Await serialized verify:ci slot; retain exact approval-only scope.

### 2026-12-01T04:00-04:00 · codex · handoff · 57208c6 (codex/agent-approval-guard) dirty 3
- scoped lease: approval-guard
- Release to extend exact scope with isolated named tsconfig include; implementation remains in private worktree.
- next: Reclaim same guard scope with include resource.

### 2026-12-01T04:00-04:00 · codex · handoff · 57208c6 (codex/agent-dapp-trust) dirty 10
- scoped lease: dapp-trust
- Reclaiming same isolated scope to add logical per-entry TypeScript include resources; verify:ci continues in owned checkout.

### 2026-12-01T04:00-04:00 · codex · claim · 57208c6 (codex/agent-approval-guard) dirty 3
- scoped lease approval-guard: Exact approval guard module, tests and isolated named node include
- resources: checkout/c:/users/balla/.codex/worktrees/agent-approval-guard/magic money wallet, src/shared/agent-approval-guard.test.ts, src/shared/agent-approval-guard.ts, tsconfig.node.json/include/agent-approval-guard.ts
- until: 2026-12-01T07:00-04:00

### 2026-12-01T04:00-04:00 · codex · claim · 57208c6 (codex/agent-dapp-trust) dirty 10
- scoped lease dapp-trust: Generate App Hub hosts and classify agent dApp trust
- resources: checkout/c:/users/balla/.codex/worktrees/agent-dapp-trust/magic money wallet, scripts/convert-apphub.js, scripts/generate-app-hub-hosts.cjs, src/shared/agent-dapp-trust.test.ts, src/shared/agent-dapp-trust.ts, src/shared/app-hub-hosts-drift.test.ts, src/shared/app-hub-hosts.ts, tsconfig.node.json/include/agent-dapp-trust.ts, tsconfig.node.json/include/app-hub-hosts.ts
- until: 2026-12-01T07:00-04:00

### 2026-12-01T04:02-04:00 · codex · checkpoint · 57208c6 (codex/agent-approval-guard) dirty 3
- scoped lease: approval-guard
- Starting npm.cmd test in isolated guard checkout. Log: C:/Users/balla/.codex/worktrees/agent-approval-guard/Magic Money Wallet/.local-artifacts/agent-approval-guard/unit.log. All5TS pass and147targeted tests pass; broad unit run authorized while other isolated e2e continues.
- next: Inspect unit log and preserve any baseline failures; await full verify:ci slot.

### 2026-12-01T04:03-04:00 · codex · checkpoint · 57208c6 (codex/agent-approval-guard) dirty 3
- scoped lease: approval-guard
- All5TS pass. npm.cmd test exit0:206files3129passed5skipped; exact147newguardtests pass. Log C:/Users/balla/.codex/worktrees/agent-approval-guard/Magic Money Wallet/.local-artifacts/agent-approval-guard/unit.log. Full verify:ci pending serialized browser slot; GitHub CI pending unpushed changes.
- next: Run full verify:ci when AppHub trust e2e releases slot; commit guard and own local journal.

### 2026-12-01T04:06-04:00 · codex · checkpoint · 6fba0b4 (codex/agent-approval-guard) clean
- scoped lease: approval-guard
- Local feature commit6fba0b4a9e4ca484da83649d06befa5fccd8626a on codex/agent-approval-guard. Four files: pure guard,147tests,own local journal note,node include. All5TS pass;206unitfiles3129passed5skipped. Full verify:ci pending serialized UI slot; GitHub CI pending unpushed changes. No board/source-wallet changes beyond shared lease log.
- next: Run full verify:ci in private tree after other wallet e2e finishes; append outcome and release scoped lease.

### 2026-12-01T04:15-04:00 · codex · checkpoint · 6fba0b4 (codex/agent-approval-guard) clean
- scoped lease: approval-guard
- Starting CI=1 npm.cmd run verify:ci on exact feature commit6fba0b4a9e4ca484da83649d06befa5fccd8626a in isolated guard tree after AppHub trust full gate exits0. Log C:/Users/balla/.codex/worktrees/agent-approval-guard/Magic Money Wallet/.local-artifacts/agent-approval-guard/verify-ci.log. No competing wallet e2e; all5TS and3129unit passed earlier. GitHub CI pending unpushed commit.
- next: Inspect full gate exit/log, archive generated tracked screenshots, append own verification note and release scoped lease.

### 2026-12-01T04:16-04:00 · codex · handoff · 7af0666 (codex/agent-dapp-trust) clean
- scoped lease: dapp-trust
- Committed 7af0666bf7f58c79c12e7184141b9b7d3e1a99b2 on codex/agent-dapp-trust in C:/Users/balla/.codex/worktrees/agent-dapp-trust/Magic Money Wallet. Generated 429 distinct hosts from 432 App Hub apps, one malformed website excluded; dappTrust and drift/security tests complete.
- Local CI=1 npm.cmd run verify:ci exits 0: all five TypeScript targets, 207 unit files / 3075 passed / 5 skipped (93 new tests), fresh desktop/extension/injection builds, 111 Playwright passed / 1 skipped with one worker, critical audit 0 critical / 6 high / 6 moderate. Evidence in worktree .local-artifacts/dapp-trust/verify-ci.log; 37 generated tracked screenshots archived and restored. GitHub CI pending unpushed changes; no push or merge. Only local evidence remains untracked.
- next: After Claude Phase 1 is ready, integrator may review/cherry-pick 7af0666 and combine the independent tsconfig.node.json include entries with approval-guard branch; keep all signing checks in service. Do not merge or push without current integration authorization.

### 2026-12-01T04:34-04:00 · codex · checkpoint · 6fba0b4 (codex/agent-approval-guard) clean
- scoped lease: approval-guard
- CI=1 npm.cmd run verify:ci exit0 on feature commit6fba0b4a9e4ca484da83649d06befa5fccd8626a: all5TS,206unitfiles3129pass5skip,fresh Electron/extension/injection builds,111browserpass1skip and0critical audit. Audit also reports6high6moderate. Evidence C:/Users/balla/.codex/worktrees/agent-approval-guard/Magic Money Wallet/.local-artifacts/agent-approval-guard/verify-ci.log and exitcode0. Generated tracked screenshots archived/restored by baseline hash. GitHub CI pending unpushed changes.
- next: Append isolated own verification journal note, restore board, commit note and release scope.

### 2026-12-01T04:34-04:00 · codex · handoff · ba88caf (codex/agent-approval-guard) clean
- scoped lease: approval-guard
- Exact-approval guard complete on codex/agent-approval-guard finalHEADba88cafeb088004d6cbe95b5e361a88de3dffe1a; feature6fba0b4a9e4ca484da83649d06befa5fccd8626a plus verification-only journal commit.147targeted tests; full CI=1 verify:ci exit0 all5TS/3129unit5skip/fresh builds/111browser1skip/audit0critical6high6moderate.38generated tracked screenshots archived and baseline restored. Isolated tree has only private evidence untracked. GitHub CI pending unpushed commits. No push, merge, real-funds action, key-directory access or Phase1 source edit.
- next: After Claude Phase1 lands, integrator cherry-pick6fba0b4 andba88caf; combine named tsconfig includes with dApp trust branch, wire guard to every signing path with authenticated service intent, origin/Stop/simulation and nested-call validation; rerun integrated checks.

### 2026-12-01T15:36-04:00 · codex · claim · f9c1cad (detached) clean
- scoped lease agent-wallet-readprobe: Prompt H read-only isolated mainnet balance investigation; no product edits
- resources: checkout/c:/users/balla/.codex/worktrees/agent-wallet-readprobe/magic money wallet, live-agent-wallet-read-probe
- until: 2026-12-01T18:36-04:00

### 2026-12-01T15:36-04:00 · codex · claim · f9c1cad (detached) clean
- scoped lease agent-wallet-qa: Prompt I documentation-only owner real-funds QA checklist
- resources: checkout/c:/users/balla/.codex/worktrees/agent-wallet-qa/magic money wallet, docs/agent-wallet-qa.md
- until: 2026-12-01T18:36-04:00

### 2026-12-01T15:36-04:00 · codex · checkpoint · f9c1cad (detached) clean
- scoped lease: agent-wallet-readprobe
- Pinned detached f9c1cad; own managed worktree only. Static auth review predicts public CLIENT_TAG accepted without Origin. Next own npm build:agent-wallet using read-only source node_modules junction; log C:/tmp/readprobe/build.log. Probe will limit seven real GET/read-only POST requests total and locally block token and fallback fanout.
- next: Build own bundle; prepare bounded probe and public provenance; coordinate routes with root before live calls.

### 2026-12-01T15:39-04:00 · codex · checkpoint · f9c1cad (detached) clean
- scoped lease: agent-wallet-readprobe
- Own build:agent-wallet exit0, native-only temporary entry built with same alias seams and zero forbidden inputs. All probe sources/evidence in C:/tmp/readprobe; native one-request budget guards reject extra enrichment/fallbacks locally. No live chain request yet.
- next: Finish public address provenance and coordinate exact seven-request plan with root; run once then record note without fix.

### 2026-12-01T15:41-04:00 · codex · checkpoint · f9c1cad (detached) clean
- scoped lease: agent-wallet-readprobe
- Live probe exactly7 outbound requests (4 Worker3 direct),2026-12-01T19:40:01.775Z to19:40:04.590Z. Ethereum/Monad/Solana/Cardano/Bitcoin/Tron valid native balance responses; Dogechain primary transport fetch failed with no HTTP status. No auth refusals, fake Origin, secret use or real sends. Eight enrichment/fallback attempts locally blocked synthetic599; token enumeration and Doge fallback remain unverified. Report C:/tmp/agent-wallet-read-probe.md, sanitized evidence C:/tmp/readprobe/results.json.
- next: Independent report review by root; preserve all build evidence outside checkout, release lease and archive own managed worktree.

### 2026-12-01T15:42-04:00 · codex · handoff · fb332c4 (codex/agent-wallet-qa) clean
- scoped lease: agent-wallet-qa
- Prompt I complete: docs-only commit fb332c4ffbda1e123d81287241aae3aee3c9b909 on codex/agent-wallet-qa, isolated C:/Users/balla/.codex/worktrees/agent-wallet-qa/Magic Money Wallet; clean tree. docs/AGENT-WALLET-QA.md has 50 unique checklist IDs: 44 sends (7 strict, 37 one-step), DOT read-only, 3 Stop/restart/restore checks, 2 future placeholders. All owner execution/signoff blank. Root review passed with isolated-restore wording correction. Primary official fee/minimum sources linked; TRX/DOGE confirmed-journal blockers and source account index0 called out. git diff --cached --check passed before commit; no Prettier docs setup found, so no prettier/tests/build per Prompt I. GitHub CI pending unpushed documentation; no push, real funds, key access or source edits.
- next: Integrator may review/cherry-pick fb332c4; owner real-funds checklist is unexecuted. Do not sign off TRX/DOGE until receipt reconciliation exists and those rows are re-tested.

### 2026-12-01T15:42-04:00 · codex · handoff · f9c1cad (detached) clean
- scoped lease: agent-wallet-readprobe
- Prompt H complete at detached f9c1cad. Report C:/tmp/agent-wallet-read-probe.md; exactly7 live native reads:6 works,DOGE primary transport unavailable;4 Worker200,no auth refusal;tokens/fallbacks unverified. All needed build logs/bundles/evidence preserved C:/tmp/readprobe. No product changes, commits, pushes, deployments or signing. Managed archive follows release.
- next: Root independent note review. No Worker/seam auth change indicated; any Doge transport/fallback diagnosis is a separate explicitly bounded live scope.

### 2026-12-01T15:43-04:00 · codex · claim · e58e1f2 (main) dirty 1
- scoped lease agent-wallet-dependency-restore: Restore source node_modules after managed archive followed probe junction; lockfile-pinned dependency repair only
- resources: checkout/c:/users/balla/desktop/chainlens/magic money wallet, node_modules
- until: 2026-12-01T18:43-04:00

### 2026-12-01T15:43-04:00 · codex · checkpoint · e58e1f2 (main) dirty 1
- scoped lease: agent-wallet-dependency-restore
- Managed archive removed temporary readprobe checkout and followed shared node_modules junction, leaving source dependency directory empty. No tracked source edits. Starting npm ci --no-audit --no-fund from unchanged source package-lock; output C:/tmp/readprobe/dependency-restore.log.
- next: Verify npm ci success, lockfile hash unchanged, key modules resolve and esbuild executes, then release scope.

### 2026-12-01T15:47-04:00 · codex · handoff · e58e1f2 (main) dirty 1
- scoped lease: agent-wallet-dependency-restore
- Recovered managed-archive dependency-junction incident: own readprobe checkout removed, source node_modules restored by npm ci --no-audit --no-fund exit0 (913 packages, both patches applied). npm ls exit0:62 direct dependencies/no problems. Real native esbuild and TypeScript execution, viem/Solana/adblock imports and Electron binary verified. Source package-lock SHA256 unchanged672dda92361e289fc137486a7c333bd12e15ff181c3cc0149d765621039c6c15; tracked product files unchanged. Report C:/tmp/agent-wallet-read-probe.md updated with incident and recovery; evidence dependency-restore*.log/json under C:/tmp/readprobe.
- next: G dbb6645 and I fb332c4 ready for integrator review; H report complete6/7 native reads, no auth refusal, DOGE fallback/token enrichment unverified. No active probe processes. Avoid shared dependency junctions during managed archive; use independent dependencies.

### 2026-12-02T13:22-04:00 · claude · claim · e58e1f2 (main) dirty 2
- task: Merge agent wallet (claude/agent-wallet-nebula) and QA checklist into main; verify:ci; push only on owner OK
- lease until 2026-12-02T17:22-04:00
### 2026-12-01T02:08-04:00 · claude · claim · e58e1f2 (claude/agent-wallet-nebula) clean
- scoped lease agent-wallet: Nebula agent wallet: design doc (gap analysis vs Agent Access), phase 1 awaits approval
- resources: checkout/c:/tmp/mmw-agent, docs/agent-wallet.md
- until: 2026-12-01T06:08-04:00

### 2026-12-01T02:17-04:00 · claude · checkpoint · 681ece3 (claude/agent-wallet-nebula) dirty 2
- AGENT-WALLET.md revision 3: agent wallet is a separate Nebula add-on service (own key and data folder, stdio MCP, local page in a Nebula tab, display-only cursor, opt-in install, safe uninstall). Rev 2 approved by owner; rev 3 awaits approval. In-app phase 1 (wallet_agent_* read tools + Testnet-only pairing) parked on claude/agent-access-inapp-phase1 (89b13d7): typecheck exit0, npm test 198 files pass; Electron e2e NOT run. No signing/key code. Fresh worktree needs LF for resources/agent-access.mjs and scripts/build-swap-core.mjs.
- next: Owner approves rev 3 (D1 key sealing, D2 release signing key, D3 default limits), then build phase 1: src/agent-wallet read-only MCP + page + build:agent-wallet bundle.

### 2026-12-01T02:17-04:00 · claude · handoff · 681ece3 (claude/agent-wallet-nebula) dirty 3
- scoped lease: agent-wallet
- Design rev 3 committed; awaiting owner approval before phase 1 code.

### 2026-12-01T02:18-04:00 · claude · claim · 91c81fb (claude/agent-wallet-nebula) dirty 1
- scoped lease agent-wallet-p1: Agent wallet add-on phase 1: read-only service, MCP, page, bundle
- resources: checkout/c:/tmp/mmw-agent, src/agent-wallet
- until: 2026-12-01T06:18-04:00

### 2026-12-01T02:26-04:00 · claude · verify · 13d9634 (claude/agent-wallet-nebula) dirty 3
- verified: npm run typecheck exit0; npm test 201 files: 200 pass + agent-access-transport needs LF resources/agent-access.mjs in fresh worktree (passes after normalizing, no content diff); src/agent-wallet 19 tests incl. real bundle over stdio; check:agent-wallet up to date. Electron e2e not run (no desktop code changed). GitHub CI pending (unpushed).
- Agent wallet add-on phase 1 committed: src/agent-wallet (core/mcp/http/page/main), scripts/build-agent-wallet.mjs, npm build:agent-wallet/check:agent-wallet. No key/signing. Page screenshots reviewed at desktop and 375px; cursor follows target on scroll (fixed a stale-position bug).
- next: Owner reviews phase 1; then phase 2 (sealed key via Nebula safeStorage, owner passphrase/Hello, journal, Stop, caps, payouts on testnet) and the Nebula add-on host step.

### 2026-12-01T02:26-04:00 · claude · handoff · 13d9634 (claude/agent-wallet-nebula) dirty 4
- scoped lease: agent-wallet-p1
- Phase 1 committed; awaiting owner review.

### 2026-12-01T02:53-04:00 · claude · verify · 221a36c (claude/agent-wallet-nebula) dirty 3
- verified: npm run typecheck exit0; npm test 204 files 2979 pass (fresh-worktree LF normalization of resources/agent-access.mjs and scripts/build-swap-core.mjs, no content diff); src/agent-wallet 50 tests incl. real DPAPI round trip with command-line check and the real bundle over stdio; real runtime manual check: create via DPAPI, live Sepolia balance read, limits, Stop persisted across restart, payout refused while stopped; page at desktop and 375px. Electron e2e not run (no desktop code changed). GitHub CI pending (unpushed).
- Agent wallet add-on phase 2 committed 221a36c: DPAPI-direct key protection (owner rules: stdin/stdout only, fixed script, add-on entropy, fail closed), separate seed vault with HMAC state, PBKDF2 owner passphrase, Stop, Sepolia ETH payouts within caps to owner payout ids. Testnet only, no external security review, no live payout signed.
- next: Owner review of phase 2, then optional small live Sepolia payout test by the owner; phase 3 swaps; Nebula add-on host step; D2 release signing key.

### 2026-12-01T03:10-04:00 · claude · verify · 5f5a1a9 (claude/agent-wallet-nebula) dirty 3
- verified: wallet: src/agent-wallet 53 tests, tsc node exit0; cross-repo: wallet sign + Nebula verify on the real 807KB bundle. Nebula: npm test 200 (199 pass, 1 existing skip); live Electron dev run with throwaway profile and test key: install, connector running, tab page rendered (real DPAPI wallet created through page), uninstall removed tab/connector/files, no page errors, page secret absent from Settings.
- Agent wallet add-on: Ed25519 release signing (scripts/agent-wallet-release.mjs, 94b3f60) + single-instance lock; Nebula add-on host on Nebula branch claude/eager-hawking-c8e3c5 commit 8014ca6 (Settings > Add-ons, signed install, tab, connector, safe uninstall). No key pinned yet: install refuses until owner runs keygen and pins the public key.
- next: Owner: run keygen, pin public key in Nebula addons.mjs, sign and install; then a small live Sepolia payout. Later: GitHub Releases download, phase 3 swaps.

### 2026-12-01T13:52-04:00 · claude · claim · 57208c6 (claude/agent-wallet-nebula) dirty 2
- scoped lease aw-p1r4: Agent wallet rev4 phase1: mainnet multi-chain fifth target
- resources: checkout/c:/tmp/mmw-agent, src/agent-wallet
- until: 2026-12-01T21:52-04:00

### 2026-12-01T14:18-04:00 · claude · checkpoint · 2d075a1 (claude/agent-wallet-nebula) dirty 3
- scoped lease: aw-p1r4
- verified: 2d075a1 (claude/agent-wallet-nebula) dirty 3 | HEAD 2d075a1 local only (EOL-only dirty: resources/agent-access.mjs, scripts/build-swap-core.mjs, not committed): npm run typecheck exit0; npm test 207 files 3000 pass 5 skip; src/agent-wallet 71 tests; build:agent-wallet + check:agent-wallet up to date; real bundle over stdio in bundle.test. GitHub CI: pending (unpushed). verify:ci not run. | 2026-12-01T14:18-04:00
- Rev4 phase1 done at 2d075a1 (b768d7d seams/fifth target, 07a1a23 send engine+adapters, 9195ad7 tools+page, 2d075a1 docs). Tools: agent_wallet_send replaces payout; agent_wallet_limits renamed agent_wallet_settings; status/addresses/balances/history/quote/action unchanged. Strict: ETH+Monad (native, ERC-20), SOL, ADA, BTC P2WPKH. One-step: 17 other EVM chains, SPL tokens, TRX, DOGE. Polkadot read-only. No live broadcast, no real funds. Screenshots: side-session-notes/local_789cab33.../phase1-shots (1280/375, light/dark, 0px overflow, 0 console errors).
- next: Owner: sign 0.4.0 release, update Nebula skill tool name limits->settings, then small real-funds test per chain send path before funding. Phase 2 swaps next.

### 2026-12-01T14:18-04:00 · claude · handoff · 2d075a1 (claude/agent-wallet-nebula) dirty 3
- scoped lease: aw-p1r4
- Phase 1 rev4 committed locally, not pushed.
- next: Phase 2 swaps in a new session.
### 2026-12-01T04:06-04:00 · codex · note · 57208c6 (codex/agent-approval-guard) dirty 2
- Exact-approval guard implemented in isolated codex/agent-approval-guard. checkEvmCall/checkEvmTypedData/checkSolanaInstructions enforce direct exact approvals, refuse permits/Permit2/operator grants/spending-order signatures and malformed inputs; conservative login schema only. All5TS targets pass; npm.cmd test206files3129pass5skip including147guardtests. Evidence .local-artifacts/agent-approval-guard/unit.log. Full verify:ci awaits serialized browser slot; GitHub CI pending unpushed changes. No real funds or key-directory access. Authoritative scoped lease lives in original source repository ledger.

### 2026-12-01T04:34-04:00 · codex · verify · 6fba0b4 (codex/agent-approval-guard) dirty 1
- Feature6fba0b4a9e4ca484da83649d06befa5fccd8626a passes CI=1 npm.cmd run verify:ci exit0: all5TypeScript targets,206unitfiles3129passed5skipped, fresh Electron/extension/injection builds,111Playwright passed1skipped, audit0critical6high6moderate.147targeted approval-guard tests pass. No real-funds transactions. Evidence .local-artifacts/agent-approval-guard/verify-ci.log and verify-ci.exitcode=0;38generated tracked PNGs archived under generated-snapshots with manifest and baseline-hash restored. Only private evidence is untracked; GitHub CI pending unpushed commits. API is a direct-pattern approval gate, not arbitrary-contract/CPI proof; service-generated intent and final Stop/origin/simulation checks remain mandatory.
### 2026-12-01T04:15-04:00 · codex · note · 57208c6 (codex/agent-dapp-trust) dirty 8
- Prompt B isolated branch codex/agent-dapp-trust: pure dappTrust classifier and frozen generated429hosts from432AppHub apps; malformed plooshy-island website excluded. Exact host or dot-subdomain only, explicit HTTPS/443, unsafe/lookalike/userinfo/IP/local/trailing-dot/malformed input fails closed. Node addon never imports renderer.
- Local CI=1 npm.cmd run verify:ci exits0: all5TypeScript targets;207unit files3075passed5skipped including93new tests; fresh desktop/extension/injection builds;111Playwright passed1skipped workers1; critical audit0critical6high6moderate. Evidence .local-artifacts/dapp-trust/verify-ci.log and verify-ci.exitcode.37generated tracked screenshots archived/restored. GitHub CI pending unpushed changes; no push/merge or real-funds action. Authoritative source scoped lease dapp-trust is released after commit.

### 2026-12-01T15:28-04:00 · claude · claim · f9c1cad (claude/agent-wallet-nebula) dirty 2
- scoped lease rev4-phase2-swaps: Agent wallet rev4 phase 2: swaps via core routes, exact approvals
- resources: checkout/c:/tmp/mmw-agent, src/agent-wallet
- until: 2026-12-01T23:28-04:00

### 2026-12-01T18:55-04:00 · claude · checkpoint · 2907bdd (claude/agent-wallet-nebula) dirty 3
- scoped lease: rev4-phase2-swaps
- verified: 2907bdd (claude/agent-wallet-nebula) dirty 3 | 2907bdd local: npm run typecheck exit0; npm test 212 files 3265 pass 5 skip; build:agent-wallet + check:agent-wallet ok; real bundle stdio tools/list=9. GitHub CI: pending (unpushed). | 2026-12-01T18:55-04:00
- Phase 2 swaps committed ca24010..2907bdd (not pushed). Core change: getSwapQuote optional {refuse} host rule (other targets unchanged). Swap gate seams scoped to swap-executor (tx-sender, cardano-cip30, @solana/web3.js). Live READ-ONLY quotes via agent store config + Worker client tag (no secret): 0x/1inch(exact approval)/Relay/Jupiter accepted; Uniswap refused (Permit2/execute envelope). No swap executed or broadcast; no real funds. Evidence .local-artifacts/agent-swaps/ (probe logs, stdio.jsonl, shots/).
- next: Phase 3 (dApps). Before funding: small real-funds swap per route (EVM same-chain, EVM cross-chain, Solana Jupiter, Cardano, NEAR Intents); Solana/Cardano/NEAR swap execution never exercised even offline.

### 2026-12-01T18:55-04:00 · claude · handoff · 2907bdd (claude/agent-wallet-nebula) dirty 3
- scoped lease: rev4-phase2-swaps
- Phase 2 done locally; lease released.

### 2026-12-01T19:28-04:00 · claude · claim · 09ecc11 (claude/agent-wallet-nebula) dirty 2
- scoped lease rev4-doge-receipt: Dogecoin send receipt check (QA blocker O03)
- resources: checkout/c:/tmp/mmw-agent, src/agent-wallet
- until: 2026-12-01T23:28-04:00

### 2026-12-01T19:31-04:00 · claude · handoff · f5a01a7 (claude/agent-wallet-nebula) dirty 3
- scoped lease: rev4-doge-receipt
- Dogecoin receipt check committed 3568c57/f5a01a7 (not pushed). Local: typecheck exit0; npm test 3268 pass 5 skip; build+check:agent-wallet ok; live read-only receipt of public DOGE tx confirmed (exact) / unknown (amount+1). GitHub CI: pending (unpushed). QA O03 code blocker cleared; O02 Tron unchanged by owner decision.
- next: Codex: update QA O03 note and F01 swap rows; update Gemma skill for 0.5.0 swap tools.

### 2026-12-01T19:56-04:00 · claude · claim · f615d52 (claude/agent-wallet-nebula) dirty 2
- scoped lease rev4-page-style: Agent page styled like Magic Money (display only)
- resources: checkout/c:/tmp/mmw-agent, src/agent-wallet
- until: 2026-12-01T23:56-04:00

### 2026-12-01T20:03-04:00 · claude · handoff · 35150d9 (claude/agent-wallet-nebula) dirty 3
- scoped lease: rev4-page-style
- Page restyled to Magic Money look; committed. Local: typecheck exit0; npm test 3268 pass; build+check ok; screenshots .local-artifacts/agent-swaps/shots/mm-*. Bundle changed: owner must re-sign before installing. GitHub CI pending (unpushed).

### 2026-12-01T20:35-04:00 · claude · claim · 1927f6d (claude/agent-wallet-nebula) dirty 2
- scoped lease rev4-retire-chains: Remove Blast and Abstract from agent wallet
- resources: checkout/c:/tmp/mmw-agent, src/agent-wallet
- until: 2026-12-01T22:35-04:00

### 2026-12-01T20:38-04:00 · claude · handoff · a7b76f8 (claude/agent-wallet-nebula) dirty 3
- scoped lease: rev4-retire-chains
- Blast/Abstract retired from agent wallet; committed. Local: typecheck exit0; npm test 3270 pass; build+check ok. Bundle changed: owner must re-sign. GitHub CI pending (unpushed). Desktop wallet chain list NOT changed.

### 2026-12-01T20:45-04:00 · claude · claim · dc51130 (claude/agent-wallet-nebula) dirty 2
- scoped lease rev4-custom-networks: Owner-approved custom EVM networks in agent wallet
- resources: checkout/c:/tmp/mmw-agent, src/agent-wallet
- until: 2026-12-02T04:45-04:00

### 2026-12-01T20:58-04:00 · claude · handoff · 217d832 (claude/agent-wallet-nebula) dirty 3
- scoped lease: rev4-custom-networks
- Custom EVM networks committed (add-on 0.6.0). Local: typecheck exit0; npm test 3280 pass 5 skip; build+check ok; networks tests mutation-checked. No live network added. Bundle changed: owner must re-sign. GitHub CI pending (unpushed).
- next: Owner: sign, install 0.6.0 in Nebula, add BNB (chain 56) in Custom networks. Codex: Gemma skill should mention agent_wallet_request_network (only when the owner asks).

### 2026-12-01T21:03-04:00 · claude · claim · 2d96df8 (claude/agent-wallet-nebula) dirty 2
- scoped lease rev4-open-restore: Stale opening page fix + restore from seed phrase
- resources: checkout/c:/tmp/mmw-agent, src/agent-wallet
- until: 2026-12-02T03:03-04:00

### 2026-12-01T21:08-04:00 · claude · handoff · dafa166 (claude/agent-wallet-nebula) dirty 3
- scoped lease: rev4-open-restore
- Committed dafa166: page re-checks while opening (root cause of 'breaks on update': stale page, wallet fine); restore from seed + replace unopenable wallet. Local: typecheck exit0; npm test 3286 pass; build+check ok. Bundle changed: owner must re-sign. GitHub CI pending (unpushed).
- next: Nebula title-bar reload/update button: awaiting owner decision (auto-sign or not).

### 2026-12-01T21:24-04:00 · claude · claim · bf9a7e7 (claude/agent-wallet-nebula) dirty 2
- scoped lease addon-package: Single-file signed add-on package
- resources: checkout/c:/tmp/mmw-agent, scripts/agent-wallet-release.mjs
- until: 2026-12-02T00:24-04:00

### 2026-12-01T21:31-04:00 · claude · handoff · ee26d3d (claude/agent-wallet-nebula) dirty 3
- scoped lease: addon-package
- Single-file .nbaddon from signing (3770c70) + docs. Nebula side 55c72f4 (Add-ons drop folder). Local tests pass both repos. Not pushed.

### 2026-12-01T21:39-04:00 · claude · claim · 0c12b47 (claude/agent-wallet-nebula) dirty 2
- scoped lease rev4-dapps: Rev4 phase 3: agent wallet dApp signing + host transport
- resources: checkout/c:/tmp/mmw-agent, src/agent-wallet
- until: 2026-12-02T03:39-04:00

### 2026-12-02T00:00-04:00 · claude · handoff · 9a2a21a (claude/agent-wallet-nebula) dirty 3
- scoped lease: rev4-dapps
- Rev4 phase3 dApps: MM commits 79dbf76 071a048 cda431d 9a2a21a (add-on 0.7.0). Local: typecheck exit0; npm test 3306 pass/5 skip; build+check ok. Nebula worktree C:/tmp/nebula-dapp branch claude/wallet-dapp-host (95da31f merge of codex/wallet-dapp-bridge, 69fad02 host client): npm test 339 pass/1 skip; e2e vs built bundle pass; Electron real-addon smoke pass, shots .local-artifacts/agent-dapps/. Live OpenSea gets EIP-6963 announce but its More Wallet Options list is fixed (not listed). GitHub CI pending (unpushed). Bundle changed: owner must re-sign 0.7.0.
- next: Owner: OK to update Nebula main (its uncommitted HANDOFF_LOG.md rotation blocks fast-forward); rebuild Nebula package while closed; sign 0.7.0.

### 2026-12-02T13:45-04:00 · claude · verify · 15902e5 (main) dirty 1
- verified: Local CI=1 verify:ci on 3a80103: all 5 TS targets OK, 218 files/3311 unit OK, builds OK; e2e 104 passed, 1 skipped, downloads-manager flaky then passed alone; browser-history 'collapses a repeat visit' FAILS — also fails on pre-merge e58e1f2 built fresh (pre-existing, not from the merge); audit 0 critical (9 high, 6 moderate). GitHub CI for 15902e5 run 46933354101 in progress at log time; iOS run cancelled. Log .local-artifacts/agent-wallet-merge/.
- Merged claude/agent-wallet-nebula (86f3dc9) and codex/agent-wallet-qa (3a80103) into main; owner then committed artifacts as 15902e5 and pushed. No uncommitted Cardano code existed anywhere: Cardano swaps are 22c10e1/1118b17 (already on origin).
- next: Watch CI run 46933354101 for 15902e5; investigate the pre-existing browser-history repeat-visit e2e failure separately; owner real-funds QA per docs/AGENT-WALLET-QA.md.

### 2026-12-02T13:45-04:00 · claude · handoff · 15902e5 (main) dirty 2
- Merge done; main pushed by owner as 15902e5.

### 2026-12-21T20:24-04:00 · claude · claim · 479eb20 (main) dirty 50
- scoped lease claude-magic-browser: Rust Magic Browser (new crate, isolated)
- resources: checkout/c:/users/balla/desktop/chainlens/magic money wallet, native/magic-browser
- until: 2026-12-21T23:24-04:00

### 2026-12-21T20:48-04:00 · claude · handoff · 479eb20 (main) dirty 50
- scoped lease: claude-magic-browser
- Rust browser moved out to C:/Users/balla/Documents/Rust Browser; no wallet source changed
- next: none for this repo
