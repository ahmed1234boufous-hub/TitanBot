#!/usr/bin/env node
/**
 * Phase 0 / step 2 - headless proof of concept.
 *
 * Opens chatgpt.com in headless Chromium using the session saved by
 * scripts/chatgpt-login.mjs, asks a question, waits for the full answer and
 * prints it. No API keys involved - this is exactly the technique the future
 * chatgptBrowserService will use inside the bot.
 *
 * Run on your LOCAL machine (needs: npm i --no-save playwright &&
 * npx playwright install chromium, plus chatgpt-session.json in the repo root):
 *
 *   node scripts/chatgpt-poc.mjs              # 1 run, short question
 *   node scripts/chatgpt-poc.mjs --long       # 1 run, long (~2000-word) answer
 *   node scripts/chatgpt-poc.mjs --loop 5     # THE PHASE 0 EXIT TEST (4 short + 1 long)
 *   node scripts/chatgpt-poc.mjs "any custom question"
 *
 * Exit code 0 = every run answered; 1 = at least one failure.
 */

import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SESSION_FILE = process.env.SESSION_FILE || path.join(__dirname, '..', 'chatgpt-session.json');
const CHAT_URL = 'https://chatgpt.com/';
const POLL_MS = 1500;
const TIMEOUT_MS = Number(process.env.POC_TIMEOUT_MS || 180000);

const SHORT_QUESTIONS = [
  'In one short paragraph, explain what ijarah means in Islamic finance.',
  'Briefly summarise the story of Prophet Yusuf as told in Surah Yusuf.',
  'What are the five pillars of Islam? One sentence each.',
  'Explain the difference between tafsir and tawil, briefly.',
];
const LONG_QUESTION =
  'Write a detailed essay of about 2000 words on the history and methodology of tafsir ' +
  '(Quranic exegesis): its origins, the main early schools, their key figures and major ' +
  'works, and how modern tafsir differs from classical tafsir.';
const QUESTION_SET = [...SHORT_QUESTIONS, LONG_QUESTION];

// ---------------------------------------------------------------- args ----
const argv = process.argv.slice(2);
let loopCount = 1;
let useLong = false;
const positional = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--loop') { loopCount = Number(argv[++i]) || 1; }
  else if (argv[i] === '--long') { useLong = true; }
  else positional.push(argv[i]);
}
const customQuestion = positional.join(' ').trim();

function pickQuestion(run) {
  if (customQuestion) return customQuestion;
  if (loopCount === 1) return useLong ? LONG_QUESTION : SHORT_QUESTIONS[run % SHORT_QUESTIONS.length];
  return QUESTION_SET[(run - 1) % QUESTION_SET.length]; // --loop 5 == 4 short + 1 long
}

// ------------------------------------------------------------- helpers ----
const fail = (error) => ({ ok: false, answer: '', error });

async function launchBrowser() {
  const args = ['--disable-blink-features=AutomationControlled', '--disable-dev-shm-usage'];
  try {
    // channel 'chromium' = the newer headless mode, much less detectable.
    return await chromium.launch({
      headless: true,
      channel: 'chromium',
      args,
      ignoreDefaultArgs: ['--enable-automation'],
    });
  } catch (err) {
    console.warn(`[poc] launch with channel=chromium failed (${String(err.message).split('\n')[0]}) - retrying default headless`);
    return chromium.launch({ headless: true, args, ignoreDefaultArgs: ['--enable-automation'] });
  }
}

/** Polls until the newest assistant message has stopped changing. */
async function waitForAnswer(page, assistantCountBefore, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastText = '';
  let stableRounds = 0;

  while (Date.now() < deadline) {
    await page.waitForTimeout(POLL_MS);
    const generating = (await page.locator('[data-testid="stop-button"]').count()) > 0;
    const messages = await page.locator('[data-message-author-role="assistant"]').allTextContents();
    const text = (messages[assistantCountBefore] || '').trim();

    if (text && !generating) {
      stableRounds = text === lastText ? stableRounds + 1 : 0;
      lastText = text;
      if (stableRounds >= 2) return text; // unchanged across 3 polls (~4.5 s)
    } else {
      stableRounds = 0;
    }
  }
  throw new Error(`TIMEOUT after ${timeoutMs} ms (last text length: ${lastText.length})`);
}

