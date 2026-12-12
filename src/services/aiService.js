// aiService.js — TitanBot AI answers, powered by your Gemini API key.
//
// One key is all you need: GEMINI_API_KEY (free from
// https://aistudio.google.com/apikey, starts with "AIza"). Set it in
// Railway → Variables (or .env locally) and the model and Google's
// OpenAI-compatible endpoint are used automatically.
//
// Google regularly renames/retires Gemini models (e.g. gemini-2.5-flash was
// deprecated in Dec 2026). Instead of hard-failing with a 404, the service:
//   1. uses the rolling alias "gemini-flash-latest" by default;
//   2. cleans AI_MODEL values (strips quotes / "models/" prefix);
//   3. on 404 / "unexpected model name format", lists the models the key
//      can actually use (GET /v1beta/openai/models) and retries once with
//      the best available model. The discovered model is cached for the
//      process lifetime.
// Optional tuning: AI_MODEL, AI_MAX_TOKENS, AI_TIMEOUT_MS, AI_SYSTEM_PROMPT,
// AI_429_RETRIES.

import { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType } from 'discord.js';
import { logger } from '../utils/logger.js';

const GOLD = '#F1C40F';
const RED = '#ED4245';
const PAGE_CHAR_LIMIT = 3600;
const COLLECTOR_MS = 5 * 60 * 1000;

const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai';
const GEMINI_DEFAULT_MODEL = 'gemini-flash-latest';

const DEFAULT_SYSTEM_PROMPT = [
    'You are TitanBot, the server\'s AI assistant. Give accurate, well-structured answers.',
    '',
    'Formatting rules (your answer is posted inside a Discord embed):',
    '- Open with the direct answer in one or two sentences.',
    '- Use short paragraphs (2-4 sentences). Never use markdown headings (#, ##).',
    '- Bold the key phrases with **double asterisks** so the answer is easy to scan.',
    '- Put important quotes (verses, hadith, laws, documentation) in a blockquote paragraph starting with "> ".',
    '- Keep a neutral, respectful tone. Never invent quotes, names, numbers or URLs.',
    '',
    'Sources:',
    '- When you rely on a source, mention it inline like (Source: Ash-Sharh al-Mumti\', 13/182).',
    '- End the reply with a citations block formatted EXACTLY like this:',
    '**Citations**',
    '[1] Site or book name – https://example.com/source',
    '[2] Site or book name – https://example.com/source',
    '- One entry per line, real URLs only. If there are no sources, omit the citations block entirely.',
].join('\n');

