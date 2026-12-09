// aiService.js — TitanBot AI answers, powered by the GLM (Z.ai) API key you
// paste into Railway → Variables (or any OpenAI-compatible provider).
//
// Zero-config GLM: set GLM_API_KEY (recommended — the key from z.ai /
// bigmodel.cn) and the endpoints (https://api.z.ai/api/paas/v4, falling back
// to https://open.bigmodel.cn/api/paas/v4) and model (glm-5.3-flash) are
// picked automatically. Aliases accepted: GLM_KEY, ZHIPU_API_KEY, ZHIPU_KEY.
// A Zhipu-style key ("<id>.<secret>") pasted into AI_API_KEY or
// OPENAI_API_KEY is detected and routed to GLM too. Any other provider works
// with AI_API_KEY + AI_BASE_URL (+ AI_MODEL).
//
// Optional tuning: AI_MAX_TOKENS (1200), AI_TIMEOUT_MS (60000),
// AI_COOLDOWN_MS (4000), AI_SYSTEM_PROMPT, AI_PROVIDER ('glm' to force).

import { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType } from 'discord.js';
import { logger } from '../utils/logger.js';

const GOLD = '#F1C40F';
const RED = '#ED4245';
const PAGE_CHAR_LIMIT = 3600;
const COLLECTOR_MS = 5 * 60 * 1000;

// GLM is served from two OpenAI-compatible platforms; both accept the
// "<id>.<secret>" Zhipu-style keys. They are tried in turn until the key is
// accepted, and the working one is remembered for later requests.
const GLM_ENDPOINTS = [
    'https://api.z.ai/api/paas/v4',
    'https://open.bigmodel.cn/api/paas/v4',
];
const GLM_DEFAULT_MODEL = 'glm-5.3-flash';

let glmEndpointIndex = null; // memoized after the first successful request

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

function glmKey() {
    return process.env.GLM_API_KEY || process.env.ZHIPU_API_KEY || process.env.GLM_KEY || process.env.ZHIPU_KEY || '';
}

// Zhipu (GLM) keys look like "<32-hex id>.<secret>", unlike OpenAI's "sk-...".
function looksLikeGlmKey(key) {
    return /^[0-9a-f]{16,}\./i.test(String(key || ''));
}

function isGlmProvider() {
    const forced = (process.env.AI_PROVIDER || '').trim().toLowerCase();
    if (forced === 'glm') return true;
    if (forced) return false;
    if (process.env.AI_BASE_URL && !process.env.AI_BASE_URL.includes('bigmodel') && !process.env.AI_BASE_URL.includes('z.ai')) return false;
    if (glmKey() && !process.env.AI_API_KEY) return true;
    return looksLikeGlmKey(process.env.AI_API_KEY || process.env.OPENAI_API_KEY || '');
}

function aiConfig() {
    const isGlm = isGlmProvider();
    const apiKey = process.env.AI_API_KEY || glmKey() || process.env.OPENAI_API_KEY || '';
    return {
        apiKey,
        provider: isGlm ? 'glm' : 'openai-compatible',
        baseUrl: (process.env.AI_BASE_URL || (isGlm ? GLM_ENDPOINTS[0] : 'https://api.openai.com/v1')).replace(/\/+$/, ''),
        model: process.env.AI_MODEL || (isGlm ? GLM_DEFAULT_MODEL : 'gpt-4o-mini'),
        systemPrompt: process.env.AI_SYSTEM_PROMPT || DEFAULT_SYSTEM_PROMPT,
        maxTokens: Number(process.env.AI_MAX_TOKENS || 1200),
        timeoutMs: Number(process.env.AI_TIMEOUT_MS || 60000),
        cooldownMs: Number(process.env.AI_COOLDOWN_MS || 4000),
    };
}

/** True when an API key is configured (GLM or any OpenAI-compatible provider). */
export function isAIEnabled() {
    return Boolean(process.env.AI_API_KEY || glmKey() || process.env.OPENAI_API_KEY);
}

