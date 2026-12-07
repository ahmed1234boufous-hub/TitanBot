// level_dashboard.js — /level dashboard
// Fully custom Components V2 control panel for the Leveling module.
// Manages: level-up channel, XP range, cooldown, role rewards, ignored
// channels/roles, announcements toggle, system toggle, and the fully editable
// Components V2 level-up card (title/description/color/footer/image/thumbnail/
// timestamp, V2 ↔ plain-text mode, previews, reset-to-default).

import { getColor } from '../../../config/bot.js';
import {
    ModalBuilder,
    MessageFlags,
    ChannelType,
    LabelBuilder,
    ChannelSelectMenuBuilder,
    RoleSelectMenuBuilder,
    TextInputBuilder,
    TextInputStyle,
} from 'discord.js';
import { InteractionHelper } from '../../../utils/interactionHelper.js';
import { successEmbed } from '../../../utils/embeds.js';
import { logger } from '../../../utils/logger.js';
import { TitanBotError, ErrorTypes, replyUserError } from '../../../utils/errorHandler.js';
import { getLevelingConfig, saveLevelingConfig } from '../../../services/leveling/leveling.js';
import { botHasPermission } from '../../../utils/permissionGuard.js';
import {
    V2_EPHEMERAL,
    buildPanelPayload,
    v2ButtonRow,
    v2Select,
    buildEmbedEditModal,
    readEmbedEditModal,
    buildPreviewEmbed,
} from '../../../utils/componentsV2.js';
import {
    LEVELUP_EMBED_DEFAULTS,
    getLevelUpEmbedConfig,
    buildLevelVars,
    buildLevelUpCardV2,
    buildLevelUpPreviewEmbed,
} from '../../../services/leveling/levelEmbed.js';

const PREFIX = 'titan:level';
const TIMEOUT_MS = 15 * 60 * 1000;

const ids = (guildId) => ({
    pick: `${PREFIX}:pick:${guildId}`,
    toggleAnnounce: `${PREFIX}:ta:${guildId}`,
    toggleSystem: `${PREFIX}:ts:${guildId}`,
    resetEmbed: `${PREFIX}:re:${guildId}`,
    refresh: `${PREFIX}:rf:${guildId}`,
    // modal custom ids (contain ':' so the global modal router ignores them)
    modalEmbed: `${PREFIX}:modal:embed:${guildId}`,
    modalChannel: `${PREFIX}:modal:channel:${guildId}`,
    modalXpRange: `${PREFIX}:modal:xp_range:${guildId}`,
    modalCooldown: `${PREFIX}:modal:cooldown:${guildId}`,
    modalRewardAdd: `${PREFIX}:modal:reward_add:${guildId}`,
    modalRewardRemove: `${PREFIX}:modal:reward_remove:${guildId}`,
    modalIgnoreChannels: `${PREFIX}:modal:ignore_channels:${guildId}`,
    modalIgnoreRoles: `${PREFIX}:modal:ignore_roles:${guildId}`,
});

function xpValues(cfg) {
    return {
        min: cfg.xpRange?.min ?? cfg.xpPerMessage?.min ?? 15,
        max: cfg.xpRange?.max ?? cfg.xpPerMessage?.max ?? 25,
        cooldown: cfg.xpCooldown ?? 60,
    };
}

