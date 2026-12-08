// greet_dashboard.js — /greet dashboard
// Fully custom Components V2 control panel for the Welcome & Goodbye modules.
// Every embed (welcome card + goodbye card) is editable from here: title,
// description, color, footer, image, thumbnail, timestamp, V2/plain mode,
// channels, pings, enable/disable toggles, previews and reset-to-default.

import {
    ModalBuilder,
    MessageFlags,
    ChannelType,
    LabelBuilder,
    ChannelSelectMenuBuilder,
} from 'discord.js';
import { getColor } from '../../../config/bot.js';
import { InteractionHelper } from '../../../utils/interactionHelper.js';
import { logger } from '../../../utils/logger.js';
import { TitanBotError, ErrorTypes, replyUserError } from '../../../utils/errorHandler.js';
import { getWelcomeConfig, saveWelcomeConfig } from '../../../utils/database.js';
import { botHasPermission } from '../../../utils/permissionGuard.js';
import {
    V2_EPHEMERAL,
    buildPanelPayload,
    v2ButtonRow,
    v2Select,
    buildEmbedEditModal,
    readEmbedEditModal,
    normalizeColorInt,
    buildPreviewEmbed,
} from '../../../utils/componentsV2.js';
import {
    getWelcomeTemplate,
    getGoodbyeTemplate,
    WELCOME_EMBED_DEFAULTS,
    GOODBYE_EMBED_DEFAULTS,
    buildWelcomeCardV2,
    buildGoodbyeCardV2,
} from '../../../utils/welcomeV2.js';

const PREFIX = 'titan:greet';
const TIMEOUT_MS = 15 * 60 * 1000;

const ids = (guildId) => ({
    pick: `${PREFIX}:pick:${guildId}`,
    toggleWelcome: `${PREFIX}:tw:${guildId}`,
    toggleGoodbye: `${PREFIX}:tg:${guildId}`,
    pingWelcome: `${PREFIX}:pw:${guildId}`,
    pingGoodbye: `${PREFIX}:pg:${guildId}`,
    resetWelcome: `${PREFIX}:rw:${guildId}`,
    resetGoodbye: `${PREFIX}:rg:${guildId}`,
    refresh: `${PREFIX}:rf:${guildId}`,
    modalWelcome: `${PREFIX}:modal:welcome:${guildId}`,
    modalGoodbye: `${PREFIX}:modal:goodbye:${guildId}`,
    modalChannelWelcome: `${PREFIX}:modal:channel_welcome:${guildId}`,
    modalChannelGoodbye: `${PREFIX}:modal:channel_goodbye:${guildId}`,
});

function channelLine(channelId) {
    return channelId ? `<#${channelId}>` : '`Not set`';
}

function countOverrides(stored = {}, defaults) {
    const keys = ['title', 'description', 'color', 'footer', 'image', 'v2'];
    return keys.filter((key) => {
        const value = stored?.[key];
        if (value === undefined || value === null || value === '') return false;
        if (key === 'color') return normalizeColorInt(value, -1) !== normalizeColorInt(defaults.color, -2);
        return String(value) !== String(defaults[key]);
    }).length;
}

function statusLines(cfg) {
    const welcomeTemplate = getWelcomeTemplate(cfg);
    const goodbyeTemplate = getGoodbyeTemplate(cfg);

    const welcomeCustom = countOverrides(cfg.welcomeEmbed, WELCOME_EMBED_DEFAULTS);
    const goodbyeCustom = countOverrides(cfg.leaveEmbed, GOODBYE_EMBED_DEFAULTS);

    return [
        `**Welcome** — ${cfg.enabled ? '🟢 enabled' : '🔴 disabled'} · channel ${channelLine(cfg.channelId)} · ping ${cfg.welcomePing ? 'on' : 'off'} · mode ${welcomeTemplate.v2 ? 'Components V2' : 'plain embed'} · overrides \`${welcomeCustom}/6\``,
        `**Goodbye** — ${cfg.goodbyeEnabled ? '🟢 enabled' : '🔴 disabled'} · channel ${channelLine(cfg.goodbyeChannelId)} · ping ${cfg.goodbyePing ? 'on' : 'off'} · mode ${goodbyeTemplate.v2 ? 'Components V2' : 'plain embed'} · overrides \`${goodbyeCustom}/6\``,
        '',
        '**Editable card fields:** title · description (supports `{user}` `{username}` `{user.tag}` `{server}` `{memberCount}`) · color · footer · image · thumbnail · timestamp',
    ];
}

