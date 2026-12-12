// cv2Panels.js — Components V2 panel builders + embed override storage for Welcome / Leveling / Moderation
import {
    ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize,
    ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags,
} from 'discord.js';
import { logger } from '../utils/logger.js';

// ---------- helpers ----------

export function parseHexColor(str, fallback = 0x5865F2) {
    if (!str) return fallback;
    const hex = String(str).replace('#', '').trim();
    if (!/^[0-9A-Fa-f]{6}$/.test(hex)) return fallback;
    return parseInt(hex, 16);
}

export function intToHex(int) {
    return `#${(int || 0).toString(16).padStart(6, '0')}`;
}

export function safeText(str, max = 3000) {
    return String(str ?? '').slice(0, max);
}

export function isValidUrl(str) {
    if (!str) return true;
    try {
        const u = new URL(str);
        return u.protocol === 'https:' || u.protocol === 'http:';
    } catch {
        return false;
    }
}

// Mod-embed overrides are stored as a plain JSON blob per guild.
export async function getModEmbeds(client, guildId) {
    try {
        const { getFromDb } = await import('../utils/database.js');
        const data = await getFromDb(`guild:${guildId}:moderation:embeds`, {});
        return data && typeof data === 'object' ? data : {};
    } catch (error) {
        logger.error('getModEmbeds failed:', error);
        return {};
    }
}

export async function saveModEmbeds(client, guildId, embeds) {
    try {
        const { setInDb } = await import('../utils/database.js');
        await setInDb(`guild:${guildId}:moderation:embeds`, embeds);
        return true;
    } catch (error) {
        logger.error('saveModEmbeds failed:', error);
        return false;
    }
}

// ---------- Components V2 building blocks ----------

export function cv2Title(text) {
    return new TextDisplayBuilder().setContent(`## ${safeText(text, 300)}`);
}

export function cv2Text(text) {
    return new TextDisplayBuilder().setContent(safeText(text, 3800));
}

export function cv2Separator() {
    return new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true);
}

export function cv2Buttons(buttons) {
    return new ActionRowBuilder().addComponents(buttons);
}

export function btn(customId, label, style = ButtonStyle.Secondary) {
    return new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(style);
}

export function buildCV2({ accent = 0x5865F2, blocks }) {
    const container = new ContainerBuilder().setAccentColor(accent);
    for (const block of blocks) {
        if (block instanceof TextDisplayBuilder) container.addTextDisplayComponents(block);
        else if (block instanceof SeparatorBuilder) container.addSeparatorComponents(block);
        else if (block instanceof ActionRowBuilder) container.addActionRowComponents(block);
    }
    return container;
}

export const CV2_FLAGS = MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral;

// ---------- Welcome panel ----------

/**
 * Fully customizable Welcome module control panel (Components V2).
 * Covers welcome + goodbye: channels, pings, embed/message editing,
 * card style (V2 card vs classic embed), thumbnail, timestamp,
 * previews, enable/disable and reset.
 */
