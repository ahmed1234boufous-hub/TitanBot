// modals/cv2/modcv2.js — Moderation CV2 panel modals
import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { buildModerationPanel, getModEmbeds, saveModEmbeds, CV2_FLAGS, isValidUrl, MOD_ACTIONS } from '../../../services/cv2Panels.js';
import { logger } from '../../../utils/logger.js';

function guard(interaction) {
    if (!interaction.guild) return false;
    return interaction.memberPermissions?.has(PermissionFlagsBits.ModerateMembers);
}

async function respondWithPanel(interaction, client, guildId) {
    const guild = client.guilds.cache.get(guildId) || interaction.guild;
    const panel = await buildModerationPanel(client, guild);
    await interaction.reply({ components: [panel], flags: CV2_FLAGS }).catch(() => {});
}

const saveModEmbedModal = async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return;
        const guildId = args[0] || interaction.guildId;
        const action = args[1];
        if (!MOD_ACTIONS.includes(action)) return;

        const title = interaction.fields.getTextInputValue('title').trim();
        const description = interaction.fields.getTextInputValue('description').trim();
        const colorStr = interaction.fields.getTextInputValue('color').trim();
        const footer = interaction.fields.getTextInputValue('footer').trim();
        const image = interaction.fields.getTextInputValue('image').trim();

        const hex = colorStr.replace('#', '');
        const color = /^[0-9A-Fa-f]{6}$/.test(hex) ? parseInt(hex, 16) : 0xED4245;

        if (image && !isValidUrl(image)) {
            return await interaction.reply({ content: '❌ Image URL must be a valid http(s) URL.', flags: MessageFlags.Ephemeral });
        }

        const embeds = await getModEmbeds(client, guildId);
        embeds[action] = {
            title: title || `🛡️ ${action} — action taken`,
            description,
            color,
            ...(footer ? { footer } : {}),
            ...(image ? { image } : {}),
        };
        await saveModEmbeds(client, guildId, embeds);
        await respondWithPanel(interaction, client, guildId);
    } catch (error) {
        logger.error('[mcv2 modal] failed:', error);
        await interaction.reply({ content: 'Failed to save the embed.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }
};

export default [
    { name: 'mcv2_modal', execute: saveModEmbedModal },
];