function buildPanel(cfg, guild, guildId) {
    const I = ids(guildId);
    const subtitle = `Manage welcome & goodbye for **${guild.name}** — pick a setting below or use the quick toggles.`;

    const rows = [
        v2ButtonRow([
            [I.toggleWelcome, cfg.enabled ? 'Welcome: on' : 'Welcome: off', cfg.enabled ? 3 : 4],
            [I.toggleGoodbye, cfg.goodbyeEnabled ? 'Goodbye: on' : 'Goodbye: off', cfg.goodbyeEnabled ? 3 : 4],
            [I.pingWelcome, `Ping welcome: ${cfg.welcomePing ? 'on' : 'off'}`, cfg.welcomePing ? 1 : 2],
            [I.pingGoodbye, `Ping goodbye: ${cfg.goodbyePing ? 'on' : 'off'}`, cfg.goodbyePing ? 1 : 2],
        ]),
        v2ButtonRow([
            [I.resetWelcome, 'Reset welcome card', 2, '🧹'],
            [I.resetGoodbye, 'Reset goodbye card', 2, '🧹'],
            [I.refresh, 'Refresh', 2, '🔄'],
        ]),
        v2Select(I.pick, 'Edit a card, channel, mode or send a preview…', [
            { label: 'Edit welcome card embed', value: 'edit_welcome', description: 'Title, description, color, footer, image', emoji: '🟢' },
            { label: 'Edit goodbye card embed', value: 'edit_goodbye', description: 'Title, description, color, footer, image', emoji: '🔴' },
            { label: 'Change welcome channel', value: 'channel_welcome', description: 'Where welcome cards are sent', emoji: '📢' },
            { label: 'Change goodbye channel', value: 'channel_goodbye', description: 'Where goodbye cards are sent', emoji: '📤' },
            { label: 'Toggle welcome thumbnail & timestamp', value: 'mode_welcome', description: 'Switch avatar preview and timestamp on/off', emoji: '🎛️' },
            { label: 'Toggle goodbye thumbnail & timestamp', value: 'mode_goodbye', description: 'Switch avatar preview and timestamp on/off', emoji: '🎛️' },
            { label: 'Preview welcome card', value: 'preview_welcome', description: 'Render the current card with your user', emoji: '👀' },
            { label: 'Preview goodbye card', value: 'preview_goodbye', description: 'Render the current card with your user', emoji: '👀' },
        ]),
    ];

    return buildPanelPayload({
        accent: getColor('info'),
        title: '👋 Greet Control Panel',
        subtitle,
        statusLines: statusLines(cfg),
        rows,
        footer: `${guild.name} · ephemeral panel · closes after 15 minutes of inactivity`,
    });
}

