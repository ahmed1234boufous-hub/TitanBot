// buttons/cv2/welcomecv2.js — Welcome CV2 panel buttons (fully customizable panel)
import {
    ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder,
    MessageFlags, EmbedBuilder, PermissionFlagsBits,
} from 'discord.js';
import { getWelcomeConfig, updateWelcomeConfig } from '../../../utils/database.js';
import { buildWelcomePanel, CV2_FLAGS, intToHex, safeText } from '../../../services/cv2Panels.js';
import { embedCodeToState } from '../../../utils/embedCodeImport.js';
import { sendRawJsonExport } from '../../../utils/embedCodeDashboard.js';
import {
    getWelcomeTemplate, getGoodbyeTemplate, buildGreetCardV2, applyTokens,
    WELCOME_EMBED_DEFAULTS, GOODBYE_EMBED_DEFAULTS,
} from '../../../utils/welcomeV2.js';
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

function previewVars(interaction) {
    const user = interaction.user;
    const guild = interaction.guild;
    return {
        user: user.toString(),
        'user.mention': user.toString(),
        'user.tag': user.tag,
        'user.username': user.username,
        username: user.username,
        'user.id': user.id,
        server: guild?.name || 'this server',
        'server.name': guild?.name || 'this server',
        'server.id': guild?.id || 'unknown',
        memberCount: String(guild?.memberCount ?? '—'),
        'guild.name': guild?.name || 'this server',
        'guild.memberCount': String(guild?.memberCount ?? '—'),
    };
}

function embedModal(cfg, kind) {
    const isGoodbye = kind === 'goodbye';
    const e = isGoodbye ? getGoodbyeTemplate(cfg) : getWelcomeTemplate(cfg);
    const colorVal = typeof e.color === 'number' ? intToHex(e.color) : (isGoodbye ? '#ED4245' : '#57F287');
    const description = e.description || (isGoodbye ? cfg.leaveMessage : cfg.welcomeMessage) || '';
    const image = e.image || (isGoodbye ? '' : (cfg.welcomeImage || ''));

    return new ModalBuilder()
        .setCustomId(`wcv2_modal_${kind}`)
        .setTitle(isGoodbye ? 'Edit Goodbye Message' : 'Edit Welcome Message')
        .addComponents(
            row(new TextInputBuilder().setCustomId('title').setLabel('Title (max 256)')
                .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(256)
                .setValue(safeText(e.title || (isGoodbye ? '👋 Goodbye' : '🎉 Welcome!'), 256))),
            row(new TextInputBuilder().setCustomId('description').setLabel('Message ({user} {server} {memberCount})')
                .setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(1000)
                .setValue(safeText(description, 1000))),
            row(new TextInputBuilder().setCustomId('color').setLabel('Color hex, e.g. #00FF00')
                .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(7)
                .setValue(safeText(colorVal, 7))),
            row(new TextInputBuilder().setCustomId('footer').setLabel('Footer (max 100)')
                .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(100)
                .setValue(safeText(typeof e.footer === 'string' ? e.footer : (e.footer?.text || ''), 100))),
            row(new TextInputBuilder().setCustomId('image').setLabel('Image URL (https, optional)')
                .setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(300)
                .setValue(safeText(image, 300))),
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

// "Paste Code" — drop raw embed JSON (or Components V2 code) into a modal
// and it becomes the welcome/goodbye embed.
const openPasteCode = (kind) => async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return await interaction.reply({ content: 'You need **Manage Server** permission.', flags: MessageFlags.Ephemeral });
        const isGoodbye = kind === 'goodbye';
        await interaction.showModal(new ModalBuilder()
            .setCustomId(`wcv2_modal_paste_${kind}`)
            .setTitle(isGoodbye ? 'Paste Goodbye Embed Code' : 'Paste Welcome Embed Code')
            .addComponents(
                row(new TextInputBuilder().setCustomId('code').setLabel('Paste your embed code (JSON)')
                    .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(4000)
                    .setPlaceholder('{"title": "👋 Welcome!", "description": "Hello {user}!", "color": "#57F287"}')),
            ));
    } catch (error) {
        logger.error(`[wcv2 paste ${kind}] failed:`, error);
    }
};

