// componentsV2.js — shared Components V2 kit for TitanBot panels and cards.
// Every builder here returns payloads that must be sent with
// MessageFlags.IsComponentsV2 (see V2_FLAG / V2_EPHEMERAL).

import {
    ContainerBuilder,
    TextDisplayBuilder,
    SeparatorBuilder,
    SeparatorSpacingSize,
    MediaGalleryBuilder,
    MediaGalleryItemBuilder,
    SectionBuilder,
    ThumbnailBuilder,
    MessageFlags,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    EmbedBuilder,
} from 'discord.js';

export const V2_FLAG = MessageFlags.IsComponentsV2;
export const V2_EPHEMERAL = MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral;

// ---------------------------------------------------------------- primitives

/** Text display component (max 4000 chars per component). */
export function v2Text(content, maxLength = 4000) {
    const value = String(content ?? '').slice(0, maxLength);
    return new TextDisplayBuilder().setContent(value || '\u200B');
}

/** Divider separator. */
export function v2Separator(divider = true, spacing = SeparatorSpacingSize.Small) {
    return new SeparatorBuilder().setDivider(divider).setSpacing(spacing);
}

/** Media gallery with a single image. */
export function v2Gallery(url, description = null) {
    const item = new MediaGalleryItemBuilder().setURL(String(url));
    if (description) item.setDescription(String(description).slice(0, 256));
    return new MediaGalleryBuilder().addItems(item);
}

/** Section with text + optional thumbnail accessory. Returns null when unusable. */
export function v2Section(textComponents, thumbnailUrl) {
    try {
        const section = new SectionBuilder();
        for (const t of textComponents) section.addTextDisplayComponents(t);
        if (thumbnailUrl) {
            section.setThumbnailAccessory(new ThumbnailBuilder().setURL(String(thumbnailUrl)));
        }
        return section;
    } catch {
        return null;
    }
}

/** Fresh container with accent color. */
export function v2Container(accentColor) {
    const container = new ContainerBuilder();
    try {
        if (accentColor !== undefined && accentColor !== null) {
            container.setAccentColor(normalizeColorInt(accentColor, 0x5865f2));
        }
    } catch {
        // accent color is cosmetic — ignore invalid values
    }
    return container;
}

/** Small `-# ` small-text footer line builder (goes inside a TextDisplay). */
export function v2FooterLine(text) {
    return `-# ${String(text ?? '').slice(0, 180)}`;
}

// ---------------------------------------------------------------- colors

const NAMED_COLORS = {
    blurple: '#5865F2',
    green: '#57F287',
    yellow: '#FEE75C',
    fuchsia: '#EB459E',
    red: '#ED4245',
    white: '#FFFFFF',
    black: '#000000',
    success: '#57F287',
    error: '#ED4245',
    warning: '#FEE75C',
    info: '#3498DB',
    primary: '#336699',
    moderation: '#9B59B6',
};

/** Parse '#RRGGBB' | 'RRGGBB' | named color | int → int. Returns fallback when invalid. */
export function normalizeColorInt(color, fallback = 0x5865f2) {
    if (typeof color === 'number' && Number.isFinite(color)) return color;
    if (typeof color !== 'string') return fallback;
    let value = color.trim().toLowerCase();
    if (NAMED_COLORS[value]) value = NAMED_COLORS[value];
    const hex = value.startsWith('#') ? value.slice(1) : value;
    if (/^[0-9a-f]{6}$/.test(hex)) return parseInt(hex, 16);
    return fallback;
}

/** Parse user input to '#RRGGBB' string (or null when blank/invalid). */
export function parseHexColorInput(input) {
    const raw = String(input ?? '').trim();
    if (!raw) return null;
    const value = NAMED_COLORS[raw.toLowerCase()] || raw;
    const hex = value.startsWith('#') ? value.slice(1) : value;
    if (!/^[0-9a-fA-F]{6}$/.test(hex)) return null;
    return `#${hex.toUpperCase()}`;
}