export default {
    prefixOnly: false,
    async execute(interaction, config, client) {
        try {
            const guildId = interaction.guild.id;
            const cfg = await getWelcomeConfig(client, guildId);

            if (!cfg.channelId && !cfg.goodbyeChannelId) {
                throw new TitanBotError(
                    'Greet system not configured',
                    ErrorTypes.CONFIGURATION,
                    'Neither Welcome nor Goodbye has been set up yet. Run `/welcome setup` or `/goodbye setup` first.',
                );
            }

            const deferred = await InteractionHelper.safeDefer(interaction, { flags: V2_EPHEMERAL });
            if (!deferred) return;

            await InteractionHelper.safeEditReply(interaction, buildPanel(cfg, interaction.guild, guildId));

            const collector = interaction.channel.createMessageComponentCollector({
                filter: (i) => i.user.id === interaction.user.id && i.customId.startsWith(`${PREFIX}:`),
                time: TIMEOUT_MS,
            });

            collector.on('collect', async (component) => {
                try {
                    const action = component.customId.split(':')[2];

                    if (action === 'tw' || action === 'tg' || action === 'pw' || action === 'pg') {
                        await component.deferUpdate();
                        applyToggle(cfg, action);
                        await saveWelcomeConfig(client, guildId, cfg);
                        await InteractionHelper.safeEditReply(interaction, buildPanel(cfg, interaction.guild, guildId));
                        return;
                    }

                    if (action === 'rw' || action === 'rg') {
                        await component.deferUpdate();
                        applyReset(cfg, action);
                        await saveWelcomeConfig(client, guildId, cfg);
                        await InteractionHelper.safeEditReply(interaction, buildPanel(cfg, interaction.guild, guildId));
                        await sendNotice(component, '🧹 Card reset', 'The card was restored to its default template.');
                        return;
                    }

                    if (action === 'rf') {
                        await component.deferUpdate();
                        await InteractionHelper.safeEditReply(interaction, buildPanel(cfg, interaction.guild, guildId));
                        return;
                    }

                    if (action === 'pick') {
                        const choice = component.values?.[0];
                        await routePick(component, interaction, cfg, guildId, client, choice);
                        return;
                    }
                } catch (error) {
                    logger.error('Greet panel component error:', error);
                    await safeErrorNotice(component, error);
                }
            });

            collector.on('end', async (_collected, reason) => {
                if (reason !== 'time') return;
                try {
                    await InteractionHelper.safeEditReply(interaction, buildPanelPayload({
                        accent: getColor('error'),
                        title: '👋 Greet Control Panel — closed',
                        statusLines: ['This panel expired after 15 minutes of inactivity.', 'Run `/greet dashboard` to reopen it.'],
                        rows: [],
                        footer: 'TitanBot greet module',
                    }));
                } catch {
                    // panel message may be gone — nothing to do
                }
            });
        } catch (error) {
            if (error instanceof TitanBotError) throw error;
            logger.error('Unexpected error in greet_dashboard:', error);
            throw new TitanBotError(
                `Greet dashboard failed: ${error.message}`,
                ErrorTypes.UNKNOWN,
                'Failed to open the greet control panel.',
            );
        }
    },
};

function applyToggle(cfg, action) {
    switch (action) {
        case 'tw':
            cfg.enabled = !cfg.enabled;
            break;
        case 'tg':
            cfg.goodbyeEnabled = !cfg.goodbyeEnabled;
            break;
        case 'pw':
            cfg.welcomePing = !cfg.welcomePing;
            break;
        case 'pg':
            cfg.goodbyePing = !cfg.goodbyePing;
            break;
    }
}

function applyReset(cfg, action) {
    const base = {
        thumbnail: true,
        showTimestamp: true,
        v2: true,
    };
    if (action === 'rw') {
        cfg.welcomeEmbed = { ...WELCOME_EMBED_DEFAULTS, ...base };
        cfg.welcomeImage = null;
    } else {
        cfg.leaveEmbed = { ...GOODBYE_EMBED_DEFAULTS, ...base };
    }
}

async function sendNotice(interaction, title, body) {
    try {
        await interaction.followUp({
            embeds: [
                {
                    title,
                    description: body,
                    color: 0x57f287,
                },
            ],
            flags: MessageFlags.Ephemeral,
        });
    } catch {
        // best effort
    }
}

async function safeErrorNotice(component, error) {
    try {
        if (!component.replied && !component.deferred) {
            await component.deferUpdate().catch(() => {});
        }
        await sendNotice(component, '⚠️ Something went wrong', error?.message || 'Unexpected error while updating the greet panel.');
    } catch {
        // best effort
    }
}

