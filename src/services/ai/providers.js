// providers.js — the AI provider engine (major models).
//
// Ports everything that made the old aiService.js reliable and adds:
//   * provider SLOTS: company-level ids (gemini, kimi, nemotron-ultra, qwen,
//     nemotron, deepseek, muse, chatgpt) whose model id comes from
//     dashboard settings > env var > built-in default — swapping a model
//     inside a company is a one-field change and the 404 auto-heal still
//     discovers working ids at runtime;
//   * STREAMING (SSE) so answers paint progressively instead of appearing
//     after the whole generation;
//   * an external AbortSignal per attempt (used by the hedged race in
//     core.js to cancel losing providers);
//   * vision: Gemini can natively see attached images/videos;
//   * availability tracking with cooldowns for deterministic failures
//     (rejected key / no credit) so failed providers are skipped fast.
//
// Public model naming policy: user-facing surfaces only ever see the
// company label ("Kimi", "Gemini", "Nemotron"...) — never the exact model
// id. Exact ids appear in server logs only.

import dns from 'node:dns';
import { logger } from '../../utils/logger.js';
import { getAISettingsSync } from './settings.js';
import { chatGPTBrowserEnabled, askChatGPT } from '../chatgptBrowserService.js';
import { museEndpointForKey } from './museEndpoint.js';

// Some hosts (Google, Moonshot, NVIDIA…) resolve to IPv6 addresses that some
// container networks black-hole while their IPv4 works — the connect then
// hangs until the timeout and the request dies as "This operation was
// aborted". Preferring IPv4 DNS results avoids that whole class of hangs.
try { dns.setDefaultResultOrder('ipv4first'); } catch { /* very old Node */ }

const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai';
const GEMINI_NATIVE_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const GEMINI_DEFAULT_MODEL = 'gemini-flash-latest';
const NEMOTRON_BASE_URL = 'https://integrate.api.nvidia.com/v1';
const NEMOTRON_DEFAULT_MODEL = 'nvidia/nemotron-3.5-lightning-30b-a3b';
const NEMOTRON_DEFAULT_MAX_TOKENS = 16384;
const NEMOTRON_TEMPERATURE = 1;
const NEMOTRON_TOP_P = 0.95;
const NEMOTRON_DEFAULT_TIMEOUT_MS = 180000;
const KIMI_DEFAULT_MODEL = 'moonshotai/kimi-k3.1-pro';
const KIMI_DEFAULT_MAX_TOKENS = 16384;
const KIMI_DEFAULT_TIMEOUT_MS = 180000;
const NEMOTRON_ULTRA_DEFAULT_MODEL = 'nvidia/nemotron-3-ultra-550b-a55b';
const NEMOTRON_ULTRA_DEFAULT_MAX_TOKENS = 16384;
const NEMOTRON_ULTRA_DEFAULT_TIMEOUT_MS = 240000;
const QWEN_DEFAULT_MODEL = 'qwen/qwen4-35b-a3b';
const QWEN_DEFAULT_MAX_TOKENS = 1024;
const QWEN_TEMPERATURE = 0.5;
const QWEN_TOP_P = 1;
const QWEN_DEFAULT_TIMEOUT_MS = 120000;
const DEEPSEEK_BASE_URL = 'https://api.deepseek.com/v1';
const DEEPSEEK_DEFAULT_MODEL = 'deepseek-chat';
// Meta's Muse Ember — served by several OpenAI-compatible gateways (Meta's
// Model API, OpenCode Console, OpenRouter). The KEY SHAPE picks the host
// automatically (museEndpoint.js): "oc_sk_…" → OpenCode Console,
// "sk-or-…" → OpenRouter, anything else → api.meta.ai. Its key lives ONLY
// in MUSE_API_KEY / MUSE_EMBER_API_KEY and is never borrowed from
// NVIDIA_API_KEY, so Meta's key stays fully separate from Nvidia's. An
// explicit MUSE_BASE_URL / MUSE_MODEL still overrides the auto-route.
// "draw me a picture" prompts are answered by Gemini's image model
// (override with GEMINI_IMAGE_MODEL; AI_IMAGE_GEN=false turns the feature off).
const GEMINI_IMAGE_DEFAULT_MODEL = 'gemini-2.5-flash-image';
// Kimi keys come in two shapes: NVIDIA NIM keys ("nvapi-…") go to NIM, while
// Moonshot platform keys ("sk-…", platform.moonshot.ai) must go to Moonshot's
// OpenAI-compatible API — a Moonshot key sent to NIM (or vice versa) is a
// guaranteed 401. The key prefix decides the host automatically.
const MOONSHOT_BASE_URL = 'https://api.moonshot.ai/v1';
const MOONSHOT_DEFAULT_MODEL = 'kimi-latest';

// ---------------------------------------------------------------- prompts

const DEFAULT_SYSTEM_PROMPT = [
    'You are "{identity}", the server\'s AI assistant. Give accurate, well-structured and DETAILED answers.',
    '',
    'Answer style:',
    '- Be thorough: give the direct answer up front, then develop it — background, reasoning, details, differences of opinion, and practical notes where relevant.',
    '- Structure long answers with bold **section lead-ins**, short paragraphs (2-4 sentences), and "- " bullet lists for enumerations. Never use markdown headings (#, ##).',
    '- Bold the key phrases with **double asterisks** so the answer is easy to scan.',
    '- Put important quotes (verses, hadith, laws, documentation) in a blockquote paragraph starting with "> ".',
    '- Keep a neutral, respectful tone. Never invent quotes, names, numbers or URLs.',
    '- Never mention or guess the name of the user asking you, and never reveal internal model or routing details.',
    '',
    'Sources:',
    '- When you rely on a source, mention it inline like (Source: Ash-Sharh al-Mumti\', 13/182).',
    '- When Shamela library passages are provided with the question, ground your answer in them, and cite the book + volume/page inline. Only use a passage when it truly relates to the question.',
    '- End the reply with a citations block formatted EXACTLY like this:',
    '**Citations**',
    '[1] Site or book name – https://example.com/source',
    '[2] Site or book name – https://example.com/source',
    '- One entry per line, real URLs only. If there are no sources, omit the citations block entirely.',
].join('\n');

const CHATGPT_DEFAULT_STYLE = [
    'You are "{identity}", the server\'s AI assistant. Give accurate, well-structured and DETAILED answers.',
    '- Be thorough: give the direct answer up front, then develop it — background, reasoning, details, and practical notes where relevant.',
    '- Structure long answers with bold **section lead-ins**, short paragraphs (2-4 sentences), and "- " bullet lists for enumerations. Never use markdown headings (#, ##).',
    '- Bold the key phrases with **double asterisks** so the answer is easy to scan.',
    '- When Shamela library passages are provided with the question, ground your answer in them, and cite the book + volume/page inline like (Source: Ash-Sharh al-Mumti\', 13/182).',
    '- End the reply with a citations block formatted EXACTLY like this:',
    '**Citations**',
    '[1] Site or book name – https://example.com/source',
    '- One entry per line, real URLs only. If there are no sources, omit the citations block entirely.',
].join('\n');

