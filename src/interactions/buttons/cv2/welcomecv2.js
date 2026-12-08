// buttons/cv2/welcomecv2.js — Welcome CV2 panel buttons
import { ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder, MessageFlags } from 'discord.js';
import { PermissionFlagsBits } from 'discord.js';
import { getWelcomeConfig, updateWelcomeConfig } from '../../../utils/database.js';
import { buildWelcomePanel } from '../../../services/cv2Panels.js';
import { logger } from '../../../utils/logger.js';

function row(input) { return new ActionRowBuilder().addComponents(input); }

function guard(interaction) {
    if (!interaction.guild) return false;
    return interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild);
}

async function refreshPanel(interaction, client, guildId) {
    const guild = client.guilds.cache.get(guildId) || interaction.guild;
    const panel = await buildWelcomePanel(client, guild);
    await interaction.update({ components: [panel] }).catch(() => {});
}

function embedModal(cfg, kind) {
    const e = kind === 'goodbye' ? (cfg.leaveEmbed || {}) : (cfg.welcomeEmbed || {});
    const isGoodbye = kind === 'goodbye';
    const colorVal = typeof e.color === 'number' ? `#${e.color.toString(16).padStart(6, '0')}` : (e.color ? String(e.color) : (isGoodbye ? '#ED4245' : '#57F287'));
    const footerText = typeof e.footer === 'string' ? e.footer : (e.footer?.text || '');
    const image = typeof e.image === 'string' ? e.image : (e.image?.url || (isGoodbye ? '' : (cfg.welcomeImage || '')));

    return new ModalBuilder()
        .setCustomId(`wcv2_modal_${kind}`)
        .setTitle(isGoodbye ? 'Edit Goodbye Embed' : 'Edit Welcome Embed')
        .addComponents(
            row(new TextInputBuilder().setCustomId('title').setLabel('Title (max 256)')
                .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(256)
                .setValue(String(e.title || (isGoodbye ? '👋 Goodbye' : '🎉 Welcome!')).slice(0, 256))),
            row(new TextInputBuilder().setCustomId('description').setLabel('Description ({user} {server} {memberCount})')
                .setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(1000)
                .setValue(String(e.description || cfg.welcomeMessage || '').slice(0, 1000))),
            row(new TextInputBuilder().setCustomId('color').setLabel('Color hex, e.g. #00FF00')
                .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(7)
                .setValue(colorVal.slice(0, 7))),
            row(new TextInputBuilder().setCustomId('footer').setLabel('Footer (max 100)')
                .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(100)
                .setValue(String(footerText || '').slice(0, 100))),
            row(new TextInputBuilder().setCustomId('image').setLabel('Image URL (https, optional)')
                .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(300)
                .setValue(String(image || '').slice(0, 300))),
        );
}

const openEmbedEditor = (kind) => async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return await interaction.reply({ content: 'You need **Manage Server** permission.', flags: MessageFlags.Ephemeral });
        const guildId = args[0] || interaction.guildId;
        const cfg = await getWelcomeConfig(client, guildId);
        await interaction.showModal(embedModal(cfg, kind));
    } catch (error) {
        logger.error(`[wcv2 edit ${kind}] failed:`, error);
    }
};

const handleToggle = async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return await interaction.reply({ content: 'You need **Manage Server** permission.', flags: MessageFlags.Ephemeral });
        const guildId = args[0] || interaction.guildId;
        const cfg = await getWelcomeConfig(client, guildId);
        await updateWelcomeConfig(client, guildId, { enabled: !cfg.enabled });
        await refreshPanel(interaction, client, guildId);
    } catch (error) {
        logger.error('[wcv2 toggle] failed:', error);
    }
};

const handlePing = async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return await interaction.reply({ content: 'You need **Manage Server** permission.', flags: MessageFlags.Ephemeral });
        const guildId = args[0] || interaction.guildId;
        const cfg = await getWelcomeConfig(client, guildId);
        await updateWelcomeConfig(client, guildId, { welcomePing: !cfg.welcomePing, goodbyePing: !cfg.goodbyePing });
        await refreshPanel(interaction, client, guildId);
    } catch (error) {
        logger.error('[wcv2 ping] failed:', error);
    }
};

const handleChannel = async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return await interaction.reply({ content: 'You need **Manage Server** permission.', flags: MessageFlags.Ephemeral });
        const guildId = args[0] || interaction.guildId;
        const cfg = await getWelcomeConfig(client, guildId);
        await interaction.showModal(new ModalBuilder()
            .setCustomId('wcv2_modal_channel')
            .setTitle('Set Welcome Channels')
            .addComponents(
                row(new TextInputBuilder().setCustomId('welcome_channel').setLabel('Welcome channel ID')
                    .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(25)
                    .setValue(cfg.channelId || '')),
                row(new TextInputBuilder().setCustomId('goodbye_channel').setLabel('Goodbye channel ID')
                    .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(25)
                    .setValue(cfg.goodbyeChannelId || '')),
            ));
    } catch (error) {
        logger.error('[wcv2 channel] failed:', error);
    }
};

const handleReset = async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return await interaction.reply({ content: 'You need **Manage Server** permission.', flags: MessageFlags.Ephemeral });
        const guildId = args[0] || interaction.guildId;
        await updateWelcomeConfig(client, guildId, {
            welcomeEmbed: { title: '🎉 Welcome!', description: 'Welcome {user} to {server}!', color: 0x57F287, footer: 'Welcome to {server}!' },
            leaveEmbed: { title: '👋 Goodbye', description: '{user} has left {server}.', color: 0xED4245, footer: 'Goodbye from {server}!' },
            welcomePing: false,
            goodbyePing: false,
        });
        await refreshPanel(interaction, client, guildId);
    } catch (error) {
        logger.error('[wcv2 reset] failed:', error);
    }
};

export default [
    { name: 'wcv2_edit_welcome', execute: openEmbedEditor('welcome') },
    { name: 'wcv2_edit_goodbye', execute: openEmbedEditor('goodbye') },
    { name: 'wcv2_toggle', execute: handleToggle },
    { name: 'wcv2_ping', execute: handlePing },
    { name: 'wcv2_channel', execute: handleChannel },
    { name: 'wcv2_reset', execute: handleReset },
];
