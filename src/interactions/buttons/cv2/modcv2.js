// buttons/cv2/modcv2.js — Moderation CV2 panel buttons
import { ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder, MessageFlags, PermissionFlagsBits } from 'discord.js';
import { buildModerationPanel, getModEmbeds, saveModEmbeds, MOD_ACTIONS } from '../../../services/cv2Panels.js';
import { embedCodeToState } from '../../../utils/embedCodeImport.js';
import { logger } from '../../../utils/logger.js';

function row(input) { return new ActionRowBuilder().addComponents(input); }

function guard(interaction) {
    if (!interaction.guild) return false;
    return interaction.memberPermissions?.has(PermissionFlagsBits.ModerateMembers);
}

async function refreshPanel(interaction, client, guildId) {
    const guild = client.guilds.cache.get(guildId) || interaction.guild;
    const panel = await buildModerationPanel(client, guild);
    await interaction.update({ components: [panel] }).catch(() => {});
}

const handleEdit = async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return await interaction.reply({ content: 'You need **Moderate Members** permission.', flags: MessageFlags.Ephemeral });
        const guildId = args[0] || interaction.guildId;
        const action = args[1];
        if (!MOD_ACTIONS.includes(action)) return;

        const embeds = await getModEmbeds(client, guildId);
        const e = embeds[action] || {};
        const colorVal = typeof e.color === 'number' ? `#${e.color.toString(16).padStart(6, '0')}` : (e.color ? String(e.color) : '#ED4245');

        await interaction.showModal(new ModalBuilder()
            .setCustomId(`mcv2_modal:${action}`)
            .setTitle(`Edit ${action} embed`)
            .addComponents(
                row(new TextInputBuilder().setCustomId('title').setLabel('Title (max 256)')
                    .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(256)
                    .setValue(String(e.title || `🛡️ ${action} — action taken`).slice(0, 256))),
                row(new TextInputBuilder().setCustomId('description').setLabel('Description ({user} {moderator} {reason})')
                    .setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(1000)
                    .setValue(String(e.description || '**{user}** was moderated by **{moderator}**.\n**Reason:** {reason}').slice(0, 1000))),
                row(new TextInputBuilder().setCustomId('color').setLabel('Color hex, e.g. #00FF00')
                    .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(7)
                    .setValue(colorVal.slice(0, 7))),
                row(new TextInputBuilder().setCustomId('footer').setLabel('Footer (max 100)')
                    .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(100)
                    .setValue(String(e.footer || '').slice(0, 100))),
                row(new TextInputBuilder().setCustomId('image').setLabel('Image URL (https, optional)')
                    .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(300)
                    .setValue(String(e.image || '').slice(0, 300))),
            ));
    } catch (error) {
        logger.error('[mcv2 edit] failed:', error);
    }
};

// "Paste JSON" — one modal for action + code: pasted embed JSON or
// Components V2 code turns into that action's embed.
const handlePaste = async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return await interaction.reply({ content: 'You need **Moderate Members** permission.', flags: MessageFlags.Ephemeral });
        await interaction.showModal(new ModalBuilder()
            .setCustomId('mcv2_modal_paste')
            .setTitle('Paste Embed Code')
            .addComponents(
                row(new TextInputBuilder().setCustomId('action').setLabel(`Action (${MOD_ACTIONS.join(', ')})`)
                    .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(10)
                    .setPlaceholder('ban')),
                row(new TextInputBuilder().setCustomId('code').setLabel('Paste your embed code (JSON)')
                    .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(4000)
                    .setPlaceholder('{"title": "🔨 Member banned", "description": "**{user}** was banned by **{moderator}**.\n**Reason:** {reason}", "color": "#ED4245"}')),
            ));
    } catch (error) {
        logger.error('[mcv2 paste] failed:', error);
    }
};

const handleToggle = async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return await interaction.reply({ content: 'You need **Moderate Members** permission.', flags: MessageFlags.Ephemeral });
        const guildId = args[0] || interaction.guildId;
        const embeds = await getModEmbeds(client, guildId);
        const allOn = MOD_ACTIONS.every(a => (embeds[a]?.enabled ?? true));
        for (const a of MOD_ACTIONS) {
            embeds[a] = { ...(embeds[a] || {}), enabled: !allOn };
        }
        await saveModEmbeds(client, guildId, embeds);
        await refreshPanel(interaction, client, guildId);
    } catch (error) {
        logger.error('[mcv2 toggle] failed:', error);
    }
};

const handleReset = async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return await interaction.reply({ content: 'You need **Moderate Members** permission.', flags: MessageFlags.Ephemeral });
        const guildId = args[0] || interaction.guildId;
        await saveModEmbeds(client, guildId, {});
        await refreshPanel(interaction, client, guildId);
    } catch (error) {
        logger.error('[mcv2 reset] failed:', error);
    }
};

export default [
    { name: 'mcv2_edit', execute: handleEdit },
    { name: 'mcv2_paste', execute: handlePaste },
    { name: 'mcv2_toggle', execute: handleToggle },
    { name: 'mcv2_reset', execute: handleReset },
];
