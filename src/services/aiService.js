// aiService.js — TitanBot AI answers (part 6/7 of the AI overhaul).
//
// This file is now the thin Discord-side adapter around the new AI modules:
//   services/ai/settings.js  — every tunable, editable live in /ai-dashboard
//   services/ai/triage.js    — the minor models classify each prompt first
//   services/ai/providers.js — the provider engine (slots, streaming, vision)
//   services/ai/core.js      — cache → triage → hedged race → streaming paint
//   services/ai/render.js    — Components V2 answer cards (template-driven)
//   interactions/buttons/aiAnswerButtons.js — pagination / sources / delete
//
// Flow for /ask, @mentions and replies to the bot:
//   1. a rotating waiting phrase paints immediately (no more "🤔 Thinking…");
//   2. the winning provider streams its answer into the card while it is
//      still being generated; losers are aborted (hedged race in core.js);
//   3. the final card is a Components V2 container built from the
//      dashboard layout template, with the buttons INSIDE the container;
//   4. images/videos attached to a mention are shown to Gemini (vision);
//   5. "draw …" style prompts are answered by Gemini's image model instead
//      (askGeminiImage) and returned as an attached picture.
//
// Public naming policy: cards only ever show the company label —
// "Powered by Gemini" / "Kimi" — never the exact model id (providers.js).
// Setup help lives in aiSetupLines(); every visual/behavioral setting is
// editable live via /ai-dashboard (part 7/7).

import { EmbedBuilder, ButtonStyle } from 'discord.js';
import { logger } from '../utils/logger.js';
import { getAISettings, getAISettingsSync } from './ai/settings.js';
import { answerQuestion } from './ai/core.js';
import { isAIEnabled, askGeminiImage } from './ai/providers.js';
import {
    buildAnswerPayload,
    buildPlainAnswerPayload,
    buildErrorPayload,
    buildWaitingPayload,
    splitAnswerAndCitations,
    buildAnswerPages,
} from './ai/render.js';
import { registerAIAnswer } from '../interactions/buttons/aiAnswerButtons.js';
import {
    V2_FLAG,
    v2Container,
    v2Text,
    v2Separator,
    v2Gallery,
    v2ButtonRow,
} from '../utils/componentsV2.js';

// Older imports keep working: everything below is re-exported from the
// new provider engine (ask.js, stats and future tools can keep importing
// them from aiService.js).
export {
    isAIEnabled,
    aiConfig,
    pickBestModel,
    askAI,
    askGeminiVision,
    askGeminiImage,
    askKimi,
    askNemotronUltra,
    askQwen,
    askNemotron,
    askDeepSeek,
    providerAvailability,
    usableProviderIds,
    providerLabel,
    stripThinking,
    visibleStreamPortion,
} from './ai/providers.js';

const GOLD = '#F1C40F';
const MAX_MEDIA_BYTES = 8 * 1024 * 1024;   // per attachment
const MAX_MEDIA_TOTAL = 15 * 1024 * 1024;  // per question
const MAX_MEDIA_COUNT = 4;

// Conservative draw-intent detection: an action word near an image object
// word (English), or the Arabic equivalents. Everything else answers text.
const DRAW_INTENT_EN_RE = /\b(?:draw|paint|sketch|generate|create|make|design)\b[\s\S]{0,60}?\b(?:an?\s+)?(?:image|picture|photo|photograph|art|artwork|drawing|illustration|logo|poster|wallpaper|icon|portrait|scene|avatar)\b/i;
const DRAW_INTENT_AR_RE = /(?:ارسم|رسم|صمم)[\s\S]{0,60}?(?:صورة|رسمة|شعار|بورتريه|لوحة)/;

function isDrawIntent(question) {
    const text = String(question || '');
    return DRAW_INTENT_EN_RE.test(text) || DRAW_INTENT_AR_RE.test(text);
}

function imageGenEnabled() {
    return String(process.env.AI_IMAGE_GEN ?? 'true').trim().toLowerCase() !== 'false';
}

/** Human-readable setup help for the "AI is not configured" card. */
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
        '  when Gemini fails the bot races Kimi K3.1 Pro, Nemotron 3 Ultra, Qwen, Nemotron 3.5 Lightning',
        '  (KIMI_API_KEY / QWEN_API_KEY optionally give those their own keys)',
        '- **DeepSeek** — DEEPSEEK_API_KEY, pay-per-use at **platform.deepseek.com** (keys start with "sk-")',
        '',
        'Alternative: **ChatGPT browser mode** — the bot types questions into',
        'chatgpt.com with a saved session (AI_CHATGPT_BROWSER=true +',
        'AI_CHATGPT_SESSION_JSON_B64, see docs/chatgpt-browser-setup.md);',
        'Gemini stays the automatic fallback.',
        '',
        'Optional minor triage models (routing brain): any OpenAI-compatible API via',
        'MINOR1..3_API_KEY / _BASE_URL / _MODEL — everything else is edited in **/ai-dashboard**.',
        '',
        '**Where:** Railway → your service → **Variables** (or `.env` locally).',
        '**After adding keys, restart the service.**',
    ].join('\n');
}