function statusLines(cfg, guild) {
    const embedCfg = getLevelUpEmbedConfig(cfg);
    const xp = xpValues(cfg);

    const rewards = cfg.roleRewards ?? {};
    const rewardEntries = Object.entries(rewards).sort(([a], [b]) => Number(a) - Number(b));
    const rewardsLine = rewardEntries.length > 0
        ? rewardEntries.map(([lvl, roleId]) => `L${lvl} → <@&${roleId}>`).join(' · ')
        : '`none`';

    const ignoredChannels = cfg.ignoredChannels ?? [];
    const ignoredRoles = cfg.ignoredRoles ?? [];

    const embedCustom = ['title', 'description', 'color', 'footer', 'image']
        .filter((key) => cfg.levelUpEmbed?.[key] !== undefined && cfg.levelUpEmbed?.[key] !== '').length;

    return [
        `**Level-up channel:** ${cfg.levelUpChannel ? `<#${cfg.levelUpChannel}>` : '`system channel`'}`,
        `**System:** ${cfg.enabled !== false ? '🟢 enabled' : '🔴 disabled'} · **Announcements:** ${cfg.announceLevelUp !== false ? '📣 on' : '🔇 off'}`,
        `**XP per message:** \`${xp.min}–${xp.max}\` · **Cooldown:** \`${xp.cooldown}s\``,
        `**Role rewards:** ${rewardsLine}`,
        `**Ignored:** ${ignoredChannels.length} channels · ${ignoredRoles.length} roles`,
        '',
        `**Level-up card:** ${embedCfg.v2 ? 'Components V2' : 'plain text'} mode · \`${embedCustom}/5\` fields customized · tokens \`{user} {username} {level} {xp} {xpNeeded} {totalXp} {server}\``,
    ];
}

function buildPanel(cfg, guild, guildId) {
    const I = ids(guildId);

    const rows = [
        v2ButtonRow([
            [I.toggleSystem, cfg.enabled !== false ? 'Leveling: on' : 'Leveling: off', cfg.enabled !== false ? 3 : 4, '⚡'],
            [I.toggleAnnounce, cfg.announceLevelUp !== false ? 'Announce: on' : 'Announce: off', cfg.announceLevelUp !== false ? 3 : 4, '📣'],
            [I.resetEmbed, 'Reset level-up card', 2, '🧹'],
            [I.refresh, 'Refresh', 2, '🔄'],
        ]),
        v2Select(I.pick, 'Configure the leveling system…', [
            { label: 'Edit level-up card embed', value: 'edit_embed', description: 'Title, description, color, footer, image', emoji: '🎨' },
            { label: 'Preview level-up card', value: 'preview_embed', description: 'Render the card with sample data', emoji: '👀' },
            { label: 'Toggle V2 / plain-text mode', value: 'toggle_mode', description: 'Components V2 card ↔ plain text message', emoji: '🎛️' },
            { label: 'Change level-up channel', value: 'channel', description: 'Where level-up cards are announced', emoji: '📢' },
            { label: 'Set XP range', value: 'xp_range', description: 'Min and max XP per message', emoji: '🎲' },
            { label: 'Set XP cooldown', value: 'xp_cooldown', description: 'Seconds between XP grants', emoji: '⏱️' },
            { label: 'Add role reward', value: 'role_reward_add', description: 'Role granted at a level', emoji: '🏆' },
            { label: 'Remove role reward', value: 'role_reward_remove', description: 'Delete a level reward', emoji: '🗑️' },
            { label: 'Ignored channels', value: 'ignore_channels', description: 'Channels that never grant XP', emoji: '🚫' },
            { label: 'Ignored roles', value: 'ignore_roles', description: 'Roles that never earn XP', emoji: '🚫' },
        ]),
    ];

    return buildPanelPayload({
        accent: getColor('info'),
        title: '⚡ Leveling Control Panel',
        subtitle: `Manage leveling for **${guild.name}** — every announcement is a fully editable Components V2 card.`,
        statusLines: statusLines(cfg, guild),
        rows,
        footer: `${guild.name} · ephemeral panel · closes after 15 minutes of inactivity`,
    });
}

