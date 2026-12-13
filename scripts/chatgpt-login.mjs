#!/usr/bin/env node
/**
 * Phase 0 / step 1 - one-time MANUAL login for the dedicated ChatGPT bot account.
 *
 * Why manual? chatgpt.com is protected by Cloudflare. Logging in from your home
 * IP inside a real (visible) browser is by far the most reliable way to get a
 * clean session. Production (Railway) NEVER logs in by itself - it only reuses
 * the cookies this script saves.
 *
 * Run on your LOCAL machine:
 *   1. npm i --no-save playwright        (one-time, does not touch package.json)
 *   2. npx playwright install chromium
 *   3. node scripts/chatgpt-login.mjs
 *   4. Log in with the DEDICATED bot account in the window that opens.
 *      Solve any Cloudflare / verification prompt BY HAND.
 *   5. When chatgpt.com is fully loaded and the message box is visible,
 *      press ENTER in the terminal. The session is saved to
 *      chatgpt-session.json (repo root) and the browser closes.
 *
 * The session normally stays valid for 1-3 weeks. When the bot starts
 * reporting SESSION_EXPIRED, just run this script again.
 *
 * SECURITY: chatgpt-session.json contains full account cookies. It is
 * git-ignored - never commit it, never share it, and only paste its base64
 * into Railway env vars when we reach Phase 2.
 */

import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import readline from 'node:readline';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROFILE_DIR = path.join(__dirname, '.chatgpt-profile');
const OUT_FILE = process.env.SESSION_OUT || path.join(__dirname, '..', 'chatgpt-session.json');
const START_URL = 'https://chatgpt.com/';

console.log('[login] launching a visible Chromium window...');

const context = await chromium.launchPersistentContext(PROFILE_DIR, {
  headless: false,
  viewport: { width: 1280, height: 850 },
  locale: 'en-US',
  args: ['--disable-blink-features=AutomationControlled'],
  ignoreDefaultArgs: ['--enable-automation'],
});

const page = context.pages()[0] || (await context.newPage());
await page.goto(START_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });

console.log('\n======================================================================');
console.log(' 1. Log in with the DEDICATED bot account in the browser window.');
console.log(' 2. Solve any Cloudflare / verification prompt BY HAND.');
console.log(' 3. When chatgpt.com is loaded and the message box is visible,');
console.log('    press ENTER here in the terminal.');
console.log('======================================================================');

await new Promise((resolve) => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.once('line', () => { rl.close(); resolve(); });
});

// Final sanity check before saving: fresh load of chatgpt.com must show the composer.
let composerOk = false;
try {
  await page.goto(START_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(3000);
  composerOk = (await page.locator('#prompt-textarea').count()) > 0;
} catch {
  /* keep going - the user may have navigated somewhere unexpected */
}

if (!composerOk) {
  console.warn('\n[login] WARNING: the message box (#prompt-textarea) was not found.');
  console.warn('[login] The session is still saved, but the POC may report SESSION_EXPIRED.');
  console.warn('[login] If so, run this script again and make sure login fully completes.');
}

let saved = false;
try {
  await context.storageState({ path: OUT_FILE });
  saved = true;
} catch (err) {
  console.error(`[login] could not save session: ${String(err.message).split('\n')[0]}`);
}

if (saved) {
  const bytes = fs.statSync(OUT_FILE).size;
  console.log(`\n[login] session saved: ${OUT_FILE} (${bytes} bytes)`);
  console.log('[login] next step: node scripts/chatgpt-poc.mjs');
  console.log('[login] (Phase 2 only) generate the Railway base64 value with:');
  console.log('[login]   Linux      : base64 -w0 chatgpt-session.json');
  console.log('[login]   macOS      : base64 -i chatgpt-session.json | tr -d "\n"');
  console.log('[login]   PowerShell : [Convert]::ToBase64String([IO.File]::ReadAllBytes("chatgpt-session.json"))');
}

await context.close().catch(() => {});
process.exit(saved ? 0 : 1);