// ---------------------------------------------------------------- media

/**
 * Read one Discord attachment (image/video ≤ 8 MB) into Gemini vision
 * format { mimeType, base64, url }. Returns null when unusable.
 */
export async function collectAttachment(attachment) {
    try {
        const type = String(attachment?.contentType || '').toLowerCase().split(';')[0];
        if (!type.startsWith('image/') && !type.startsWith('video/')) return null;
        if ((attachment.size || 0) > MAX_MEDIA_BYTES) return null;
        const res = await fetch(attachment.url, { signal: AbortSignal.timeout(15000) });
        if (!res.ok) return null;
        const buffer = Buffer.from(await res.arrayBuffer());
        return { mimeType: type, base64: buffer.toString('base64'), url: attachment.url };
    } catch (error) {
        logger.debug(`[ai] could not read attachment: ${error?.message || error}`);
        return null;
    }
}

/** Collect the usable media attachments of a message (≤4 files, ≤15 MB total). */
async function collectMedia(message) {
    const out = [];
    let total = 0;
    for (const attachment of message.attachments?.values() || []) {
        if (out.length >= MAX_MEDIA_COUNT) break;
        if (total + (attachment.size || 0) > MAX_MEDIA_TOTAL) break;
        const media = await collectAttachment(attachment);
        if (!media) continue;
        out.push(media);
        total += attachment.size || 0;
    }
    return out;
}

function rolesOf(member) {
    try {
        return member?.roles?.cache
            ? [...member.roles.cache.values()].slice(0, 8).map((role) => role.name)
            : [];
    } catch {
        return [];
    }
}

function identityOf(settings) {
    return String(settings?.branding?.identity || "I'm Ahmed's puppet").slice(0, 60);
}

// ---------------------------------------------------------------- image cards

function buildImageCardPayload(settings, question, drawn) {
    const image = drawn?.images?.[0];
    if (!image?.buffer) return null;
    const ext = String(image.mimeType || 'image/png').split('/')[1]?.split(';')[0] || 'png';
    const name = `ai-image.${ext}`;
    const caption = String(drawn.text || '').trim() || 'Here is your image.';
    const container = v2Container(settings?.layout?.accentColor || GOLD);
    container.addTextDisplayComponents(v2Text(
        `## 🎨 ${identityOf(settings)}\n\n${caption.slice(0, 1200)}`,
    ));
    container.addMediaGalleryComponents(v2Gallery(`attachment://${name}`, 'Generated by Gemini'));
    container.addSeparatorComponents(v2Separator());
    container.addActionRowComponents(v2ButtonRow([
        ['ai_delete', 'Delete', ButtonStyle.Danger, '🗑️'],
    ]));
    return {
        components: [container],
        flags: V2_FLAG,
        files: [{ attachment: image.buffer, name }],
    };
}

function registerImageState(messageId, question, drawn, askerId) {
    registerAIAnswer(messageId, {
        pages: [{ text: String(drawn?.text || '').trim() || '🎨 Generated image', kind: 'answer' }],
        pageIndex: 0,
        notice: '',
        providerId: 'gemini',
        question,
        attachmentUrl: null,
        askerId,
    });
}

/** Best-effort image generation; null → fall back to the normal flow. */
async function tryDrawImage(question) {
    try {
        return await askGeminiImage(question);
    } catch (error) {
        logger.debug(`[ai] image generation skipped (${error?.message || error}) — answering with text`);
        return null;
    }
}

// ---------------------------------------------------------------- flows
// Every paint below falls back from the full template card → a minimal CV2
// card → plain text. A card build can throw (e.g. a dashboard-saved link
// button with a non-http URL) and a paint can be rejected by the API —
// neither may ever silence a working AI answer.

function firstPageText(state) {
    const pages = Array.isArray(state?.pages) ? state.pages : [];
    if (!pages.length) return '';
    const index = Math.min(Math.max(Number(state?.pageIndex) || 0, 0), pages.length - 1);
    return String(pages[index]?.text || '').trim();
}

function plainAnswerContent(state) {
    return (firstPageText(state) || 'The AI answered, but the answer card could not be rendered.').slice(0, 1900);
}

