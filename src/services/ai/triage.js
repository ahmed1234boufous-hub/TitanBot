// triage.js — the minor models: a fast pre-step that looks at every prompt
// BEFORE the big models answer.
//
// Three configurable slots (dashboard > Routing & Minors, or the
// MINOR1..3_* env vars — any OpenAI-compatible API works) each get the
// question plus lightweight context (username, roles, channel, whether
// attachments were sent) and reply with a tiny JSON verdict:
//
//   { "complexity": "simple|medium|complex",
//     "needsWeb":    true|false,
//     "importance":  1-5,
//     "notice":      "short footer phrase or empty",
//     "recommended": "gemini|kimi|nemotron-ultra|qwen|nemotron|deepseek|chatgpt" }
//
// What it drives (all editable in the dashboard):
//   * complexity  → which major provider answers first (fast models for
//     simple questions, heavyweight reasoning models for complex ones);
//   * needsWeb    → ChatGPT browser mode goes first when enabled;
//   * importance  → user weight (1-5). Boosts per user id / role name can
//     be configured; high importance gets the best model and a bigger
//     token budget, low importance gets the fast models and a brevity
//     hint;
//   * notice      → an optional short phrase appended under the answer
//     (a tip, a gentle warning for spam, ...). A static notice can be
//     forced from the dashboard too.
//
// The first configured minor answers; if it is down the second, then the
// third, then a local heuristic takes over — routing never blocks the
// answer for more than triageTimeoutMs.
//
// Company-agnostic on purpose: slots are not attached to one specific
// model — swap GLM for any other Z.ai model, DeepSeek Flash for any other
// DeepSeek model, Muse for anything, without touching code.

import { logger } from '../../utils/logger.js';
import { getAISettings, effectiveMinorConfig, PROVIDER_IDS } from './settings.js';

const TRIAGE_SYSTEM_PROMPT = [
    'You are the routing brain of a Discord server bot. You NEVER answer the question.',
    'Look at the user\'s message and reply with ONLY one compact JSON object, no markdown fence:',
    '{"complexity":"simple|medium|complex","needsWeb":true|false,"importance":1-5,"notice":"","recommended":"gemini"}',
    '',
    'Rules:',
    '- complexity: simple = greetings/quick facts/one-liners; medium = normal questions; complex = multi-step reasoning, math, comparisons, scholarly analysis, long structured requests.',
    '- needsWeb: true only when the answer clearly needs fresh/live web information (news, prices, today\'s events, latest versions).',
    '- importance: how seriously to treat this request. 1-2 = spam, jokes, trolling, gibberish; 3 = a normal genuine question; 4-5 = urgent, detailed or scholarly requests, or a clearly valued member asking.',
    '- notice: USUALLY empty string. Occasionally (not every time) a single short footer remark for the answer, max 110 characters — a helpful tip, a kind nudge, or a gentle warning for low-quality questions. Never mention the user by name, never mention models or routing.',
    '- recommended: the best major provider id for this question, one of gemini, kimi, nemotron-ultra, qwen, nemotron, deepseek — or null when unsure.',
    '- Output ONLY the JSON object.',
].join('\n');

const MINOR_TIMEOUT_CAP_MS = 8000;
const MINOR_COOLDOWN_MS = 60000;

const minorState = {};
const triageStats = { calls: 0, bySource: {}, failures: 0 };

function minorSlot(index) {
    minorState[index] ??= { lastErrorAt: null, lastError: null, cooldownUntil: 0, okCount: 0, errorCount: 0 };
    return minorState[index];
}

export function minorAvailability() {
    return minorState;
}

/** Effective config for minor slot `index` (settings + MINOR{n}_* env). */
export function effectiveMinor(index, settings) {
    return effectiveMinorConfig(index, settings);
}

const MINOR_ANSWER_SYSTEM_PROMPT = [
    'You are the server AI assistant. Give an accurate, well-structured, detailed answer.',
    'Give the direct answer up front, then develop it — background, reasoning, details and practical notes.',
    'Use bold **section lead-ins**, short paragraphs and "- " bullet lists. Never use markdown headings.',
    'End with a citations block ("**Citations**" + one [n] label – url per line) when you relied on sources.',
].join('\n');

