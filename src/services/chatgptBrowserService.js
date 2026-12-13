// chatgptBrowserService.js — ChatGPT answers via a real browser ("Option B").
//
// When AI_CHATGPT_BROWSER=true, /ask and @mention questions are typed into
// chatgpt.com in a headless Chromium tab and the finished answer is returned
// to Discord. This drives the ChatGPT WEB UI with the saved session cookies
// of the dedicated bot account — no OpenAI API key involved.
//
// Safety rails:
//   - OFF by default: nothing runs until AI_CHATGPT_BROWSER=true AND a
//     session exists (AI_CHATGPT_SESSION_JSON_B64, or a file at
//     AI_CHATGPT_SESSION_PATH / ./chatgpt-session.json).
//   - Never throws: every request resolves to
//     { ok, answer, durationMs, error } — aiService falls back to Gemini on
//     ok:false, so the bot never goes silent.
//   - Serial queue: one question at a time in one browser tab. When more
//     than AI_CHATGPT_QUEUE_CAP requests are waiting, extras are rejected
//     immediately (caller falls back to Gemini instead of piling up).
//   - One retry per question on transient failures only (never on expired
//     sessions — that needs a human re-login).
//   - Session warming: every AI_CHATGPT_WARM_HOURS the tab silently reloads
//     chatgpt.com and re-saves the cookies, keeping the session alive.
//
// Setup guide: docs/chatgpt-browser-setup.md (login is done ONCE, manually,
// on your own machine with scripts/chatgpt-login.mjs — production never
// automates the login itself).

import fs from 'node:fs';
import path from 'node:path';
import { logger } from '../utils/logger.js';

const CHAT_URL = 'https://chatgpt.com/';
const POLL_MS = 1500;
// The answer counts as finished when the text is unchanged across 3 polls
// (~4.5s) AND the stop button is gone.
const STABLE_ROUNDS = 2;

// Central place for the chatgpt.com UI selectors — when OpenAI ships a
// redesign, only this object needs updating.
const SELECTORS = {
    composer: '#prompt-textarea',
    sendButton: '[data-testid="send-button"]',
    stopButton: '[data-testid="stop-button"]',
    assistantMessage: '[data-message-author-role="assistant"]',
};

const CHALLENGE_TITLE = /just a moment|attention required/i;

function envBool(name) {
    const raw = String(process.env[name] ?? '').trim().toLowerCase();
    return raw === 'true' || raw === '1' || raw === 'yes';
}

function envNum(name, fallback) {
    const n = Number(process.env[name]);
    return Number.isFinite(n) && n > 0 ? n : fallback;
}

const CFG = {
    sessionPath: () => process.env.AI_CHATGPT_SESSION_PATH || '/data/chatgpt-session.json',
    sessionB64: () => String(process.env.AI_CHATGPT_SESSION_JSON_B64 || '').trim(),
    timeoutMs: () => envNum('AI_CHATGPT_TIMEOUT_MS', 90000),
    queueCap: () => envNum('AI_CHATGPT_QUEUE_CAP', 5),
    warmHours: () => envNum('AI_CHATGPT_WARM_HOURS', 12),
};

function makeError(code, message) {
    const error = new Error(`${code}: ${message}`);
    error.code = code;
    return error;
}

// Transient failures are worth one retry; SESSION_EXPIRED / NO_SESSION /
// DISABLED / UNAVAILABLE are not (they need human action).
const RETRYABLE = new Set(['CLOUDFLARE_BLOCKED', 'NO_COMPOSER', 'SEND_FAILED', 'TIMEOUT', 'BROWSER_CRASHED']);

const state = {
    status: 'idle', // idle | starting | ready | unavailable
    reason: null,
    starting: null, // in-flight startup promise (de-duplicated)
    browser: null,
    context: null,
    warmingTimer: null,
};

// ── session handling ─────────────────────────────────────────────────────────

