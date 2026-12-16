// aiService.js — TitanBot AI answers. Provider chain (first available wins,
// every failure falls through to the next provider):
//   1. ChatGPT browser mode (AI_CHATGPT_BROWSER=true) — optional first choice;
//   2. Gemini (GEMINI_API_KEY) — the primary API provider, free key;
//   3. Kimi K3.1 Pro (NVIDIA_API_KEY, or KIMI_API_KEY for a separate key) —
//      backup for EXTREMELY hard tasks (moonshotai/kimi-k3.1-pro), ONLY used
//      when Gemini is unavailable (missing key, rejected key, quota, timeout,
//      model trouble);
//   4. NVIDIA Nemotron 3 Ultra (NVIDIA_API_KEY) — backup heavyweight thinking
//      model (nvidia/nemotron-3-ultra-550b-a55b), prioritized over Qwen;
//   5. Qwen (QWEN_API_KEY, or NVIDIA_API_KEY as fallback) — light secondary
//      backup (qwen/qwen4-35b-a3b);
//   6. NVIDIA Nemotron 3.5 Lightning (NVIDIA_API_KEY) — fast backup thinking
//      model (nvidia/nemotron-3.5-lightning-30b-a3b). Every NIM request
//      carries NVIDIA's recommended thinking settings (temperature, top_p,
//      chat_template_kwargs.enable_thinking, ...); the hidden
//      reasoning_content/<think> block is stripped and only the final answer
//      reaches Discord;
//   7. DeepSeek (DEEPSEEK_API_KEY) — last-resort backup, ONLY used when
//      Gemini AND every NIM backup failed. Pay-per-use API: the account
//      needs credit.
// The bot never goes silent while any key is configured.
//
// Gemini: one free key is all you need (https://aistudio.google.com/apikey,
// starts with "AIza"). Set it in Railway → Variables (or .env locally) and
// the model and Google's OpenAI-compatible endpoint are used automatically.
//
// How answers are produced:
//   1. the question is searched in Al-Maktaba Al-Shamela (shamela.ws) —
//      real book passages (tafsir, hadith, fiqh...) become AI sources;
//   2. the provider chain is asked for a DETAILED, structured answer
//      grounded in those passages — the API providers also receive an
//      explicit "all answers must be very detailed" instruction in the
//      system prompt (AI_DETAILED_INSTRUCTION overrides the wording);
//   3. the answer is split into embed pages with ⬅️ ➡️ buttons, and the
//      citations (AI sources + the Shamela passages used) get their own
//      "Sources & Citations" page.
//
// Answers work everywhere the bot is used: the /ask command, @mentions
// and replies to the bot (see aiMentionService.js + messageCreate.js).
//
// Google regularly renames/retires Gemini models (e.g. gemini-2.5-flash was
// deprecated in Dec 2026). Instead of hard-failing with a 404, the service:
//   1. uses the rolling alias "gemini-flash-latest" by default;
//   2. cleans AI_MODEL values (strips quotes / "models/" prefix);
//   3. on 404 / "unexpected model name format", lists the models the key
//      can actually use (GET /v1beta/openai/models) and retries once with
//      the best available model. The discovered model is cached for the
//      process lifetime. Every NVIDIA NIM backup (Kimi, Nemotron 3 Ultra,
//      Nemotron 3.5 Lightning, Qwen) gets the same auto-heal: on a 404 the
//      NIM /models list is consulted and the newest matching model id is
//      tried once.
// Optional tuning: AI_MODEL, AI_MAX_TOKENS, AI_TIMEOUT_MS, AI_SYSTEM_PROMPT,
// AI_429_RETRIES, AI_SHAMELA, AI_SHAMELA_RESULTS, AI_SHAMELA_TIMEOUT_MS,
// AI_DETAILED_INSTRUCTION, the KIMI_*/NVIDIA_*/QWEN_*/DEEPSEEK_* backup
// variables (incl. NVIDIA_ENABLE_THINKING, NVIDIA_REASONING_BUDGET,
// NVIDIA_TEMPERATURE, NVIDIA_TOP_P) and the AI_CHATGPT_* browser-mode
// variables (see .env.example and docs/chatgpt-browser-setup.md).

import { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, MessageFlags } from 'discord.js';
import { logger } from '../utils/logger.js';
import { searchShamela, shamelaEnabled, shamelaSearchUrl } from './shamelaService.js';
import { chatGPTBrowserEnabled, askChatGPT } from './chatgptBrowserService.js';

const GOLD = '#F1C40F';
const GREEN = '#57F287';
const RED = '#ED4245';
const PAGE_CHAR_LIMIT = 3600;
const COLLECTOR_MS = 10 * 60 * 1000;
const QUESTION_HEADER_MAX = 180;
const SHAMELA_RESULT_LIMIT = Number(process.env.AI_SHAMELA_RESULTS || 4);

const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai';
const GEMINI_DEFAULT_MODEL = 'gemini-flash-latest';

// Backup providers (OpenAI-compatible APIs) — called only when Gemini fails.
const NEMOTRON_BASE_URL = 'https://integrate.api.nvidia.com/v1';
// Nemotron 3.5 Lightning is NVIDIA's current fast reasoning model and the
// default for this backup. It is a THINKING model: it reasons in a hidden
// reasoning_content field (or a <think> block) before writing the final
// answer, so the old 70b-instruct defaults (2000 max tokens, no thinking
// controls) starved it — empty answers and 404s. The settings below mirror
// NVIDIA's own sample request for the model.
const NEMOTRON_DEFAULT_MODEL = 'nvidia/nemotron-3.5-lightning-30b-a3b';
const NEMOTRON_DEFAULT_MAX_TOKENS = 16384;
const NEMOTRON_TEMPERATURE = 1;
const NEMOTRON_TOP_P = 0.95;
const NEMOTRON_DEFAULT_TIMEOUT_MS = 180000;
// Kimi K3.1 Pro (moonshotai/kimi-k3.1-pro) — Moonshot's flagship on the
// NVIDIA NIM catalog, the first backup for EXTREMELY hard tasks. NVIDIA's
// sample request: max_tokens 16384, seed 0, reasoning_effort "low" (set
// KIMI_REASONING_EFFORT=medium/high for deeper reasoning). The sample's
// vision/image part is not wired — /ask is text-only, so the model is
// used for hard text questions here.
const KIMI_DEFAULT_MODEL = 'moonshotai/kimi-k3.1-pro';
const KIMI_DEFAULT_MAX_TOKENS = 16384;
const KIMI_DEFAULT_TIMEOUT_MS = 180000;
// Nemotron 3 Ultra (nvidia/nemotron-3-ultra-550b-a55b) — NVIDIA's 550B
// heavyweight THINKING model, prioritized over Qwen. NVIDIA's sample
// request: temperature 1, top_p 0.95, max_tokens 16384 and
// chat_template_kwargs.enable_thinking (the sample sends no reasoning
// budget, so none is sent).
const NEMOTRON_ULTRA_DEFAULT_MODEL = 'nvidia/nemotron-3-ultra-550b-a55b';
const NEMOTRON_ULTRA_DEFAULT_MAX_TOKENS = 16384;
const NEMOTRON_ULTRA_DEFAULT_TIMEOUT_MS = 240000;
// Qwen (qwen/qwen4-35b-a3b) — light secondary backup. NVIDIA's sample
// request: max_tokens 1024, temperature 0.5, top_p 1 and
// chat_template_kwargs.enable_thinking. The small sample budget can be
// eaten by hidden thinking — QWEN_MAX_TOKENS raises it.
const QWEN_DEFAULT_MODEL = 'qwen/qwen4-35b-a3b';
const QWEN_DEFAULT_MAX_TOKENS = 1024;
const QWEN_TEMPERATURE = 0.5;
const QWEN_TOP_P = 1;
const QWEN_DEFAULT_TIMEOUT_MS = 120000;
const DEEPSEEK_BASE_URL = 'https://api.deepseek.com/v1';
const DEEPSEEK_DEFAULT_MODEL = 'deepseek-chat';

