// mod_panel.js — shared Components V2 panel for editing every moderation
// embed template. Used by /moderation-command panel, /moderation dashboard
// and /mod dashboard. Every action's title/description/color/footer/image is
// editable via the shared 5-field modal, with previews and reset-to-default.

import {
    MessageFlags,
    PermissionFlagsBits,
} from 'discord.js';
import { InteractionHelper } from '../../../utils/interactionHelper.js';
import { logger } from '../../../utils/logger.js';
import { replyUserError, ErrorTypes } from '../../../utils/errorHandler.js';
import { getGuildConfig, setGuildConfig } from '../../../services/config/guildConfig.js';
import {
    MODERATION_ACTIONS,
    MODERATION_ACTION_TOKENS,
    getModerationEmbedConfig,
    buildModerationActionEmbed,
    countModerationOverrides,
} from '../../../utils/moderationEmbeds.js';
import {
    V2_EPHEMERAL,
    buildPanelPayload,
    v2ButtonRow,
    v2Select,
    buildEmbedEditModal,
    readEmbedEditModal,
    buildPreviewEmbed,
    isValidImageUrl,
} from '../../../utils/componentsV2.js';

const PREFIX = 'titan:mod';
const TIMEOUT_MS = 15 * 60 * 1000;

const ACTION_EMOJI = {
    timeout: '⏳', untimeout: '✅', warn: '⚠️', ban: '🚫', unban: '✅', kick: '👢',
    purge: '🧹', lock: '🔒', unlock: '🔓', dm: '📨', say: '💬',
    massban: '⛔', masskick: '👢', warnings: '📜',
};

const SAMPLE_VARIABLES = {
    timeout: { target: '@TargetUser', moderator: '@Moderator', duration: '1 hour', reason: 'Spamming in general' },
    untimeout: { target: '@TargetUser', moderator: '@Moderator', reason: 'Timeout lifted early' },
    warn: { target: '@TargetUser', moderator: '@Moderator', reason: 'Minor rule break', totalWarns: '2' },
    ban: { target: '@TargetUser', moderator: '@Moderator', reason: 'Raiding', caseId: '1042' },
    unban: { target: '@TargetUser', moderator: '@Moderator', reason: 'Appeal accepted', caseId: '1042' },
    kick: { target: '@TargetUser', moderator: '@Moderator', reason: 'Rude behavior', caseId: '1043' },
    purge: { channel: '#general', moderator: '@Moderator', amount: '50' },
    lock: { channel: '#general', moderator: '@Moderator', reason: 'Incident containment' },
    unlock: { channel: '#general', moderator: '@Moderator' },
    dm: { target: '@TargetUser', moderator: '@Moderator', message: 'Please read the rules.' },
    say: { channel: '#announcements', moderator: '@Moderator', message: 'Event starts soon!' },
    massban: { moderator: '@Moderator', reason: 'Raider wave', targets: '3 users' },
    masskick: { moderator: '@Moderator', reason: 'Inactive sweep', targets: '5 users' },
    warnings: { target: '@TargetUser', moderator: '@Moderator', totalWarns: '2' },
};

function statusLines(guildConfig, guild) {
    const entries = Object.entries(MODERATION_ACTIONS);
    const chunks = [];
    for (let i = 0; i < entries.length; i += 4) {
        const slice = entries.slice(i, i + 4);
        chunks.push(slice.map(([key, label]) => {
            const overrides = countModerationOverrides(guildConfig, key);
            return `${ACTION_EMOJI[key] || '•'} **${label}** — \`${overrides}/5\``;
        }).join(' · '));
    }
    return [
        ...chunks,
        '',
        `**Scope:** embed templates apply to **${guild.name}** only.`,
        '**Tokens:** ' + Object.entries(MODERATION_ACTION_TOKENS)
            .map(([key, tokens]) => `\`${key}\` ${tokens}`)
            .join('\n> '),
    ].join('\n').split('\n');
}