/** Human-readable setup help for the "AI is not configured" embed. */
export function aiSetupLines() {
    return [
        'Add one of these keys and restart the bot:',
        '',
        '**GLM (Z.ai) — easiest**',
        '```env',
        'GLM_API_KEY=your-glm-key',
        '```',
        '→ GLM is then used automatically (model **glm-5.3-flash**, change it with AI_MODEL).',
        '',
        '**Any OpenAI-compatible API**',
        '```env',
        'AI_API_KEY=your-key',
        'AI_BASE_URL=https://api.openai.com/v1',
        'AI_MODEL=gpt-4o-mini',
        '```',
        '',
        '**Where:** Railway → your service → **Variables** (or `.env` locally).',
    ].join('\n');
}

function baseUrlsFor(cfg) {
    if (process.env.AI_BASE_URL || cfg.provider !== 'glm') return [cfg.baseUrl];
    if (glmEndpointIndex !== null) return [GLM_ENDPOINTS[glmEndpointIndex]];
    return GLM_ENDPOINTS.slice();
}

async function requestChat(baseUrl, cfg, question, sendThinking) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
    try {
        const response = await fetch(`${baseUrl}/chat/completions`, {
            method: 'POST',
            signal: controller.signal,
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${cfg.apiKey}`,
            },
            body: JSON.stringify({
                model: cfg.model,
                max_tokens: cfg.maxTokens,
                // GLM 4.5+/5.x think by default; a Discord bot wants fast,
                // direct answers, and reasoning tokens would eat the budget.
                ...(sendThinking ? { thinking: { type: 'disabled' } } : {}),
                messages: [
                    { role: 'system', content: cfg.systemPrompt },
                    { role: 'user', content: question },
                ],
            }),
        });

        if (!response.ok) {
            let detail = '';
            try {
                const body = await response.json();
                detail = body?.error?.message || JSON.stringify(body).slice(0, 300);
            } catch {
                // keep detail empty
            }
            const error = new Error(`API returned ${response.status}${detail ? `: ${detail}` : ''}`);
            error.statusCode = response.status;
            throw error;
        }

        const data = await response.json();
        return data?.choices?.[0]?.message?.content?.trim() || '';
    } finally {
        clearTimeout(timer);
    }
}

/** Ask the configured AI provider for an answer. Throws on failure. */
export async function askAI(question) {
    const cfg = aiConfig();
    if (!cfg.apiKey) {
        throw new Error('No AI key set. Add GLM_API_KEY (or AI_API_KEY) to your .env file or Railway Variables, then restart.');
    }
    if (typeof fetch !== 'function') {
        throw new Error('This Node.js version has no fetch(). Deploy on Node 18+.');
    }

    // GLM 4.5+/5.x models accept a "thinking" toggle; older ones do not.
    const useThinkingToggle = /glm-(4\.5|4\.6|4\.7|5)/i.test(cfg.model);

    const urls = baseUrlsFor(cfg);
    let lastError = null;
    for (let i = 0; i < urls.length; i += 1) {
        for (const withThinking of (useThinkingToggle ? [true, false] : [false])) {
            try {
                const answer = await requestChat(urls[i], cfg, question, withThinking);
                if (cfg.provider === 'glm' && !process.env.AI_BASE_URL) glmEndpointIndex = i;
                return answer;
            } catch (error) {
                lastError = error;
                // A 400 can mean this GLM platform rejects the "thinking"
                // toggle — retry once without it before giving up on this
                // endpoint.
                if (withThinking && error.statusCode === 400) continue;
                // 401/403 = wrong platform for this key, 404 = wrong
                // endpoint path — worth trying the next GLM endpoint. Other
                // errors (429, 5xx, model errors, timeouts) are real.
                const retryable = [401, 403, 404].includes(error.statusCode);
                if (!retryable) throw error;
                break;
            }
        }
    }
    throw lastError;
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
};
