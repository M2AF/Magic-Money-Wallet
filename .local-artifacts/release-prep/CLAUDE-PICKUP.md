# Claude pickup: Magic Money 0.11.3

User requested new GitHub release, excluded iOS, granted full control, then switched to Claude. Codex stopped background publisher session79984 with Ctrl-C. GitHub CI continues independently. No tag/release exists as of handoff.

Pushed main SHA: 6e982a15fb9c99e11fc320a4a72937614a206e0b.

1. Claim handoff lease and refresh CI: gh run watch 41149492331 --repo M2AF/Magic-Money-Wallet --exit-status . Inspect its headSha and confirm exact main still equals above SHA.
2. If CI fails, inspect logs/artifacts, fix within release scope, validate/push and require matching new main CI. Previous failure on1118b17 was Sappy Cancel10s; latest local Sappy passed43.1s with1worker.
3. After matching main CI success (includes critical audit), tag EXACT verified SHA: git tag v0.11.3 6e982a15fb9c99e11fc320a4a72937614a206e0b ; git push origin v0.11.3 . Check first for existing tag/release. Do NOT rerun release.js bump: version already0.11.3/code29.
4. Watch Release workflow; five platform groups (Windows/macOS/Linux Electron, Android, extension), no iOS. Draft must stay draft until11asset patterns present. Android signing secrets exist by name, no values inspected.
5. Set release title Magic Money - Version 0.11.3. Notes are docs/RELEASE-0.11.3.md before the ## Release preparation section. Verify all asset names and non-draft state after release run succeeds.

Local verify:ci exit0;198files/2934unit;all5TS;fresh desktop/extension/injection;108e2e +2flaky passed on retry +2skips; audit0critical5high4moderate. Two flaky assertions were existing history repeat count and download completion, no assertions weakened. Native Gradle local failed missing JAVA_HOME JDK24; web bundle passed. GitHub native release job provisions24. No install or funds actions.

Evidence: .local-artifacts/release-prep/ . 36 regenerated tracked PNGs archived in generated-screenshots then restored. Release0.11.3 commits CI+Release verify:ci alignment, removes iOS release job/gate, adds synchronized versions/notes and --prepare-only release.js mode. No runtime source edits.

publish.ps1 is a stopped optional helper, not running. Its clean-tracked-tree guard will stop on local handoff updates, so follow the explicit commands above after inspecting state rather than running it blindly. Handoff updates after6e982a1 are intentionally local; do not change release SHA merely for handoff documentation.
