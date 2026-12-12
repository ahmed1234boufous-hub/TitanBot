// embedCodeDashboard.js — shared "Paste Embed Code (JSON)" feature for
// every dashboard (Ticket, Verification, Welcome, Leveling, Moderation...).
//
// The flow in each dashboard:
//   1. showEmbedCodeModal(interaction, { customId, title, currentJson })
//   2. await interaction.awaitModalSubmit(...) (the dashboard's own pattern)
//   3. embedCodeToEmbed(raw)          -> { state, embed } (throws readable errors)
//   4. save the state JSON in guild config (e.g. config.ticketPanelEmbedJson)
//   5. embedFromStoredState(config.X) -> EmbedBuilder or null (never throws)
//
// Accepts classic embed JSON, {"embed": ...} / {"embeds": [...]} wrappers,
// full message payloads, ```json fences, trailing commas and Components V2
// payloads (which are flattened into embed state).

import { ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder, EmbedBuilder } from 'discord.js';
import { embedCodeToState } from './embedCodeImport.js';

/** Build a discord.js EmbedBuilder from an embed state object. */
export function buildEmbedFromState(state) {
    if (!state || typeof state !== 'object') return null;
    try {
        const embed = new EmbedBuilder();
        if (state.title) embed.setTitle(String(state.title).slice(0, 256));
        if (state.description) embed.setDescription(String(state.description).slice(0, 4096));
        if (state.color) {
            const hex = String(state.color).replace(/^#/, '');
            if (/^[0-9a-f]{1,6}$/i.test(hex)) embed.setColor(parseInt(hex.padStart(6, '0'), 16));
        }
        if (state.author?.name) {
            embed.setAuthor({
                name: String(state.author.name).slice(0, 256),
                ...(state.author.iconUrl ? { iconURL: state.author.iconUrl } : {}),
                ...(state.author.url ? { url: state.author.url } : {}),
            });
        }
        if (state.footer?.text) {
            embed.setFooter({
                text: String(state.footer.text).slice(0, 2048),
                ...(state.footer.iconUrl ? { iconURL: state.footer.iconUrl } : {}),
            });
        }
        if (state.thumbnail) embed.setThumbnail(state.thumbnail);
        if (state.image) embed.setImage(state.image);
        if (state.timestamp) embed.setTimestamp();
        if (Array.isArray(state.fields) && state.fields.length) {
            embed.addFields(
                state.fields
                    .filter((field) => field && field.name != null && field.value != null)
                    .slice(0, 25)
                    .map((field) => ({
                        name: String(field.name).slice(0, 256),
                        value: String(field.value).slice(0, 1024),
                        inline: Boolean(field.inline),
                    })),
            );
        }
        if (!embed.data.title && !embed.data.description && !embed.data.image && !(embed.data.fields?.length > 0)) {
            return null;
        }
        return embed;
    } catch {
        return null;
    }
}

/**
 * Parse pasted embed code into { state, embed }.
 * Throws a readable Error when the code is invalid or has no content.
 */
export function embedCodeToEmbed(raw) {
    const { state } = embedCodeToState(raw);
    const embed = buildEmbedFromState(state);
    if (!embed) {
        throw new Error('The code has no embeddable content (need a title, description, fields or image).');
    }
    return { state, embed };
}

/** Render an embed stored in guild config (embed state JSON). Never throws. */
export function embedFromStoredState(stored) {
    if (!stored || typeof stored !== 'object') return null;
    return buildEmbedFromState(stored);
}

/** The "Paste Embed Code" modal, ready to showModal(). */
export function embedCodeModal({ customId, title, currentJson = null }) {
    const input = new TextInputBuilder()
        .setCustomId('embed_code_input')
        .setLabel('Paste your embed code (JSON)')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setMaxLength(4000)
        .setPlaceholder('{"title": "Support Tickets", "description": "Click below!", "color": "#5865F2", "footer": {"text": "Staff will help you"}}');
    if (currentJson) {
        try {
            const compact = JSON.stringify(currentJson);
            if (compact.length <= 4000) input.setValue(compact);
        } catch {
            // ignore prefill issues — the field just starts empty
        }
    }
    return new ModalBuilder()
        .setCustomId(customId)
        .setTitle(title.slice(0, 45))
        .addComponents(new ActionRowBuilder().addComponents(input));
}

export default {
    buildEmbedFromState,
    embedCodeToEmbed,
    embedFromStoredState,
    embedCodeModal,
};