export function isValidImageUrl(url) {
    if (!url) return true; // empty = cleared
    try {
        const parsed = new URL(String(url));
        return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch {
        return false;
    }
}

// ---------------------------------------------------------------- tokens

/** Replace every {token} in text with vars[token] (missing tokens are left intact). */
export function applyTokens(input, vars = {}) {
    if (typeof input !== 'string') return input ?? '';
    let result = input;
    for (const [key, value] of Object.entries(vars)) {
        const token = `{${key}}`;
        if (!result.includes(token)) continue;
        result = result.split(token).join(value === undefined || value === null ? '' : String(value));
    }
    return result;
}

/** Turn literal "\n" typed inside a modal into real newlines. */
export function unescapeNewlines(text) {
    return String(text ?? '').replace(/\\n/g, '\n');
}

// ---------------------------------------------------------------- shared modal

/**
 * 5-field embed editor modal shared by all panels.
 * values: { title, description, color, footer, image }
 */
export function buildEmbedEditModal({ customId, modalTitle, values = {}, placeholders = {}, descriptionHint }) {
    const field = (id, label, style, maxLen, value, placeholder) =>
        new TextInputBuilder()
            .setCustomId(id)
            .setLabel(String(label).slice(0, 45))
            .setStyle(style)
            .setMaxLength(maxLen)
            .setRequired(false)
            .setValue(String(value ?? '').slice(0, maxLen))
            .setPlaceholder(String(placeholder ?? '').slice(0, 100));

    return new ModalBuilder()
        .setCustomId(customId)
        .setTitle(String(modalTitle ?? 'Edit Embed').slice(0, 45))
        .addComponents(
            new ActionRowBuilder().addComponents(
                field('embed_title', 'Title', TextInputStyle.Short, 256, values.title, placeholders.title),
            ),
            new ActionRowBuilder().addComponents(
                field(
                    'embed_description',
                    descriptionHint ? `Description — ${descriptionHint}` : 'Description',
                    TextInputStyle.Paragraph,
                    1000,
                    values.description,
                    'Supports \\n for new lines',
                ),
            ),
            new ActionRowBuilder().addComponents(
                field('embed_color', 'Color (hex, e.g. 5865F2)', TextInputStyle.Short, 7, values.color, '5865F2'),
            ),
            new ActionRowBuilder().addComponents(
                field('embed_footer', 'Footer', TextInputStyle.Short, 100, values.footer, placeholders.footer),
            ),
            new ActionRowBuilder().addComponents(
                field('embed_image', 'Image URL (optional)', TextInputStyle.Short, 300, values.image, 'https://…'),
            ),
        );
}

/** Read + validate the shared embed edit modal. Returns { ok, values, error }. */
export function readEmbedEditModal(interaction) {
    const get = (id) => {
        try {
            return interaction.fields.getTextInputValue(id)?.trim() ?? '';
        } catch {
            return '';
        }
    };

    const title = get('embed_title');
    const description = unescapeNewlines(get('embed_description'));
    const rawColor = get('embed_color');
    const footer = get('embed_footer');
    const image = get('embed_image');

    let color = null;
    if (rawColor) {
        color = parseHexColorInput(rawColor);
        if (!color) {
            return { ok: false, error: 'Invalid color — use a 6-digit hex value like `5865F2` (with or without `#`).' };
        }
    }

    if (!isValidImageUrl(image)) {
        return { ok: false, error: 'Image must be a valid URL starting with `http://` or `https://`.' };
    }

    return {
        ok: true,
        values: {
            title: title || undefined,
            description: description || undefined,
            color: color || undefined,
            footer: footer || undefined,
            image: image || undefined,
        },
    };
}

// ---------------------------------------------------------------- panel helpers

/** Row of buttons built from [customId, label, style, emoji?, disabled?] tuples. */
export function v2ButtonRow(buttons) {
    return new ActionRowBuilder().addComponents(
        buttons
            .filter(Boolean)
            .map(([customId, label, style = ButtonStyle.Secondary, emoji, disabled = false]) => {
                const builder = new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(style).setDisabled(disabled);
                if (emoji) builder.setEmoji(emoji);
                return builder;
            }),
    );
}

/** String select menu from { label, value, description, emoji } options. */
export function v2Select(customId, placeholder, options) {
    return new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId(customId)
            .setPlaceholder(String(placeholder ?? 'Select…').slice(0, 150))
            .addOptions(
                options.map((opt) => {
                    const builder = new StringSelectMenuOptionBuilder()
                        .setLabel(String(opt.label).slice(0, 100))
                        .setValue(String(opt.value).slice(0, 100));
                    if (opt.description) builder.setDescription(String(opt.description).slice(0, 100));
                    if (opt.emoji) builder.setEmoji(opt.emoji);
                    return builder;
                }),
            ),
    );
}

/**
 * Build a full Components V2 panel message from a simple spec.
 * spec = {
 *   accent, title, subtitle, statusLines: string[], extraTexts: string[],
 *   rows: ActionRowBuilder[], footer, image (url)
 * }
 */
export function buildPanelPayload(spec) {
    const container = v2Container(spec.accent);

    if (spec.title) container.addTextDisplayComponents(v2Text(`## ${spec.title}`));
    container.addSeparatorComponents(v2Separator());
    if (spec.subtitle) container.addTextDisplayComponents(v2Text(spec.subtitle));
    if (Array.isArray(spec.statusLines) && spec.statusLines.length > 0) {
        container.addTextDisplayComponents(v2Text(spec.statusLines.join('\n')));
    }
    if (spec.image) container.addMediaGalleryComponents(v2Gallery(spec.image));
    if (Array.isArray(spec.extraTexts) && spec.extraTexts.length > 0) {
        container.addTextDisplayComponents(v2Text(spec.extraTexts.join('\n\n')));
    }

    for (const row of spec.rows ?? []) {
        if (row) container.addActionRowComponents(row);
    }

    container.addSeparatorComponents(v2Separator());
    container.addTextDisplayComponents(v2Text(v2FooterLine(spec.footer ?? 'TitanBot · per-guild settings')));

    return { components: [container], flags: V2_EPHEMERAL };
}

/** Legacy preview embed (used for previews so embeds stay visible in clients). */
export function buildPreviewEmbed({ title, description, color, footer, image }) {
    const embed = new EmbedBuilder();
    if (title) embed.setTitle(title.slice(0, 256));
    if (description) embed.setDescription(description.slice(0, 4096));
    embed.setColor(normalizeColorInt(color, 0x5865f2));
    if (footer) embed.setFooter({ text: String(footer).slice(0, 200) });
    if (image && isValidImageUrl(image)) embed.setImage(image);
    return embed;
}

export default {
    V2_FLAG,
    V2_EPHEMERAL,
    v2Text,
    v2Separator,
    v2Gallery,
    v2Section,
    v2Container,
    v2FooterLine,
    normalizeColorInt,
    parseHexColorInput,
    isValidImageUrl,
    applyTokens,
    unescapeNewlines,
    buildEmbedEditModal,
    readEmbedEditModal,
    v2ButtonRow,
    v2Select,
    buildPanelPayload,
    buildPreviewEmbed,
};