/**
 * Ask a minor model to ANSWER directly (not triage) — the optional last
 * resort when every major provider failed.
 */
export async function askMinorAnswer(minor, prompt, timeoutMs = 60000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(5000, timeoutMs));
    try {
        const response = await fetch(`${minor.baseUrl}/chat/completions`, {
            method: 'POST',
            signal: controller.signal,
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${minor.apiKey}` },
            body: JSON.stringify({
                model: minor.model,
                max_tokens: 2000,
                messages: [
                    { role: 'system', content: MINOR_ANSWER_SYSTEM_PROMPT },
                    { role: 'user', content: String(prompt || '').slice(0, 24000) },
                ],
            }),
        });
        if (!response.ok) {
            const detail = await response.text().catch(() => '');
            throw new Error(`${minor.label} returned ${response.status}${detail ? `: ${detail.slice(0, 160)}` : ''}`);
        }
        const data = await response.json();
        const text = data?.choices?.[0]?.message?.content || '';
        if (!text.trim()) throw new Error(`${minor.label} returned an empty answer.`);
        return text;
    } finally {
        clearTimeout(timer);
    }
}

export function getTriageStats() {
    return { ...triageStats, bySource: { ...triageStats.bySource } };
}

/** Ask one minor model for its JSON verdict. Throws on any failure. */
async function askMinor(minor, contextText, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(800, Math.min(timeoutMs, MINOR_TIMEOUT_CAP_MS)));
    try {
        const response = await fetch(`${minor.baseUrl}/chat/completions`, {
            method: 'POST',
            signal: controller.signal,
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${minor.apiKey}` },
            body: JSON.stringify({
                model: minor.model,
                max_tokens: 300,
                temperature: 0,
                messages: [
                    { role: 'system', content: TRIAGE_SYSTEM_PROMPT },
                    { role: 'user', content: contextText },
                ],
            }),
        });
        if (!response.ok) {
            const detail = await response.text().catch(() => '');
            throw new Error(`${minor.label} returned ${response.status}${detail ? `: ${detail.slice(0, 160)}` : ''}`);
        }
        const data = await response.json();
        const text = data?.choices?.[0]?.message?.content || '';
        if (!text.trim()) throw new Error(`${minor.label} returned an empty verdict.`);
        return text;
    } finally {
        clearTimeout(timer);
    }
}

/** Parse the minor's reply into a verdict; throws when nothing usable. */
function parseVerdict(text, minorLabel) {
    let raw = String(text || '').trim();
    const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) raw = fenced[1].trim();
    let parsed = null;
    try {
        parsed = JSON.parse(raw);
    } catch {
        const braces = raw.match(/\{[\s\S]*\}/);
        if (braces) {
            try {
                parsed = JSON.parse(braces[0]);
            } catch {
                parsed = null;
            }
        }
    }
    if (!parsed || typeof parsed !== 'object') {
        throw new Error(`${minorLabel} did not reply with JSON.`);
    }
    return parsed;
}

function normalizeVerdict(parsed) {
    const complexityRaw = String(parsed.complexity || '').toLowerCase();
    const complexity = ['simple', 'medium', 'complex'].includes(complexityRaw) ? complexityRaw : 'medium';
    const needsWeb = parsed.needsWeb === true || String(parsed.needsWeb).toLowerCase() === 'true';
    let importance = Math.round(Number(parsed.importance));
    if (!Number.isFinite(importance)) importance = 3;
    importance = Math.min(5, Math.max(1, importance));
    let notice = String(parsed.notice || '').trim().slice(0, 200);
    if (notice.toLowerCase() === 'null' || notice.toLowerCase() === 'undefined') notice = '';
    let recommended = String(parsed.recommended || '').trim();
    if (!PROVIDER_IDS.includes(recommended)) recommended = null;
    return { complexity, needsWeb, importance, notice, recommended };
}