async function paintAnswerOnInteraction(interaction, settings, state) {
    try {
        const sent = await interaction.editReply({
            ...buildAnswerPayload(settings, state),
            content: '',
            embeds: [],
        });
        if (sent) return sent;
    } catch (error) {
        logger.warn(`[ai] answer card paint failed — falling back (${error?.message || error})`);
    }
    try {
        const sent = await interaction.editReply({
            ...buildPlainAnswerPayload(firstPageText(state), state.notice || ''),
            content: '',
            embeds: [],
        });
        if (sent) return sent;
    } catch (error) {
        logger.warn(`[ai] minimal card paint failed — falling back to plain text (${error?.message || error})`);
    }
    try {
        return await interaction.editReply({ content: plainAnswerContent(state), components: [], embeds: [] });
    } catch (error) {
        logger.warn(`[ai] plain text paint failed: ${error?.message || error}`);
        return null;
    }
}

async function paintAnswerOnMessage(waiting, channel, settings, state) {
    try {
        const sent = await waiting.edit(buildAnswerPayload(settings, state));
        if (sent) return sent;
    } catch (error) {
        logger.warn(`[ai] answer card paint failed — falling back (${error?.message || error})`);
    }
    try {
        const sent = await waiting.edit(buildPlainAnswerPayload(firstPageText(state), state.notice || ''));
        if (sent) return sent;
    } catch (error) {
        logger.warn(`[ai] minimal card paint failed — falling back to plain text (${error?.message || error})`);
    }
    try {
        return await channel?.send?.({
            content: plainAnswerContent(state),
            allowedMentions: { repliedUser: false },
        });
    } catch (error) {
        logger.warn(`[ai] plain text paint failed: ${error?.message || error}`);
        return null;
    }
}

async function paintErrorOnInteraction(interaction, settings, detail) {
    try {
        return await interaction.editReply({
            ...buildErrorPayload(settings, detail),
            content: '',
            embeds: [],
        });
    } catch (error) {
        logger.warn(`[ai] error card paint failed — falling back to plain text (${error?.message || error})`);
    }
    try {
        const text = `⚠️ AI request failed\n\n${String(detail || 'Every provider failed — please try again in a moment.').slice(0, 1700)}`;
        return await interaction.editReply({ content: text, components: [], embeds: [] });
    } catch {
        return null;
    }
}

async function paintErrorOnMessage(waiting, settings, detail) {
    try {
        return await waiting.edit(buildErrorPayload(settings, detail));
    } catch (error) {
        logger.warn(`[ai] error card paint failed — falling back to plain text (${error?.message || error})`);
    }
    try {
        const text = `⚠️ AI request failed\n\n${String(detail || 'Every provider failed — please try again in a moment.').slice(0, 1700)}`;
        return await waiting.edit({ content: text, components: [] });
    } catch {
        return null;
    }
}

async function paintWaitingOnInteraction(interaction, settings, phrase) {
    try {
        return await interaction.editReply({
            ...buildWaitingPayload(settings, phrase),
            content: '',
            embeds: [],
        });
    } catch (error) {
        logger.warn(`[ai] waiting card paint failed — using plain text (${error?.message || error})`);
        return interaction.editReply({ content: `*${String(phrase || '…').slice(0, 290)}*`, components: [], embeds: [] }).catch(() => null);
    }
}

async function paintWaitingOnMessage(message, settings, phrase) {
    try {
        return await message.reply({
            ...buildWaitingPayload(settings, phrase),
            allowedMentions: { repliedUser: false },
        });
    } catch (error) {
        logger.warn(`[ai] waiting card paint failed — using plain text (${error?.message || error})`);
        return message.reply({
            content: `*${String(phrase || '…').slice(0, 290)}*`,
            allowedMentions: { repliedUser: false },
        }).catch(() => null);
    }
}

/** Settings must never hang an answer: a slow DB resolves to defaults. */
async function getSettingsFast() {
    return Promise.race([
        getAISettings(),
        new Promise((resolve) => setTimeout(() => resolve(getAISettingsSync()), 4000)),
    ]);
}

/**
 * Slash-interaction flow (/ask): the deferred reply is edited from the
 * rotating waiting phrases into the streaming, then final, CV2 card.
 * `options.attachments` — media the AI should look at (from /ask <image>).
 */
