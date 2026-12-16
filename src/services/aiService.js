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
//   5. NVIDIA Nemotron 3.5 Lightning (NVIDIA_API_KEY) — fast backup thinking
//      model (nvidia/nemotron-3.5-lightning-30b-a3b). Every NIM request
//      carries NVIDIA's recommended thinking settings (temperature, top_p,
//      chat_template_kwargs.enable_thinking, ...); the hidden
//      reasoning_content/<think> block is stripped and only the final answer
//      reaches Discord;
//   6. Qwen (QWEN_API_KEY, or NVIDIA_API_KEY as fallback) — light secondary
//      backup (qwen/qwen4-35b-a3b);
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
        '  when Gemini fails the bot tries Kimi K3.1 Pro → Nemotron 3 Ultra → Nemotron 3.5 Lightning → Qwen,',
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
