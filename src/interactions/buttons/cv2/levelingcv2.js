// buttons/cv2/levelingcv2.js — Leveling CV2 panel buttons
import { ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder, MessageFlags, PermissionFlagsBits, EmbedBuilder } from 'discord.js';
import { getLevelingConfig, saveLevelingConfig } from '../../../utils/database.js';
import { buildLevelingPanel } from '../../../services/cv2Panels.js';
import { embedCodeToState } from '../../../utils/embedCodeImport.js';
import { sendRawJsonExport } from '../../../utils/embedCodeDashboard.js';
import { logger } from '../../../utils/logger.js';

function row(input) { return new ActionRowBuilder().addComponents(input); }

function guard(interaction) {
    if (!interaction.guild) return false;
    return interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild);
}

async function refreshPanel(interaction, client, guildId) {
    const guild = client.guilds.cache.get(guildId) || interaction.guild;
    const panel = await buildLevelingPanel(client, guild);
    await interaction.update({ components: [panel] }).catch(() => {});
}

const handleEditLevelUp = async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return await interaction.reply({ content: 'You need **Manage Server** permission.', flags: MessageFlags.Ephemeral });
        const guildId = args[0] || interaction.guildId;
        const cfg = await getLevelingConfig(client, guildId);
        const e = cfg.levelUpEmbed || {};
        const colorVal = typeof e.color === 'number' ? `#${e.color.toString(16).padStart(6, '0')}` : (e.color ? String(e.color) : '#FEE75C');
        const footerText = typeof e.footer === 'string' ? e.footer : (e.footer?.text || '');

        await interaction.showModal(new ModalBuilder()
            .setCustomId('lcv2_modal_levelup')
            .setTitle('Edit Level-Up Embed')
            .addComponents(
                row(new TextInputBuilder().setCustomId('title').setLabel('Title (max 256)')
                    .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(256)
                    .setValue(String(e.title || '🎉 Level Up!').slice(0, 256))),
                row(new TextInputBuilder().setCustomId('description').setLabel('Description ({user} {level} {xp})')
                    .setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(1000)
                    .setValue(String(e.description || 'GG {user}, you reached level {level}!').slice(0, 1000))),
                row(new TextInputBuilder().setCustomId('color').setLabel('Color hex, e.g. #00FF00')
                    .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(7)
                    .setValue(colorVal.slice(0, 7))),
                row(new TextInputBuilder().setCustomId('footer').setLabel('Footer (max 100)')
                    .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(100)
                    .setValue(String(footerText || '').slice(0, 100))),
                row(new TextInputBuilder().setCustomId('image').setLabel('Image URL (https, optional)')
                    .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(300)
                    .setValue(String(e.image || '').slice(0, 300))),
            ));
    } catch (error) {
        logger.error('[lcv2 edit levelup] failed:', error);
    }
};

// "Paste Code" — paste raw embed JSON / Components V2 code and it turns
// into the level-up embed.
const handlePasteLevelUp = async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return await interaction.reply({ content: 'You need **Manage Server** permission.', flags: MessageFlags.Ephemeral });
        await interaction.showModal(new ModalBuilder()
            .setCustomId('lcv2_modal_paste_levelup')
            .setTitle('Paste Level-Up Embed Code')
            .addComponents(
                row(new TextInputBuilder().setCustomId('code').setLabel('Paste your embed code (JSON)')
                    .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(4000)
                    .setPlaceholder('{"title": "🎉 Level Up!", "description": "GG {user}, level {level}!", "color": "#FEE75C"}')),
            ));
    } catch (error) {
        logger.error('[lcv2 paste levelup] failed:', error);
    }
};