function buildPanel(guildConfig, guild, guildId) {
    const rows = [
        v2Select(
            `${PREFIX}:pick:${guildId}`,
            'Pick an action to edit its embed…',
            Object.entries(MODERATION_ACTIONS).map(([value, label]) => ({
                label: `${label} embed`,
                value,
                description: `Edit title, description, color, footer, image`,
                emoji: ACTION_EMOJI[value] || '•',
            })),
        ),
        v2ButtonRow([
            [`${PREFIX}:preview:${guildId}`, 'Preview last pick', 1, '👀'],
            [`${PREFIX}:reset:${guildId}`, 'Reset last pick', 2, '🧹'],
            [`${PREFIX}:refresh:${guildId}`, 'Refresh', 2, '🔄'],
        ]),
    ];

    return buildPanelPayload({
        accent: 0x9b59b6,
        title: '🛡️ Moderation Control Panel',
        subtitle: `Every moderation embed in one place — pick an action below, then edit its title, description, color, footer and image.`,
        statusLines: statusLines(guildConfig, guild),
        rows,
        footer: `${guild.name} · ephemeral panel · closes after 15 minutes of inactivity`,
    });
}

/**
 * Open the panel. Shared entry for /moderation-command panel,
 * /moderation dashboard and /mod dashboard.
 */
export async function openModPanel(interaction, client) {
    const guildId = interaction.guildId;

    const deferred = await InteractionHelper.safeDefer(interaction, { flags: V2_EPHEMERAL });
    if (!deferred) return;

    const guildConfig = await getGuildConfig(client, guildId);

    await InteractionHelper.safeEditReply(interaction, buildPanel(guildConfig, interaction.guild, guildId));

    let lastAction = null;

    const collector = interaction.channel.createMessageComponentCollector({
        filter: (i) => i.user.id === interaction.user.id && i.customId.startsWith(`${PREFIX}:`),
        time: TIMEOUT_MS,
    });

    collector.on('collect', async (component) => {
        try {
            const action = component.customId.split(':')[2];

            if (action === 'pick') {
                lastAction = component.values?.[0] || lastAction;
                await openEmbedEditor(component, guildConfig, client, lastAction);
                return;
            }

            if (action === 'preview') {
                await component.deferUpdate();
                if (!lastAction) {
                    await sendNotice(component, '👀 No action selected', 'Pick an action from the menu first — the preview uses your last pick.');
                    return;
                }
                const previewEmbed = buildModerationActionEmbed(guildConfig, lastAction, SAMPLE_VARIABLES[lastAction] || {});
                previewEmbed.setFooter({
                    text: `Sample preview · ${MODERATION_ACTIONS[lastAction]} · tokens filled with sample data`,
                });
                await component.followUp({
                    embeds: [previewEmbed],
                    flags: MessageFlags.Ephemeral,
                }).catch(() => {});
                return;
            }

            if (action === 'reset') {
                await component.deferUpdate();
                if (!lastAction) {
                    await sendNotice(component, '🧹 No action selected', 'Pick an action from the menu first — reset applies to your last pick.');
                    return;
                }
                const updated = { ...(guildConfig.moderationEmbeds || {}) };
                delete updated[lastAction];
                guildConfig.moderationEmbeds = updated;
                await setGuildConfig(client, guildId, guildConfig);
                await sendNotice(component, '🧹 Embed reset', `The **${MODERATION_ACTIONS[lastAction]}** embed was restored to its default template.`);
                await InteractionHelper.safeEditReply(interaction, buildPanel(guildConfig, interaction.guild, guildId));
                return;
            }

            if (action === 'refresh') {
                await component.deferUpdate();
                await InteractionHelper.safeEditReply(interaction, buildPanel(guildConfig, interaction.guild, guildId));
                return;
            }
        } catch (error) {
            logger.error('Moderation panel component error:', error);
            if (!component.replied && !component.deferred) {
                await component.deferUpdate().catch(() => {});
            }
            await sendNotice(component, '⚠️ Something went wrong', error?.message || 'Unexpected error while updating the moderation panel.');
        }
    });

    collector.on('end', async (_collected, reason) => {
        if (reason !== 'time') return;
        try {
            await InteractionHelper.safeEditReply(interaction, buildPanelPayload({
                accent: 0xed4245,
                title: '🛡️ Moderation Control Panel — closed',
                statusLines: ['This panel expired after 15 minutes of inactivity.', 'Run `/moderation-command panel` (or `/moderation dashboard`) to reopen it.'],
                rows: [],
                footer: 'TitanBot moderation module',
            }));
        } catch {
            // panel message may be gone — nothing to do
        }
    });
}