const DEFAULT_SYSTEM_PROMPT = [
    'You are TitanBot, the server\'s AI assistant. Give accurate, well-structured and DETAILED answers.',
    '',
    'Answer style:',
    '- Be thorough: give the direct answer up front, then develop it — background, reasoning, details, differences of opinion, and practical notes where relevant.',
    '- Structure long answers with bold **section lead-ins**, short paragraphs (2-4 sentences), and "- " bullet lists for enumerations. Never use markdown headings (#, ##).',
    '- Bold the key phrases with **double asterisks** so the answer is easy to scan.',
    '- Put important quotes (verses, hadith, laws, documentation) in a blockquote paragraph starting with "> ".',
    '- Keep a neutral, respectful tone. Never invent quotes, names, numbers or URLs.',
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

// ChatGPT browser mode cannot set a system prompt (it is a plain web chat),
// so the answer-style instructions ride along in the message. Set
// AI_CHATGPT_SYSTEM_PROMPT to replace them entirely.
const CHATGPT_DEFAULT_STYLE = [
    'You are TitanBot, the server\'s AI assistant. Give accurate, well-structured and DETAILED answers.',
    '- Be thorough: give the direct answer up front, then develop it — background, reasoning, details, and practical notes where relevant.',
    '- Structure long answers with bold **section lead-ins**, short paragraphs (2-4 sentences), and "- " bullet lists for enumerations. Never use markdown headings (#, ##).',
    '- Bold the key phrases with **double asterisks** so the answer is easy to scan.',
    '- When Shamela library passages are provided with the question, ground your answer in them, and cite the book + volume/page inline like (Source: Ash-Sharh al-Mumti\', 13/182).',
    '- End the reply with a citations block formatted EXACTLY like this:',
    '**Citations**',
    '[1] Site or book name – https://example.com/source',
    '- One entry per line, real URLs only. If there are no sources, omit the citations block entirely.',
].join('\n');

function withChatGPTStyle(prompt) {
    const style = String(process.env.AI_CHATGPT_SYSTEM_PROMPT || '').trim() || CHATGPT_DEFAULT_STYLE;
    const prefix = String(process.env.AI_CHATGPT_PROMPT_PREFIX || '').trim();
    return `${style}\n\n${prefix ? `${prefix}\n\n` : ''}${prompt}`;
}

// Explicit instruction the owner asked to send with EVERY API call to the
// backup providers (Kimi, Nemotron 3 Ultra, Nemotron 3.5 Lightning, Qwen,
// DeepSeek): all answers must be very detailed. AI_DETAILED_INSTRUCTION
// overrides the exact wording.
const DETAILED_ANSWER_INSTRUCTION = String(process.env.AI_DETAILED_INSTRUCTION || '').trim()
    || 'IMPORTANT: All answers must be VERY DETAILED. Give the direct answer up front, then develop it fully — background, reasoning, step-by-step details, examples, differences of opinion and practical notes. Never reply with a short one-liner unless the user explicitly asks for brevity.';

// Backup providers get the same persona + citation rules as Gemini, plus
// the explicit very-detailed instruction. NVIDIA_SYSTEM_PROMPT /
// DEEPSEEK_SYSTEM_PROMPT replace the whole prompt.
function backupSystemPrompt(envVar) {
    const custom = String(process.env[envVar] || '').trim();
    if (custom) return custom;
    return `${DEFAULT_SYSTEM_PROMPT}\n\n${DETAILED_ANSWER_INSTRUCTION}`;
}

// Keys are pasted by hand into Railway Variables or .env — strip the usual
// paste accidents (quotes, spaces, newlines) before the key is ever sent.
function cleanKey(raw) {
    let key = String(raw ?? '').replace(/\s+/g, '');
    const quoted = key.match(/^["'`](.*)["'`]$/);
    if (quoted) key = quoted[1];
    return key;
}

function geminiKey() {
    return cleanKey(process.env.GEMINI_API_KEY || '');
}

function nemotronKey() {
    return cleanKey(process.env.NVIDIA_API_KEY || '');
}

function kimiKey() {
    // Kimi rides the same NVIDIA NIM key by default; KIMI_API_KEY overrides
    // (e.g. to use a second nvapi- account just for Kimi).
    return cleanKey(process.env.KIMI_API_KEY || process.env.NVIDIA_API_KEY || '');
}

function qwenKey() {
    // The owner uses a SECOND nvapi- key for Qwen: QWEN_API_KEY wins,
    // NVIDIA_API_KEY is the fallback.
    return cleanKey(process.env.QWEN_API_KEY || process.env.NVIDIA_API_KEY || '');
}

function deepseekKey() {
    return cleanKey(process.env.DEEPSEEK_API_KEY || '');
}

// AI_MODEL suffers the same paste accidents as keys ("gemini-2.5-flash" with
// quotes, "models/gemini-2.5-flash", trailing spaces). A malformed model
// name makes Google return 400 "unexpected model name format", and leftover
// non-Gemini names (glm-*, gpt-*) are always 404 — both are ignored in favor
// of the default.
function cleanModel(raw) {
    let model = String(raw ?? '').trim().replace(/\s+/g, '');
    const quoted = model.match(/^["'`](.*)["'`]$/);
    if (quoted) model = quoted[1];
    if (model.toLowerCase().startsWith('models/')) model = model.slice(7);
    if (!/^[A-Za-z0-9._-]+$/.test(model)) return null;
    if (!/^(gemini|gemma|learnlm)/i.test(model)) return null;
    return model;
}

function aiConfig() {
    return {
        apiKey: geminiKey(),
        provider: 'gemini',
        baseUrl: GEMINI_BASE_URL,
        model: cleanModel(process.env.AI_MODEL) || GEMINI_DEFAULT_MODEL,
        systemPrompt: process.env.AI_SYSTEM_PROMPT || DEFAULT_SYSTEM_PROMPT,
        // Detailed answers need more room than a one-liner.
        maxTokens: Number(process.env.AI_MAX_TOKENS || 2000),
        timeoutMs: Number(process.env.AI_TIMEOUT_MS || 60000),
    };
}

// Human-friendly key preview for error messages: nvapi-ab…Xyz2 (len 40).
function maskKey(key) {
    const shown = String(key || '');
    return shown ? `${shown.slice(0, 6)}…${shown.slice(-4)} (len ${shown.length})` : '(empty)';
}

// Backup provider config for NVIDIA Nemotron 3.5 Lightning (OpenAI-
// compatible NIM API). Thinking-model controls ride as top-level NIM extras
// in extraBody — they are merged into the JSON request body by requestChat()
// exactly like the extra_body of NVIDIA's OpenAI-client sample.
function nemotronConfig() {
    const enableThinking = String(process.env.NVIDIA_ENABLE_THINKING ?? 'true').toLowerCase() !== 'false';
    // NVIDIA's sample request for Nemotron 3.5 Lightning: temperature 1,
    // top_p 0.95, max_tokens 16384 and a matching reasoning budget — a
    // thinking model needs room for hidden reasoning before the answer.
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
        model: String(process.env.NVIDIA_MODEL || NEMOTRON_DEFAULT_MODEL).trim(),
        systemPrompt: backupSystemPrompt('NVIDIA_SYSTEM_PROMPT'),
        maxTokens,
        timeoutMs: Number(process.env.NVIDIA_TIMEOUT_MS || NEMOTRON_DEFAULT_TIMEOUT_MS),
        temperature: Number(process.env.NVIDIA_TEMPERATURE || NEMOTRON_TEMPERATURE),
        topP: Number(process.env.NVIDIA_TOP_P || NEMOTRON_TOP_P),
        extraBody,
        maxTokensEnv: 'NVIDIA_MAX_TOKENS',
    };
}

// Kimi K3.1 Pro config — NVIDIA's sample request for the model: max_tokens
// 16384, seed 0 and reasoning_effort "low" ride as top-level NIM extras
// (merged into the JSON body by requestChat(), like an extra_body).
function kimiConfig() {
    const seed = Number(process.env.KIMI_SEED ?? 0);
    const extraBody = {};
    if (Number.isFinite(seed)) extraBody.seed = seed;
    extraBody.reasoning_effort = String(process.env.KIMI_REASONING_EFFORT || 'low').trim() || 'low';
    return {
        apiKey: kimiKey(),
        provider: 'kimi',
        baseUrl: String(process.env.KIMI_BASE_URL || NEMOTRON_BASE_URL).replace(/\/+$/, ''),
        model: String(process.env.KIMI_MODEL || KIMI_DEFAULT_MODEL).trim(),
        systemPrompt: backupSystemPrompt('KIMI_SYSTEM_PROMPT'),
        maxTokens: Number(process.env.KIMI_MAX_TOKENS || KIMI_DEFAULT_MAX_TOKENS),
        timeoutMs: Number(process.env.KIMI_TIMEOUT_MS || KIMI_DEFAULT_TIMEOUT_MS),
        extraBody,
        maxTokensEnv: 'KIMI_MAX_TOKENS',
    };
}

// Nemotron 3 Ultra config — NVIDIA's sample request for the model:
// temperature 1, top_p 0.95, max_tokens 16384 and
// chat_template_kwargs.enable_thinking. The sample sends no reasoning
// budget, so none is sent. Shares NVIDIA_ENABLE_THINKING with 3.5 Lightning.
function nemotronUltraConfig() {
    const enableThinking = String(process.env.NVIDIA_ENABLE_THINKING ?? 'true').toLowerCase() !== 'false';
    return {
        apiKey: nemotronKey(),
        provider: 'nemotron-ultra',
        baseUrl: String(process.env.NVIDIA_BASE_URL || NEMOTRON_BASE_URL).replace(/\/+$/, ''),
        model: String(process.env.NVIDIA_ULTRA_MODEL || NEMOTRON_ULTRA_DEFAULT_MODEL).trim(),
        systemPrompt: backupSystemPrompt('NVIDIA_SYSTEM_PROMPT'),
        maxTokens: Number(process.env.NVIDIA_ULTRA_MAX_TOKENS || NEMOTRON_ULTRA_DEFAULT_MAX_TOKENS),
        timeoutMs: Number(process.env.NVIDIA_ULTRA_TIMEOUT_MS || NEMOTRON_ULTRA_DEFAULT_TIMEOUT_MS),
        temperature: Number(process.env.NVIDIA_ULTRA_TEMPERATURE || NEMOTRON_TEMPERATURE),
        topP: Number(process.env.NVIDIA_ULTRA_TOP_P || NEMOTRON_TOP_P),
        extraBody: { chat_template_kwargs: { enable_thinking: enableThinking } },
        maxTokensEnv: 'NVIDIA_ULTRA_MAX_TOKENS',
    };
}

// Qwen config — NVIDIA's sample request for the model: max_tokens 1024,
// temperature 0.5, top_p 1 and chat_template_kwargs.enable_thinking.
function qwenConfig() {
    const enableThinking = String(process.env.QWEN_ENABLE_THINKING ?? 'true').toLowerCase() !== 'false';
    return {
        apiKey: qwenKey(),
        provider: 'qwen',
        baseUrl: String(process.env.QWEN_BASE_URL || NEMOTRON_BASE_URL).replace(/\/+$/, ''),
        model: String(process.env.QWEN_MODEL || QWEN_DEFAULT_MODEL).trim(),
        systemPrompt: backupSystemPrompt('QWEN_SYSTEM_PROMPT'),
        maxTokens: Number(process.env.QWEN_MAX_TOKENS || QWEN_DEFAULT_MAX_TOKENS),
        timeoutMs: Number(process.env.QWEN_TIMEOUT_MS || QWEN_DEFAULT_TIMEOUT_MS),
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
        model: String(process.env.DEEPSEEK_MODEL || DEEPSEEK_DEFAULT_MODEL).trim(),
        systemPrompt: backupSystemPrompt('DEEPSEEK_SYSTEM_PROMPT'),
        maxTokens: Number(process.env.DEEPSEEK_MAX_TOKENS || process.env.AI_MAX_TOKENS || 2000),
        timeoutMs: Number(process.env.DEEPSEEK_TIMEOUT_MS || process.env.AI_TIMEOUT_MS || 90000),
    };
}

/** True when AI can answer at all: a Gemini key, an NVIDIA NIM key (used
 * by the Kimi/Nemotron/Qwen backups), a DeepSeek key, or ChatGPT browser
 * mode enabled with a usable session — the chain always ends somewhere
 * useful. */
export function isAIEnabled() {
    return Boolean(geminiKey() || nemotronKey() || deepseekKey() || chatGPTBrowserEnabled());
}

/** Human-readable setup help for the "AI is not configured" embed. */
export function aiSetupLines() {
    return [
        'Add your free Gemini key and restart the bot:',
        '',
        '```env',
        'GEMINI_API_KEY=your-gemini-key',
        '```',
        '→ Get one at **aistudio.google.com/apikey** (keys start with "AIza").',
        'The newest **Gemini Flash** model is picked automatically (override with AI_MODEL).',
        '',
        'Optional backup providers (used only when Gemini is unavailable):',
        '- **NVIDIA NIM backups** — NVIDIA_API_KEY, free at **build.nvidia.com** (keys start with "nvapi-");',
        '  when Gemini fails the bot tries Kimi K3.1 Pro → Nemotron 3 Ultra → Qwen → Nemotron 3.5 Lightning,',
        '  all with NVIDIA\'s recommended thinking settings (QWEN_API_KEY optionally gives Qwen its own key)',
        '- **DeepSeek** — DEEPSEEK_API_KEY, pay-per-use at **platform.deepseek.com** (keys start with "sk-")',
        '',
        'Alternative: **ChatGPT browser mode** — the bot types questions into',
        'chatgpt.com with a saved session (AI_CHATGPT_BROWSER=true +',
        'AI_CHATGPT_SESSION_JSON_B64, see docs/chatgpt-browser-setup.md);',
        'Gemini stays the automatic fallback.',
        '',
        '**Where:** Railway → your service → **Variables** (or `.env` locally).',
    ].join('\n');
}

// Thinking models (Nemotron 3.5 Lightning, DeepSeek-R1-style providers...)
// return the hidden reasoning either as a separate message.reasoning_content
// field or inline in content as a <think>…</think> block. The user only
// ever sees the final answer: strip the reasoning, and if the model wrote
// reasoning only, fall back to it so the question still gets a reply.
function stripThinking(text) {
    return String(text || '')
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/^\s*<think>[\s\S]*$/i, '')
        .trim();
}

function extractMessageText(data) {
    const choice = data?.choices?.[0];
    const message = choice?.message;
    if (!message) return { answer: '', finishReason: choice?.finish_reason || null };
    const answer = stripThinking(message.content) || stripThinking(message.reasoning_content);
    return { answer, finishReason: choice?.finish_reason || null };
}

async function requestChat(cfg, question, label = 'Gemini') {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
    try {
        const body = {
            model: cfg.model,
            max_tokens: cfg.maxTokens,
            messages: [
                { role: 'system', content: cfg.systemPrompt },
                { role: 'user', content: question },
            ],
        };
        // Optional sampling overrides (Nemotron 3.5 Lightning: temperature 1, top_p 0.95).
        if (Number.isFinite(cfg.temperature)) body.temperature = cfg.temperature;
        if (Number.isFinite(cfg.topP)) body.top_p = cfg.topP;
        // Provider-specific top-level extras — for NVIDIA NIM the thinking
        // controls ride here: chat_template_kwargs.enable_thinking +
        // reasoning_budget (the extra_body of NVIDIA's OpenAI-client sample).
        if (cfg.extraBody && typeof cfg.extraBody === 'object') Object.assign(body, cfg.extraBody);

        const response = await fetch(`${cfg.baseUrl}/chat/completions`, {
            method: 'POST',
            signal: controller.signal,
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${cfg.apiKey}`,
            },
            body: JSON.stringify(body),
        });

        if (!response.ok) {
            let detail = '';
            let raw = '';
            try {
                raw = await response.text();
                try {
                    const body = JSON.parse(raw);
                    // Google sometimes wraps errors in an array: [{ "error": ... }]
                    detail = body?.error?.message || (Array.isArray(body) ? body[0]?.error?.message : '') || JSON.stringify(body).slice(0, 300);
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
            throw error;
        }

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
    } finally {
        clearTimeout(timer);
    }
}

// ── model discovery ──────────────────────────────────────────────────────
// Models that cannot serve chat completions (embeddings, images, audio, ...).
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

// Pick the best chat model from the ids the key can actually use:
// a rolling "-latest" flash alias beats everything (it never breaks),
// then the newest numbered flash, then flash-lite aliases, then the newest
// numbered model of any Gemini family.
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

// Cached for the process lifetime — Google renames models rarely, but every
// 404 costs the user a failed question, so once we know a working model we
// stick to it.
let discoveredModelCache = null;

// Ask Google which models this key can use (OpenAI-compatible list endpoint).
// Returns the best model id, or null when the list is unusable.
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
        const ids = list.map((m) => m?.id).filter(Boolean);
        const best = pickBestModel(ids);
        return best;
    } catch {
        return null;
    }
}

// NVIDIA NIM model ids rotate quickly on build.nvidia.com (a 404 "model not
// found" is solved like Gemini's: NIM is OpenAI-compatible, so GET /models
// lists the ids the key can use and the newest id of the provider's model
// family is tried once). One cache slot per backup provider — Kimi, Nemotron
// 3 Ultra, Nemotron 3.5 Lightning and Qwen each remember their working id.
const nimModelCaches = {};

// List the models the key can use and pick the newest id that matches
// `preferPattern` (e.g. /kimi/i for Kimi, /qwen/i for Qwen). Returns null
// when nothing matches — we never guess a random unrelated model.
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
        let pool = ids.filter((id) => preferPattern.test(id));
        if (!pool.length && /nemotron/i.test(preferPattern.source)) {
            // Nemotron fallback: any NVIDIA-hosted model id rather than nothing.
            pool = ids.filter((id) => /^nvidia\//i.test(id));
        }
        if (!pool.length) return null;
        // Newest version first (versionOf/newer are shared with the Gemini picker).
        return pool.reduce((best, id) => (newer(versionOf(id), versionOf(best)) ? id : best), pool[0]);
    } catch {
        return null;
    }
}

/**
 * Ask Gemini for an answer. Throws on failure.
 * `opts.systemPrompt` overrides the persona (used by answerWithShamela to
 * add source-handling instructions on top of the default prompt).
 */
export async function askAI(question, opts = {}) {
    const cfg = aiConfig();
    if (opts.systemPrompt) cfg.systemPrompt = opts.systemPrompt;
    if (!cfg.apiKey) {
        throw new Error('Missing GEMINI_API_KEY. Get a free key at https://aistudio.google.com/apikey, add it in Railway → Variables, then restart.');
    }
    if (typeof fetch !== 'function') {
        throw new Error('This Node.js version has no fetch(). Deploy on Node 18+.');
    }

    if (discoveredModelCache) {
        cfg.model = discoveredModelCache;
    }

    // 429 = rate limited: pause (server's Retry-After, or short backoff) and
    // retry a few times instead of failing the user's question outright.
    const MAX_429_RETRIES = Number(process.env.AI_429_RETRIES || 3);
    let fourTwoNines = 0;

    // 404 = the model name does not exist for this key (Google deprecated
    // gemini-2.5-flash in Dec 2026, for example); 400 "unexpected model name
    // format" = a malformed model reached the API. Both are solved the
    // same way: list the models this key can use and retry once with the
    // best one.
    let modelRecovered = false;

    for (;;) {
        try {
            return await requestChat(cfg, question);
        } catch (error) {
            if (error.statusCode === 429 && fourTwoNines < MAX_429_RETRIES) {
                fourTwoNines += 1;
                const waitMs = error.retryAfterMs ?? 2000 * fourTwoNines;
                logger.warn(`Gemini rate limited (429); retry ${fourTwoNines}/${MAX_429_RETRIES} in ${waitMs}ms`);
                await new Promise((resolve) => setTimeout(resolve, waitMs));
                continue;
            }
            if (error.statusCode === 401 || error.statusCode === 403) {
                const masked = maskKey(cfg.apiKey);
                const friendly = new Error(
                    `The Gemini API rejected the key (sent: ${masked}). ` +
                    'Check GEMINI_API_KEY in Railway → Variables for extra quotes, spaces, or a half-pasted key, then restart.',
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
                    logger.warn(
                        `Gemini rejected model "${cfg.model}" (${error.statusCode}). Switching to "${best}" (discovered from the API). ` +
                        'Set AI_MODEL in Railway → Variables to pin a model permanently.',
                    );
                    cfg.model = best;
                    continue;
                }
                if (best) {
                    // discovery returned the same model — cache it anyway so we
                    // do not hammer the list endpoint, and fall through to the
                    // friendly error below.
                    discoveredModelCache = best;
                }
                const friendly = new Error(
                    best
                        ? `The Gemini API refused model "${cfg.model}" (${error.statusCode}) and "${best}" also failed. ` +
                          'Check https://aistudio.google.com/docs/models for the current model names and set AI_MODEL accordingly, then restart.'
                        : `The Gemini API returned ${error.statusCode}: the model "${cfg.model}" is not available for this key. ` +
                          'Google deprecates old Gemini models — check https://aistudio.google.com/docs/models for the current names, ' +
                          'set AI_MODEL there in Railway → Variables, and restart.',
                );
                friendly.statusCode = error.statusCode === 404 ? 404 : 400;
                throw friendly;
            }
            throw error;
        }
    }
}

// Shared asker for every NVIDIA NIM backup (Kimi K3.1 Pro, Nemotron 3 Ultra,
// Nemotron 3.5 Lightning, Qwen): friendly rejected-key errors + the same
// one-shot 404 auto-heal (list the models the key can use, retry once with
// the newest id of the provider's model family). Throws on failure.
async function askNimProvider(question, cfg, opts) {
    const { label, preferPattern, cacheName, modelEnv, keyEnv, keyHint } = opts;
    if (!cfg.apiKey) {
        throw new Error(`Missing ${keyEnv}. ${keyHint}`);
    }
    if (typeof fetch !== 'function') {
        throw new Error('This Node.js version has no fetch(). Deploy on Node 18+.');
    }
    nimModelCaches[cacheName] ??= null;
    if (nimModelCaches[cacheName]) cfg.model = nimModelCaches[cacheName];

    let modelRecovered = false;
    for (;;) {
        try {
            return await requestChat(cfg, question, label);
        } catch (error) {
            if (error.statusCode === 401 || error.statusCode === 403) {
                const friendly = new Error(
                    `The ${label} rejected the key (sent: ${maskKey(cfg.apiKey)}). ` +
                    `Check ${keyEnv} in Railway → Variables — it must start with "nvapi-" and be pasted in full.`,
                );
                friendly.statusCode = error.statusCode;
                throw friendly;
            }
            if (error.statusCode === 404 && !modelRecovered) {
                modelRecovered = true;
                const best = await discoverNimModel(cfg, preferPattern);
                if (best && best !== cfg.model) {
                    nimModelCaches[cacheName] = best;
                    logger.warn(
                        `${label} refused model "${cfg.model}" (404). Switching to "${best}" (discovered from the API). ` +
                        `Set ${modelEnv} in Railway → Variables to pin it permanently.`,
                    );
                    cfg.model = best;
                    continue;
                }
                const friendly = new Error(
                    `${label} refused model "${cfg.model}" (404). ` +
                    'Check https://build.nvidia.com/explore for current model ids ' +
                    `and set ${modelEnv} in Railway → Variables, then restart.`,
                );
                friendly.statusCode = 404;
                throw friendly;
            }
            throw error;
        }
    }
}

/**
 * Ask NVIDIA Nemotron 3.5 Lightning (NVIDIA NIM, OpenAI-compatible) for an
 * answer. Backup provider: only called when Gemini, Kimi, Nemotron 3 Ultra
 * and Qwen all failed. THINKING model — the request sends NVIDIA's
 * recommended settings and only the final answer is returned; hidden
 * reasoning_content/<think> text is stripped. Throws on failure.
 */
export async function askNemotron(question) {
    return askNimProvider(question, nemotronConfig(), {
        label: 'NVIDIA Nemotron API',
        preferPattern: /nemotron/i,
        cacheName: 'nemotron',
        modelEnv: 'NVIDIA_MODEL',
        keyEnv: 'NVIDIA_API_KEY',
        keyHint: 'Get a free key at https://build.nvidia.com (keys start with "nvapi-"), add it in Railway → Variables, then restart.',
    });
}

/**
 * Ask Kimi K3.1 Pro (moonshotai/kimi-k3.1-pro on NVIDIA NIM) for an answer.
 * First backup after Gemini — reserved for EXTREMELY hard tasks. NVIDIA's
 * sample settings (max_tokens 16384, seed 0, reasoning_effort "low") ride
 * in kimiConfig(); hidden reasoning is stripped. Throws on failure.
 */
export async function askKimi(question) {
    return askNimProvider(question, kimiConfig(), {
        label: 'Kimi K3.1 Pro API',
        preferPattern: /kimi/i,
        cacheName: 'kimi',
        modelEnv: 'KIMI_MODEL',
        keyEnv: 'NVIDIA_API_KEY (or KIMI_API_KEY)',
        keyHint: 'Get a free key at https://build.nvidia.com (keys start with "nvapi-"), add it in Railway → Variables, then restart.',
    });
}

/**
 * Ask Nemotron 3 Ultra (nvidia/nemotron-3-ultra-550b-a55b on NVIDIA NIM)
 * for an answer. Heavyweight THINKING backup, prioritized over Qwen.
 * NVIDIA's sample settings (temperature 1, top_p 0.95, max_tokens 16384,
 * chat_template_kwargs.enable_thinking) ride in nemotronUltraConfig().
 * Throws on failure.
 */
export async function askNemotronUltra(question) {
    return askNimProvider(question, nemotronUltraConfig(), {
        label: 'Nemotron 3 Ultra API',
        preferPattern: /nemotron/i,
        cacheName: 'nemotron-ultra',
        modelEnv: 'NVIDIA_ULTRA_MODEL',
        keyEnv: 'NVIDIA_API_KEY',
        keyHint: 'Get a free key at https://build.nvidia.com (keys start with "nvapi-"), add it in Railway → Variables, then restart.',
    });
}

/**
 * Ask Qwen (qwen/qwen4-35b-a3b on NVIDIA NIM) for an answer. Light backup
 * secondary — tried AFTER Nemotron 3 Ultra (the owner prioritizes Ultra).
 * NVIDIA's sample settings (max_tokens 1024, temperature 0.5, top_p 1,
 * chat_template_kwargs.enable_thinking) ride in qwenConfig(); set
 * QWEN_MAX_TOKENS for more room than the sample budget. Throws on failure.
 */
export async function askQwen(question) {
    return askNimProvider(question, qwenConfig(), {
        label: 'Qwen API',
        preferPattern: /qwen/i,
        cacheName: 'qwen',
        modelEnv: 'QWEN_MODEL',
        keyEnv: 'QWEN_API_KEY (or NVIDIA_API_KEY)',
        keyHint: 'Get a free key at https://build.nvidia.com (keys start with "nvapi-"), add it in Railway → Variables, then restart.',
    });
}

/**
 * Ask DeepSeek for an answer (OpenAI-compatible, default model
 * deepseek-chat). Last resort: only called when Gemini AND every NVIDIA NIM
 * backup failed. NOTE: the DeepSeek API is pay-per-use with no free tier —
 * a 402 error means the account is out of credit (top up at
 * https://platform.deepseek.com). Throws on failure.
 */
export async function askDeepSeek(question) {
    const cfg = deepseekConfig();
    if (!cfg.apiKey) {
        throw new Error('Missing DEEPSEEK_API_KEY. Get a key at https://platform.deepseek.com (keys start with "sk-"), add it in Railway → Variables, then restart. The DeepSeek API is pay-per-use — the account needs credit.');
    }
    if (typeof fetch !== 'function') {
        throw new Error('This Node.js version has no fetch(). Deploy on Node 18+.');
    }
    try {
        return await requestChat(cfg, question, 'DeepSeek API');
    } catch (error) {
        if (error.statusCode === 401 || error.statusCode === 403) {
            const friendly = new Error(
                `The DeepSeek API rejected the key (sent: ${maskKey(cfg.apiKey)}). ` +
                'Check DEEPSEEK_API_KEY in Railway → Variables — it must start with "sk-" and be pasted in full.',
            );
            friendly.statusCode = error.statusCode;
            throw friendly;
        }
        if (error.statusCode === 402) {
            const friendly = new Error(
                'DeepSeek says the account has no credit (402). The DeepSeek API is pay-per-use with no free tier — ' +
                'top up at https://platform.deepseek.com (Top up → API top-up), or remove DEEPSEEK_API_KEY to skip this provider.',
            );
            friendly.statusCode = 402;
            throw friendly;
        }
        throw error;
    }
}

// ── Shamela grounding ────────────────────────────────────────────────────────

// Build the user-message context block fed to the AI alongside the question.
function shamelaContextBlock(search) {
    if (!search?.ok || !search.results?.length) return '';
    const entries = search.results.map((r, i) => {
        const meta = [r.author, r.ref].filter(Boolean).join(', ');
        return [
            `[${i + 1}] ${r.title}${meta ? ` — ${meta}` : ''}`,
            `URL: ${r.url}`,
            r.snippet,
        ].filter(Boolean).join('\n');
    });
    return [
        `[Al-Maktaba Al-Shamela (shamela.ws) search results for "${search.query}"]`,
        'Use these real book passages as your primary sources when they relate to the question. Cite the book and page inline, and include the URLs in the citations block.',
        '---',
        entries.join('\n---\n'),
        '---',
    ].join('\n');
}

/**
 * Full answering pipeline: Shamela search → detailed AI answer grounded in
 * the passages found. Never lets a Shamela failure break the answer — the
 * AI is simply asked without library context. Provider chain (every failure
 * falls through to the next one):
 *   1. ChatGPT browser mode, when AI_CHATGPT_BROWSER=true;
 *   2. Gemini — the primary API provider and the automatic fallback for
 *      every ChatGPT failure;
 *   3. Kimi K3.1 Pro — first NIM backup, for extremely hard tasks;
 *   4. Nemotron 3 Ultra — heavyweight thinking backup (prioritized over
 *      Qwen, as requested);
 *   5. Qwen — light backup secondary;
 *   6. Nemotron 3.5 Lightning — fast thinking backup;
 *   7. DeepSeek — last resort (pay-per-use).
 *
 * @returns {Promise<{raw: string, shamela: object|null, provider: string}>}
 */
export async function answerWithShamela(question) {
    const text = String(question || '');

    // Shared Shamela grounding: every provider sees the same real passages,
    // so the answer stays citation-rich whichever path wins.
    let search = null;
    if (shamelaEnabled()) {
        search = await searchShamela(text, { limit: SHAMELA_RESULT_LIMIT });
    }
    const context = shamelaContextBlock(search);

    // ChatGPT browser mode (Option B): tried FIRST when enabled. Every
    // failure (Cloudflare, timeout, expired session, full queue) silently
    // falls through to the Gemini pipeline below — the bot never goes
    // silent. AI_CHATGPT_SHAMELA=false sends the raw question only.
    if (chatGPTBrowserEnabled()) {
        const useShamela = String(process.env.AI_CHATGPT_SHAMELA ?? 'true').toLowerCase() !== 'false';
        const chatGPTPrompt = context && useShamela ? `${text}\n\n${context}` : text;
        const result = await askChatGPT(withChatGPTStyle(chatGPTPrompt));
        if (result.ok && result.answer) {
            logger.info(`[ai] answered via ChatGPT browser in ${(result.durationMs / 1000).toFixed(1)}s`);
            return { raw: result.answer, shamela: search, provider: 'chatgpt' };
        }
        logger.warn(`[ai] ChatGPT browser unavailable (${result.error}) — falling back to Gemini`);

        if (String(process.env.AI_CHATGPT_FALLBACK_GEMINI ?? 'true').toLowerCase() === 'false') {
            throw new Error(`ChatGPT browser mode failed (${result.error}) and AI_CHATGPT_FALLBACK_GEMINI=false.`);
        }
    }

    // Gemini API provider: the primary when ChatGPT mode is off, and the
    // automatic fallback for every ChatGPT failure. When GEMINI itself
    // fails (missing/rejected key, quota, timeout, model trouble) the
    // backup providers below take over.
    const prompt = context ? `${text}\n\n${context}` : text;

    let geminiError = null;
    try {
        const raw = await askAI(prompt);
        return { raw, shamela: search, provider: 'gemini' };
    } catch (error) {
        geminiError = error;
        logger.warn(`[ai] Gemini unavailable (${error.message}) — trying backup providers`);
    }

    // Backup 1: Kimi K3.1 Pro — first NIM backup, for extremely hard tasks.
    let kimiError = null;
    if (kimiKey()) {
        try {
            const raw = await askKimi(prompt);
            logger.info('[ai] answered via Kimi K3.1 Pro (Gemini was unavailable)');
            return { raw, shamela: search, provider: 'kimi' };
        } catch (error) {
            kimiError = error;
            logger.warn(`[ai] Kimi unavailable (${error.message}) — trying Nemotron 3 Ultra`);
        }
    }

    // Backup 2: Nemotron 3 Ultra — heavyweight thinking model, prioritized
    // over Qwen (owner's order: 3 Ultra before Qwen).
    let ultraError = null;
    if (nemotronKey()) {
        try {
            const raw = await askNemotronUltra(prompt);
            logger.info('[ai] answered via Nemotron 3 Ultra (Gemini was unavailable)');
            return { raw, shamela: search, provider: 'nemotron-ultra' };
        } catch (error) {
            ultraError = error;
            logger.warn(`[ai] Nemotron 3 Ultra unavailable (${error.message}) — trying Qwen`);
        }
    }

    // Backup 3: Qwen — light secondary, always after Nemotron 3 Ultra.
    let qwenError = null;
    if (qwenKey()) {
        try {
            const raw = await askQwen(prompt);
            logger.info('[ai] answered via Qwen (Gemini was unavailable)');
            return { raw, shamela: search, provider: 'qwen' };
        } catch (error) {
            qwenError = error;
            logger.warn(`[ai] Qwen unavailable (${error.message}) — trying Nemotron 3.5 Lightning`);
        }
    }

    // Backup 4: Nemotron 3.5 Lightning — fast thinking backup.
    let nemotronError = null;
    if (nemotronKey()) {
        try {
            const raw = await askNemotron(prompt);
            logger.info('[ai] answered via Nemotron 3.5 Lightning (Gemini was unavailable)');
            return { raw, shamela: search, provider: 'nemotron' };
        } catch (error) {
            nemotronError = error;
            logger.warn(`[ai] Nemotron 3.5 Lightning unavailable (${error.message}) — trying DeepSeek`);
        }
    }

    // Backup 5: DeepSeek — the last resort, only when Gemini AND every NIM
    // backup failed. Pay-per-use: a 402 "no credit" error simply skips it.
    let deepseekError = null;
    if (deepseekKey()) {
        try {
            const raw = await askDeepSeek(prompt);
            logger.info('[ai] answered via DeepSeek (Gemini was unavailable)');
            return { raw, shamela: search, provider: 'deepseek' };
        } catch (error) {
            deepseekError = error;
            logger.warn(`[ai] DeepSeek unavailable (${error.message})`);
        }
    }

    // Nothing worked. When no backup was even tried (no keys configured),
    // rethrow Gemini's own friendly error untouched. Otherwise surface
    // every provider that was tried so the owner sees exactly which
    // variable/key to fix.
    const tried = [kimiError, ultraError, qwenError, nemotronError, deepseekError].filter(Boolean);
    if (!tried.length) throw geminiError;
    const parts = [`Gemini: ${geminiError.message}`];
    if (kimiError) parts.push(`Kimi K3.1 Pro: ${kimiError.message}`);
    if (ultraError) parts.push(`Nemotron 3 Ultra: ${ultraError.message}`);
    if (qwenError) parts.push(`Qwen: ${qwenError.message}`);
    if (nemotronError) parts.push(`Nemotron 3.5 Lightning: ${nemotronError.message}`);
    if (deepseekError) parts.push(`DeepSeek: ${deepseekError.message}`);
    const combined = new Error(parts.join(' | '));
    combined.statusCode = geminiError.statusCode;
    throw combined;
}

// ---------------------------------------------------------------- formatting

export function splitAnswerAndCitations(text) {
    const lines = String(text || '').split('\n');
    let splitAt = -1;
    for (let i = lines.length - 1; i >= 0; i -= 1) {
        if (/^\s*(?:\*\*)?\s*citations\s*:?\s*(?:\*\*)?\s*$/i.test(lines[i])) {
            splitAt = i;
            break;
        }
    }
    if (splitAt === -1) return { answer: (text || '').trim(), citationLines: [] };
    return {
        answer: lines.slice(0, splitAt).join('\n').replace(/\n+$/, '').trim(),
        citationLines: lines.slice(splitAt + 1).map((line) => line.trim()).filter(Boolean),
    };
}

function formatCitations(citationLines) {
    const formatted = [];
    for (const line of citationLines) {
        const match = line.match(/^\[?(\d+)\]?\s*[-–—:.]?\s*(.*)$/);
        if (!match) continue;
        const rest = match[2].trim();
        const url = rest.match(/https?:\/\/\S+/);
        if (url) {
            const label = rest.replace(url[0], '').replace(/[\s\-–—]+$/, '').trim() || url[0];
            formatted.push(`**[${match[1]}]**\n[${label}](${url[0]})`);
        } else {
            formatted.push(`**[${match[1]}]** ${rest}`);
        }
    }
    return formatted.join('\n\n');
}

// Shamela passages formatted for the Sources & Citations page.
function formatShamelaSources(search) {
    if (!search?.ok || !search.results?.length) return [];
    return search.results.map((r, i) => {
        const meta = [r.author, r.ref].filter(Boolean).join(', ');
        const label = meta ? `${r.title} — ${meta}` : r.title;
        return `**[S${i + 1}]**\n[${label}](${r.url})`;
    });
}

// Returns the index of the opening '[' if `cut` falls inside a markdown
// link [label](url), otherwise -1.
function cutInsideLink(text, cut) {
    const open = text.lastIndexOf('[', cut);
    if (open === -1) return -1;
    const mid = text.indexOf(']', open);
    if (mid === -1 || mid >= cut) return open;
    if (text[mid + 1] === '(') {
        const close = text.indexOf(')', mid);
        if (close !== -1 && close >= cut) return open;
    }
    return -1;
}

// Choose a safe place to cut `text` at or before `limit` (sentence, line,
// space — and never inside a markdown link).
function findSafeCut(text, limit) {
    let cut = -1;
    const sentence = Math.max(
        text.lastIndexOf('. ', limit),
        text.lastIndexOf('! ', limit),
        text.lastIndexOf('? ', limit),
    );
    if (sentence > limit * 0.5) {
        cut = sentence + 1;
    } else {
        const lineBreak = text.lastIndexOf('\n', limit);
        if (lineBreak > limit * 0.5) cut = lineBreak + 1;
        else {
            const space = text.lastIndexOf(' ', limit);
            if (space > limit * 0.25) cut = space + 1;
        }
    }
    if (cut <= 0) cut = limit;

    const linkOpen = cutInsideLink(text, cut);
    if (linkOpen > 0 && linkOpen <= limit) cut = linkOpen;
    return Math.min(Math.max(cut, 1), limit);
}

function chunkText(text, limit = PAGE_CHAR_LIMIT) {
    const value = (text || '').trim();
    if (value.length <= limit) return value ? [value] : [];

    const blocks = value.split(/\n{2,}/);
    const chunks = [];
    let current = '';

    const flush = () => {
        if (current.trim()) chunks.push(current.trim());
        current = '';
    };

    const appendBlock = (block) => {
        if (current && `${current}\n\n${block}`.length > limit) flush();
        current = current ? `${current}\n\n${block}` : block;
    };

    for (const block of blocks) {
        if (block.length <= limit) {
            appendBlock(block);
            continue;
        }
        // Oversized block: flush pending text first (keeps order), then
        // split safely.
        flush();
        let rest = block;
        while (rest.length > limit) {
            const cut = findSafeCut(rest, limit);
            chunks.push(rest.slice(0, cut).trim());
            rest = rest.slice(cut).trim();
        }
        if (rest) appendBlock(rest);
    }
    flush();
    return chunks;
}

/**
 * Build the answer pages:
 *   - one or more gold answer pages (the question is shown on page 1);
 *   - when there is anything to cite — AI citations and/or the Shamela
 *     passages used — a separate green "Sources & Citations" page, so
 *     sources are always easy to find and never crowd out the answer.
 *
 * `opts`: { question, shamela } (both optional; plain 2-arg calls work).
 */
export function buildAIAnswerPages(answer, citationLines, opts = {}) {
    const { question = '', shamela = null } = opts;

    const answerPages = chunkText(answer).map((description) => ({ title: null, description, kind: 'answer' }));
    if (!answerPages.length) answerPages.push({ title: null, description: 'The AI returned an empty answer.', kind: 'answer' });

    if (question) {
        const label = String(question).length > QUESTION_HEADER_MAX
            ? `${String(question).slice(0, QUESTION_HEADER_MAX)}…`
            : String(question);
        answerPages[0].description = `**❓ ${label}**\n\n${answerPages[0].description}`;
    }

    // ---- sources material ----
    const sections = [];
    const citations = citationLines.length ? formatCitations(citationLines) : '';
    if (citations) sections.push(`**From the answer**\n\n${citations}`);

    const shamelaLinks = formatShamelaSources(shamela);
    if (shamelaLinks.length) sections.push(`**Shamela library passages used**\n\n${shamelaLinks.join('\n\n')}`);

    // The search deep link is always offered (integration enabled): users
    // can check the library themselves even when the live search was
    // blocked or found nothing.
    const exploreQuery = String(shamela?.query || question || '').slice(0, 80);
    if (shamela?.searchUrl && exploreQuery) {
        sections.push(`**Explore further**\n\n[Search "${exploreQuery}" in Al-Maktaba Al-Shamela](${shamela.searchUrl})`);
    }

    const pages = answerPages;
    if (sections.length) {
        // Pack the sections into page(s) so links never get split.
        const blocks = sections.join('\n\n').split('\n\n');
        let pageText = '';
        for (const block of blocks) {
            if (pageText && pageText.length + block.length + 2 > PAGE_CHAR_LIMIT) {
                pages.push({ title: '📚 Sources & Citations', description: pageText, kind: 'sources' });
                pageText = block;
            } else {
                pageText = pageText ? `${pageText}\n\n${block}` : block;
            }
        }
        if (pageText) pages.push({ title: '📚 Sources & Citations', description: pageText, kind: 'sources' });
    }
    return pages;
}

// ---------------------------------------------------------------- embeds

// Footer label per provider — the footer says who actually answered.
const PROVIDER_LABELS = {
    chatgpt: 'Powered by ChatGPT',
    gemini: 'Powered by Gemini',
    kimi: 'Powered by Kimi K3.1 Pro',
    'nemotron-ultra': 'Powered by Nemotron 3 Ultra',
    qwen: 'Powered by Qwen',
    nemotron: 'Powered by NVIDIA Nemotron',
    deepseek: 'Powered by DeepSeek',
};

function renderPage(pages, index, { botIconURL = null, provider = 'gemini' } = {}) {
    const page = pages[index];
    const isSources = page.kind === 'sources';
    const embed = new EmbedBuilder()
        .setColor(isSources ? GREEN : GOLD)
        .setTimestamp();

    if (botIconURL) {
        embed.setAuthor({ name: 'TitanBot AI', iconURL: botIconURL });
    } else {
        embed.setAuthor({ name: 'TitanBot AI' });
    }

    const disclaimer = 'AI can make mistakes — verify important answers';
    const poweredBy = PROVIDER_LABELS[provider] || PROVIDER_LABELS.gemini;
    embed.setFooter({
        text: pages.length > 1
            ? `Page ${index + 1} of ${pages.length} · ${poweredBy} · ${disclaimer}`
            : `${poweredBy} · ${disclaimer}`,
    });

    if (page.title) embed.setTitle(page.title);
    return embed.setDescription(page.description);
}

function buildNavRow(total, index) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('titan_ai_prev')
            .setStyle(ButtonStyle.Primary)
            .setEmoji('⬅️')
            .setDisabled(index <= 0),
        new ButtonBuilder()
            .setCustomId('titan_ai_page')
            .setStyle(ButtonStyle.Secondary)
            .setLabel(`${index + 1} / ${total}`)
            .setDisabled(true),
        new ButtonBuilder()
            .setCustomId('titan_ai_next')
            .setStyle(ButtonStyle.Primary)
            .setEmoji('➡️')
            .setDisabled(index >= total - 1),
    );
}

/**
 * Attach the ⬅️ / ➡️ pagination to a posted bot message (works for both
 * interaction replies and channel messages — both are Messages in d.js 14).
 * Only the person who asked can flip the pages.
 */
export function attachAIPagination(sentMessage, pages, { askerId = null, botIconURL = null, provider = 'gemini' } = {}) {
    if (!sentMessage || pages.length <= 1) return;

    const collector = sentMessage.createMessageComponentCollector({ componentType: ComponentType.Button, time: COLLECTOR_MS });
    collector.on('collect', async (component) => {
        if (askerId && component.user?.id && component.user.id !== askerId) {
            return component.reply({
                content: 'These pages belong to someone else\'s question — ask the AI yourself with **/ask** or by mentioning me!',
                flags: MessageFlags.Ephemeral,
            }).catch(() => {});
        }
        let index = Number(sentMessage.__aiPageIndex || 0);
        if (component.customId === 'titan_ai_prev') index = Math.max(0, index - 1);
        else if (component.customId === 'titan_ai_next') index = Math.min(pages.length - 1, index + 1);
        else return;
        sentMessage.__aiPageIndex = index;
        await component.update({ embeds: [renderPage(pages, index, { botIconURL, provider })], components: [buildNavRow(pages.length, index)] }).catch(() => {});
    });
    collector.on('end', () => {
        sentMessage.edit({ components: [] }).catch(() => {});
    });
}

function thinkingEmbed(question, botIconURL) {
    const label = String(question || '').length > QUESTION_HEADER_MAX
        ? `${String(question).slice(0, QUESTION_HEADER_MAX)}…`
        : String(question || '');
    const embed = new EmbedBuilder()
        .setColor(GOLD)
        .setDescription(label ? `🤔 Thinking about **${label}**…` : '🤔 Thinking…')
        .setTimestamp();
    if (botIconURL) embed.setAuthor({ name: 'TitanBot AI', iconURL: botIconURL });
    return embed;
}

function errorEmbed(detail) {
    return new EmbedBuilder()
        .setColor(RED)
        .setTitle('AI request failed')
        .setDescription(`\`\`\`\n${String(detail || '').slice(0, 800)}\n\`\`\``)
        .setTimestamp();
}

function botIconOf(source) {
    try {
        const client = source?.client ?? source;
        const url = client?.user?.displayAvatarURL?.();
        return typeof url === 'string' ? url : null;
    } catch {
        return null;
    }
}

// Shared "ask → pages" step for both entry points. Throws on AI failure.
// Returns { pages, provider } so the embed footer can say who answered.
async function composeAnswerPages(question, botIconURL) {
    const { raw, shamela, provider } = await answerWithShamela(question);
    const { answer, citationLines } = splitAnswerAndCitations(raw);
    const pages = buildAIAnswerPages(answer, citationLines, { question, shamela });
    return { pages, provider: provider || 'gemini' };
}

/**
 * Slash-interaction flow (/ask): edits the deferred reply from "Thinking…"
 * into the detailed paginated answer.
 */
export async function sendAIAnswer(interaction, question) {
    if (!isAIEnabled()) {
        return interaction.editReply({
            embeds: [new EmbedBuilder().setColor(GOLD).setTitle('AI is not configured yet').setDescription(aiSetupLines())],
        }).catch(() => {});
    }

    const questionLabel = question.length > 150 ? `${question.slice(0, 150)}…` : question;
    await interaction.editReply({
        embeds: [thinkingEmbed(questionLabel)],
    }).catch(() => {});

    let pages;
    let provider;
    try {
        ({ pages, provider } = await composeAnswerPages(question, botIconOf(interaction)));
    } catch (error) {
        logger.error('AI request failed:', error.message || error);
        return interaction.editReply({ embeds: [errorEmbed(error.message || error)] }).catch(() => {});
    }

    const components = pages.length > 1 ? [buildNavRow(pages.length, 0)] : [];
    const sent = await interaction.editReply({ embeds: [renderPage(pages, 0, { botIconURL: botIconOf(interaction), provider })], components }).catch(() => null);
    if (sent) {
        sent.__aiPageIndex = 0;
        attachAIPagination(sent, pages, { askerId: interaction.user?.id, botIconURL: botIconOf(interaction), provider });
    }
}

/**
 * Message flow (@mentions / replies): posts a "Thinking…" reply, then edits
 * it into the same detailed paginated answer. `message` is the user's
 * message that triggered the answer.
 */
export async function sendAIAnswerToMessage(message, question) {
    const botIconURL = botIconOf(message);

    if (!isAIEnabled()) {
        await message.reply({
            embeds: [new EmbedBuilder().setColor(GOLD).setTitle('AI is not configured yet').setDescription(aiSetupLines())],
            allowedMentions: { repliedUser: false },
        }).catch(() => {});
        return;
    }

    await message.channel?.sendTyping?.().catch(() => {});
    const thinking = await message.reply({
        embeds: [thinkingEmbed(question)],
        allowedMentions: { repliedUser: false },
    }).catch(() => null);
    if (!thinking) return;

    let pages;
    let provider;
    try {
        ({ pages, provider } = await composeAnswerPages(question, botIconURL));
    } catch (error) {
        logger.error('AI request failed:', error.message || error);
        await thinking.edit({ embeds: [errorEmbed(error.message || error)] }).catch(() => {});
        return;
    }

    const components = pages.length > 1 ? [buildNavRow(pages.length, 0)] : [];
    const sent = await thinking.edit({ embeds: [renderPage(pages, 0, { botIconURL, provider })], components }).catch(() => null);
    if (sent) {
        sent.__aiPageIndex = 0;
        attachAIPagination(sent, pages, { askerId: message.author?.id, botIconURL, provider });
    }
}

export const AI_COLORS = { GOLD, GREEN, RED };
export const AI_PAGE_LIMIT = PAGE_CHAR_LIMIT;

export default {
    isAIEnabled,
    aiSetupLines,
    askAI,
    askKimi,
    askNemotronUltra,
    askQwen,
    askNemotron,
    askDeepSeek,
    answerWithShamela,
    splitAnswerAndCitations,
    buildAIAnswerPages,
    sendAIAnswer,
    sendAIAnswerToMessage,
    attachAIPagination,
    aiConfig,
    pickBestModel,
};