// Keys are pasted by hand into Railway Variables or .env — strip the usual
// paste accidents (quotes, spaces, newlines) before the key is ever sent.
function cleanKey(raw) {
    let key = String(raw ?? '').replace(/\s+/g, '');
    const quoted = key.match(/^(["'`])(.*)\1$/);
    if (quoted) key = quoted[2];
    return key;
}

function geminiKey() {
    return cleanKey(process.env.GEMINI_API_KEY || '');
}

// AI_MODEL suffers the same paste accidents as keys ("gemini-2.5-flash" with
// quotes, "models/gemini-2.5-flash", trailing spaces). A malformed model
// name makes Google return 400 "unexpected model name format", and leftover
// non-Gemini names (glm-*, gpt-*) are always 404 — both are ignored in favor
// of the default.
function cleanModel(raw) {
    let model = String(raw ?? '').trim().replace(/\s+/g, '');
    const quoted = model.match(/^(["'`])(.*)\1$/);
    if (quoted) model = quoted[2];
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
        maxTokens: Number(process.env.AI_MAX_TOKENS || 1200),
        timeoutMs: Number(process.env.AI_TIMEOUT_MS || 60000),
    };
}

/** True when a Gemini API key is configured. */
export function isAIEnabled() {
    return Boolean(geminiKey());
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
        '**Where:** Railway → your service → **Variables** (or `.env` locally).',
    ].join('\n');
}

async function requestChat(cfg, question) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
    try {
        const response = await fetch(`${cfg.baseUrl}/chat/completions`, {
            method: 'POST',
            signal: controller.signal,
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${cfg.apiKey}`,
            },
            body: JSON.stringify({
                model: cfg.model,
                max_tokens: cfg.maxTokens,
                messages: [
                    { role: 'system', content: cfg.systemPrompt },
                    { role: 'user', content: question },
                ],
            }),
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
            const error = new Error(`Gemini API returned ${response.status}${detail ? `: ${detail}` : ''}`);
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
        return data?.choices?.[0]?.message?.content?.trim() || '';
    } finally {
        clearTimeout(timer);
    }
}

// ── model discovery ──────────────────────────────────────────────────────────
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

/** Ask Gemini for an answer. Throws on failure. */
export async function askAI(question) {
    const cfg = aiConfig();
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
    // gemini-2.5-flash in Dec 2026, for example); 400 "unexpected model
    // name format" = a malformed model reached the API. Both are solved the
    // same way: list the models this key can use and retry once with the
    // best one.
    let modelRecovered = false;

    for (;;) {
        try {
            const answer = await requestChat(cfg, question);
            if (!answer) throw new Error('Gemini returned an empty answer.');
            return answer;
        } catch (error) {
            if (error.statusCode === 429 && fourTwoNines < MAX_429_RETRIES) {
                fourTwoNines += 1;
                const waitMs = error.retryAfterMs ?? 2000 * fourTwoNines;
                logger.warn(`Gemini rate limited (429); retry ${fourTwoNines}/${MAX_429_RETRIES} in ${waitMs}ms`);
                await new Promise((resolve) => setTimeout(resolve, waitMs));
                continue;
            }
            if (error.statusCode === 401 || error.statusCode === 403) {
                const shown = cfg.apiKey;
                const masked = shown ? `${shown.slice(0, 6)}…${shown.slice(-4)} (len ${shown.length})` : '(empty)';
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

/** Build the paginated gold embeds (answer + citations pages). */
export function buildAIAnswerPages(answer, citationLines) {
    const pages = chunkText(answer).map((description) => ({ title: null, description }));
    const citations = citationLines.length ? formatCitations(citationLines) : '';
    if (!citations) return pages;

    const last = pages[pages.length - 1];
    if (last.description.length + citations.length + 32 <= PAGE_CHAR_LIMIT) {
        last.description = `${last.description}\n\n**Citations**\n\n${citations}`;
    } else {
        // Pack citations page(s) entry by entry so links never get split.
        const entries = citations.split('\n\n');
        let pageText = '';
        for (const entry of entries) {
            if (pageText && pageText.length + entry.length + 2 > PAGE_CHAR_LIMIT) {
                pages.push({ title: 'Citations', description: pageText });
                pageText = entry;
            } else {
                pageText = pageText ? `${pageText}\n\n${entry}` : entry;
            }
        }
        if (pageText) pages.push({ title: 'Citations', description: pageText });
    }
    return pages;
}

function renderPage(pages, index) {
    const page = pages[index];
    const embed = new EmbedBuilder()
        .setColor(GOLD)
        .setFooter({
            text: `The server's AI assistant · AI is, of course, AI, and thus can make mistakes · Page ${index + 1} of ${pages.length}`,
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
            .setCustomId('titan_ai_next')
            .setStyle(ButtonStyle.Primary)
            .setEmoji('➡️')
            .setDisabled(index >= total - 1),
    );
}

/**
 * Full flow for a slash interaction: edit the "Thinking…" reply into the
 * gold paginated answer (with ⬅️ / ➡️ buttons for 5 minutes).
 */
export async function sendAIAnswer(interaction, question) {
    const cfg = aiConfig();

    if (!cfg.apiKey) {
        return interaction.editReply({
            embeds: [new EmbedBuilder().setColor(GOLD).setTitle('AI is not configured yet').setDescription(aiSetupLines())],
        }).catch(() => {});
    }

    const questionLabel = question.length > 150 ? `${question.slice(0, 150)}…` : question;
    await interaction.editReply({
        embeds: [new EmbedBuilder().setColor(GOLD).setDescription(`🤔 Thinking about **${questionLabel}**…`)],
    }).catch(() => {});

    let raw;
    try {
        raw = await askAI(question);
        if (!raw) throw new Error('The AI returned an empty answer.');
    } catch (error) {
        logger.error('AI request failed:', error.message || error);
        const detail = String(error.message || error).slice(0, 800);
        return interaction.editReply({
            embeds: [new EmbedBuilder().setColor(RED).setTitle('AI request failed').setDescription(`\`\`\`\n${detail}\n\`\`\``)],
        }).catch(() => {});
    }

    const { answer, citationLines } = splitAnswerAndCitations(raw);
    const pages = buildAIAnswerPages(answer, citationLines);
    if (!pages.length) {
        return interaction.editReply({ content: 'The AI returned an empty answer.' }).catch(() => {});
    }

    let index = 0;
    const components = pages.length > 1 ? [buildNavRow(pages.length, index)] : [];
    const sent = await interaction.editReply({ embeds: [renderPage(pages, index)], components }).catch(() => null);
    if (!sent || pages.length === 1) return;

    const collector = sent.createMessageComponentCollector({ componentType: ComponentType.Button, time: COLLECTOR_MS });
    collector.on('collect', async (component) => {
        if (component.customId === 'titan_ai_prev') index = Math.max(0, index - 1);
        else if (component.customId === 'titan_ai_next') index = Math.min(pages.length - 1, index + 1);
        await component.update({ embeds: [renderPage(pages, index)], components: [buildNavRow(pages.length, index)] }).catch(() => {});
    });
    collector.on('end', () => {
        sent.edit({ components: [] }).catch(() => {});
    });
}

export const AI_COLORS = { GOLD, RED };
export const AI_PAGE_LIMIT = PAGE_CHAR_LIMIT;

export default {
    isAIEnabled,
    aiSetupLines,
    askAI,
    splitAnswerAndCitations,
    buildAIAnswerPages,
    sendAIAnswer,
    aiConfig,
    pickBestModel,
};