// "Raw JSON" — show the current welcome/goodbye embed as raw JSON code
// (the embed builder's "JSON / Raw Data" feature, for this panel).
const handleRawJson = (kind) => async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return await interaction.reply({ content: 'You need **Manage Server** permission.', flags: MessageFlags.Ephemeral });
        const guildId = args[0] || interaction.guildId;
        const cfg = await getWelcomeConfig(client, guildId);
        const template = kind === 'goodbye' ? getGoodbyeTemplate(cfg) : getWelcomeTemplate(cfg);

        const embed = new EmbedBuilder()
            .setColor(typeof template.color === 'number' ? template.color : (kind === 'goodbye' ? 0xED4245 : 0x57F287))
            .setTitle(template.title || (kind === 'goodbye' ? '👋 Goodbye' : '👋 Welcome'))
            .setDescription(template.description || '')
            .setFooter({ text: template.footer || '' });
        if (template.showTimestamp) embed.setTimestamp();
        // The thumbnail is the member's avatar at send time, so it is not
        // part of the exportable template.

        await sendRawJsonExport(interaction, () => embed, { fileBase: `${kind}-embed` });
    } catch (error) {
        logger.error(`[wcv2 json ${kind}] failed:`, error);
    }
};

const handlePreview = (kind) => async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return await interaction.reply({ content: 'You need **Manage Server** permission.', flags: MessageFlags.Ephemeral });
        const guildId = args[0] || interaction.guildId;
        const cfg = await getWelcomeConfig(client, guildId);
        const template = kind === 'goodbye' ? getGoodbyeTemplate(cfg) : getWelcomeTemplate(cfg);
        const data = { user: interaction.user, guild: interaction.guild, member: interaction.member };

        const card = buildGreetCardV2(template, data, kind);
        if (card) {
            return await interaction.reply({ components: card.components, flags: CV2_FLAGS });
        }

        // Classic embed preview (V2 card disabled).
        const vars = previewVars(interaction);
        const embed = new EmbedBuilder()
            .setColor(typeof template.color === 'number' ? template.color : (kind === 'goodbye' ? 0xED4245 : 0x57F287))
            .setTitle(safeText(applyTokens(template.title, vars), 256) || 'Preview')
            .setDescription(safeText(applyTokens(template.description, vars), 4000))
            .setFooter({ text: safeText(applyTokens(template.footer, vars), 2000) || 'Preview' });
        if (template.thumbnail) embed.setThumbnail(interaction.user.displayAvatarURL({ size: 256, extension: 'png' }));
        if (template.image) embed.setImage(template.image);
        await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
    } catch (error) {
        logger.error(`[wcv2 preview ${kind}] failed:`, error);
        await interaction.reply({ content: 'Preview failed.', flags: MessageFlags.Ephemeral }).catch(() => {});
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

const handleToggleGoodbye = async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return await interaction.reply({ content: 'You need **Manage Server** permission.', flags: MessageFlags.Ephemeral });
        const guildId = args[0] || interaction.guildId;
        const cfg = await getWelcomeConfig(client, guildId);
        await updateWelcomeConfig(client, guildId, { goodbyeEnabled: !cfg.goodbyeEnabled });
        await refreshPanel(interaction, client, guildId);
    } catch (error) {
        logger.error('[wcv2 toggle goodbye] failed:', error);
    }
};

const handlePingWelcome = async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return await interaction.reply({ content: 'You need **Manage Server** permission.', flags: MessageFlags.Ephemeral });
        const guildId = args[0] || interaction.guildId;
        const cfg = await getWelcomeConfig(client, guildId);
        await updateWelcomeConfig(client, guildId, { welcomePing: !cfg.welcomePing });
        await refreshPanel(interaction, client, guildId);
    } catch (error) {
        logger.error('[wcv2 ping welcome] failed:', error);
    }
};