// "Raw JSON" — show the current level-up embed as raw JSON code (the embed
// builder's "JSON / Raw Data" feature, for this panel).
const handleRawJson = async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return await interaction.reply({ content: 'You need **Manage Server** permission.', flags: MessageFlags.Ephemeral });
        const guildId = args[0] || interaction.guildId;
        const cfg = await getLevelingConfig(client, guildId);
        const e = cfg.levelUpEmbed || {};
        const footerText = typeof e.footer === 'string' ? e.footer : (e.footer?.text || '');

        const embed = new EmbedBuilder()
            .setColor(typeof e.color === 'number' ? e.color : 0xFEE75C)
            .setTitle(e.title || '🎉 Level Up!')
            .setDescription(e.description || 'GG {user}, you reached level {level}!');
        if (footerText) embed.setFooter({ text: footerText });
        if (e.image) embed.setImage(e.image);

        await sendRawJsonExport(interaction, () => embed, { fileBase: 'levelup-embed' });
    } catch (error) {
        logger.error('[lcv2 json levelup] failed:', error);
    }
};

const handleXp = async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return await interaction.reply({ content: 'You need **Manage Server** permission.', flags: MessageFlags.Ephemeral });
        const guildId = args[0] || interaction.guildId;
        const cfg = await getLevelingConfig(client, guildId);
        await interaction.showModal(new ModalBuilder()
            .setCustomId('lcv2_modal_xp')
            .setTitle('Leveling Settings')
            .addComponents(
                row(new TextInputBuilder().setCustomId('xp_per_message').setLabel('XP per message (1-100)')
                    .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(3)
                    .setValue(String(cfg.xpPerMessage ?? 10).slice(0, 3))),
                row(new TextInputBuilder().setCustomId('levelup_channel').setLabel('Level-up channel ID (blank = same)')
                    .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(25)
                    .setValue(String(cfg.levelUpChannel || '').slice(0, 25))),
            ));
    } catch (error) {
        logger.error('[lcv2 xp] failed:', error);
    }
};

const handleToggleLevelUp = async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return await interaction.reply({ content: 'You need **Manage Server** permission.', flags: MessageFlags.Ephemeral });
        const guildId = args[0] || interaction.guildId;
        const cfg = await getLevelingConfig(client, guildId);
        await saveLevelingConfig(client, guildId, { ...cfg, levelUpMessages: !cfg.levelUpMessages });
        await refreshPanel(interaction, client, guildId);
    } catch (error) {
        logger.error('[lcv2 toggle levelup] failed:', error);
    }
};

const handleToggle = async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return await interaction.reply({ content: 'You need **Manage Server** permission.', flags: MessageFlags.Ephemeral });
        const guildId = args[0] || interaction.guildId;
        const cfg = await getLevelingConfig(client, guildId);
        await saveLevelingConfig(client, guildId, { ...cfg, enabled: !cfg.enabled });
        await refreshPanel(interaction, client, guildId);
    } catch (error) {
        logger.error('[lcv2 toggle] failed:', error);
    }
};

const handleReset = async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return await interaction.reply({ content: 'You need **Manage Server** permission.', flags: MessageFlags.Ephemeral });
        const guildId = args[0] || interaction.guildId;
        const cfg = await getLevelingConfig(client, guildId);
        await saveLevelingConfig(client, guildId, {
            ...cfg,
            levelUpEmbed: { title: '🎉 Level Up!', description: 'GG {user}, you reached level {level}!', color: 0xFEE75C, footer: '{server} • Leveling' },
        });
        await refreshPanel(interaction, client, guildId);
    } catch (error) {
        logger.error('[lcv2 reset] failed:', error);
    }
};

export default [
    { name: 'lcv2_edit_levelup', execute: handleEditLevelUp },
    { name: 'lcv2_paste_levelup', execute: handlePasteLevelUp },
    { name: 'lcv2_json_levelup', execute: handleRawJson },
    { name: 'lcv2_xp', execute: handleXp },
    { name: 'lcv2_toggle_levelup', execute: handleToggleLevelUp },
    { name: 'lcv2_toggle', execute: handleToggle },
    { name: 'lcv2_reset', execute: handleReset },
];