function sessionFilePath() {
    const primary = CFG.sessionPath();
    if (fs.existsSync(primary)) return primary;
    // Local runs (no /data volume): fall back to the file that
    // scripts/chatgpt-login.mjs writes into the repo root.
    const local = path.join(process.cwd(), 'chatgpt-session.json');
    if (fs.existsSync(local)) return local;
    return null;
}

// First boot with only the env var set: decode the base64 session (produced
// by scripts/chatgpt-login.mjs, see docs/chatgpt-browser-setup.md) and write
// it to the volume so restarts and warming can keep using / re-saving it.
function writeSessionFromEnv() {
    const b64 = CFG.sessionB64();
    if (!b64) return null;
    const target = CFG.sessionPath();
    try {
        const json = Buffer.from(b64, 'base64').toString('utf8');
        const parsed = JSON.parse(json);
        if (!Array.isArray(parsed.cookies) || parsed.cookies.length === 0) {
            throw new Error('session JSON has no cookies');
        }
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, json, { mode: 0o600 });
        logger.info(`[chatgpt] session written to ${target} (${parsed.cookies.length} cookies)`);
        return target;
    } catch (error) {
        logger.error(`[chatgpt] invalid AI_CHATGPT_SESSION_JSON_B64 (${error.message})`);
        return null;
    }
}

function sessionFilePathWithBootstrap() {
    return sessionFilePath() || writeSessionFromEnv();
}

/** Enabled = flag on AND a session is actually resolvable. Cheap, safe to
 * call on every question. */
export function chatGPTBrowserEnabled() {
    if (!envBool('AI_CHATGPT_BROWSER')) return false;
    return Boolean(sessionFilePathWithBootstrap());
}

// ── browser lifecycle ────────────────────────────────────────────────────────

async function launchBrowser() {
    // Dynamic import: a missing playwright package must degrade to
    // "unavailable", never crash the whole bot at startup.
    let chromium;
    try {
        ({ chromium } = await import('playwright'));
    } catch {
        throw makeError('NO_PLAYWRIGHT', 'playwright is not installed (npm ci in the Docker image installs it)');
    }

    const args = ['--disable-blink-features=AutomationControlled', '--disable-dev-shm-usage'];
    try {
        // channel 'chromium' = the newer headless mode, much less detectable.
        return await chromium.launch({
            headless: true,
            channel: 'chromium',
            args,
            ignoreDefaultArgs: ['--enable-automation'],
        });
    } catch (error) {
        logger.warn(`[chatgpt] launch with channel=chromium failed (${error.message}) — retrying default headless`);
        return chromium.launch({ headless: true, args, ignoreDefaultArgs: ['--enable-automation'] });
    }
}

async function startBrowser() {
    if (state.status === 'ready' && state.context) return true;
    if (state.status === 'unavailable') return false;
    if (state.starting) return state.starting;

    state.starting = (async () => {
        state.status = 'starting';
        try {
            const sessionFile = sessionFilePathWithBootstrap();
            if (!sessionFile) throw makeError('NO_SESSION', 'no session file and no AI_CHATGPT_SESSION_JSON_B64');

            const browser = await launchBrowser();
            const context = await browser.newContext({
                storageState: sessionFile,
                viewport: { width: 1366, height: 850 },
                locale: 'en-US',
                chromiumSandbox: false,
            });
            await context.addInitScript(() => {
                Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
            });

            state.browser = browser;
            state.context = context;
            state.status = 'ready';
            state.reason = null;
            logger.info('[chatgpt] browser ready — ChatGPT web mode is answering questions');
            scheduleWarming();
            return true;
        } catch (error) {
            state.status = 'unavailable';
            state.reason = error.message;
            logger.error(`[chatgpt] browser start failed — Gemini fallback stays active (${error.message})`);
            return false;
        } finally {
            state.starting = null;
        }
    })();

    return state.starting;
}

function closeBrowserQuiet() {
    const { browser } = state;
    state.browser = null;
    state.context = null;
    if (browser) browser.close().catch(() => {});
}

function markUnavailable(reason) {
    state.status = 'unavailable';
    state.reason = reason;
    logger.error(`[chatgpt] marked unavailable: ${reason}`);
    closeBrowserQuiet();
}

