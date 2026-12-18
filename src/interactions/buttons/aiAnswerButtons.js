// aiAnswerButtons.js — pagination + actions for the Components V2 answer
// cards (part 5/7 of the AI overhaul).
//
// render.js builds the buttons INSIDE the container with the custom ids
//   ai_prev / ai_page / ai_next   — pagination (◀ i/n ▶)
//   ai_sources                    — jump to the Sources & Citations page
//   ai_delete                     — remove the card (asker or moderators)
// and the interaction loader registers every handler in this file by name,
// so the router in events/interactionCreate.js dispatches them with
// client.buttons.get('ai_prev') etc. — no per-message collectors needed.
//
// Page state lives in a small in-memory store keyed by the answer message
// id (30-minute TTL, 200 entries): flipping pages never re-runs the AI,
// and after a restart or expiry the buttons answer with a polite note
// instead of an "interaction failed" flash.
//
// Permissions mirror the old embed flow: only the person who asked can
// flip the pages; the delete button also accepts Manage Messages.

import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { getAISettings } from '../../services/ai/settings.js';
import { buildAnswerPayload } from '../../services/ai/render.js';
import { logger } from '../../utils/logger.js';

const STATE_TTL_MS = 30 * 60 * 1000;
const STATE_MAX = 200;

/** messageId → { pages, pageIndex, notice, providerId, question,
 *               attachmentUrl, askerId, at } */
const states = new Map();

/** Called by aiService.js right after the final card is painted. */
export function registerAIAnswer(messageId, state) {
    if (!messageId || !state?.pages?.length) return;
    states.set(messageId, { ...state, at: Date.now() });
    if (states.size > STATE_MAX) states.delete(states.keys().next().value);
}

function lookup(messageId) {
    const state = states.get(messageId);
    if (!state) return null;
    if (Date.now() - (state.at || 0) > STATE_TTL_MS) {
        states.delete(messageId);
        return null;
    }
    return state;
}

function expiredNote(interaction) {
    return interaction.reply({
        content: 'This answer\'s pages expired (older than 30 minutes or posted before the last restart) — ask again and I\'ll resend it.',
        flags: MessageFlags.Ephemeral,
    }).catch(() => {});
}

function notYourPages(interaction) {
    return interaction.reply({
        content: 'These pages belong to someone else\'s question — ask the AI yourself with **/ask** or by mentioning me!',
        flags: MessageFlags.Ephemeral,
    }).catch(() => {});
}

async function showPage(interaction, state, index) {
    state.pageIndex = Math.max(0, Math.min(state.pages.length - 1, index));
    const settings = await getAISettings();
    await interaction.update(buildAnswerPayload(settings, state)).catch(() => {});
}

// Sweeper: drop expired states so the map never grows unbounded.
const sweeper = setInterval(() => {
    const now = Date.now();
    for (const [key, state] of states) {
        if (now - (state.at || 0) > STATE_TTL_MS) states.delete(key);
    }
}, 5 * 60 * 1000);
sweeper.unref?.();

const aiPrev = {
    name: 'ai_prev',
    async execute(interaction) {
        const state = lookup(interaction.message?.id);
        if (!state) return expiredNote(interaction);
        if (state.askerId && interaction.user?.id && interaction.user.id !== state.askerId) return notYourPages(interaction);
        return showPage(interaction, state, (state.pageIndex || 0) - 1);
    },
};

const aiNext = {
    name: 'ai_next',
    async execute(interaction) {
        const state = lookup(interaction.message?.id);
        if (!state) return expiredNote(interaction);
        if (state.askerId && interaction.user?.id && interaction.user.id !== state.askerId) return notYourPages(interaction);
        return showPage(interaction, state, (state.pageIndex || 0) + 1);
    },
};

// The page counter is a disabled label button — it never fires, but a
// defensive no-op keeps the router happy if a client ever sends it.
const aiPage = {
    name: 'ai_page',
    async execute(interaction) {
        return interaction.deferUpdate().catch(() => {});
    },
};

const aiDelete = {
    name: 'ai_delete',
    async execute(interaction) {
        const messageId = interaction.message?.id;
        const state = lookup(messageId);
        if (!state) return expiredNote(interaction);

        const isAsker = state.askerId && interaction.user?.id === state.askerId;
        const canModerate = Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages));
        if (!isAsker && !canModerate) {
            return interaction.reply({
                content: 'Only the person who asked (or a moderator) can delete this answer.',
                flags: MessageFlags.Ephemeral,
            }).catch(() => {});
        }

        await interaction.deferUpdate().catch(() => {});
        if (messageId) states.delete(messageId);
        await interaction.message.delete().catch((error) => {
            logger.debug(`[ai-buttons] could not delete answer message: ${error?.message || error}`);
        });
    },
};

const aiSources = {
    name: 'ai_sources',
    async execute(interaction) {
        const state = lookup(interaction.message?.id);
        if (!state) return expiredNote(interaction);
        if (state.askerId && interaction.user?.id && interaction.user.id !== state.askerId) return notYourPages(interaction);

        const index = state.pages.findIndex((page) => page.kind === 'sources');
        if (index === -1) {
            // The button is disabled when there is nothing to cite — this
            // only triggers for stale cards from before an edit.
            return interaction.reply({
                content: 'This answer has no sources page.',
                flags: MessageFlags.Ephemeral,
            }).catch(() => {});
        }
        return showPage(interaction, state, index);
    },
};

export default [aiPrev, aiNext, aiPage, aiDelete, aiSources];