export async function buildWelcomePanel(client, guild) {
    const { getWelcomeConfig } = await import('../utils/database.js');
    const { getWelcomeTemplate, getGoodbyeTemplate } = await import('../utils/welcomeV2.js');
    const cfg = await getWelcomeConfig(client, guild.id);
    const wt = getWelcomeTemplate(cfg);
    const gt = getGoodbyeTemplate(cfg);

    const ch = cfg.channelId ? `<#${cfg.channelId}>` : '*not set*';
    const gch = cfg.goodbyeChannelId ? `<#${cfg.goodbyeChannelId}>` : '*not set*';
    const styleV2 = wt.v2 !== false;

    const embedSummary = (t) =>
        `**Title:** ${safeText(t.title, 80)}\n` +
        `**Color:** \`${typeof t.color === 'number' ? intToHex(t.color) : '#57F287'}\` · **Footer:** ${safeText(t.footer, 60) || '—'}\n` +
        `**Image:** ${t.image ? 'set' : 'none'} · **Thumbnail:** ${t.thumbnail ? 'on' : 'off'} · **Timestamp:** ${t.showTimestamp ? 'on' : 'off'}\n` +
        `${safeText(t.description, 200)}`;

    return buildCV2({
        accent: cfg.enabled ? 0x57F287 : 0xED4245,
        blocks: [
            cv2Title('👋 Welcome Module — Control Panel'),
            cv2Text(
                `**Module:** ${cfg.enabled ? '🟢 Enabled' : '🔴 Disabled'} · **Goodbye:** ${cfg.goodbyeEnabled ? '🟢 Enabled' : '🔴 Disabled'}\n` +
                `**Welcome channel:** ${ch} · **Ping:** ${cfg.welcomePing ? 'Yes' : 'No'}\n` +
                `**Goodbye channel:** ${gch} · **Ping:** ${cfg.goodbyePing ? 'Yes' : 'No'}\n` +
                `**Card style:** ${styleV2 ? 'Components V2 card' : 'Classic embed'}`
            ),
            cv2Separator(),
            cv2Text('### Welcome message'),
            cv2Text(embedSummary(wt)),
            cv2Text('### Goodbye message'),
            cv2Text(embedSummary(gt)),
            cv2Separator(),
            cv2Text('**Placeholders:** `{user}` `{username}` `{user.tag}` `{server}` `{memberCount}`'),
            cv2Buttons([
                btn(`wcv2_edit_welcome:${guild.id}`, 'Edit Welcome Message', ButtonStyle.Primary),
                btn(`wcv2_preview_welcome:${guild.id}`, 'Preview', ButtonStyle.Secondary),
                btn(`wcv2_paste_welcome:${guild.id}`, 'Paste Code', ButtonStyle.Success),
                btn(`wcv2_json_welcome:${guild.id}`, 'Raw JSON', ButtonStyle.Secondary),
            ]),
            cv2Buttons([
                btn(`wcv2_edit_goodbye:${guild.id}`, 'Edit Goodbye Message', ButtonStyle.Primary),
                btn(`wcv2_preview_goodbye:${guild.id}`, 'Preview', ButtonStyle.Secondary),
                btn(`wcv2_paste_goodbye:${guild.id}`, 'Paste Code', ButtonStyle.Success),
                btn(`wcv2_json_goodbye:${guild.id}`, 'Raw JSON', ButtonStyle.Secondary),
            ]),
            cv2Buttons([
                btn(`wcv2_channel:${guild.id}`, 'Set Channels', ButtonStyle.Secondary),
                btn(`wcv2_ping_welcome:${guild.id}`, cfg.welcomePing ? 'Welcome Ping: ON' : 'Welcome Ping: OFF', ButtonStyle.Secondary),
                btn(`wcv2_ping_goodbye:${guild.id}`, cfg.goodbyePing ? 'Goodbye Ping: ON' : 'Goodbye Ping: OFF', ButtonStyle.Secondary),
            ]),
            cv2Buttons([
                btn(`wcv2_style:${guild.id}`, styleV2 ? 'Style: V2 Card' : 'Style: Classic', ButtonStyle.Secondary),
                btn(`wcv2_thumb:${guild.id}`, wt.thumbnail ? 'Thumbnail: ON' : 'Thumbnail: OFF', ButtonStyle.Secondary),
                btn(`wcv2_stamp:${guild.id}`, wt.showTimestamp ? 'Timestamp: ON' : 'Timestamp: OFF', ButtonStyle.Secondary),
            ]),
            cv2Buttons([
                btn(`wcv2_toggle:${guild.id}`, cfg.enabled ? 'Disable Module' : 'Enable Module', cfg.enabled ? ButtonStyle.Danger : ButtonStyle.Success),
                btn(`wcv2_toggle_goodbye:${guild.id}`, cfg.goodbyeEnabled ? 'Disable Goodbye' : 'Enable Goodbye', cfg.goodbyeEnabled ? ButtonStyle.Danger : ButtonStyle.Success),
                btn(`wcv2_reset:${guild.id}`, 'Reset', ButtonStyle.Danger),
            ]),
        ],
    });
}

// ---------- Leveling panel ----------