async function restartBrowser() {
    closeBrowserQuiet();
    state.status = 'idle';
    state.reason = null;
    return startBrowser();
}

// Loose shutdown hook: the bot's own SIGTERM handler exits the process; we
// just avoid leaving the Chromium child behind until then.
for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => {
        try { closeBrowserQuiet(); } catch { /* ignore */ }
    });
}

// ── one question → answer round trip ────────────────────────────────────────

/** Polls until the newest assistant message stopped changing. */
async function waitForAnswer(page, assistantCountBefore, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let lastText = '';
    let stableRounds = 0;

    while (Date.now() < deadline) {
        await page.waitForTimeout(POLL_MS);
        const generating = (await page.locator(SELECTORS.stopButton).count()) > 0;
        const messages = await page.locator(SELECTORS.assistantMessage).allTextContents();
        const text = (messages[assistantCountBefore] || '').trim();

        if (text && !generating) {
            stableRounds = text === lastText ? stableRounds + 1 : 0;
            lastText = text;
            if (stableRounds >= STABLE_ROUNDS) return text;
        } else {
            stableRounds = 0;
        }
    }
    throw makeError('TIMEOUT', `no finished answer within ${timeoutMs}ms (last text length: ${lastText.length})`);
}

async function roundTrip(context, prompt, timeoutMs) {
    const page = await context.newPage();
    const started = Date.now();
    try {
        await page.goto(CHAT_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await page.waitForTimeout(3000); // let Cloudflare + app JS settle

        if (CHALLENGE_TITLE.test(await page.title())) {
            throw makeError('CLOUDFLARE_BLOCKED', 'challenge page shown even with the saved session');
        }
        if (/^\/(auth|login)/.test(new URL(page.url()).pathname)) {
            throw makeError('SESSION_EXPIRED', 'chatgpt.com redirected to the login page');
        }

        const composer = page.locator(SELECTORS.composer);
        try {
            await composer.waitFor({ state: 'visible', timeout: 20000 });
        } catch {
            throw makeError('NO_COMPOSER', 'message box never appeared (expired session or UI change)');
        }

        const before = await page.locator(SELECTORS.assistantMessage).count();
        await composer.click();
        await page.keyboard.insertText(prompt); // safe for Arabic & long multi-line text
        await page.keyboard.press('Enter');

        // Fallback: if Enter did not submit within 2.5s, click the send button.
        await page.waitForTimeout(2500);
        if ((await page.locator(SELECTORS.stopButton).count()) === 0) {
            const send = page.locator(SELECTORS.sendButton);
            await send.waitFor({ state: 'visible', timeout: 3000 }).then(() => send.click()).catch(() => {});
        }

        // Confirm the prompt actually left the composer.
        await page.waitForTimeout(4000);
        const generating = (await page.locator(SELECTORS.stopButton).count()) > 0;
        const assistants = await page.locator(SELECTORS.assistantMessage).count();
        if (!generating && assistants <= before) {
            throw makeError('SEND_FAILED', 'the prompt never left the composer');
        }

        const answer = await waitForAnswer(page, before, timeoutMs);
        return { ok: true, answer, durationMs: Date.now() - started, error: null };
    } catch (error) {
        if (error?.code) throw error;
        // Raw playwright errors (target closed, navigation destroyed, ...)
        const raw = String(error?.message || error);
        const code = /closed|crashed|destroyed/i.test(raw) ? 'BROWSER_CRASHED' : 'UNKNOWN';
        throw makeError(code, raw.slice(0, 300));
    } finally {
        await page.close().catch(() => {});
    }
}

async function askOnce(prompt, timeoutMs) {
    const ok = await startBrowser();
    if (!ok) throw makeError('UNAVAILABLE', state.reason || 'browser not available');

    try {
        return await roundTrip(state.context, prompt, timeoutMs);
    } catch (error) {
        if (error.code === 'SESSION_EXPIRED') {
            markUnavailable('session expired — re-run scripts/chatgpt-login.mjs, then update AI_CHATGPT_SESSION_JSON_B64 and restart');
            throw error;
        }
        if (error.code === 'BROWSER_CRASHED') await restartBrowser();
        if (!RETRYABLE.has(error.code)) throw error;

        logger.warn(`[chatgpt] ${error.code} — retrying once on a fresh page`);
        try {
            return await roundTrip(state.context, prompt, timeoutMs);
        } catch (retryError) {
            if (retryError.code === 'SESSION_EXPIRED') {
                markUnavailable('session expired — re-run scripts/chatgpt-login.mjs, then update AI_CHATGPT_SESSION_JSON_B64 and restart');
            }
            throw retryError;
        }
    }
}

// ── serial queue ─────────────────────────────────────────────────────────────

let chain = Promise.resolve();
let pending = 0;

function enqueue(task) {
    pending += 1;
    const run = chain.then(task, task);
    chain = run.then(() => {}, () => {});
    return run.finally(() => { pending -= 1; });
}

/**
 * Ask ChatGPT (web UI) a question. NEVER throws and NEVER returns undefined:
 * the result is always { ok, answer, durationMs, error }.
 */
export async function askChatGPT(prompt) {
    const started = Date.now();
    const failed = (error) => ({ ok: false, answer: '', durationMs: Date.now() - started, error });

    if (!envBool('AI_CHATGPT_BROWSER')) return failed('DISABLED');
    if (!sessionFilePathWithBootstrap()) return failed('NO_SESSION');
    if (pending >= CFG.queueCap()) {
        logger.warn(`[chatgpt] queue full (${pending}/${CFG.queueCap()}) — caller should fall back to Gemini`);
        return failed('QUEUE_FULL');
    }

    const timeoutMs = CFG.timeoutMs();
    try {
        const result = await enqueue(() => askOnce(prompt, timeoutMs));
        if (!result.ok) logger.warn(`[chatgpt] request failed: ${result.error}`);
        return result;
    } catch (error) {
        return failed(error.code || String(error?.message || error).slice(0, 120));
    }
}

// ── session warming ──────────────────────────────────────────────────────────

/** Opens chatgpt.com silently, verifies the composer and re-saves cookies. */
export async function warmSessionNow() {
    if (!envBool('AI_CHATGPT_BROWSER') || state.status === 'unavailable') return false;
    if (!(await startBrowser()) || !state.context) return false;

    const page = await state.context.newPage().catch(() => null);
    if (!page) return false;
    try {
        await page.goto(CHAT_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await page.waitForTimeout(3000);
        const composerVisible = await page.locator(SELECTORS.composer)
            .waitFor({ state: 'visible', timeout: 15000 }).then(() => true).catch(() => false);

        if (!composerVisible) {
            const expired = /^\/(auth|login)/.test(new URL(page.url()).pathname)
                || CHALLENGE_TITLE.test(await page.title());
            if (expired) markUnavailable('warming detected an expired session');
            else logger.warn('[chatgpt] warming: composer not visible (possible UI change)');
            return false;
        }

        const sessionFile = sessionFilePathWithBootstrap();
        if (sessionFile) {
            await state.context.storageState({ path: sessionFile }).catch(() => {});
        }
        logger.info('[chatgpt] session warmed OK');
        return true;
    } finally {
        await page.close().catch(() => {});
    }
}

function scheduleWarming() {
    if (state.warmingTimer) return;
    const intervalMs = CFG.warmHours() * 60 * 60 * 1000;
    state.warmingTimer = setInterval(() => {
        warmSessionNow().catch(() => {});
    }, intervalMs);
    if (typeof state.warmingTimer.unref === 'function') state.warmingTimer.unref();
}

/** For debugging/status embeds: current service state. */
export function getChatGPTStatus() {
    return {
        enabled: envBool('AI_CHATGPT_BROWSER'),
        status: state.status,
        reason: state.reason,
        pending,
    };
}

export default { chatGPTBrowserEnabled, askChatGPT, warmSessionNow, getChatGPTStatus };
