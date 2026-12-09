// modals/cv2/welcomecv2.js — Welcome CV2 panel modals (fully customizable panel)
import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { getWelcomeConfig, updateWelcomeConfig } from '../../../utils/database.js';
import { buildWelcomePanel, CV2_FLAGS, isValidUrl, parseHexColor } from '../../../services/cv2Panels.js';
import { getWelcomeTemplate, getGoodbyeTemplate } from '../../../utils/welcomeV2.js';
import { embedCodeToState } from '../../../utils/embedCodeImport.js';
import { logger } from '../../../utils/logger.js';

function guard(interaction) {
    if (!interaction.guild) return false;
    return interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild);
}

async function respondWithPanel(interaction, client, guildId) {
    const guild = client.guilds.cache.get(guildId) || interaction.guild;
    const panel = await buildWelcomePanel(client, guild);
    await interaction.reply({ components: [panel], flags: CV2_FLAGS }).catch(() => {});
}

const saveEmbedModal = (kind) => async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return;
        const guildId = args[0] || interaction.guildId;
        const title = interaction.fields.getTextInputValue('title').trim();
        const description = interaction.fields.getTextInputValue('description').trim();
        const colorStr = interaction.fields.getTextInputValue('color').trim();
        const footer = interaction.fields.getTextInputValue('footer').trim();
        const image = interaction.fields.getTextInputValue('image').trim();

        const hex = colorStr.replace('#', '');
        const fallbackColor = kind === 'goodbye' ? 0xED4245 : 0x57F287;
        const color = /^[0-9A-Fa-f]{6}$/.test(hex) ? parseInt(hex, 16) : fallbackColor;

        if (image && !isValidUrl(image)) {
            return await interaction.reply({ content: '❌ Image URL must be a valid http(s) URL.', flags: MessageFlags.Ephemeral });
        }

        const cfg = await getWelcomeConfig(client, guildId);
        const current = kind === 'goodbye' ? getGoodbyeTemplate(cfg) : getWelcomeTemplate(cfg);

        // Preserve the style flags (thumbnail / timestamp / V2 card) the user
        // toggled on the panel; only the edited fields change here.
        const nextEmbed = {
            title: title || current.title,
            description,
            color,
            footer,
            image,
            thumbnail: current.thumbnail,
            showTimestamp: current.showTimestamp,
            v2: current.v2,
        };

        if (kind === 'goodbye') {
            // Keep the plain-text fallback message in sync with the embed body.
            await updateWelcomeConfig(client, guildId, {
                leaveEmbed: nextEmbed,
                leaveMessage: description,
            });
        } else {
            await updateWelcomeConfig(client, guildId, {
                welcomeEmbed: nextEmbed,
                welcomeMessage: description,
                ...(image ? { welcomeImage: image } : {}),
            });
        }

        await respondWithPanel(interaction, client, guildId);
    } catch (error) {
        logger.error(`[wcv2 modal ${kind}] failed:`, error);
        await interaction.reply({ content: 'Failed to save the message.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }
};

// "Paste Code" modal: pasted embed JSON / Components V2 code turns into the
// welcome/goodbye embed (placeholders like {user} keep working).
const savePasteCodeModal = (kind) => async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return;
        const guildId = args[0] || interaction.guildId;
        const raw = interaction.fields.getTextInputValue('code');

        let parsed;
        try {
            parsed = embedCodeToState(raw);
        } catch (error) {
            return await interaction.reply({
                content: `❌ **Invalid embed code** — ${String(error.message || error).slice(0, 250)}`,
                flags: MessageFlags.Ephemeral,
            });
        }

        const { state } = parsed;
        if (state.image && !isValidUrl(state.image)) {
            return await interaction.reply({ content: '❌ Image URL must be a valid http(s) URL.', flags: MessageFlags.Ephemeral });
        }

        const cfg = await getWelcomeConfig(client, guildId);
        const current = kind === 'goodbye' ? getGoodbyeTemplate(cfg) : getWelcomeTemplate(cfg);
        const fallbackColor = kind === 'goodbye' ? 0xED4245 : 0x57F287;
        const color = typeof state.color === 'number'
            ? state.color
            : (state.color ? parseHexColor(state.color, fallbackColor) : fallbackColor);

        const nextEmbed = {
            title: state.title || current.title,
            description: state.description || current.description,
            color,
            footer: state.footer?.text || '',
            image: state.image || '',
            // Preserve the panel style flags (thumbnail / timestamp / V2 card).
            thumbnail: current.thumbnail,
            showTimestamp: current.showTimestamp,
            v2: current.v2,
        };

        if (kind === 'goodbye') {
            await updateWelcomeConfig(client, guildId, {
                leaveEmbed: nextEmbed,
                leaveMessage: nextEmbed.description,
            });
        } else {
            await updateWelcomeConfig(client, guildId, {
                welcomeEmbed: nextEmbed,
                welcomeMessage: nextEmbed.description,
                ...(nextEmbed.image ? { welcomeImage: nextEmbed.image } : {}),
            });
        }

        await respondWithPanel(interaction, client, guildId);
        await interaction.followUp({
            content: `✅ ${parsed.kind === 'cv2' ? 'Components V2 code' : 'Embed code'} imported — the ${kind} embed was updated.`,
            flags: MessageFlags.Ephemeral,
        }).catch(() => {});
    } catch (error) {
        logger.error(`[wcv2 paste modal ${kind}] failed:`, error);
        await interaction.reply({ content: 'Failed to import the embed code.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }
};

const saveChannelModal = async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return;
        const guildId = args[0] || interaction.guildId;
        const welcomeChannel = interaction.fields.getTextInputValue('welcome_channel').trim();
        const goodbyeChannel = interaction.fields.getTextInputValue('goodbye_channel').trim();

        const guild = client.guilds.cache.get(guildId) || interaction.guild;
        const updates = {};
        if (welcomeChannel) {
            const ch = guild.channels.cache.get(welcomeChannel);
            if (!ch) return await interaction.reply({ content: '❌ Welcome channel ID not found.', flags: MessageFlags.Ephemeral });
            updates.channelId = welcomeChannel;
            updates.enabled = true;
        }
        if (goodbyeChannel) {
            const ch = guild.channels.cache.get(goodbyeChannel);
            if (!ch) return await interaction.reply({ content: '❌ Goodbye channel ID not found.', flags: MessageFlags.Ephemeral });
            updates.goodbyeChannelId = goodbyeChannel;
            updates.goodbyeEnabled = true;
        }

        if (Object.keys(updates).length === 0) {
            return await interaction.reply({ content: 'Nothing to save — enter at least one channel ID.', flags: MessageFlags.Ephemeral });
        }

        await updateWelcomeConfig(client, guildId, updates);
        await respondWithPanel(interaction, client, guildId);
    } catch (error) {
        logger.error('[wcv2 modal channel] failed:', error);
        await interaction.reply({ content: 'Failed to save channels.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }
};

export default [
    { name: 'wcv2_modal_welcome', execute: saveEmbedModal('welcome') },
    { name: 'wcv2_modal_goodbye', execute: saveEmbedModal('goodbye') },
    { name: 'wcv2_modal_paste_welcome', execute: savePasteCodeModal('welcome') },
    { name: 'wcv2_modal_paste_goodbye', execute: savePasteCodeModal('goodbye') },
    { name: 'wcv2_modal_channel', execute: saveChannelModal },
];
