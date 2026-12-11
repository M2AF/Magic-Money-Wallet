import { expect, test, chromium, type BrowserContext, type Page, type Worker } from '@playwright/test'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { stubWorker } from './support/worker-stub-browser'

/**
 * Regression: importing a 24-word phrase in the extension's windowed popup left
 * the user with no visible way forward. popup.css pinned the shell to 400×600,
 * the OS window's viewport was shorter, so the submit button sat in the clipped
 * area below the fold, and Enter did nothing.
 *
 * Requires a built extension: npm run build:extension (test:e2e does this).
 */

const distExtension = resolve(process.cwd(), 'dist-extension')

// Public BIP-39 test vectors (valid checksums) — never a real wallet.
const PHRASE_24 = [...Array(23).fill('abandon'), 'art']
const PHRASE_12 = 'test test test test test test test test test test test junk'.split(' ')

async function launchWithExtension(): Promise<{ ctx: BrowserContext; sw: Worker }> {
  expect(existsSync(join(distExtension, 'manifest.json')), 'dist-extension should exist; run npm run build:extension first').toBe(true)
  const userDir = mkdtempSync(join(tmpdir(), 'mm-ext-import-e2e-'))
  const ctx = await chromium.launchPersistentContext(userDir, {
    headless: false,
    args: [
      `--disable-extensions-except=${distExtension}`,
      `--load-extension=${distExtension}`,
    ],
  })
  await stubWorker(ctx)
  const sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker', { timeout: 15_000 })
  return { ctx, sw }
}

async function fillWords(page: Page, words: string[]) {
  for (let i = 0; i < words.length; i++) {
    await page.locator(`[placeholder="word ${i + 1}"]`).fill(words[i])
  }
}

test.describe('extension import wallet', () => {
  test('24 words in a short windowed popup: submit stays on screen and Enter advances', async () => {
    const { ctx } = await launchWithExtension()
    try {
      const page = await ctx.newPage()
      // Smaller than popup.css's 400×600 — what the user's window actually had.
      await page.setViewportSize({ width: 380, height: 520 })
      const extId = new URL(ctx.serviceWorkers()[0].url()).host
      await page.goto(`chrome-extension://${extId}/popup.html?windowed=1`)

      await page.getByText('Import Existing Wallet').click()
      await page.getByText('24 words').click()

      const submit = page.getByTestId('import-submit')
      await expect(submit).toBeInViewport()
      await expect(submit).toBeDisabled()
      await expect(submit).toHaveText('Enter all 24 words (0/24)')

      // Enter on an incomplete phrase moves to the first empty slot, no submit.
      await page.locator('[placeholder="word 1"]').fill(PHRASE_24[0])
      await page.locator('[placeholder="word 1"]').press('Enter')
      await expect(page.locator('[placeholder="word 2"]')).toBeFocused()

      await fillWords(page, PHRASE_24)
      await expect(submit).toBeEnabled()
      await expect(submit).toHaveText('Import Wallet')
      await expect(submit).toBeInViewport()

      await page.locator('[placeholder="word 24"]').press('Enter')
      await expect(page.getByPlaceholder(/Password \(min/)).toBeVisible({ timeout: 30_000 })
    } finally {
      await ctx.close()
    }
  })

  test('12 words: the Import Wallet button advances to the password step', async () => {
    const { ctx, sw } = await launchWithExtension()
    try {
      const extId = new URL(sw.url()).host
      const page = await ctx.newPage()
      await page.goto(`chrome-extension://${extId}/popup.html`)

      await page.getByText('Import Existing Wallet').click()
      await fillWords(page, PHRASE_12)
      await page.getByRole('button', { name: /Import Wallet/i }).click()
      await expect(page.getByPlaceholder(/Password \(min/)).toBeVisible({ timeout: 30_000 })
    } finally {
      await ctx.close()
    }
  })
})