async function routePick(component, rootInteraction, cfg, guildId, client, choice) {
    switch (choice) {
        case 'edit_welcome':
            return openEmbedEditor(component, rootInteraction, cfg, guildId, client, 'welcome');
        case 'edit_goodbye':
            return openEmbedEditor(component, rootInteraction, cfg, guildId, client, 'goodbye');
        case 'channel_welcome':
            return openChannelEditor(component, rootInteraction, cfg, guildId, client, 'welcome');
        case 'channel_goodbye':
            return openChannelEditor(component, rootInteraction, cfg, guildId, client, 'goodbye');
        case 'mode_welcome':
        case 'mode_goodbye': {
            await component.deferUpdate();
            const isWelcome = choice === 'mode_welcome';
            const store = isWelcome
                ? (cfg.welcomeEmbed = { ...(cfg.welcomeEmbed || {}) })
                : (cfg.leaveEmbed = { ...(cfg.leaveEmbed || {}) });
            const showThumb = store.thumbnail === false;
            store.thumbnail = showThumb;
            store.showTimestamp = showThumb;
            await saveWelcomeConfig(client, guildId, cfg);
            await sendNotice(component, '🎛️ Card options updated', `Avatar thumbnail preview and timestamp are now **${showThumb ? 'shown' : 'hidden'}** for the ${isWelcome ? 'welcome' : 'goodbye'} card.`);
            return InteractionHelper.safeEditReply(rootInteraction, buildPanel(cfg, rootInteraction.guild, guildId));
        }
        case 'preview_welcome':
        case 'preview_goodbye':
            return sendPreview(component, cfg, choice === 'preview_welcome' ? 'welcome' : 'goodbye');
        default:
            await component.deferUpdate();
            return;
    }
}

async function openEmbedEditor(component, rootInteraction, cfg, guildId, client, which) {
    const I = ids(guildId);
    const template = which === 'welcome' ? getWelcomeTemplate(cfg) : getGoodbyeTemplate(cfg);

    const modal = buildEmbedEditModal({
        customId: which === 'welcome' ? I.modalWelcome : I.modalGoodbye,
        modalTitle: which === 'welcome' ? 'Edit welcome card' : 'Edit goodbye card',
        descriptionHint: which === 'welcome' ? '{user} {server}' : '{user.tag} {server}',
        values: {
            title: template.title,
            description: template.description,
            color: typeof template.color === 'number' ? `#${template.color.toString(16).padStart(6, '0')}` : template.color,
            footer: template.footer,
            image: template.image,
        },
        placeholders: which === 'welcome'
            ? { title: '🎉 Welcome!', footer: 'Welcome to {server}' }
            : { title: '👋 Goodbye', footer: 'Goodbye from {server}' },
    });

    try {
        await component.showModal(modal);
    } catch (error) {
        logger.debug('Could not show greet embed modal:', error.message);
        return;
    }

    const submitted = await component.awaitModalSubmit({
        filter: (m) => (which === 'welcome' ? m.customId === I.modalWelcome : m.customId === I.modalGoodbye) && m.user.id === component.user.id,
        time: 15 * 60 * 1000,
    }).catch(() => null);

    if (!submitted) return;

    const parsed = readEmbedEditModal(submitted);
    if (!parsed.ok) {
        await replyUserError(submitted, { type: ErrorTypes.VALIDATION, message: parsed.error });
        return;
    }

    const { values } = parsed;
    const store = which === 'welcome'
        ? (cfg.welcomeEmbed = { ...(cfg.welcomeEmbed || {}), v2: true })
        : (cfg.leaveEmbed = { ...(cfg.leaveEmbed || {}), v2: true });

    // Non-empty values override; cleared values drop back to defaults.
    for (const key of ['title', 'description', 'footer', 'image']) {
        if (values[key]) store[key] = values[key];
        else delete store[key];
    }
    if (values.color) store.color = values.color;
    else delete store.color;

    if (which === 'welcome' && values.description) {
        cfg.welcomeMessage = values.description;
    }
    if (which === 'welcome' && values.image) {
        cfg.welcomeImage = values.image;
    } else if (which === 'welcome' && !values.image) {
        cfg.welcomeImage = null;
    }
    if (which === 'goodbye' && values.description) {
        cfg.leaveMessage = values.description;
    }

    await saveWelcomeConfig(client, guildId, cfg);

    await submitted.reply({
        embeds: [buildPreviewEmbed({
            title: values.title || template.title,
            description: values.description || template.description,
            color: values.color || template.color,
            footer: values.footer || template.footer,
            image: values.image || template.image,
        })],
        flags: MessageFlags.Ephemeral,
    }).catch(() => {});

    await sendNotice(submitted, '✅ Card saved', `The **${which}** card template has been updated.`);
    await InteractionHelper.safeEditReply(rootInteraction, buildPanel(cfg, rootInteraction.guild, guildId));
}