const DETAILED_ANSWER_INSTRUCTION = String(process.env.AI_DETAILED_INSTRUCTION || '').trim()
    || 'IMPORTANT: All answers must be VERY DETAILED. Give the direct answer up front, then develop it fully — background, reasoning, step-by-step details, examples, differences of opinion and practical notes. Never reply with a short one-liner unless the user explicitly asks for brevity.';

const BREVITY_INSTRUCTION = 'Answer CONCISELY this time: the direct answer plus only the essential explanation — a few sentences, no long development.';

function identity() {
    const branding = getAISettingsSync().branding;
    return String(branding?.identity || "I'm Ahmed's puppet").replace(/"/g, '');
}

function baseSystemPrompt() {
    const custom = String(process.env.AI_SYSTEM_PROMPT || '').trim();
    if (custom) return custom;
    return DEFAULT_SYSTEM_PROMPT.replaceAll('{identity}', identity());
}

function backupSystemPrompt(envVar) {
    const custom = String(process.env[envVar] || '').trim();
    if (custom) return custom;
    return `${baseSystemPrompt()}\n\n${DETAILED_ANSWER_INSTRUCTION}`;
}

function withChatGPTStyle(prompt) {
    const style = String(process.env.AI_CHATGPT_SYSTEM_PROMPT || '').trim()
        || CHATGPT_DEFAULT_STYLE.replaceAll('{identity}', identity());
    const prefix = String(process.env.AI_CHATGPT_PROMPT_PREFIX || '').trim();
    return `${style}\n\n${prefix ? `${prefix}\n\n` : ''}${prompt}`;
}

export function chatgptStylePrompt(prompt) {
    return withChatGPTStyle(prompt);
}

// ---------------------------------------------------------------- keys

function cleanKey(raw) {
    let key = String(raw ?? '').replace(/\s+/g, '');
    const quoted = key.match(/^["'`](.*)["'`]$/);
    if (quoted) key = quoted[1];
    return key;
}

function maskKey(key) {
    const shown = String(key || '');
    return shown ? `${shown.slice(0, 6)}…${shown.slice(-4)} (len ${shown.length})` : '(empty)';
}

function geminiKey() {
    return cleanKey(process.env.GEMINI_API_KEY || '');
}

function nemotronKey() {
    return cleanKey(process.env.NVIDIA_API_KEY || '');
}

function kimiKey() {
    return cleanKey(process.env.KIMI_API_KEY || process.env.NVIDIA_API_KEY || '');
}

function qwenKey() {
    return cleanKey(process.env.QWEN_API_KEY || process.env.NVIDIA_API_KEY || '');
}

function deepseekKey() {
    return cleanKey(process.env.DEEPSEEK_API_KEY || '');
}

// Muse Ember's own key — MUSE_API_KEY with MUSE_EMBER_API_KEY as an alias.
// Deliberately NO NVIDIA_API_KEY fallback here: DeepSeek and Muse Ember keep
// their keys fully distinct from Nvidia's.
function museKey() {
    return cleanKey(process.env.MUSE_API_KEY || process.env.MUSE_EMBER_API_KEY || '');
}

function cleanModel(raw) {
    let model = String(raw ?? '').trim().replace(/\s+/g, '');
    const quoted = model.match(/^["'`](.*)["'`]$/);
    if (quoted) model = quoted[1];
    if (model.toLowerCase().startsWith('models/')) model = model.slice(7);
    if (!/^[A-Za-z0-9._\/-]+$/.test(model)) return null;
    if (!/^(gemini|gemma|learnlm)/i.test(model)) return null;
    return model;
}

// ---------------------------------------------------------------- thinking

const THINK_OPEN = '\u003cthink\u003e';
const THINK_CLOSE = '\u003c/think\u003e';
const THINK_BLOCK_RE = /\u003cthink\u003e[\s\S]*?\u003c\/think\u003e/gi;

/** Remove closed and trailing-unclosed reasoning blocks from a final answer. */
export function stripThinking(text) {
    return String(text || '')
        .replace(THINK_BLOCK_RE, '')
        .replace(/^\s*\u003cthink\u003e[\s\S]*$/i, '')
        .trim();
}

/**
 * What may be painted while a STREAM is still running: closed think blocks
 * are removed; an unclosed block hides everything after its opener (the
 * model is still reasoning). Never throws.
 */
export function visibleStreamPortion(buffer) {
    try {
        let text = String(buffer || '').replace(THINK_BLOCK_RE, '');
        const open = text.lastIndexOf(THINK_OPEN);
        if (open !== -1) {
            const before = text.slice(0, open).trim();
            return before ? `${before}\n\n-# …` : '';
        }
        return text.trim();
    } catch {
        return '';
    }
}

function extractMessageText(data) {
    const choice = data?.choices?.[0];
    const message = choice?.message;
    if (!message) return { answer: '', finishReason: choice?.finish_reason || null };
    const answer = stripThinking(message.content) || stripThinking(message.reasoning_content);
    return { answer, finishReason: choice?.finish_reason || null };
}

// ---------------------------------------------------------------- configs
// Model precedence per slot: dashboard settings > env var > default, so no
// provider is hard-attached to one specific model version.

function slotSettings(id) {
    return getAISettingsSync().providers?.[id] || {};
}

function pickModel(id, envValue, fallback) {
    const fromSettings = String(slotSettings(id).model || '').trim();
    if (fromSettings) return fromSettings;
    if (id === 'gemini') return cleanModel(envValue) || fallback;
    const env = String(envValue || '').trim();
    return env || fallback;
}

function pickTimeout(id, envValue, fallback) {
    const fromSettings = Number(slotSettings(id).timeoutMs || 0);
    if (fromSettings > 0) return fromSettings;
    const env = Number(envValue || 0);
    return env > 0 ? env : fallback;
}

function applyCallOptions(cfg, opts) {
    const next = { ...cfg };
    if (Number.isFinite(opts?.tokenBonus) && opts.tokenBonus > 0) {
        next.maxTokens = Number(cfg.maxTokens) + Math.round(opts.tokenBonus);
    }
    if (opts?.systemSuffix) {
        next.systemPrompt = `${cfg.systemPrompt}\n\n${opts.systemSuffix}`;
    }
    if (opts?.systemPrompt) {
        next.systemPrompt = opts.systemPrompt;
    }
    return next;
}

export function aiConfig() {
    return {
        apiKey: geminiKey(),
        provider: 'gemini',
        baseUrl: GEMINI_BASE_URL,
        model: pickModel('gemini', process.env.AI_MODEL, GEMINI_DEFAULT_MODEL),
        systemPrompt: process.env.AI_SYSTEM_PROMPT || baseSystemPrompt(),
        maxTokens: Number(process.env.AI_MAX_TOKENS || 2000),
        timeoutMs: pickTimeout('gemini', process.env.AI_TIMEOUT_MS, 120000),
    };
}

function nemotronConfig() {
    const enableThinking = String(process.env.NVIDIA_ENABLE_THINKING ?? 'true').toLowerCase() !== 'false';
    const maxTokens = Number(process.env.NVIDIA_MAX_TOKENS || NEMOTRON_DEFAULT_MAX_TOKENS);
    const reasoningBudget = Number(process.env.NVIDIA_REASONING_BUDGET || maxTokens);
    const extraBody = { chat_template_kwargs: { enable_thinking: enableThinking } };
    if (enableThinking && Number.isFinite(reasoningBudget) && reasoningBudget > 0) {
        extraBody.reasoning_budget = reasoningBudget;
    }
    return {
        apiKey: nemotronKey(),
        provider: 'nemotron',
        baseUrl: String(process.env.NVIDIA_BASE_URL || NEMOTRON_BASE_URL).replace(/\/+$/, ''),
        model: pickModel('nemotron', process.env.NVIDIA_MODEL, NEMOTRON_DEFAULT_MODEL),
        systemPrompt: backupSystemPrompt('NVIDIA_SYSTEM_PROMPT'),
        maxTokens,
        timeoutMs: pickTimeout('nemotron', process.env.NVIDIA_TIMEOUT_MS, NEMOTRON_DEFAULT_TIMEOUT_MS),
        temperature: Number(process.env.NVIDIA_TEMPERATURE || NEMOTRON_TEMPERATURE),
        topP: Number(process.env.NVIDIA_TOP_P || NEMOTRON_TOP_P),
        extraBody,
        maxTokensEnv: 'NVIDIA_MAX_TOKENS',
    };
}

function kimiBaseUrl() {
    const envBase = String(process.env.KIMI_BASE_URL || '').trim().replace(/\/+$/, '');
    if (envBase) return envBase;
    return kimiKey().startsWith('sk-') ? MOONSHOT_BASE_URL : NEMOTRON_BASE_URL;
}

function kimiConfig() {
    const baseUrl = kimiBaseUrl();
    // Moonshot's OpenAI-compatible API rejects NIM's thinking extras
    // (seed / reasoning_effort) — only send those to NVIDIA NIM.
    const isMoonshot = baseUrl === MOONSHOT_BASE_URL;
    const extraBody = {};
    if (!isMoonshot) {
        const seed = Number(process.env.KIMI_SEED ?? 0);
        if (Number.isFinite(seed)) extraBody.seed = seed;
        extraBody.reasoning_effort = String(process.env.KIMI_REASONING_EFFORT || 'low').trim() || 'low';
    }
    return {
        apiKey: kimiKey(),
        provider: 'kimi',
        baseUrl,
        model: pickModel('kimi', process.env.KIMI_MODEL, isMoonshot ? MOONSHOT_DEFAULT_MODEL : KIMI_DEFAULT_MODEL),
        systemPrompt: backupSystemPrompt('KIMI_SYSTEM_PROMPT'),
        maxTokens: Number(process.env.KIMI_MAX_TOKENS || KIMI_DEFAULT_MAX_TOKENS),
        timeoutMs: pickTimeout('kimi', process.env.KIMI_TIMEOUT_MS, KIMI_DEFAULT_TIMEOUT_MS),
        extraBody,
        maxTokensEnv: 'KIMI_MAX_TOKENS',
    };
}

function nemotronUltraConfig() {
    const enableThinking = String(process.env.NVIDIA_ENABLE_THINKING ?? 'true').toLowerCase() !== 'false';
    return {
        apiKey: nemotronKey(),
        provider: 'nemotron-ultra',
        baseUrl: String(process.env.NVIDIA_BASE_URL || NEMOTRON_BASE_URL).replace(/\/+$/, ''),
        model: pickModel('nemotron-ultra', process.env.NVIDIA_ULTRA_MODEL, NEMOTRON_ULTRA_DEFAULT_MODEL),
        systemPrompt: backupSystemPrompt('NVIDIA_SYSTEM_PROMPT'),
        maxTokens: Number(process.env.NVIDIA_ULTRA_MAX_TOKENS || NEMOTRON_ULTRA_DEFAULT_MAX_TOKENS),
        timeoutMs: pickTimeout('nemotron-ultra', process.env.NVIDIA_ULTRA_TIMEOUT_MS, NEMOTRON_ULTRA_DEFAULT_TIMEOUT_MS),
        temperature: Number(process.env.NVIDIA_ULTRA_TEMPERATURE || NEMOTRON_TEMPERATURE),
        topP: Number(process.env.NVIDIA_ULTRA_TOP_P || NEMOTRON_TOP_P),
        extraBody: { chat_template_kwargs: { enable_thinking: enableThinking } },
        maxTokensEnv: 'NVIDIA_ULTRA_MAX_TOKENS',
    };
}

function qwenConfig() {
    const enableThinking = String(process.env.QWEN_ENABLE_THINKING ?? 'true').toLowerCase() !== 'false';
    return {
        apiKey: qwenKey(),
        provider: 'qwen',
        baseUrl: String(process.env.QWEN_BASE_URL || NEMOTRON_BASE_URL).replace(/\/+$/, ''),
        model: pickModel('qwen', process.env.QWEN_MODEL, QWEN_DEFAULT_MODEL),
        systemPrompt: backupSystemPrompt('QWEN_SYSTEM_PROMPT'),
        maxTokens: Number(process.env.QWEN_MAX_TOKENS || QWEN_DEFAULT_MAX_TOKENS),
        timeoutMs: pickTimeout('qwen', process.env.QWEN_TIMEOUT_MS, QWEN_DEFAULT_TIMEOUT_MS),
        temperature: Number(process.env.QWEN_TEMPERATURE || QWEN_TEMPERATURE),
        topP: Number(process.env.QWEN_TOP_P || QWEN_TOP_P),
        extraBody: { chat_template_kwargs: { enable_thinking: enableThinking } },
        maxTokensEnv: 'QWEN_MAX_TOKENS',
    };
}

function deepseekConfig() {
    return {
        apiKey: deepseekKey(),
        provider: 'deepseek',
        baseUrl: String(process.env.DEEPSEEK_BASE_URL || DEEPSEEK_BASE_URL).replace(/\/+$/, ''),
        model: pickModel('deepseek', process.env.DEEPSEEK_MODEL, DEEPSEEK_DEFAULT_MODEL),
        systemPrompt: backupSystemPrompt('DEEPSEEK_SYSTEM_PROMPT'),
        maxTokens: Number(process.env.DEEPSEEK_MAX_TOKENS || process.env.AI_MAX_TOKENS || 2000),
        timeoutMs: pickTimeout('deepseek', process.env.DEEPSEEK_TIMEOUT_MS || process.env.AI_TIMEOUT_MS, 90000),
        maxTokensEnv: 'DEEPSEEK_MAX_TOKENS',
    };
}

function museConfig() {
    const envBase = process.env.MUSE_BASE_URL || '';
    const envModel = process.env.MUSE_MODEL || '';
    const routed = museEndpointForKey(museKey(), envBase, envModel);
    return {
        apiKey: museKey(),
        provider: 'muse',
        baseUrl: routed.baseUrl,
        model: pickModel('muse', envModel, routed.model),
        gateway: routed.gateway,
        systemPrompt: backupSystemPrompt('MUSE_SYSTEM_PROMPT'),
        maxTokens: Number(process.env.MUSE_MAX_TOKENS || process.env.AI_MAX_TOKENS || 2000),
        timeoutMs: pickTimeout('muse', process.env.MUSE_TIMEOUT_MS || process.env.AI_TIMEOUT_MS, 90000),
        maxTokensEnv: 'MUSE_MAX_TOKENS',
    };
}

// ---------------------------------------------------------------- transport

// Hang guards. A fixed total timeout kills two healthy cases: a provider
// that needs longer to ACCEPT a request than to answer it, and a stream
// that simply needs more time than AI_TIMEOUT_MS to finish a long answer.
// The guard below instead aborts on (a) no response HEADERS within a short
// cap and (b) a stream silent longer than its idle cap — and translates the
// abort into a clear, phase-specific error instead of the naked
// "This operation was aborted". An abort caused by the hedged race (the
// external signal) is never translated: losers stay silent.
const FIRST_BYTE_CAP_MS = 30000;   // no response headers at all → fail fast
const STREAM_IDLE_CAP_MS = 75000;  // stream stopped sending data → abort

function makeRequestGuard(externalSignal, label) {
    const controller = new AbortController();
    let phase = 'headers';
    let phaseStartedAt = Date.now();
    let timer = null;
    let timeoutError = null;

    const externallyAborted = () => Boolean(externalSignal?.aborted);

    const arm = (ms) => {
        clearTimeout(timer);
        timer = setTimeout(() => {
            const seconds = Math.max(1, Math.round((Date.now() - phaseStartedAt) / 1000));
            timeoutError = new Error(
                phase === 'headers'
                    ? `${label}: no response after ${seconds}s — the server never accepted the request (network blocked, DNS failure, or the provider is down).`
                    : `${label}: the response ${phase === 'stream' ? 'stream stopped sending data' : 'stalled'} and was aborted after ${seconds}s of silence.`,
            );
            timeoutError.isTimeout = true;
            controller.abort();
        }, Math.max(1000, ms));
    };

    if (externalSignal) {
        if (externalSignal.aborted) controller.abort();
        else externalSignal.addEventListener('abort', () => controller.abort(), { once: true });
    }

    return {
        controller,
        /** Re-arm the guard for a new phase ('headers' | 'body' | 'stream'). */
        phase(name, ms) {
            phase = name;
            phaseStartedAt = Date.now();
            arm(ms);
        },
        cleanup: () => clearTimeout(timer),
        externallyAborted,
        timeoutError: () => timeoutError,
    };
}

/** Own-guard abort → clear timeout error; external abort (race loser) → untouched AbortError. */
function translateAbort(error, guard) {
    if (guard.externallyAborted()) return error;
    return guard.timeoutError() || (() => {
        const aborted = new Error('The request was aborted.');
        aborted.isTimeout = true;
        return aborted;
    })();
}

function buildBody(cfg, prompt) {
    const body = {
        model: cfg.model,
        max_tokens: cfg.maxTokens,
        messages: [
            { role: 'system', content: cfg.systemPrompt },
            { role: 'user', content: prompt },
        ],
    };
    if (Number.isFinite(cfg.temperature)) body.temperature = cfg.temperature;
    if (Number.isFinite(cfg.topP)) body.top_p = cfg.topP;
    if (cfg.extraBody && typeof cfg.extraBody === 'object') Object.assign(body, cfg.extraBody);
    return body;
}

function linkedController(timeoutMs, externalSignal) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1000, Number(timeoutMs) || 60000));
    if (externalSignal) {
        if (externalSignal.aborted) controller.abort();
        else externalSignal.addEventListener('abort', () => controller.abort(), { once: true });
    }
    return { controller, cleanup: () => clearTimeout(timer) };
}

async function errorFromResponse(response, label) {
    let detail = '';
    try {
        const raw = await response.text();
        try {
            const parsed = JSON.parse(raw);
            detail = parsed?.error?.message || (Array.isArray(parsed) ? parsed[0]?.error?.message : '') || JSON.stringify(parsed).slice(0, 300);
        } catch {
            detail = raw.slice(0, 300);
        }
    } catch {
        // keep detail empty
    }
    const error = new Error(`${label} API returned ${response.status}${detail ? `: ${detail}` : ''}`);
    error.statusCode = response.status;
    error.detail = detail || '';
    if (response.status === 429) {
        const retryAfter = response.headers.get('retry-after');
        const seconds = retryAfter && !Number.isNaN(Number(retryAfter)) ? Number(retryAfter) : null;
        error.retryAfterMs = seconds === null ? null : Math.min(60000, Math.max(500, seconds * 1000));
    }
    return error;
}

/** Non-streaming OpenAI-compatible chat completion. Throws on failure. */
async function requestChat(cfg, prompt, label, opts = {}) {
    const guard = makeRequestGuard(opts.signal, label);
    const total = Math.max(1000, Number(cfg.timeoutMs) || 60000);
    try {
        guard.phase('headers', Math.min(total, FIRST_BYTE_CAP_MS));
        const response = await fetch(`${cfg.baseUrl}/chat/completions`, {
            method: 'POST',
            signal: guard.controller.signal,
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
            body: JSON.stringify(buildBody(cfg, prompt)),
        });
        guard.phase('body', total);
        if (!response.ok) throw await errorFromResponse(response, label);
        const data = await response.json();
        const { answer, finishReason } = extractMessageText(data);
        if (!answer) {
            const starved = finishReason === 'length';
            const hint = starved
                ? ` — finish_reason=length: the max_tokens budget was too small (thinking models spend it on hidden reasoning first). Raise ${cfg.maxTokensEnv || "this provider's max-tokens variable"} in Railway → Variables.`
                : '';
            throw new Error(`${label} returned an empty answer${hint}.`);
        }
        return answer;
    } catch (error) {
        if (error?.name === 'AbortError' || error?.code === 'ABORT_ERR') throw translateAbort(error, guard);
        throw error;
    } finally {
        guard.cleanup();
    }
}

/**
 * Streaming OpenAI-compatible chat completion. Calls
 * `opts.onVisible(visibleTextSoFar)` after every delta (the caller
 * throttles painting). Returns the final answer with thinking stripped.
 */
async function requestChatStream(cfg, prompt, label, opts = {}) {
    const guard = makeRequestGuard(opts.signal, label);
    const total = Math.max(1000, Number(cfg.timeoutMs) || 60000);
    const idleCap = Math.min(total, STREAM_IDLE_CAP_MS);
    try {
        guard.phase('headers', Math.min(total, FIRST_BYTE_CAP_MS));
        const body = { ...buildBody(cfg, prompt), stream: true };
        const response = await fetch(`${cfg.baseUrl}/chat/completions`, {
            method: 'POST',
            signal: guard.controller.signal,
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
            body: JSON.stringify(body),
        });
        guard.phase('body', total);
        if (!response.ok) throw await errorFromResponse(response, label);
        if (!response.body?.getReader) {
            // Transport without a readable stream — degrade gracefully.
            const data = await response.json();
            const { answer } = extractMessageText(data);
            if (!answer) throw new Error(`${label} returned an empty answer.`);
            opts.onVisible?.(answer);
            return answer;
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let sseBuffer = '';
        let content = '';
        let reasoning = '';
        let finishReason = null;

        const handleEvent = (payload) => {
            let evt;
            try {
                evt = JSON.parse(payload);
            } catch {
                return;
            }
            const choice = evt?.choices?.[0];
            if (!choice) return;
            if (choice.finish_reason) finishReason = choice.finish_reason;
            const delta = choice.delta || {};
            let changed = false;
            if (typeof delta.content === 'string' && delta.content) {
                content += delta.content;
                const visible = visibleStreamPortion(content);
                if (visible) opts.__streamPainted = true;
                changed = true;
            }
            if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
                reasoning += delta.reasoning_content;
            }
            if (changed) opts.onVisible?.(visibleStreamPortion(content));
        };

        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            // The stream just proved it is alive — restart the idle window,
            // so a long but healthy generation is never killed mid-answer.
            guard.phase('stream', idleCap);
            sseBuffer += decoder.decode(value, { stream: true });
            let newline;
            while ((newline = sseBuffer.indexOf('\n')) !== -1) {
                const line = sseBuffer.slice(0, newline).replace(/\r$/, '');
                sseBuffer = sseBuffer.slice(newline + 1);
                if (!line.startsWith('data:')) continue;
                const payload = line.slice(5).trim();
                if (!payload || payload === '[DONE]') continue;
                handleEvent(payload);
            }
        }

        const answer = stripThinking(content) || stripThinking(reasoning);
        if (!answer) {
            const starved = finishReason === 'length';
            const hint = starved
                ? ` — finish_reason=length: the max_tokens budget was too small. Raise ${cfg.maxTokensEnv || "this provider's max-tokens variable"}.`
                : '';
            throw new Error(`${label} returned an empty answer${hint}.`);
        }
        return answer;
    } catch (error) {
        if (error?.name === 'AbortError' || error?.code === 'ABORT_ERR') throw translateAbort(error, guard);
        throw error;
    } finally {
        guard.cleanup();
    }
}

async function askWithMode(cfg, prompt, label, opts) {
    // AI_STREAM=false disables provider streaming entirely (e.g. when a
    // network stalls on SSE) — answers then arrive in one piece.
    const wantsStream = Boolean(opts?.onVisible)
        && String(process.env.AI_STREAM ?? 'true').trim().toLowerCase() !== 'false';
    if (wantsStream) {
        try {
            return await requestChatStream(cfg, prompt, label, opts);
        } catch (error) {
            // Never retry when content was already painted (would duplicate
            // the answer) or when the caller aborted us (hedged race loser).
            if (opts?.__streamPainted) throw error;
            if (error?.name === 'AbortError' || opts?.signal?.aborted) throw error;
            // Streams can fail on providers/gateways that reject SSE — retry
            // once without streaming before giving up on the provider.
            logger.debug(`[ai] ${label} stream failed (${error?.message}); retrying without streaming`);
            return requestChat(cfg, prompt, label, opts);
        }
    }
    return requestChat(cfg, prompt, label, opts);
}

// ---------------------------------------------------------------- auto-heal

const NON_CHAT_MODEL = /(embedding|embed$|imagen|-image|nano.?banana|tts|veo|lyria|aqa$|live|robotics|computer-use|guard|moderation|learnlm|robotics|distil|grammarly)/i;

function versionOf(id) {
    const match = String(id).match(/(\d+(?:\.\d+)?)/g);
    if (!match) return [0, 0];
    return match.map(Number).slice(0, 3);
}

function newer(a, b) {
    for (let i = 0; i < 3; i += 1) {
        const av = a[i] ?? 0;
        const bv = b[i] ?? 0;
        if (av !== bv) return av > bv;
    }
    return false;
}

export function pickBestModel(ids) {
    const clean = [...new Set((ids || []).map((id) => String(id || '').replace(/^models\//, '').trim()).filter(Boolean))]
        .filter((id) => /^gemini/i.test(id))
        .filter((id) => !NON_CHAT_MODEL.test(id));
    if (!clean.length) return null;

    const flashLatest = clean.find((id) => /^gemini-flash-latest$/i.test(id));
    if (flashLatest) return flashLatest;

    const flash = clean.filter((id) => /flash/i.test(id) && !/lite/i.test(id));
    const flashLite = clean.filter((id) => /flash/i.test(id) && /lite/i.test(id));
    const others = clean.filter((id) => !/flash/i.test(id));
    const bestVersioned = (list) => list.reduce((best, id) => (newer(versionOf(id), versionOf(best)) ? id : best), list[0]);

    if (flash.length) return bestVersioned(flash);
    if (flashLite.length) return bestVersioned(flashLite);
    if (others.length) return bestVersioned(others);
    return null;
}

let discoveredModelCache = null;

async function discoverModel(cfg) {
    try {
        const response = await fetch(`${cfg.baseUrl}/models`, {
            headers: { Authorization: `Bearer ${cfg.apiKey}` },
            signal: AbortSignal.timeout(cfg.timeoutMs),
        });
        if (!response.ok) return null;
        const body = await response.json();
        const list = Array.isArray(body) ? body : body?.data;
        if (!Array.isArray(list)) return null;
        return pickBestModel(list.map((m) => m?.id).filter(Boolean));
    } catch {
        return null;
    }
}

const nimModelCaches = {};

async function discoverNimModel(cfg, preferPattern) {
    try {
        const response = await fetch(`${cfg.baseUrl}/models`, {
            headers: { Authorization: `Bearer ${cfg.apiKey}` },
            signal: AbortSignal.timeout(15000),
        });
        if (!response.ok) return null;
        const body = await response.json();
        const list = Array.isArray(body) ? body : body?.data;
        if (!Array.isArray(list)) return null;
        const ids = list.map((m) => m?.id).filter(Boolean);
        let pool = ids.filter((id) => preferPattern.test(id) && !NON_CHAT_MODEL.test(id));
        if (!pool.length && /nemotron/i.test(preferPattern.source)) {
            pool = ids.filter((id) => /^nvidia\//i.test(id));
        }
        if (!pool.length) return null;
        return pool.reduce((best, id) => (newer(versionOf(id), versionOf(best)) ? id : best), pool[0]);
    } catch {
        return null;
    }
}

// ---------------------------------------------------------------- askers

/** Ask Gemini (text). Throws on failure. `opts.onVisible` enables streaming. */
export async function askAI(question, opts = {}) {
    let cfg = aiConfig();
    cfg = applyCallOptions(cfg, opts);
    if (!cfg.apiKey) {
        throw new Error('Missing GEMINI_API_KEY. Get a free key at https://aistudio.google.com/apikey, add it in Railway → Variables, then restart.');
    }
    if (typeof fetch !== 'function') throw new Error('This Node.js version has no fetch(). Deploy on Node 18+.');
    if (discoveredModelCache) cfg.model = discoveredModelCache;

    const MAX_429_RETRIES = Number(process.env.AI_429_RETRIES || 3);
    let fourTwoNines = 0;
    let modelRecovered = false;

    for (;;) {
        try {
            return await askWithMode(cfg, question, 'Gemini', opts);
        } catch (error) {
            if (error.statusCode === 429 && fourTwoNines < MAX_429_RETRIES) {
                fourTwoNines += 1;
                const waitMs = error.retryAfterMs ?? 2000 * fourTwoNines;
                logger.warn(`Gemini rate limited (429); retry ${fourTwoNines}/${MAX_429_RETRIES} in ${waitMs}ms`);
                await new Promise((resolve) => setTimeout(resolve, waitMs));
                continue;
            }
            if (error.statusCode === 401 || error.statusCode === 403) {
                const friendly = new Error(
                    `The Gemini API rejected the key (sent: ${maskKey(cfg.apiKey)}). Check GEMINI_API_KEY in Railway → Variables, then restart.`,
                );
                friendly.statusCode = error.statusCode;
                throw friendly;
            }
            const badModel = error.statusCode === 404
                || (error.statusCode === 400 && /unexpected model name format/i.test(error.detail || ''));
            if (badModel && !modelRecovered) {
                modelRecovered = true;
                const best = await discoverModel(cfg);
                if (best && best !== cfg.model) {
                    discoveredModelCache = best;
                    logger.warn(`Gemini rejected model "${cfg.model}". Switching to "${best}" (discovered from the API).`);
                    cfg.model = best;
                    continue;
                }
                if (best) discoveredModelCache = best;
                const friendly = new Error(
                    `The Gemini API refused model "${cfg.model}" and no usable model was discovered. Set AI_MODEL to a current model name, then restart.`,
                );
                friendly.statusCode = 404;
                throw friendly;
            }
            if (error.statusCode === 400 && /api key/i.test(error.detail || '')) {
                const friendly = new Error(
                    `Gemini rejected the key (400: ${error.detail}). Check GEMINI_API_KEY in Railway → Variables — it must start with "AIza" — then restart.`,
                );
                friendly.statusCode = 400;
                throw friendly;
            }
            if (error.statusCode === 429) {
                const friendly = new Error(
                    `Gemini is rate-limited (429). Free-tier quotas reset on their own — wait a few minutes, or add another free Gemini key. (${error.message})`,
                );
                friendly.statusCode = 429;
                throw friendly;
            }
            throw error;
        }
    }
}

/**
 * Ask Gemini natively WITH attachments (images / small videos) using
 * inline_data — the OpenAI-compat layer only accepts text. Same 429 retry
 * and 404 auto-heal as the text path.
 */
export async function askGeminiVision(question, attachments, opts = {}) {
    let cfg = aiConfig();
    cfg = applyCallOptions(cfg, opts);
    if (!cfg.apiKey) {
        throw new Error('Missing GEMINI_API_KEY. Get a free key at https://aistudio.google.com/apikey, add it in Railway → Variables, then restart.');
    }
    if (discoveredModelCache) cfg.model = discoveredModelCache;

    const MAX_429_RETRIES = Number(process.env.AI_429_RETRIES || 3);
    let fourTwoNines = 0;
    let modelRecovered = false;

    const call = async () => {
        const { controller, cleanup } = linkedController(cfg.timeoutMs, opts.signal);
        try {
            const parts = [{ text: String(question || '') }];
            for (const att of attachments || []) {
                parts.push({ inline_data: { mime_type: att.mimeType, data: att.base64 } });
            }
            const body = {
                system_instruction: { parts: [{ text: cfg.systemPrompt }] },
                contents: [{ role: 'user', parts }],
                generationConfig: { maxOutputTokens: cfg.maxTokens },
            };
            const response = await fetch(`${GEMINI_NATIVE_BASE}/models/${encodeURIComponent(cfg.model)}:generateContent`, {
                method: 'POST',
                signal: controller.signal,
                headers: { 'Content-Type': 'application/json', 'x-goog-api-key': cfg.apiKey },
                body: JSON.stringify(body),
            });
            if (!response.ok) throw await errorFromResponse(response, 'Gemini');
            const data = await response.json();
            const candidate = data?.candidates?.[0];
            const text = (candidate?.content?.parts || []).map((p) => p?.text || '').join('');
            const answer = stripThinking(text);
            if (!answer) {
                const starved = candidate?.finishReason === 'MAX_TOKENS';
                throw new Error(starved
                    ? 'Gemini returned an empty answer — the max_tokens budget was too small. Raise AI_MAX_TOKENS.'
                    : 'Gemini returned an empty answer.');
            }
            opts.onVisible?.(answer);
            return answer;
        } finally {
            cleanup();
        }
    };

    for (;;) {
        try {
            return await call();
        } catch (error) {
            if (error.statusCode === 429 && fourTwoNines < MAX_429_RETRIES) {
                fourTwoNines += 1;
                const waitMs = error.retryAfterMs ?? 2000 * fourTwoNines;
                await new Promise((resolve) => setTimeout(resolve, waitMs));
                continue;
            }
            const badModel = error.statusCode === 404
                || (error.statusCode === 400 && /unexpected model name format/i.test(error.detail || ''));
            if (badModel && !modelRecovered) {
                modelRecovered = true;
                const best = await discoverModel(cfg);
                if (best && best !== cfg.model) {
                    discoveredModelCache = best;
                    cfg.model = best;
                    continue;
                }
                if (best) discoveredModelCache = best;
                const friendly = new Error('The Gemini API refused the vision model. Set AI_MODEL to a current multimodal model name, then restart.');
                friendly.statusCode = 404;
                throw friendly;
            }
            if (error.statusCode === 400 && /api key/i.test(error.detail || '')) {
                const friendly = new Error(
                    `Gemini rejected the key (400: ${error.detail}). Check GEMINI_API_KEY in Railway → Variables — it must start with "AIza" — then restart.`,
                );
                friendly.statusCode = 400;
                throw friendly;
            }
            throw error;
        }
    }
}

/**
 * "draw ..." answers: generate an image with Gemini's image model and
 * return { text, images: [{ buffer, mimeType }] }. Throws on failure —
 * the caller falls back to the normal text answer (same key, same
 * 429/auto-heal spirit but simpler: image gen is a best-effort bonus).
 */
export async function askGeminiImage(question, opts = {}) {
    const cfg = aiConfig();
    if (!cfg.apiKey) throw new Error('Missing GEMINI_API_KEY.');
    const model = String(process.env.GEMINI_IMAGE_MODEL || GEMINI_IMAGE_DEFAULT_MODEL).trim() || GEMINI_IMAGE_DEFAULT_MODEL;
    const { controller, cleanup } = linkedController(Math.max(cfg.timeoutMs, 120000), opts.signal);
    try {
        const body = {
            contents: [{ role: 'user', parts: [{ text: String(question || '') }] }],
            generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
        };
        const response = await fetch(`${GEMINI_NATIVE_BASE}/models/${encodeURIComponent(model)}:generateContent`, {
            method: 'POST',
            signal: controller.signal,
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': cfg.apiKey },
            body: JSON.stringify(body),
        });
        if (!response.ok) throw await errorFromResponse(response, 'Gemini image');
        const data = await response.json();
        const parts = data?.candidates?.[0]?.content?.parts || [];
        const images = [];
        let text = '';
        for (const part of parts) {
            const inline = part?.inlineData || part?.inline_data;
            if (inline?.data) {
                images.push({
                    buffer: Buffer.from(String(inline.data), 'base64'),
                    mimeType: String(inline.mimeType || inline.mime_type || 'image/png'),
                });
            } else if (typeof part?.text === 'string' && part.text) {
                text += part.text;
            }
        }
        if (!images.length) {
            const hint = stripThinking(text) ? ' — the model replied with text only.' : '';
            throw new Error(`Gemini image returned no image${hint}`);
        }
        return { text: stripThinking(text), images };
    } finally {
        cleanup();
    }
}

async function askNimProvider(question, baseCfg, opts, meta) {
    const { label, preferPattern, cacheName, modelEnv, keyEnv, keyHint, friendlyKey } = meta;
    let cfg = applyCallOptions(baseCfg, opts);
    if (!cfg.apiKey) {
        throw new Error(`Missing ${keyEnv}. ${keyHint}`);
    }
    nimModelCaches[cacheName] ??= null;
    if (nimModelCaches[cacheName]) cfg.model = nimModelCaches[cacheName];

    const MAX_429_RETRIES = Number(process.env.AI_429_RETRIES || 3);
    let fourTwoNines = 0;
    let modelRecovered = false;
    let minimalTried = false;
    for (;;) {
        try {
            return await askWithMode(cfg, question, label, opts);
        } catch (error) {
            if (error.statusCode === 429 && fourTwoNines < MAX_429_RETRIES) {
                fourTwoNines += 1;
                const waitMs = error.retryAfterMs ?? 2000 * fourTwoNines;
                logger.warn(`${label} rate limited (429); retry ${fourTwoNines}/${MAX_429_RETRIES} in ${waitMs}ms`);
                await new Promise((resolve) => setTimeout(resolve, waitMs));
                continue;
            }
            if (error.statusCode === 401 || error.statusCode === 403) {
                const friendly = new Error(
                    `${friendlyKey || label} rejected the key (sent: ${maskKey(cfg.apiKey)}). Check ${keyEnv} in Railway → Variables — NVIDIA NIM keys start with "nvapi-", Moonshot keys with "sk-" — then restart.`,
                );
                friendly.statusCode = error.statusCode;
                throw friendly;
            }
            // Some OpenAI-compatible gateways reject NIM's thinking extras
            // (seed / reasoning_effort / chat_template_kwargs) with a 400.
            // Retry once with a minimal body before giving up on the provider.
            const hasExtras = Boolean(
                (cfg.extraBody && Object.keys(cfg.extraBody).length)
                || Number.isFinite(cfg.temperature) || Number.isFinite(cfg.topP),
            );
            if (error.statusCode === 400 && !minimalTried && hasExtras) {
                minimalTried = true;
                logger.warn(`${label} rejected extra request fields (400); retrying once with a minimal body`);
                cfg = { ...cfg, extraBody: undefined, temperature: undefined, topP: undefined };
                continue;
            }
            if (error.statusCode === 404 && !modelRecovered) {
                modelRecovered = true;
                const best = await discoverNimModel(cfg, preferPattern);
                if (best && best !== cfg.model) {
                    nimModelCaches[cacheName] = best;
                    logger.warn(`${label} refused model "${cfg.model}" (404). Switching to "${best}" (discovered from the API).`);
                    cfg.model = best;
                    continue;
                }
                const friendly = new Error(`${label} refused its model (404). Set ${modelEnv} in Railway → Variables to a current model id, then restart.`);
                friendly.statusCode = 404;
                throw friendly;
            }
            if (error.statusCode === 429) {
                const friendly = new Error(
                    `${friendlyKey || label} is rate-limited (429). Free tiers reset on their own — wait a few minutes and try again. (${error.message})`,
                );
                friendly.statusCode = 429;
                throw friendly;
            }
            throw error;
        }
    }
}

export function askKimi(question, opts = {}) {
    return askNimProvider(question, kimiConfig(), opts, {
        label: 'Kimi',
        preferPattern: /kimi/i,
        cacheName: 'kimi',
        modelEnv: 'KIMI_MODEL',
        keyEnv: 'KIMI_API_KEY',
        keyHint: 'NVIDIA NIM keys ("nvapi-…", build.nvidia.com) and Moonshot keys ("sk-…", platform.moonshot.ai) both work — each is sent to its own API automatically. Add it in Railway → Variables, then restart.',
    });
}

export function askNemotronUltra(question, opts = {}) {
    return askNimProvider(question, nemotronUltraConfig(), opts, {
        label: 'Nemotron Ultra',
        preferPattern: /nemotron/i,
        cacheName: 'nemotron-ultra',
        modelEnv: 'NVIDIA_ULTRA_MODEL',
        keyEnv: 'NVIDIA_API_KEY',
        keyHint: 'Get a free key at https://build.nvidia.com, add it in Railway → Variables, then restart.',
    });
}

export function askQwen(question, opts = {}) {
    return askNimProvider(question, qwenConfig(), opts, {
        label: 'Qwen',
        preferPattern: /qwen/i,
        cacheName: 'qwen',
        modelEnv: 'QWEN_MODEL',
        keyEnv: 'QWEN_API_KEY (or NVIDIA_API_KEY)',
        keyHint: 'Get a free key at https://build.nvidia.com, add it in Railway → Variables, then restart.',
    });
}

export function askNemotron(question, opts = {}) {
    return askNimProvider(question, nemotronConfig(), opts, {
        label: 'Nemotron Lightning',
        preferPattern: /nemotron/i,
        cacheName: 'nemotron',
        modelEnv: 'NVIDIA_MODEL',
        keyEnv: 'NVIDIA_API_KEY',
        keyHint: 'Get a free key at https://build.nvidia.com, add it in Railway → Variables, then restart.',
    });
}

export async function askDeepSeek(question, opts = {}) {
    let cfg = applyCallOptions(deepseekConfig(), opts);
    if (!cfg.apiKey) {
        throw new Error('Missing DEEPSEEK_API_KEY. Get a key at https://platform.deepseek.com, add it in Railway → Variables, then restart. The DeepSeek API is pay-per-use — the account needs credit.');
    }
    try {
        return await askWithMode(cfg, question, 'DeepSeek', opts);
    } catch (error) {
        if (error.statusCode === 401 || error.statusCode === 403) {
            const friendly = new Error(`The DeepSeek API rejected the key (sent: ${maskKey(cfg.apiKey)}). Check DEEPSEEK_API_KEY in Railway → Variables, then restart.`);
            friendly.statusCode = error.statusCode;
            throw friendly;
        }
        if (error.statusCode === 402) {
            const friendly = new Error('DeepSeek says the account has no credit (402). Top up at https://platform.deepseek.com, or remove DEEPSEEK_API_KEY to skip this provider.');
            friendly.statusCode = 402;
            throw friendly;
        }
        throw error;
    }
}

export async function askMuse(question, opts = {}) {
    let cfg = applyCallOptions(museConfig(), opts);
    if (!cfg.apiKey) {
        throw new Error('Missing MUSE_API_KEY. Get a Meta Model API key at https://dev.meta.ai, an OpenCode Console key at https://opencode.ai, or an OpenRouter key at https://openrouter.ai — add it in Railway → Variables as MUSE_API_KEY (or MUSE_EMBER_API_KEY), then restart. The key shape picks the host automatically.');
    }
    try {
        return await askWithMode(cfg, question, 'Muse Ember', opts);
    } catch (error) {
        if (error.statusCode === 401 || error.statusCode === 403) {
            const friendly = new Error(`The ${cfg.gateway || 'Muse Ember'} API rejected the key (sent: ${maskKey(cfg.apiKey)}). Keys are routed by shape: "oc_sk_…" → OpenCode Console, "sk-or-…" → OpenRouter, anything else → Meta's api.meta.ai. Check MUSE_API_KEY in Railway → Variables (or set MUSE_BASE_URL / MUSE_MODEL to force a host), then restart.`);
            friendly.statusCode = error.statusCode;
            throw friendly;
        }
        if (error.statusCode === 402) {
            const friendly = new Error(`The ${cfg.gateway || 'Muse Ember'} API says the account has no credit or subscription for this model (402). Top up at that gateway (OpenCode needs credits or Go for muse-ember-1.1), or remove MUSE_API_KEY to skip this provider.`);
            friendly.statusCode = 402;
            throw friendly;
        }
        if (error.statusCode === 404) {
            const friendly = new Error(`The ${cfg.gateway || 'Muse Ember'} API refused model "${cfg.model}" (404). Set MUSE_MODEL in Railway → Variables (muse-ember-1.1 on Meta's API and OpenCode, meta/muse-ember-1.1 on OpenRouter), then restart.`);
            friendly.statusCode = 404;
            throw friendly;
        }
        throw error;
    }
}

// ---------------------------------------------------------------- registry

export function isAIEnabled() {
    // Any single configured provider (incl. a Kimi-only or Qwen-only setup)
    // is enough for the AI to answer.
    return Boolean(
        geminiKey() || nemotronKey() || kimiKey() || qwenKey()
        || deepseekKey() || museKey() || chatGPTBrowserEnabled(),
    );
}

function hasProviderKey(id) {
    switch (id) {
        case 'chatgpt': return chatGPTBrowserEnabled();
        case 'gemini': return Boolean(geminiKey());
        case 'kimi': return Boolean(kimiKey());
        case 'nemotron-ultra':
        case 'nemotron': return Boolean(nemotronKey());
        case 'qwen': return Boolean(qwenKey());
        case 'deepseek': return Boolean(deepseekKey());
        case 'muse': return Boolean(museKey());
        default: return false;
    }
}

const COOLDOWN_MS = 5 * 60 * 1000;
const availability = {};

function markProvider(id, ok, error) {
    availability[id] ??= { lastOkAt: null, lastErrorAt: null, lastError: null, cooldownUntil: 0, okCount: 0, errorCount: 0 };
    const slot = availability[id];
    if (ok) {
        slot.lastOkAt = Date.now();
        slot.okCount += 1;
        slot.cooldownUntil = 0;
        slot.lastError = null;
    } else {
        slot.lastErrorAt = Date.now();
        slot.errorCount += 1;
        slot.lastError = String(error?.message || error || 'unknown error').slice(0, 300);
        // Deterministic failures (rejected key / no credit) are skipped for
        // a few minutes; timeouts and server hiccups are retried next time.
        if ([401, 402, 403].includes(error?.statusCode)) {
            slot.cooldownUntil = Date.now() + COOLDOWN_MS;
        }
    }
}

export function providerAvailability() {
    return availability;
}

/** Company-level public label — never the exact model id. */
export function providerLabel(id, settings) {
    const s = settings || getAISettingsSync();
    const configured = s.providers?.[id]?.label;
    if (configured) return configured;
    const fallbacks = {
        chatgpt: 'ChatGPT',
        gemini: 'Gemini',
        kimi: 'Kimi',
        'nemotron-ultra': 'Nemotron',
        qwen: 'Qwen',
        nemotron: 'Nemotron',
        deepseek: 'DeepSeek',
        muse: 'Muse Ember',
    };
    return fallbacks[id] || id;
}

export function isProviderUsable(id, settings) {
    const s = settings || getAISettingsSync();
    if (s.providers?.[id]?.enabled === false) return false;
    if (!hasProviderKey(id)) return false;
    const slot = availability[id];
    if (slot && slot.cooldownUntil > Date.now()) return false;
    return true;
}

export function usableProviderIds(settings) {
    const s = settings || getAISettingsSync();
    return Object.keys(s.providers || {}).filter((id) => isProviderUsable(id, s));
}

/**
 * Ask one provider by slot id. Returns { raw, provider }. `opts`:
 * { onVisible, signal, tokenBonus, systemSuffix, systemPrompt,
 *    streamHadContent, attachments (gemini only) }
 */
export async function askProviderById(id, prompt, opts = {}) {
    let raw = null;
    switch (id) {
        case 'chatgpt': {
            const result = await askChatGPT(chatgptStylePrompt(prompt));
            if (!result.ok || !result.answer) throw new Error(`ChatGPT browser mode failed (${result.error}).`);
            raw = result.answer;
            break;
        }
        case 'gemini': {
            const attachments = opts.attachments?.length ? opts.attachments : null;
            raw = attachments ? await askGeminiVision(prompt, attachments, opts) : await askAI(prompt, opts);
            break;
        }
        case 'kimi':
            raw = await askKimi(prompt, opts);
            break;
        case 'nemotron-ultra':
            raw = await askNemotronUltra(prompt, opts);
            break;
        case 'qwen':
            raw = await askQwen(prompt, opts);
            break;
        case 'nemotron':
            raw = await askNemotron(prompt, opts);
            break;
        case 'deepseek':
            raw = await askDeepSeek(prompt, opts);
            break;
        case 'muse':
            raw = await askMuse(prompt, opts);
            break;
        default:
            throw new Error(`Unknown provider slot "${id}".`);
    }
    markProvider(id, true);
    return { raw, provider: id };
}

/** Wrap an ask attempt so failures are recorded for the dashboard. */
export async function attemptProvider(id, prompt, opts = {}) {
    try {
        const result = await askProviderById(id, prompt, opts);
        return result;
    } catch (error) {
        markProvider(id, false, error);
        throw error;
    }
}

export default {
    isAIEnabled,
    askAI,
    askGeminiVision,
    askGeminiImage,
    askKimi,
    askNemotronUltra,
    askQwen,
    askNemotron,
    askDeepSeek,
    askMuse,
    askProviderById,
    attemptProvider,
    isProviderUsable,
    usableProviderIds,
    providerAvailability,
    providerLabel,
    stripThinking,
    visibleStreamPortion,
    aiConfig,
    pickBestModel,
};