/** Direct editor used by `/moderation edit <action>` — modal, save, confirm. */
export async function openEmbedEditorDirect(interaction, client, action) {
    // NOTE: no defer here — a modal must be the FIRST response to an interaction.
    const guildConfig = await getGuildConfig(client, interaction.guildId);
    const modal = buildActionModal(interaction.guildId, action, guildConfig, interaction.user.id);

    try {
        await interaction.showModal(modal);
    } catch (error) {
        logger.debug('Could not show moderation embed modal:', error.message);
        return;
    }

    const submitted = await interaction.awaitModalSubmit({
        filter: (m) => m.customId === `${PREFIX}:modal:${interaction.guildId}:${action}` && m.user.id === interaction.user.id,
        time: 15 * 60 * 1000,
    }).catch(() => null);

    if (!submitted) return;

    await saveEmbedFromModal(submitted, guildConfig, client, interaction.guildId, action, interaction);
}

function buildActionModal(guildId, action, guildConfig, userId) {
    const template = getModerationEmbedConfig(guildConfig, action);
    return buildEmbedEditModal({
        customId: `${PREFIX}:modal:${guildId}:${action}`,
        modalTitle: `Edit: ${MODERATION_ACTIONS[action] || action}`.slice(0, 45),
        descriptionHint: `${MODERATION_ACTION_TOKENS[action] || ''}`.trim() || 'tokens supported',
        values: {
            title: template.title,
            description: template.description,
            color: template.color,
            footer: template.footer,
            image: template.image,
        },
        placeholders: {},
    });
}

async function openEmbedEditor(component, guildConfig, client, action) {
    if (!action || !MODERATION_ACTIONS[action]) {
        await component.deferUpdate().catch(() => {});
        return;
    }

    const guildId = component.guildId;
    const modal = buildActionModal(guildId, action, guildConfig, component.user.id);

    try {
        await component.showModal(modal);
    } catch (error) {
        logger.debug('Could not show moderation embed modal:', error.message);
        return;
    }

    const submitted = await component.awaitModalSubmit({
        filter: (m) => m.customId === `${PREFIX}:modal:${guildId}:${action}` && m.user.id === component.user.id,
        time: 15 * 60 * 1000,
    }).catch(() => null);

    if (!submitted) return;

    await saveEmbedFromModal(submitted, guildConfig, client, guildId, action, null);
}

async function saveEmbedFromModal(submitted, guildConfig, client, guildId, action, rootInteraction) {
    const parsed = readEmbedEditModal(submitted);
    if (!parsed.ok) {
        await replyUserError(submitted, { type: ErrorTypes.VALIDATION, message: parsed.error });
        return;
    }

    const { values } = parsed;

    if (values.image && !isValidImageUrl(values.image)) {
        await replyUserError(submitted, { type: ErrorTypes.VALIDATION, message: 'Image URL must start with `http://` or `https://`.' });
        return;
    }

    const updated = { ...(guildConfig.moderationEmbeds || {}) };
    const next = { ...(updated[action] || {}) };

    for (const key of ['title', 'description', 'footer', 'image']) {
        if (values[key]) next[key] = values[key];
        else delete next[key];
    }
    if (values.color) next.color = values.color;
    else delete next.color;

    updated[action] = next;
    guildConfig.moderationEmbeds = updated;
    await setGuildConfig(client, guildId, guildConfig);

    const previewEmbed = buildModerationActionEmbed(guildConfig, action, SAMPLE_VARIABLES[action] || {});

    await submitted.reply({
        embeds: [
            previewEmbed,
            buildPreviewEmbed({
                title: '✅ Embed saved',
                description: `The **${MODERATION_ACTIONS[action]}** embed template has been updated.`,
                color: 0x57f287,
            }),
        ],
        flags: MessageFlags.Ephemeral,
    }).catch(() => {});

    if (rootInteraction) {
        await InteractionHelper.safeEditReply(rootInteraction, buildPanel(guildConfig, rootInteraction.guild, guildId));
    }
}

async function sendNotice(interaction, title, body) {
    try {
        await interaction.followUp({
            embeds: [{ title, description: body, color: 0x9b59b6 }],
            flags: MessageFlags.Ephemeral,
        });
    } catch {
        // best effort
    }
}

/** Guard used by panel entries — Manage Guild required. */
export function hasPanelPermission(interaction) {
    return Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild));
}

export { buildPanel as buildModerationPanelPayload };
