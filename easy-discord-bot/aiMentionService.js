// aiMentionService.js — talk to the AI by @mentioning the bot or replying
// to one of its messages, no slash command needed.
//
//   "@TitanBot how do I calculate zakat on savings?"
//   (reply to any bot message) "and what about gold?"
//
// Triggers:
//   - a direct @mention of the bot (alone or with the question after it);
//   - a reply to ANY message authored by the bot, EXCEPT messages that carry
//     one of the bot's own interactive buttons (dashboards, tickets, music,
//     reaction panels...). Those panels have their own flows; an accidental
//     reply should not fire an AI answer.
//
// Everything is defensive: a message that does not look like a real
// question, or a service that is off, just returns false and the message is
// left untouched.

import { isAIEnabled, sendAIAnswerToMessage } from '../services/aiService.js';
import { logger } from '../utils/logger.js';
import { getConfigValue } from '../services/config/guildConfig.js';
import { checkRateLimit } from '../utils/rateLimiter.js';

// Minimum characters of actual content for a message to count as a question.
const MIN_QUESTION_LEN = 2;
// Hard cap, same as /ask.
const MAX_QUESTION_LEN = 1000;
// Global per-user cooldown between AI answers (the mention flow has no
// slash-command cooldown screen, so it needs its own guard).
const MENTION_COOLDOWN_MS = Number(process.env.AI_MENTION_COOLDOWN_MS || 6000);
const RATE_KEY_PREFIX = 'ai-mention:';
const RATE_ATTEMPTS = 1;
const RATE_WINDOW_MS = MENTION_COOLDOWN_MS;

/** Strip the bot mention (canonical <@id> and raw @id forms) from text. */
function stripMention(content, botId) {
    let text = String(content || '');
    const mention = text.match(new RegExp(`^\\s*(?:<@!?${botId}>|@${botId})\\s*`));
    if (mention) text = text.slice(mention[0].length);
    return text.trim();
}

/**
 * Decide whether `message` is an AI trigger and return the question, or null
 * when the message should be ignored. Exported for tests.
 *
 * @param {Message} message the incoming message
 * @param {string} botId the bot's own user id
 */
export function extractAIQuestion(message, botId) {
    if (!message || !botId) return null;

    const content = String(message.content || '').trim();
    if (!content) return null;

    // Case 1: direct @mention of the bot.
    const mentionedUs = message.mentions?.users?.has(botId)
        || content.includes(`<@${botId}>`)
        || content.includes(`<@!${botId}>`);

    let question = null;
    if (mentionedUs) {
        question = stripMention(content, botId);
    } else if (message.reference?.messageId) {
        // Case 2: reply to a bot message. `mentions.repliedUser` is only
        // populated when the referenced message is cached — the async
        // resolveReplyTarget() path in handleAIMention covers the rest.
        const referenced = message.mentions?.repliedUser;
        if (referenced?.id === botId) question = content;
    }

    if (!question || question.length < MIN_QUESTION_LEN) return null;
    return question.slice(0, MAX_QUESTION_LEN);
}

/**
 * Resolve the message a reply points at (null when it cannot be fetched).
 * Uses the cached repliedUser for the author when present, otherwise fetches
 * the referenced message.
 */
async function resolveReplyTarget(message, client) {
    const referencedId = message.reference?.messageId;
    if (!referencedId || !message.channel?.messages) return null;
    try {
        const referenced = await message.channel.messages.fetch(referencedId);
        return referenced ?? null;
    } catch {
        return null;
    }
}

/**
 * The messageCreate hook. Returns true when the message was handled as an
 * AI question (so the caller can skip the rest of the pipeline).
 */
export async function handleAIMention(message, client) {
    try {
        if (message.author.bot || !message.guild) return false;

        const botId = client.user?.id;
        if (!botId || message.author.id === botId) return false;

        // Per-guild switch: AI_MENTION_GUILD=true/false for everyone, or a
        // stored config value (aiMentionEnabled) for this server.
        const envSwitch = process.env.AI_MENTION_GUILD;
        let enabled = envSwitch !== 'false';
        if (envSwitch === undefined) {
            const setting = await getConfigValue(client, message.guild.id, 'aiMentionEnabled', true);
            enabled = setting !== false;
        }
        if (!enabled) return false;

        let question = extractAIQuestion(message, botId);

        // Reply path: always fetch the referenced bot message so its
        // components (interactive panels) can be checked.
        let replyTarget = null;
        const isReply = Boolean(message.reference?.messageId)
            && String(message.content || '').trim().length >= MIN_QUESTION_LEN
            && !message.mentions?.users?.has(botId);
        if (isReply) {
            replyTarget = await resolveReplyTarget(message, client);
            if (replyTarget?.author?.id === botId && !question) {
                question = String(message.content).trim().slice(0, MAX_QUESTION_LEN);
            }
        }
        if (!question) return false;

        // Never fire when the referenced bot message is an interactive
        // panel (dashboards, tickets, music...): those have their own flows.
        if (replyTarget?.components?.length > 0) return false;

        if (!isAIEnabled()) {
            // Only tell the user how to enable AI when they clearly asked the
            // bot a question.
            await message.reply({
                content: 'AI answers are not configured yet — the server owner can enable them with a free **Gemini API key** (see `/ask`).',
                allowedMentions: { repliedUser: true },
            }).catch(() => {});
            return true;
        }

        // Cooldown: one AI answer per user per window.
        const allowed = await checkRateLimit(`${RATE_KEY_PREFIX}${message.author.id}`, RATE_ATTEMPTS, RATE_WINDOW_MS);
        if (!allowed) {
            await message.react('⏳').catch(() => {});
            return true;
        }

        await sendAIAnswerToMessage(message, question);
        return true;
    } catch (error) {
        logger.error('AI mention handling failed:', error);
        return false;
    }
}

export default { handleAIMention, extractAIQuestion };
