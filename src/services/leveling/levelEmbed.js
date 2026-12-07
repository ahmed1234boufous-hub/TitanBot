// levelEmbed.js — Components V2 level-up card renderer for the Leveling module.
// The level-up announcement is fully editable from the /level dashboard:
// title, description, color, footer, image, thumbnail, timestamp, and a
// Components V2 / plain-text mode switch.

import { MessageFlags, EmbedBuilder } from 'discord.js';
import {
    v2Container,
    v2Text,
    v2Separator,
    v2Gallery,
    v2Section,
    v2FooterLine,
    normalizeColorInt,
    applyTokens,
    buildPreviewEmbed,
} from '../../utils/componentsV2.js';

export const LEVELUP_EMBED_DEFAULTS = {
    title: '🎉 Level Up!',
    description: 'GG {user} — you just reached **level {level}**!\nNext level in **{xpNeeded} XP**.',
    color: '#57F287',
    footer: '{server} leveling · {totalXp} total XP',
    image: '',
    thumbnail: true,
    showTimestamp: false,
    v2: true,
};

/** Normalize any stored levelUpEmbed shape into one canonical object. */
export function getLevelUpEmbedConfig(levelingConfig = {}) {
    const saved = typeof levelingConfig.levelUpEmbed === 'object' && levelingConfig.levelUpEmbed !== null
        ? levelingConfig.levelUpEmbed
        : {};
    const merged = { ...LEVELUP_EMBED_DEFAULTS, ...saved };
    return {
        title: typeof merged.title === 'string' ? merged.title : LEVELUP_EMBED_DEFAULTS.title,
        description: typeof merged.description === 'string' ? merged.description : LEVELUP_EMBED_DEFAULTS.description,
        color: merged.color ?? LEVELUP_EMBED_DEFAULTS.color,
        footer: typeof merged.footer === 'string' ? merged.footer : LEVELUP_EMBED_DEFAULTS.footer,
        image: typeof merged.image === 'string' ? merged.image : (merged.image?.url || ''),
        thumbnail: merged.thumbnail !== false,
        showTimestamp: merged.showTimestamp === true,
        v2: merged.v2 !== false,
    };
}

/** Build the token map for a level-up event. */
export function buildLevelVars({ member, guild, levelData, xpNeeded }) {
    return {
        user: member?.toString?.() || '@user',
        username: member?.user?.username || 'unknown',
        'user.tag': member?.user?.tag || 'unknown#0000',
        'user.mention': member?.toString?.() || '@user',
        level: String(levelData?.level ?? 0),
        xp: String(levelData?.xp ?? 0),
        xpNeeded: String(xpNeeded ?? 0),
        totalXp: String(levelData?.totalXp ?? 0),
        server: guild?.name || 'this server',
        servername: guild?.name || 'this server',
        userAvatar: member?.user?.displayAvatarURL?.({ size: 256, extension: 'png' }) || null,
    };
}

/**
 * Build the Components V2 level-up card.
 * Returns null when V2 mode is disabled (caller falls back to plain text).
 */
export function buildLevelUpCardV2(embedConfig, vars) {
    if (!embedConfig || embedConfig.v2 === false) return null;

    const title = applyTokens(embedConfig.title, vars).trim();
    const description = applyTokens(embedConfig.description, vars).trim() || `{user} reached level {level}!`;

    const container = v2Container(normalizeColorInt(embedConfig.color, 0x57f287));

    if (title) {
        container.addTextDisplayComponents(v2Text(`## ${title}`));
        container.addSeparatorComponents(v2Separator());
    }

    const bodyText = v2Text(description);
    const avatarUrl = embedConfig.thumbnail ? vars.userAvatar : null;
    const section = avatarUrl
        ? (() => {
            try {
                return v2Section([bodyText], avatarUrl);
            } catch {
                return null;
            }
        })()
        : null;

    if (section) {
        container.addSectionComponents(section);
    } else {
        container.addTextDisplayComponents(bodyText);
    }

    if (embedConfig.image) {
        container.addMediaGalleryComponents(v2Gallery(embedConfig.image));
    }

    const footerValue = applyTokens(embedConfig.footer, vars).trim();
    const footerParts = [];
    if (footerValue) footerParts.push(footerValue);
    if (embedConfig.showTimestamp) {
        footerParts.push(`<t:${Math.floor(Date.now() / 1000)}:f>`);
    }
    if (footerParts.length > 0) {
        container.addSeparatorComponents(v2Separator(false));
        container.addTextDisplayComponents(v2Text(v2FooterLine(footerParts.join(' · '))));
    }

    return { components: [container], flags: MessageFlags.IsComponentsV2 };
}

/** Legacy embed preview (used by the dashboard preview when V2 mode is off). */
export function buildLevelUpPreviewEmbed(embedConfig, vars) {
    return buildPreviewEmbed({
        title: applyTokens(embedConfig.title, vars),
        description: applyTokens(embedConfig.description, vars),
        color: embedConfig.color,
        footer: applyTokens(embedConfig.footer, vars),
        image: embedConfig.image || undefined,
    });
}

/** Legacy EmbedBuilder render (kept for plain-embed mode). */
export function buildLevelUpEmbedLegacy(embedConfig, vars) {
    const embed = new EmbedBuilder()
        .setColor(normalizeColorInt(embedConfig.color, 0x57f287));
    const title = applyTokens(embedConfig.title, vars);
    const description = applyTokens(embedConfig.description, vars);
    if (title) embed.setTitle(title.slice(0, 256));
    if (description) embed.setDescription(description.slice(0, 4096));
    const footerValue = applyTokens(embedConfig.footer, vars);
    if (footerValue) embed.setFooter({ text: footerValue.slice(0, 200) });
    if (embedConfig.image) embed.setImage(embedConfig.image);
    if (embedConfig.thumbnail) {
        const avatar = vars.userAvatar;
        if (avatar) embed.setThumbnail(avatar);
    }
    return embed;
}

export { applyTokens };