export default {
    prefixOnly: false,
    async execute(interaction, config, client) {
        try {
            const guildId = interaction.guild.id;
            const cfg = await getLevelingConfig(client, guildId);

            if (!cfg.configured) {
                throw new TitanBotError(
                    'Leveling system not configured',
                    ErrorTypes.CONFIGURATION,
                    'The leveling system has not been set up yet. Run `/level setup` first to configure it.',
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

                    switch (action) {
                        case 'ta':
                        case 'ts': {
                            await component.deferUpdate();
                            applyToggle(cfg, action);
                            await saveLevelingConfig(client, guildId, cfg);
                            await InteractionHelper.safeEditReply(interaction, buildPanel(cfg, interaction.guild, guildId));
                            return;
                        }
                        case 're': {
                            await component.deferUpdate();
                            cfg.levelUpEmbed = { ...LEVELUP_EMBED_DEFAULTS };
                            await saveLevelingConfig(client, guildId, cfg);
                            await InteractionHelper.safeEditReply(interaction, buildPanel(cfg, interaction.guild, guildId));
                            await sendNotice(component, '🧹 Level-up card reset', 'The card was restored to its default template.');
                            return;
                        }
                        case 'rf': {
                            await component.deferUpdate();
                            await InteractionHelper.safeEditReply(interaction, buildPanel(cfg, interaction.guild, guildId));
                            return;
                        }
                        case 'pick': {
                            await routePick(component, interaction, cfg, guildId, client, component.values?.[0]);
                            return;
                        }
                        default:
                            await component.deferUpdate().catch(() => {});
                    }
                } catch (error) {
                    logger.error('Level panel component error:', error);
                    await safeErrorNotice(component, error);
                }
            });

            collector.on('end', async (_collected, reason) => {
                if (reason !== 'time') return;
                try {
                    await InteractionHelper.safeEditReply(interaction, buildPanelPayload({
                        accent: getColor('error'),
                        title: '⚡ Leveling Control Panel — closed',
                        statusLines: ['This panel expired after 15 minutes of inactivity.', 'Run `/level dashboard` to reopen it.'],
                        rows: [],
                        footer: 'TitanBot leveling module',
                    }));
                } catch {
                    // panel message may be gone — nothing to do
                }
            });
        } catch (error) {
            if (error instanceof TitanBotError) throw error;
            logger.error('Unexpected error in level_dashboard:', error);
            throw new TitanBotError(
                `Level dashboard failed: ${error.message}`,
                ErrorTypes.UNKNOWN,
                'Failed to open the leveling control panel.',
            );
        }
    },
};

function applyToggle(cfg, action) {
    if (action === 'ta') {
        cfg.announceLevelUp = cfg.announceLevelUp === false;
    } else if (action === 'ts') {
        cfg.enabled = cfg.enabled === false;
    }
}