/** Local fallback when every minor model is unavailable. */
function heuristicVerdict({ question, hasAttachments, userId, roles }, settings) {
    const text = String(question || '');
    const length = text.length;
    const complexSignals = /(why|how come|explain|analyze|compare|versus|vs\.?|prove|derive|calculate|step by step|difference between|استنتاج|قارن|اشرح|تحليل)/i.test(text);
    const simpleSignals = length < 60 && !complexSignals;
    const complexity = simpleSignals ? 'simple' : (length > 300 || complexSignals ? 'complex' : 'medium');
    const needsWeb = /(latest|news|today|now|current|price|weather|score|release|أخبار|اليوم|الآن|سعر)/i.test(text);
    return {
        complexity,
        needsWeb,
        importance: importanceWithBoosts(settings.importance, { userId, roles }),
        notice: '',
        recommended: null,
    };
}

function importanceWithBoosts(importanceCfg, { userId, roles }) {
    let score = Number(importanceCfg?.base) || 3;
    if (userId && importanceCfg?.userBoosts?.[userId]) {
        score += Number(importanceCfg.userBoosts[userId]) || 0;
    }
    for (const role of roles || []) {
        const name = typeof role === 'string' ? role : String(role?.name || '');
        if (name && importanceCfg?.roleBoosts?.[name]) {
            score += Number(importanceCfg.roleBoosts[name]) || 0;
        }
    }
    return Math.min(5, Math.max(1, Math.round(score)));
}

function buildContextText({ question, username, roles, hasAttachments, channelName }) {
    const lines = [
        `Channel: ${String(channelName || 'unknown').slice(0, 60)}`,
        `User: ${String(username || 'unknown').slice(0, 40)}${(roles || []).length ? ` (roles: ${(roles || []).slice(0, 8).map((r) => String(typeof r === 'string' ? r : r?.name || '').slice(0, 30)).filter(Boolean).join(', ')})` : ''}`,
        `Attachments: ${hasAttachments ? 'yes' : 'none'}`,
        'Message:',
        String(question || '').slice(0, 1500),
    ];
    return lines.join('\n');
}

/**
 * Classify a question with the minor models (or the heuristic fallback).
 * NEVER throws and never blocks longer than the triage timeout — routing
 * is an optimization, not a gate.
 */
export async function triageQuestion(input) {
    const settings = await getAISettings();
    const stats = triageStats;
    stats.calls += 1;

    const finish = (verdict, source) => {
        stats.bySource[source] = (stats.bySource[source] || 0) + 1;
        const importance = importanceWithBoosts(settings.importance, input);
        // The minor may move importance by at most ±2 from the configured base.
        const blended = Math.round((verdict.importance + importance) / 2);
        return {
            ...verdict,
            importance: Math.min(5, Math.max(1, blended)),
            source,
        };
    };

    if (!settings.routing.triageEnabled) {
        return finish(heuristicVerdict(input, settings), 'heuristic');
    }

    const contextText = buildContextText(input);
    for (let index = 0; index < 3; index += 1) {
        const minor = effectiveMinorConfig(index, settings);
        if (!minor.configured) continue;
        const state = minorSlot(index);
        if (state.cooldownUntil > Date.now()) continue;
        try {
            const text = await askMinor(minor, contextText, settings.routing.triageTimeoutMs);
            const verdict = normalizeVerdict(parseVerdict(text, minor.label));
            state.okCount += 1;
            state.lastError = null;
            state.cooldownUntil = 0;
            return finish(verdict, minor.id);
        } catch (error) {
            state.errorCount += 1;
            state.lastError = String(error?.message || error).slice(0, 200);
            state.lastErrorAt = Date.now();
            state.cooldownUntil = Date.now() + MINOR_COOLDOWN_MS;
            logger.debug(`[ai-triage] ${minor.label} failed: ${state.lastError}`);
        }
    }

    stats.failures += 1;
    return finish(heuristicVerdict(input, settings), 'heuristic');
}

export default { triageQuestion, getTriageStats, minorAvailability };