export async function buildLevelingPanel(client, guild) {
    const { getLevelingConfig } = await import('../utils/database.js');
    const cfg = await getLevelingConfig(client, guild.id);
    const le = cfg.levelUpEmbed || {};
    const ch = cfg.levelUpChannel ? `<#${cfg.levelUpChannel}>` : '*same channel*';

    return buildCV2({
        accent: cfg.enabled ? 0xFEE75C : 0xED4245,
        blocks: [
            cv2Title('📊 Leveling Module — Control Panel'),
            cv2Text(
                `**Status:** ${cfg.enabled ? '🟢 Enabled' : '🔴 Disabled'}\n` +
                `**XP per message:** ${cfg.xpPerMessage ?? 10}\n` +
                `**Cooldown:** ${cfg.cooldownEnabled ? 'On' : 'Off'}\n` +
                `**Level-up messages:** ${cfg.levelUpMessages ? 'On' : 'Off'}\n` +
                `**Level-up channel:** ${ch}\n` +
                `**Level-up title:** ${safeText(le.title || '🎉 Level Up!', 100)}\n` +
                `**Placeholders:** \`{user}\` \`{username}\` \`{server}\` \`{level}\` \`{xp}\``
            ),
            cv2Separator(),
            cv2Text('### Embed editing'),
            cv2Buttons([
                btn(`lcv2_edit_levelup:${guild.id}`, 'Edit Level-Up Embed', ButtonStyle.Primary),
                btn(`lcv2_paste_levelup:${guild.id}`, 'Paste Code', ButtonStyle.Success),
                btn(`lcv2_json_levelup:${guild.id}`, 'Raw JSON', ButtonStyle.Secondary),
            ]),
            cv2Buttons([
                btn(`lcv2_xp:${guild.id}`, 'Set XP', ButtonStyle.Secondary),
                btn(`lcv2_toggle_levelup:${guild.id}`, 'Toggle Level-Up Msgs', ButtonStyle.Secondary),
                btn(`lcv2_toggle:${guild.id}`, cfg.enabled ? 'Disable Module' : 'Enable Module', cfg.enabled ? ButtonStyle.Danger : ButtonStyle.Success),
                btn(`lcv2_reset:${guild.id}`, 'Reset', ButtonStyle.Danger),
            ]),
        ],
    });
}

// ---------- Moderation panel ----------

export const MOD_ACTIONS = ['ban', 'kick', 'timeout', 'warn', 'purge', 'lock', 'unlock'];

export async function buildModerationPanel(client, guild) {
    const embeds = await getModEmbeds(client, guild.id);

    const rows = MOD_ACTIONS.map(action => {
        const e = embeds[action] || {};
        const on = e.enabled !== false;
        return `- **${action}** — ${on ? '🟢 custom' : '🔴 off'} ${e.title ? `\`${safeText(e.title, 40)}\`` : ''}`;
    }).join('\n');

    return buildCV2({
        accent: 0x5865F2,
        blocks: [
            cv2Title('🛡️ Moderation — Control Panel'),
            cv2Text(
                `Every moderation action has its own \/<action> command (e.g. \/ban, \/kick, \/timeout).\n` +
                `Customize the embed sent for each action below — edit it field by field or paste JSON code.\n` +
                `**Placeholders:** \`{user}\` \`{moderator}\` \`{reason}\` \`{server}\` \`{duration}\``
            ),
            cv2Separator(),
            cv2Text(rows),
            cv2Separator(),
            cv2Buttons(
                MOD_ACTIONS.slice(0, 5).map(a => btn(`mcv2_edit:${guild.id}:${a}`, `Edit ${a}`, ButtonStyle.Primary))
            ),
            cv2Buttons([
                ...MOD_ACTIONS.slice(5).map(a => btn(`mcv2_edit:${guild.id}:${a}`, `Edit ${a}`, ButtonStyle.Primary)),
                btn(`mcv2_paste:${guild.id}`, 'Paste JSON', ButtonStyle.Success),
                btn(`mcv2_json:${guild.id}`, 'Raw JSON', ButtonStyle.Secondary),
            ]),
            cv2Buttons([
                btn(`mcv2_toggle:${guild.id}:all`, 'On/Off All', ButtonStyle.Secondary),
                btn(`mcv2_reset:${guild.id}`, 'Reset All', ButtonStyle.Danger),
            ]),
        ],
    });
}

// Fill placeholders in a string using moderation vars.
export function fillModPlaceholders(str, vars) {
    return String(str ?? '')
        .replaceAll('{user}', vars.user ?? '')
        .replaceAll('{moderator}', vars.moderator ?? '')
        .replaceAll('{reason}', vars.reason ?? 'No reason provided')
        .replaceAll('{server}', vars.server ?? '')
        .replaceAll('{duration}', vars.duration ?? '');
}

// Build the embed used by a moderation action (override or default).
export function buildModActionEmbed(embeds, action, EmbedBuilder, vars) {
    const override = embeds?.[action];
    if (override?.enabled === false) return null;
    const title = fillModPlaceholders(override?.title || `🛡️ ${action} — action taken`, vars);
    const description = fillModPlaceholders(override?.description || '**{user}** was moderated by **{moderator}**.\n**Reason:** {reason}', vars);
    const e = new EmbedBuilder()
        .setTitle(safeText(title, 256))
        .setDescription(safeText(description, 4000))
        .setColor(parseHexColor(override?.color, 0xED4245));
    if (override?.footer) e.setFooter({ text: safeText(fillModPlaceholders(override.footer, vars), 2048) });
    if (override?.image) e.setImage(override.image);
    return e;
}
