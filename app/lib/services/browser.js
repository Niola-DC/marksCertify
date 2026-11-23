// ============================================================
// MARKSCERTIFY — Shared headless browser lifecycle
// File: /app/lib/services/browser.js
//
// Every certificate render needs a Puppeteer browser. This keeps the
// launch flags in one place and guarantees the browser is closed.
// Swapping to a serverless Chromium build later means editing only
// this file.
// ============================================================

import puppeteer from 'puppeteer'

const LAUNCH_OPTIONS = {
  headless: 'new',
  args: [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage', // required in serverless environments
  ],
}

export async function withBrowser(fn) {
  const browser = await puppeteer.launch(LAUNCH_OPTIONS)
  try {
    return await fn(browser)
  } finally {
    await browser.close()
  }
}
