// welcomeV2.js — Components V2 card renderers for the Welcome / Goodbye messages.
// Reads the saved welcomeEmbed / leaveEmbed templates and turns them into
// fully custom, editable Components V2 cards. Falls back to null so callers
// can use the legacy embed path whenever V2 rendering is disabled.

import { MessageFlags } from 'discord.js';
import { v2Container, v2Text, v2Separator, v2Gallery, v2Section, v2FooterLine, normalizeColorInt, applyTokens } from './componentsV2.js';
import { formatWelcomeMessage } from './welcome.js';

export const WELCOME_EMBED_DEFAULTS = {
    title: '🎉 Welcome!',
    description: 'Welcome {user} to **{server}**!\nYou are our **{memberCount}** member — enjoy your stay!',
    color: '#57F287',
    footer: 'Welcome to {server}',
    image: '',
    thumbnail: true,
    showTimestamp: true,
    v2: true,
};

export const GOODBYE_EMBED_DEFAULTS = {
    title: '👋 Goodbye',
    description: '{user.tag} has left **{server}**.\nWe are now down to **{memberCount}** members.',
    color: '#ED4245',
    footer: 'Goodbye from {server}',
    image: '',
    thumbnail: true,
    showTimestamp: true,
    v2: true,
};

function footerText(footer) {
    if (!footer) return '';
    if (typeof footer === 'string') return footer;
    if (typeof footer === 'object' && typeof footer.text === 'string') return footer.text;
    return '';
}

function imageUrl(image) {
    if (!image) return '';
    if (typeof image === 'string') return image;
    if (typeof image === 'object' && typeof image.url === 'string') return image.url;
    return '';
}

function colorValue(color, fallbackHex) {
    if (typeof color === 'number' && Number.isFinite(color)) return color;
    return normalizeColorInt(color ?? fallbackHex, normalizeColorInt(fallbackHex));
}

function boolFlag(value, fallback = true) {
    if (value === undefined || value === null) return fallback;
    if (typeof value === 'boolean') return value;
    if (value === 'true') return true;
    if (value === 'false') return false;
    return fallback;
}

/**
 * Normalize any stored embed template shape (legacy welcome.js, dashboard, V2)
 * into one canonical object.
 */
export function normalizeGreetTemplate(raw = {}, defaults = {}) {
    const saved = typeof raw === 'object' && raw !== null ? raw : {};
    const merged = { ...defaults, ...saved };
    return {
        title: typeof merged.title === 'string' ? merged.title : defaults.title,
        description: typeof merged.description === 'string' ? merged.description : defaults.description,
        color: colorValue(merged.color, defaults.color),
        footer: footerText(merged.footer) || defaults.footer,
        image: imageUrl(merged.image) || '',
        thumbnail: boolFlag(merged.thumbnail, defaults.thumbnail),
        showTimestamp: boolFlag(merged.showTimestamp, defaults.showTimestamp),
        v2: boolFlag(merged.v2, defaults.v2),
    };
}

export function getWelcomeTemplate(welcomeConfig) {
    return normalizeGreetTemplate(welcomeConfig?.welcomeEmbed, WELCOME_EMBED_DEFAULTS);
}

export function getGoodbyeTemplate(welcomeConfig) {
    return normalizeGreetTemplate(welcomeConfig?.leaveEmbed, GOODBYE_EMBED_DEFAULTS);
}

function buildVars({ user, guild, member }) {
    return {
        user: user?.toString?.() || '@user',
        'user.mention': user?.toString?.() || '@user',
        'user.tag': user?.tag || 'unknown#0000',
        'user.username': user?.username || 'unknown',
        username: user?.username || 'unknown',
        'user.id': user?.id || 'unknown',
        server: guild?.name || 'this server',
        'server.name': guild?.name || 'this server',
        'server.id': guild?.id || 'unknown',
        memberCount: guild?.memberCount?.toString?.() || '—',
        'guild.name': guild?.name || 'this server',
        'guild.memberCount': guild?.memberCount?.toString?.() || '—',
    };
}

/**
 * Build the Components V2 greet card.
 * Returns null when the template has V2 rendering disabled.
 */
export function buildGreetCardV2(template, { user, guild, member }, kind = 'welcome') {
    if (!template || template.v2 === false) return null;

    const vars = buildVars({ user, guild, member });
    const title = applyTokens(template.title, vars).trim();
    const description = applyTokens(template.description, vars).trim() || (kind === 'welcome'
        ? `Welcome <@${user?.id ?? ''}>!`
        : 'Until we meet again.');

    const container = v2Container(template.color);

    if (title) {
        container.addTextDisplayComponents(v2Text(`## ${title}`));
        container.addSeparatorComponents(v2Separator());
    }

    const bodyText = v2Text(description);
    const avatarUrl = template.thumbnail && user
        ? user.displayAvatarURL?.({ size: 256, extension: 'png' })
        : null;
    const section = avatarUrl ? v2Section([bodyText], avatarUrl) : null;
    if (section) {
        container.addSectionComponents(section);
    } else {
        container.addTextDisplayComponents(bodyText);
    }

    if (template.image) {
        container.addMediaGalleryComponents(v2Gallery(template.image));
    }

    const footerParts = [];
    const footerTextValue = applyTokens(template.footer, vars).trim();
    if (footerTextValue) footerParts.push(footerTextValue);
    if (template.showTimestamp) {
        footerParts.push(`<t:${Math.floor(Date.now() / 1000)}:f>`);
    }
    if (footerParts.length > 0) {
        container.addSeparatorComponents(v2Separator(false));
        container.addTextDisplayComponents(v2Text(v2FooterLine(footerParts.join(' · '))));
    }

    return { components: [container], flags: MessageFlags.IsComponentsV2 };
}

/** Convenience wrappers used by the member join/leave events. */
export function buildWelcomeCardV2(welcomeConfig, data) {
    return buildGreetCardV2(getWelcomeTemplate(welcomeConfig), data, 'welcome');
}

export function buildGoodbyeCardV2(welcomeConfig, data) {
    return buildGreetCardV2(getGoodbyeTemplate(welcomeConfig), data, 'goodbye');
}

export { applyTokens };