/** One full question -> answer round trip. Never throws. */
async function askChatGPT(page, question) {
  const started = Date.now();

  await page.goto(CHAT_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(3000); // let Cloudflare + app JS settle

  if (/just a moment|attention required/i.test(await page.title())) {
    return { ...fail('CLOUDFLARE_BLOCKED - challenge page shown even with the saved session'), durationMs: Date.now() - started };
  }
  if (/^\/(auth|login)/.test(new URL(page.url()).pathname)) {
    return { ...fail('SESSION_EXPIRED - re-run scripts/chatgpt-login.mjs'), durationMs: Date.now() - started };
  }

  const composer = page.locator('#prompt-textarea');
  try {
    await composer.waitFor({ state: 'visible', timeout: 20000 });
  } catch {
    return { ...fail('NO_COMPOSER - page loaded but the message box never appeared (expired session or UI change)'), durationMs: Date.now() - started };
  }

  const before = await page.locator('[data-message-author-role="assistant"]').count();

  try {
    await composer.click();
    await page.keyboard.insertText(question); // safe for Arabic & long multi-line text
    await page.keyboard.press('Enter');
  } catch (err) {
    return { ...fail(`SEND_FAILED - could not type into the composer: ${String(err.message).split('\n')[0]}`), durationMs: Date.now() - started };
  }

  // Fallback: if Enter did not submit within 2.5 s, click the send button.
  await page.waitForTimeout(2500);
  if ((await page.locator('[data-testid="stop-button"]').count()) === 0) {
    const send = page.locator('[data-testid="send-button"]');
    await send.waitFor({ state: 'visible', timeout: 3000 }).then(() => send.click()).catch(() => {});
  }

  // Confirm the prompt actually left the composer.
  await page.waitForTimeout(4000);
  const generating = (await page.locator('[data-testid="stop-button"]').count()) > 0;
  const assistants = await page.locator('[data-message-author-role="assistant"]').count();
  if (!generating && assistants <= before) {
    return { ...fail('SEND_FAILED - the prompt never left the composer'), durationMs: Date.now() - started };
  }

  const answer = await waitForAnswer(page, before, TIMEOUT_MS);
  return { ok: true, answer, durationMs: Date.now() - started };
}

// ---------------------------------------------------------------- main ----
if (!fs.existsSync(SESSION_FILE)) {
  console.error(`[poc] session file not found: ${SESSION_FILE}`);
  console.error('[poc] run "node scripts/chatgpt-login.mjs" first.');
  process.exit(1);
}
try {
  const state = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
  if (!Array.isArray(state.cookies) || state.cookies.length === 0) throw new Error('no cookies');
  console.log(`[poc] session OK: ${SESSION_FILE} (${state.cookies.length} cookies, ${fs.statSync(SESSION_FILE).size} bytes)`);
} catch {
  console.error(`[poc] ${SESSION_FILE} is not a valid storageState file - run scripts/chatgpt-login.mjs again.`);
  process.exit(1);
}

console.log(`[poc] plan: ${loopCount} run(s) headless on ${CHAT_URL}\n`);

const browser = await launchBrowser();
const context = await browser.newContext({
  storageState: SESSION_FILE,
  viewport: { width: 1366, height: 850 },
  locale: 'en-US',
});
await context.addInitScript(() => {
  Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
});

let failures = 0;
for (let run = 1; run <= loopCount; run++) {
  const question = pickQuestion(run);
  console.log(`[poc] run ${run}/${loopCount}: "${question.slice(0, 60)}${question.length > 60 ? '...' : ''}"`);
  const page = await context.newPage();
  const result = await askChatGPT(page, question).catch((err) => ({ ...fail(String(err.message)), durationMs: 0 }));

  if (result.ok) {
    const words = result.answer.split(/\s+/).filter(Boolean).length;
    console.log(`[poc] run ${run}/${loopCount}: OK - ${words} words in ${(result.durationMs / 1000).toFixed(1)} s`);
    console.log('  ' + result.answer.slice(0, 400).replace(/\s+/g, ' ') + (result.answer.length > 400 ? ' ...[truncated]' : ''));
  } else {
    failures += 1;
    console.log(`[poc] run ${run}/${loopCount}: FAILED - ${result.error}`);
  }
  await page.close().catch(() => {});
  if (run < loopCount) await new Promise((r) => setTimeout(r, 2000));
}

await browser.close().catch(() => {});
console.log(`\n[poc] RESULT: ${loopCount - failures}/${loopCount} runs succeeded${failures ? ' - Phase 0 gate NOT passed' : ' - Phase 0 gate PASSED'}`);
process.exit(failures ? 1 : 0);