async function openChannelEditor(component, rootInteraction, cfg, guildId, client, which) {
    const I = ids(guildId);

    const modal = new ModalBuilder()
        .setCustomId(which === 'welcome' ? I.modalChannelWelcome : I.modalChannelGoodbye)
        .setTitle(which === 'welcome' ? 'Welcome channel' : 'Goodbye channel');

    const channelSelect = new ChannelSelectMenuBuilder()
        .setCustomId('greet_channel_pick')
        .setPlaceholder('Select a text channel…')
        .addChannelTypes(ChannelType.GuildText)
        .setMinValues(1)
        .setMaxValues(1);

    modal.addLabelComponents(
        new LabelBuilder()
            .setLabel('Destination channel')
            .setDescription(whereDescription(which))
            .setChannelSelectMenuComponent(channelSelect),
    );

    try {
        await component.showModal(modal);
    } catch (error) {
        logger.debug('Could not show greet channel modal:', error.message);
        return;
    }

    const submitted = await component.awaitModalSubmit({
        filter: (m) => (which === 'welcome' ? m.customId === I.modalChannelWelcome : m.customId === I.modalChannelGoodbye) && m.user.id === component.user.id,
        time: 15 * 60 * 1000,
    }).catch(() => null);

    if (!submitted) return;

    let channelId;
    try {
        channelId = submitted.fields.getField('greet_channel_pick').values[0];
    } catch {
        await replyUserError(submitted, { type: ErrorTypes.USER_INPUT, message: 'No channel was selected.' });
        return;
    }

    const channel = submitted.guild.channels.cache.get(channelId);
    if (!channel || channel.type !== ChannelType.GuildText) {
        await replyUserError(submitted, { type: ErrorTypes.USER_INPUT, message: 'That channel is not a text channel.' });
        return;
    }

    if (!botHasPermission(channel, ['ViewChannel', 'SendMessages'])) {
        await replyUserError(submitted, {
            type: ErrorTypes.PERMISSION,
            message: `I need **View Channel** and **Send Messages** in ${channel}.`,
        });
        return;
    }

    if (which === 'welcome') cfg.channelId = channelId;
    else cfg.goodbyeChannelId = channelId;

    await saveWelcomeConfig(client, guildId, cfg);

    await submitted.reply({
        embeds: [buildPreviewEmbed({
            title: '✅ Channel updated',
            description: `**${which === 'welcome' ? 'Welcome' : 'Goodbye'}** cards will now be sent in ${channel}.`,
            color: 0x57f287,
        })],
        flags: MessageFlags.Ephemeral,
    }).catch(() => {});

    await InteractionHelper.safeEditReply(rootInteraction, buildPanel(cfg, rootInteraction.guild, guildId));
}

function whereDescription(which) {
    return which === 'welcome'
        ? 'Cards are sent here every time a member joins'
        : 'Cards are sent here every time a member leaves';
}

async function sendPreview(component, cfg, which) {
    const fakeData = {
        user: component.user,
        guild: component.guild,
        member: component.member,
    };

    const card = which === 'welcome'
        ? buildWelcomeCardV2(cfg, fakeData)
        : buildGoodbyeCardV2(cfg, fakeData);

    if (card) {
        await component.deferUpdate();
        try {
            await component.followUp({
                components: card.components,
                flags: V2_EPHEMERAL,
                allowedMentions: { parse: [] },
            });
        } catch (error) {
            logger.debug('Preview followUp failed:', error.message);
        }
        return;
    }

    // Plain embed mode preview
    const template = which === 'welcome' ? getWelcomeTemplate(cfg) : getGoodbyeTemplate(cfg);
    await component.deferUpdate();
    try {
        await component.followUp({
            embeds: [buildPreviewEmbed({
                title: template.title,
                description: template.description
                    .replace(/\{user\.tag\}/g, component.user.tag)
                    .replace(/\{user\}/g, component.user.toString())
                    .replace(/\{server\}/g, component.guild.name)
                    .replace(/\{memberCount\}/g, String(component.guild.memberCount)),
                color: template.color,
                footer: template.footer,
                image: template.image || undefined,
            })],
            flags: MessageFlags.Ephemeral,
        });
    } catch (error) {
        logger.debug('Preview followUp failed:', error.message);
    }
}