async function sendNotice(interaction, title, body) {
    try {
        await interaction.followUp({
            embeds: [{ title, description: body, color: 0x57f287 }],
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
        await sendNotice(component, '⚠️ Something went wrong', error?.message || 'Unexpected error while updating the leveling panel.');
    } catch {
        // best effort
    }
}

async function routePick(component, rootInteraction, cfg, guildId, client, choice) {
    switch (choice) {
        case 'edit_embed':
            return openEmbedEditor(component, rootInteraction, cfg, guildId, client);
        case 'preview_embed':
            return sendPreview(component, cfg);
        case 'toggle_mode': {
            await component.deferUpdate();
            const current = getLevelUpEmbedConfig(cfg);
            const nextV2 = !current.v2;
            cfg.levelUpEmbed = { ...(cfg.levelUpEmbed || {}), v2: nextV2 };
            await saveLevelingConfig(client, guildId, cfg);
            await sendNotice(component, '🎛️ Mode switched', `Level-up announcements will now be sent as **${nextV2 ? 'Components V2 cards' : 'plain text'}**.${!nextV2 ? '\nThe plain text uses the classic `levelUpMessage` setting.' : ''}`);
            return InteractionHelper.safeEditReply(rootInteraction, buildPanel(cfg, rootInteraction.guild, guildId));
        }
        case 'channel':
            return openChannelEditor(component, rootInteraction, cfg, guildId, client);
        case 'xp_range':
            return openXpRangeEditor(component, rootInteraction, cfg, guildId, client);
        case 'xp_cooldown':
            return openCooldownEditor(component, rootInteraction, cfg, guildId, client);
        case 'role_reward_add':
            return openRewardAddEditor(component, rootInteraction, cfg, guildId, client);
        case 'role_reward_remove':
            return openRewardRemoveEditor(component, rootInteraction, cfg, guildId, client);
        case 'ignore_channels':
            return openIgnoreChannelsEditor(component, rootInteraction, cfg, guildId, client);
        case 'ignore_roles':
            return openIgnoreRolesEditor(component, rootInteraction, cfg, guildId, client);
        default:
            await component.deferUpdate().catch(() => {});
    }
}

// ------------------------------------------------------------------ embed

async function openEmbedEditor(component, rootInteraction, cfg, guildId, client) {
    const I = ids(guildId);
    const template = getLevelUpEmbedConfig(cfg);

    const modal = buildEmbedEditModal({
        customId: I.modalEmbed,
        modalTitle: 'Edit level-up card',
        descriptionHint: '{user} {level} {server}',
        values: {
            title: template.title,
            description: template.description,
            color: typeof template.color === 'number' ? `#${template.color.toString(16).padStart(6, '0')}` : template.color,
            footer: template.footer,
            image: template.image,
        },
        placeholders: { title: '🎉 Level Up!', footer: '{server} leveling' },
    });

    try {
        await component.showModal(modal);
    } catch (error) {
        logger.debug('Could not show level embed modal:', error.message);
        return;
    }

    const submitted = await component.awaitModalSubmit({
        filter: (m) => m.customId === I.modalEmbed && m.user.id === component.user.id,
        time: 15 * 60 * 1000,
    }).catch(() => null);

    if (!submitted) return;

    const parsed = readEmbedEditModal(submitted);
    if (!parsed.ok) {
        await replyUserError(submitted, { type: ErrorTypes.VALIDATION, message: parsed.error });
        return;
    }

    const { values } = parsed;
    cfg.levelUpEmbed = { ...(cfg.levelUpEmbed || {}), v2: true };
    for (const key of ['title', 'description', 'footer', 'image']) {
        if (values[key]) cfg.levelUpEmbed[key] = values[key];
        else delete cfg.levelUpEmbed[key];
    }
    if (values.color) cfg.levelUpEmbed.color = values.color;
    else delete cfg.levelUpEmbed.color;

    if (values.description) {
        // keep the plain-text fallback in sync
        cfg.levelUpMessage = values.description;
    }

    await saveLevelingConfig(client, guildId, cfg);

    const vars = buildLevelVars({
        member: submitted.member,
        guild: submitted.guild,
        levelData: { level: 5, xp: 40, totalXp: 1250 },
        xpNeeded: 110,
    });

    await submitted.reply({
        embeds: [buildPreviewEmbed({
            title: applyPreviewTokens(template.title, values.title, vars),
            description: applyPreviewTokens(template.description, values.description, vars),
            color: values.color || template.color,
            footer: applyPreviewTokens(template.footer, values.footer, vars),
            image: values.image || undefined,
        })],
        flags: MessageFlags.Ephemeral,
    }).catch(() => {});

    await sendNotice(submitted, '✅ Level-up card saved', 'The new template will be used for every future level-up.');
    await InteractionHelper.safeEditReply(rootInteraction, buildPanel(cfg, rootInteraction.guild, guildId));
}

function applyPreviewTokens(fallback, override, vars) {
    return (override ?? fallback ?? '').replace(/\{(\w+(?:\.\w+)?)\}/g, (match, key) => vars[key] ?? match);
}

async function sendPreview(component, cfg) {
    await component.deferUpdate();

    const embedConfig = getLevelUpEmbedConfig(cfg);
    const vars = buildLevelVars({
        member: component.member,
        guild: component.guild,
        levelData: { level: 5, xp: 40, totalXp: 1250 },
        xpNeeded: 110,
    });

    const card = buildLevelUpCardV2(embedConfig, vars);
    if (card) {
        try {
            await component.followUp({
                components: card.components,
                flags: V2_EPHEMERAL,
                allowedMentions: { parse: [] },
            });
        } catch (error) {
            logger.debug('Level preview followUp failed:', error.message);
        }
        return;
    }

    try {
        await component.followUp({
            embeds: [buildLevelUpPreviewEmbed(embedConfig, vars)],
            flags: MessageFlags.Ephemeral,
        });
    } catch (error) {
        logger.debug('Level preview followUp failed:', error.message);
    }
}

// ------------------------------------------------------------------ channel

async function openChannelEditor(component, rootInteraction, cfg, guildId, client) {
    const I = ids(guildId);

    const modal = new ModalBuilder()
        .setCustomId(I.modalChannel)
        .setTitle('Level-up channel');

    const channelSelect = new ChannelSelectMenuBuilder()
        .setCustomId('level_channel_pick')
        .setPlaceholder('Select a text channel…')
        .addChannelTypes(ChannelType.GuildText)
        .setMinValues(1)
        .setMaxValues(1);

    modal.addLabelComponents(
        new LabelBuilder()
            .setLabel('Announcement channel')
            .setDescription('Level-up cards are sent here')
            .setChannelSelectMenuComponent(channelSelect),
    );

    try {
        await component.showModal(modal);
    } catch (error) {
        logger.debug('Could not show level channel modal:', error.message);
        return;
    }

    const submitted = await component.awaitModalSubmit({
        filter: (m) => m.customId === I.modalChannel && m.user.id === component.user.id,
        time: 15 * 60 * 1000,
    }).catch(() => null);

    if (!submitted) return;

    let channelId;
    try {
        channelId = submitted.fields.getField('level_channel_pick').values[0];
    } catch {
        await replyUserError(submitted, { type: ErrorTypes.USER_INPUT, message: 'No channel was selected.' });
        return;
    }

    const channel = submitted.guild.channels.cache.get(channelId);
    if (!channel || channel.type !== ChannelType.GuildText) {
        await replyUserError(submitted, { type: ErrorTypes.USER_INPUT, message: 'That channel is not a text channel.' });
        return;
    }

    if (!botHasPermission(channel, ['SendMessages'])) {
        await replyUserError(submitted, {
            type: ErrorTypes.PERMISSION,
            message: `I need **Send Messages** in ${channel} to announce level-ups.`,
        });
        return;
    }

    cfg.levelUpChannel = channelId;
    await saveLevelingConfig(client, guildId, cfg);

    await submitted.reply({
        embeds: [successEmbed('✅ Channel updated', `Level-up cards will now be announced in ${channel}.`)],
        flags: MessageFlags.Ephemeral,
    }).catch(() => {});

    await InteractionHelper.safeEditReply(rootInteraction, buildPanel(cfg, rootInteraction.guild, guildId));
}

// ------------------------------------------------------------------ xp

async function openXpRangeEditor(component, rootInteraction, cfg, guildId, client) {
    const I = ids(guildId);
    const xp = xpValues(cfg);

    const modal = new ModalBuilder()
        .setCustomId(I.modalXpRange)
        .setTitle('XP range per message')
        .addComponents(
            new TextInputBuilder()
                .setCustomId('xp_min')
                .setLabel('Minimum XP (1–500)')
                .setStyle(TextInputStyle.Short)
                .setValue(String(xp.min))
                .setMaxLength(3)
                .setRequired(true),
            new TextInputBuilder()
                .setCustomId('xp_max')
                .setLabel('Maximum XP (1–500)')
                .setStyle(TextInputStyle.Short)
                .setValue(String(xp.max))
                .setMaxLength(3)
                .setRequired(true),
        );

    try {
        await component.showModal(modal);
    } catch (error) {
        logger.debug('Could not show xp range modal:', error.message);
        return;
    }

    const submitted = await component.awaitModalSubmit({
        filter: (m) => m.customId === I.modalXpRange && m.user.id === component.user.id,
        time: 15 * 60 * 1000,
    }).catch(() => null);

    if (!submitted) return;

    const min = parseInt(submitted.fields.getTextInputValue('xp_min').trim(), 10);
    const max = parseInt(submitted.fields.getTextInputValue('xp_max').trim(), 10);

    if (Number.isNaN(min) || Number.isNaN(max) || min < 1 || max < 1 || min > 500 || max > 500) {
        await replyUserError(submitted, { type: ErrorTypes.VALIDATION, message: 'Both XP values must be whole numbers between **1** and **500**.' });
        return;
    }
    if (min > max) {
        await replyUserError(submitted, { type: ErrorTypes.VALIDATION, message: 'Minimum XP cannot be greater than maximum XP.' });
        return;
    }

    cfg.xpRange = { min, max };
    await saveLevelingConfig(client, guildId, cfg);

    await submitted.reply({
        embeds: [successEmbed('✅ XP range updated', `Users now earn **${min}–${max}** XP per message.`)],
        flags: MessageFlags.Ephemeral,
    }).catch(() => {});

    await InteractionHelper.safeEditReply(rootInteraction, buildPanel(cfg, rootInteraction.guild, guildId));
}

async function openCooldownEditor(component, rootInteraction, cfg, guildId, client) {
    const I = ids(guildId);
    const xp = xpValues(cfg);

    const modal = new ModalBuilder()
        .setCustomId(I.modalCooldown)
        .setTitle('XP cooldown')
        .addComponents(
            new TextInputBuilder()
                .setCustomId('xp_cooldown')
                .setLabel('Cooldown in seconds (0–3600)')
                .setStyle(TextInputStyle.Short)
                .setValue(String(xp.cooldown))
                .setMaxLength(4)
                .setRequired(true),
        );

    try {
        await component.showModal(modal);
    } catch (error) {
        logger.debug('Could not show cooldown modal:', error.message);
        return;
    }

    const submitted = await component.awaitModalSubmit({
        filter: (m) => m.customId === I.modalCooldown && m.user.id === component.user.id,
        time: 15 * 60 * 1000,
    }).catch(() => null);

    if (!submitted) return;

    const cooldown = parseInt(submitted.fields.getTextInputValue('xp_cooldown').trim(), 10);
    if (Number.isNaN(cooldown) || cooldown < 0 || cooldown > 3600) {
        await replyUserError(submitted, { type: ErrorTypes.VALIDATION, message: 'Cooldown must be a whole number between **0** and **3600** seconds.' });
        return;
    }

    cfg.xpCooldown = cooldown;
    await saveLevelingConfig(client, guildId, cfg);

    await submitted.reply({
        embeds: [successEmbed('✅ Cooldown updated', `XP cooldown set to **${cooldown}s**.${cooldown === 0 ? '\n> ⚠️ 0 means XP is granted on every message.' : ''}`)],
        flags: MessageFlags.Ephemeral,
    }).catch(() => {});

    await InteractionHelper.safeEditReply(rootInteraction, buildPanel(cfg, rootInteraction.guild, guildId));
}

// ------------------------------------------------------------------ rewards

async function openRewardAddEditor(component, rootInteraction, cfg, guildId, client) {
    const I = ids(guildId);

    const modal = new ModalBuilder()
        .setCustomId(I.modalRewardAdd)
        .setTitle('🏆 Add role reward');

    const roleSelect = new RoleSelectMenuBuilder()
        .setCustomId('reward_role')
        .setPlaceholder('Select a role to award…')
        .setMinValues(1)
        .setMaxValues(1);

    modal.addLabelComponents(
        new LabelBuilder()
            .setLabel('Role to award')
            .setDescription('Given when the level is reached')
            .setRoleSelectMenuComponent(roleSelect),
    );
    modal.addComponents(
        new TextInputBuilder()
            .setCustomId('reward_level')
            .setLabel('Level required (1–500)')
            .setStyle(TextInputStyle.Short)
            .setPlaceholder('10')
            .setMaxLength(3)
            .setRequired(true),
    );

    try {
        await component.showModal(modal);
    } catch (error) {
        logger.debug('Could not show reward add modal:', error.message);
        return;
    }

    const submitted = await component.awaitModalSubmit({
        filter: (m) => m.customId === I.modalRewardAdd && m.user.id === component.user.id,
        time: 15 * 60 * 1000,
    }).catch(() => null);

    if (!submitted) return;

    const level = parseInt(submitted.fields.getTextInputValue('reward_level').trim(), 10);
    if (Number.isNaN(level) || level < 1 || level > 500) {
        await replyUserError(submitted, { type: ErrorTypes.VALIDATION, message: 'Level must be a whole number between **1** and **500**.' });
        return;
    }

    let roleId;
    try {
        roleId = submitted.fields.getField('reward_role').values[0];
    } catch {
        await replyUserError(submitted, { type: ErrorTypes.USER_INPUT, message: 'No role was selected.' });
        return;
    }

    cfg.roleRewards = cfg.roleRewards ?? {};
    cfg.roleRewards[level] = roleId;
    await saveLevelingConfig(client, guildId, cfg);

    await submitted.reply({
        embeds: [successEmbed('🏆 Role reward added', `<@&${roleId}> will be awarded at level **${level}**.`)],
        flags: MessageFlags.Ephemeral,
    }).catch(() => {});

    await InteractionHelper.safeEditReply(rootInteraction, buildPanel(cfg, rootInteraction.guild, guildId));
}

async function openRewardRemoveEditor(component, rootInteraction, cfg, guildId, client) {
    const I = ids(guildId);
    const rewards = cfg.roleRewards ?? {};
    const entries = Object.entries(rewards).sort(([a], [b]) => Number(a) - Number(b));

    if (entries.length === 0) {
        await component.deferUpdate();
        await replyUserError(component, { type: ErrorTypes.USER_INPUT, message: 'There are no role rewards configured to remove.' });
        return;
    }

    const modal = new ModalBuilder()
        .setCustomId(I.modalRewardRemove)
        .setTitle('🗑️ Remove role reward')
        .addComponents(
            new TextInputBuilder()
                .setCustomId('remove_level')
                .setLabel(`Level to remove (configured: ${entries.map(([lvl]) => lvl).join(', ').slice(0, 80)})`)
                .setStyle(TextInputStyle.Short)
                .setValue(entries[0][0])
                .setMaxLength(3)
                .setRequired(true),
        );

    try {
        await component.showModal(modal);
    } catch (error) {
        logger.debug('Could not show reward remove modal:', error.message);
        return;
    }

    const submitted = await component.awaitModalSubmit({
        filter: (m) => m.customId === I.modalRewardRemove && m.user.id === component.user.id,
        time: 15 * 60 * 1000,
    }).catch(() => null);

    if (!submitted) return;

    const level = parseInt(submitted.fields.getTextInputValue('remove_level').trim(), 10);
    if (Number.isNaN(level) || !cfg.roleRewards?.[level]) {
        await replyUserError(submitted, { type: ErrorTypes.USER_INPUT, message: `No role reward is configured for level **${level}**.` });
        return;
    }

    delete cfg.roleRewards[level];
    await saveLevelingConfig(client, guildId, cfg);

    await submitted.reply({
        embeds: [successEmbed('🗑️ Role reward removed', `The reward for level **${level}** was removed.`)],
        flags: MessageFlags.Ephemeral,
    }).catch(() => {});

    await InteractionHelper.safeEditReply(rootInteraction, buildPanel(cfg, rootInteraction.guild, guildId));
}

// ------------------------------------------------------------------ ignore

async function openIgnoreChannelsEditor(component, rootInteraction, cfg, guildId, client) {
    const I = ids(guildId);

    const modal = new ModalBuilder()
        .setCustomId(I.modalIgnoreChannels)
        .setTitle('🚫 Ignored channels');

    const channelSelect = new ChannelSelectMenuBuilder()
        .setCustomId('ignore_channels_pick')
        .setPlaceholder('Select channels to toggle…')
        .addChannelTypes(ChannelType.GuildText)
        .setMinValues(1)
        .setMaxValues(10);

    modal.addLabelComponents(
        new LabelBuilder()
            .setLabel('Toggle ignored channels')
            .setDescription('Selected channels flip between ignored and active')
            .setChannelSelectMenuComponent(channelSelect),
    );

    try {
        await component.showModal(modal);
    } catch (error) {
        logger.debug('Could not show ignore channels modal:', error.message);
        return;
    }

    const submitted = await component.awaitModalSubmit({
        filter: (m) => m.customId === I.modalIgnoreChannels && m.user.id === component.user.id,
        time: 15 * 60 * 1000,
    }).catch(() => null);

    if (!submitted) return;

    let selectedIds;
    try {
        selectedIds = submitted.fields.getField('ignore_channels_pick').values;
    } catch {
        await replyUserError(submitted, { type: ErrorTypes.USER_INPUT, message: 'No channels were selected.' });
        return;
    }

    const ignoreSet = new Set(cfg.ignoredChannels ?? []);
    for (const id of selectedIds) {
        if (ignoreSet.has(id)) ignoreSet.delete(id);
        else ignoreSet.add(id);
    }
    cfg.ignoredChannels = Array.from(ignoreSet);
    await saveLevelingConfig(client, guildId, cfg);

    const list = cfg.ignoredChannels.length > 0
        ? cfg.ignoredChannels.map((id) => `<#${id}>`).join(', ')
        : '`none`';

    await submitted.reply({
        embeds: [successEmbed('🚫 Ignored channels updated', `XP is not awarded in: ${list}`)],
        flags: MessageFlags.Ephemeral,
    }).catch(() => {});

    await InteractionHelper.safeEditReply(rootInteraction, buildPanel(cfg, rootInteraction.guild, guildId));
}

async function openIgnoreRolesEditor(component, rootInteraction, cfg, guildId, client) {
    const I = ids(guildId);

    const modal = new ModalBuilder()
        .setCustomId(I.modalIgnoreRoles)
        .setTitle('🚫 Ignored roles');

    const roleSelect = new RoleSelectMenuBuilder()
        .setCustomId('ignore_roles_pick')
        .setPlaceholder('Select roles to toggle…')
        .setMinValues(1)
        .setMaxValues(10);

    modal.addLabelComponents(
        new LabelBuilder()
            .setLabel('Toggle ignored roles')
            .setDescription('Members with these roles never earn XP')
            .setRoleSelectMenuComponent(roleSelect),
    );

    try {
        await component.showModal(modal);
    } catch (error) {
        logger.debug('Could not show ignore roles modal:', error.message);
        return;
    }

    const submitted = await component.awaitModalSubmit({
        filter: (m) => m.customId === I.modalIgnoreRoles && m.user.id === component.user.id,
        time: 15 * 60 * 1000,
    }).catch(() => null);

    if (!submitted) return;

    let selectedIds;
    try {
        selectedIds = submitted.fields.getField('ignore_roles_pick').values;
    } catch {
        await replyUserError(submitted, { type: ErrorTypes.USER_INPUT, message: 'No roles were selected.' });
        return;
    }

    const ignoreSet = new Set(cfg.ignoredRoles ?? []);
    for (const id of selectedIds) {
        if (ignoreSet.has(id)) ignoreSet.delete(id);
        else ignoreSet.add(id);
    }
    cfg.ignoredRoles = Array.from(ignoreSet);
    await saveLevelingConfig(client, guildId, cfg);

    const list = cfg.ignoredRoles.length > 0
        ? cfg.ignoredRoles.map((id) => `<@&${id}>`).join(', ')
        : '`none`';

    await submitted.reply({
        embeds: [successEmbed('🚫 Ignored roles updated', `These roles never earn XP: ${list}`)],
        flags: MessageFlags.Ephemeral,
    }).catch(() => {});

    await InteractionHelper.safeEditReply(rootInteraction, buildPanel(cfg, rootInteraction.guild, guildId));
}