export async function sendAIAnswer(interaction, question, options = {}) {
    if (!isAIEnabled()) {
        return interaction.editReply({
            embeds: [new EmbedBuilder().setColor(GOLD).setTitle('AI is not configured yet').setDescription(aiSetupLines())],
        }).catch(() => {});
    }

    const settings = await getSettingsFast();
    const attachments = Array.isArray(options.attachments) ? options.attachments.filter(Boolean) : [];
    const askerId = interaction.user?.id;

    // Paint the first waiting phrase right away (it also converts the
    // deferred reply into the CV2 card the rest of the flow edits).
    const phrases = settings.phrases?.length ? settings.phrases : ['…'];
    await paintWaitingOnInteraction(interaction, settings, phrases[0]);

    if (!attachments.length && imageGenEnabled() && isDrawIntent(question)) {
        const drawn = await tryDrawImage(question);
        if (drawn) {
            let payload = null;
            try {
                payload = buildImageCardPayload(settings, question, drawn);
            } catch (error) {
                logger.debug(`[ai] image card skipped (${error?.message || error})`);
            }
            if (payload) {
                const sent = await interaction.editReply({ ...payload, content: '', embeds: [] }).catch(() => null);
                if (sent) {
                    registerImageState(sent.id, question, drawn, askerId);
                    return;
                }
            }
        }
    }

    let pkg;
    try {
        pkg = await answerQuestion({
            question,
            userId: askerId,
            username: interaction.user?.username,
            roles: rolesOf(interaction.member),
            channelName: interaction.channel?.name,
            hasAttachments: attachments.length > 0,
            attachments,
        }, {
            onWaiting: (payload) => interaction.editReply({ ...payload, content: '', embeds: [] }).catch(() => {}),
            onStream: (payload) => interaction.editReply(payload).catch(() => {}),
        });
    } catch (error) {
        logger.error('AI request failed:', error?.message || error);
        await paintErrorOnInteraction(interaction, settings, error?.message || error);
        return;
    }

    const { answer, citationLines } = splitAnswerAndCitations(pkg.raw);
    const state = {
        pages: buildAnswerPages(answer, citationLines, { shamela: pkg.shamela }),
        pageIndex: 0,
        notice: pkg.notice || '',
        providerId: pkg.providerId,
        question,
        attachmentUrl: attachments[0]?.url || null,
        askerId,
    };
    const sent = await paintAnswerOnInteraction(interaction, settings, state);
    if (sent) registerAIAnswer(sent.id, state);
}

/**
 * Message flow (@mentions / replies): posts the waiting card as a reply,
 * streams into it, then edits the final CV2 card in place. Media attached
 * to the message is passed to Gemini vision; "draw …" prompts get a
 * generated image instead.
 */
export async function sendAIAnswerToMessage(message, question) {
    if (!isAIEnabled()) {
        await message.reply({
            embeds: [new EmbedBuilder().setColor(GOLD).setTitle('AI is not configured yet').setDescription(aiSetupLines())],
            allowedMentions: { repliedUser: false },
        }).catch(() => {});
        return;
    }

    const settings = await getSettingsFast();
    await message.channel?.sendTyping?.().catch(() => {});
    const attachments = await collectMedia(message);
    const askerId = message.author?.id;

    const phrases = settings.phrases?.length ? settings.phrases : ['…'];
    const waiting = await paintWaitingOnMessage(message, settings, phrases[0]);
    if (!waiting) return;

    if (!attachments.length && imageGenEnabled() && isDrawIntent(question)) {
        const drawn = await tryDrawImage(question);
        if (drawn) {
            let payload = null;
            try {
                payload = buildImageCardPayload(settings, question, drawn);
            } catch (error) {
                logger.debug(`[ai] image card skipped (${error?.message || error})`);
            }
            if (payload) {
                const sent = await waiting.edit(payload).catch(() => null);
                if (sent) {
                    registerImageState(sent.id, question, drawn, askerId);
                    return;
                }
            }
        }
    }

    let pkg;
    try {
        pkg = await answerQuestion({
            question,
            userId: askerId,
            username: message.author?.username,
            roles: rolesOf(message.member),
            channelName: message.channel?.name,
            hasAttachments: attachments.length > 0,
            attachments,
        }, {
            onWaiting: (payload) => waiting.edit(payload).catch(() => {}),
            onStream: (payload) => waiting.edit(payload).catch(() => {}),
        });
    } catch (error) {
        logger.error('AI request failed:', error?.message || error);
        await paintErrorOnMessage(waiting, settings, error?.message || error);
        return;
    }

    const { answer, citationLines } = splitAnswerAndCitations(pkg.raw);
    const state = {
        pages: buildAnswerPages(answer, citationLines, { shamela: pkg.shamela }),
        pageIndex: 0,
        notice: pkg.notice || '',
        providerId: pkg.providerId,
        question,
        attachmentUrl: attachments[0]?.url || null,
        askerId,
    };
    const sent = await paintAnswerOnMessage(waiting, message.channel, settings, state);
    if (sent) registerAIAnswer(sent.id, state);
}

export default {
    aiSetupLines,
    sendAIAnswer,
    sendAIAnswerToMessage,
    collectAttachment,
    isDrawIntent,
};