const handlePingGoodbye = async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return await interaction.reply({ content: 'You need **Manage Server** permission.', flags: MessageFlags.Ephemeral });
        const guildId = args[0] || interaction.guildId;
        const cfg = await getWelcomeConfig(client, guildId);
        await updateWelcomeConfig(client, guildId, { goodbyePing: !cfg.goodbyePing });
        await refreshPanel(interaction, client, guildId);
    } catch (error) {
        logger.error('[wcv2 ping goodbye] failed:', error);
    }
};

// Legacy combined ping toggle (kept for panels opened before the split).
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

const handleStyle = async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return await interaction.reply({ content: 'You need **Manage Server** permission.', flags: MessageFlags.Ephemeral });
        const guildId = args[0] || interaction.guildId;
        const cfg = await getWelcomeConfig(client, guildId);
        const wt = getWelcomeTemplate(cfg);
        const gt = getGoodbyeTemplate(cfg);
        const newV2 = wt.v2 === false; // flip: if currently classic -> V2, otherwise -> classic
        await updateWelcomeConfig(client, guildId, {
            welcomeEmbed: { ...wt, v2: newV2 },
            leaveEmbed: { ...gt, v2: newV2 },
        });
        await refreshPanel(interaction, client, guildId);
    } catch (error) {
        logger.error('[wcv2 style] failed:', error);
    }
};

const handleThumb = async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return await interaction.reply({ content: 'You need **Manage Server** permission.', flags: MessageFlags.Ephemeral });
        const guildId = args[0] || interaction.guildId;
        const cfg = await getWelcomeConfig(client, guildId);
        const wt = getWelcomeTemplate(cfg);
        const gt = getGoodbyeTemplate(cfg);
        await updateWelcomeConfig(client, guildId, {
            welcomeEmbed: { ...wt, thumbnail: !wt.thumbnail },
            leaveEmbed: { ...gt, thumbnail: !gt.thumbnail },
        });
        await refreshPanel(interaction, client, guildId);
    } catch (error) {
        logger.error('[wcv2 thumb] failed:', error);
    }
};

const handleStamp = async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return await interaction.reply({ content: 'You need **Manage Server** permission.', flags: MessageFlags.Ephemeral });
        const guildId = args[0] || interaction.guildId;
        const cfg = await getWelcomeConfig(client, guildId);
        const wt = getWelcomeTemplate(cfg);
        const gt = getGoodbyeTemplate(cfg);
        await updateWelcomeConfig(client, guildId, {
            welcomeEmbed: { ...wt, showTimestamp: !wt.showTimestamp },
            leaveEmbed: { ...gt, showTimestamp: !gt.showTimestamp },
        });
        await refreshPanel(interaction, client, guildId);
    } catch (error) {
        logger.error('[wcv2 stamp] failed:', error);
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
            welcomeEmbed: { ...WELCOME_EMBED_DEFAULTS },
            leaveEmbed: { ...GOODBYE_EMBED_DEFAULTS },
            welcomeMessage: WELCOME_EMBED_DEFAULTS.description,
            leaveMessage: GOODBYE_EMBED_DEFAULTS.description,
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
    { name: 'wcv2_paste_welcome', execute: openPasteCode('welcome') },
    { name: 'wcv2_paste_goodbye', execute: openPasteCode('goodbye') },
    { name: 'wcv2_json_welcome', execute: handleRawJson('welcome') },
    { name: 'wcv2_json_goodbye', execute: handleRawJson('goodbye') },
    { name: 'wcv2_preview_welcome', execute: handlePreview('welcome') },
    { name: 'wcv2_preview_goodbye', execute: handlePreview('goodbye') },
    { name: 'wcv2_channel', execute: handleChannel },
    { name: 'wcv2_ping_welcome', execute: handlePingWelcome },
    { name: 'wcv2_ping_goodbye', execute: handlePingGoodbye },
    { name: 'wcv2_ping', execute: handlePing },
    { name: 'wcv2_style', execute: handleStyle },
    { name: 'wcv2_thumb', execute: handleThumb },
    { name: 'wcv2_stamp', execute: handleStamp },
    { name: 'wcv2_toggle', execute: handleToggle },
    { name: 'wcv2_toggle_goodbye', execute: handleToggleGoodbye },
    { name: 'wcv2_reset', execute: handleReset },
];
