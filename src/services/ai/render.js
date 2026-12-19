// render.js — Components V2 rendering for AI answers.
//
// The answer is a CV2 CONTAINER (not a classic embed): a text display
// built from the owner's layout template, an optional media gallery echoing
// the user's attachment, and the buttons INSIDE the container (not as an
// action row floating outside the card). Everything visual is driven by
// the dashboard settings:
//
//   layout.template  — e.g. "{content}\n\n{notice}{footer}"
//     tokens: {content} the AI message (required),
//             {notice}  the triage notice block (may be empty),
//             {footer}  identity · provider · disclaimer line,
//             {identity} {provider} {disclaimer} {question} for custom layouts
//   branding.identity     — "I'm Ahmed's puppet" (replaces TitanBot AI)
//   branding.showProvider — public naming shows only the COMPANY
//                           ("Kimi", "Gemini"), never the exact model id
//   buttons[]             — delete / sources / link buttons, editable
//   phrases[]             — rotating waiting lines (no more "Thinking…")
//
// Long answers paginate inside the same container (◀ i/n ▶ + the custom
// buttons); citations and Shamela passages get their own Sources pages.

import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import {
    V2_FLAG,
    v2Text,
    v2Separator,
    v2Gallery,
    v2Container,
    v2FooterLine,
    normalizeColorInt,
    applyTokens,
} from '../../utils/componentsV2.js';
import { providerLabel } from './providers.js';

const PAGE_CHAR_LIMIT = 3600;
const QUESTION_HEADER_MAX = 180;

const BUTTON_STYLE_MAP = {
    Primary: ButtonStyle.Primary,
    Secondary: ButtonStyle.Secondary,
    Success: ButtonStyle.Success,
    Danger: ButtonStyle.Danger,
    Link: ButtonStyle.Link,
};

// ---------------------------------------------------------------- text utils

export function splitAnswerAndCitations(text) {
    const lines = String(text || '').split('\n');
    let splitAt = -1;
    for (let i = lines.length - 1; i >= 0; i -= 1) {
        if (/^\s*(?:\*\*)?\s*citations\s*:?\s*(?:\*\*)?\s*$/i.test(lines[i])) {
            splitAt = i;
            break;
        }
    }
    if (splitAt === -1) return { answer: (text || '').trim(), citationLines: [] };
    return {
        answer: lines.slice(0, splitAt).join('\n').replace(/\n+$/, '').trim(),
        citationLines: lines.slice(splitAt + 1).map((line) => line.trim()).filter(Boolean),
    };
}

function formatCitations(citationLines) {
    const formatted = [];
    for (const line of citationLines) {
        const match = line.match(/^\[?(\d+)?\]?\s*[-–—:.]?\s*(.*)$/);
        if (!match) continue;
        const rest = match[2].trim();
        const url = rest.match(/https?:\/\/\S+/);
        if (url) {
            const label = rest.replace(url[0], '').replace(/[\s\-–—]+$/, '').trim() || url[0];
            formatted.push(`**[${match[1]}]**\n[${label}](${url[0]})`);
        } else {
            formatted.push(`**[${match[1]}]** ${rest}`);
        }
    }
    return formatted.join('\n\n');
}

function formatShamelaSources(search) {
    if (!search?.ok || !search.results?.length) return [];
    return search.results.map((r, i) => {
        const meta = [r.author, r.ref].filter(Boolean).join(', ');
        const label = meta ? `${r.title} — ${meta}` : r.title;
        return `**[S${i + 1}]**\n[${label}](${r.url})`;
    });
}

function cutInsideLink(text, cut) {
    const open = text.lastIndexOf('[', cut);
    if (open === -1) return -1;
    const mid = text.indexOf(']', open);
    if (mid === -1 || mid >= cut) return open;
    if (text[mid + 1] === '(') {
        const close = text.indexOf(')', mid);
        if (close !== -1 && close >= cut) return open;
    }
    return -1;
}

function findSafeCut(text, limit) {
    let cut = -1;
    const sentence = Math.max(
        text.lastIndexOf('. ', limit),
        text.lastIndexOf('! ', limit),
        text.lastIndexOf('? ', limit),
    );
    if (sentence > limit * 0.5) {
        cut = sentence + 1;
    } else {
        const lineBreak = text.lastIndexOf('\n', limit);
        if (lineBreak > limit * 0.5) cut = lineBreak + 1;
        else {
            const space = text.lastIndexOf(' ', limit);
            if (space > limit * 0.25) cut = space + 1;
        }
    }
    if (cut <= 0) cut = limit;
    const linkOpen = cutInsideLink(text, cut);
    if (linkOpen > 0 && linkOpen <= limit) cut = linkOpen;
    return Math.min(Math.max(cut, 1), limit);
}

export function chunkText(text, limit = PAGE_CHAR_LIMIT) {
    const value = (text || '').trim();
    if (value.length <= limit) return value ? [value] : [];

    const blocks = value.split(/\n{2,}/);
    const chunks = [];
    let current = '';

    const flush = () => {
        if (current.trim()) chunks.push(current.trim());
        current = '';
    };

    const appendBlock = (block) => {
        if (current && `${current}\n\n${block}`.length > limit) flush();
        current = current ? `${current}\n\n${block}` : block;
    };

    for (const block of blocks) {
        if (block.length <= limit) {
            appendBlock(block);
            continue;
        }
        flush();
        let rest = block;
        while (rest.length > limit) {
            const cut = findSafeCut(rest, limit);
            chunks.push(rest.slice(0, cut).trim());
            rest = rest.slice(cut).trim();
        }
        if (rest) appendBlock(rest);
    }
    flush();
    return chunks;
}

// ---------------------------------------------------------------- pages

/**
 * Build the answer pages: content pages + (when there is anything to
 * cite) Sources & Citations pages. Same structure the old embed flow had,
 * now rendered inside a CV2 container.
 */
export function buildAnswerPages(answer, citationLines, opts = {}) {
    const { shamela = null } = opts;
    const answerPages = chunkText(answer).map((text) => ({ text, kind: 'answer' }));
    if (!answerPages.length) answerPages.push({ text: 'The AI returned an empty answer.', kind: 'answer' });

    const sections = [];
    const citations = citationLines?.length ? formatCitations(citationLines) : '';
    if (citations) sections.push(`**From the answer**\n\n${citations}`);

    const shamelaLinks = formatShamelaSources(shamela);
    if (shamelaLinks.length) sections.push(`**Shamela library passages used**\n\n${shamelaLinks.join('\n\n')}`);

    const exploreQuery = String(shamela?.query || '').slice(0, 80);
    if (shamela?.searchUrl && exploreQuery) {
        sections.push(`**Explore further**\n\n[Search "${exploreQuery}" in Al-Maktaba Al-Shamela](${shamela.searchUrl})`);
    }

    const pages = answerPages;
    if (sections.length) {
        const blocks = sections.join('\n\n').split('\n\n');
        let pageText = '';
        for (const block of blocks) {
            if (pageText && pageText.length + block.length + 2 > PAGE_CHAR_LIMIT) {
                pages.push({ text: pageText, kind: 'sources' });
                pageText = block;
            } else {
                pageText = pageText ? `${pageText}\n\n${block}` : block;
            }
        }
        if (pageText) pages.push({ text: pageText, kind: 'sources' });
    }
    return pages;
}

/** Legacy-compatible alias used by the aiService.js shim. */
export function buildAIAnswerPages(answer, citationLines, opts = {}) {
    return buildAnswerPages(answer, citationLines, opts);
}

// ---------------------------------------------------------------- template

function collapseSeparators(text) {
    return String(text || '')
        .replace(/[ \t]*·[ \t]*(?:·[ \t]*)+/g, ' · ')
        .replace(/\(\s*\)|·\s*$|^\s*·/g, '')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

/**
 * Render the owner's layout template. {content} is replaced FIRST (so the
 * AI text cannot inject tokens), then the remaining tokens are applied.
 */
export function renderTemplate(settings, vars) {
    const branding = settings?.branding || {};
    const layout = settings?.layout || {};
    let provider = '';
    if (branding.showProvider !== false) {
        provider = applyTokens(String(branding.providerTemplate || 'Powered by {company}'), {
            company: vars.provider || '',
        });
    }
    let noticeBlock = '';
    if (vars.notice) {
        noticeBlock = applyTokens(String(layout.noticeTemplate || '-# ℹ️ {notice}\n'), { notice: vars.notice });
    }
    let footer = applyTokens(String(branding.footerTemplate || '-# {identity} · {provider} · {disclaimer}'), {
        identity: branding.identity || '',
        provider,
        disclaimer: branding.disclaimer || '',
    });
    footer = collapseSeparators(footer);

    let template = String(layout.template || '') || '{content}\n\n{notice}{footer}';
    // A template without {content} would silently swallow the whole answer —
    // put the answer back in front of whatever custom layout was saved.
    if (!template.includes('{content}')) template = `{content}\n\n${template}`;
    const content = String(vars.content || '');
    let out = template.split('{content}').join(content);
    out = applyTokens(out, {
        notice: noticeBlock,
        footer,
        identity: branding.identity || '',
        provider,
        disclaimer: branding.disclaimer || '',
        question: String(vars.question || '').slice(0, QUESTION_HEADER_MAX),
    });
    // Tidy whitespace WITHOUT touching the answer text: collapseSeparators
    // is for the footer only (it would corrupt content like "f()").
    const tidied = String(out)
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    return tidied.slice(0, 3900) || '\u200B';
}

// ---------------------------------------------------------------- payloads

function baseContainer(settings, colorKey) {
    const layout = settings?.layout || {};
    return v2Container(normalizeColorInt(layout[colorKey] || layout.accentColor || '#F1C40F', 0xF1C40F));
}

/**
 * Last-resort minimal answer card (no template, no buttons, no gallery).
 * Used when the full answer card cannot be painted for ANY reason, so a
 * working AI answer is never lost to a broken card configuration.
 */
export function buildPlainAnswerPayload(text, notice = '') {
    let body = String(text || '').trim() || '\u200B';
    if (notice) body = `${body}\n\n-# ℹ️ ${String(notice).slice(0, 180)}`;
    const container = v2Container(0xF1C40F);
    container.addTextDisplayComponents(v2Text(body, 3900));
    return { components: [container], flags: V2_FLAG };
}

/** The rotating waiting phrase (replaces the old "🤔 Thinking…" embed). */
export function buildWaitingPayload(settings, phrase) {
    const container = baseContainer(settings, 'accentColor');
    container.addTextDisplayComponents(v2Text(`*${String(phrase || '…').slice(0, 300)}*`));
    return { components: [container], flags: V2_FLAG };
}

/** Progressive paint while the winning provider is still streaming. */
export function buildStreamingPayload(settings, visibleText) {
    const container = baseContainer(settings, 'accentColor');
    const body = `${String(visibleText || '').slice(0, 3500)}\n\n-# ⌨️ …`;
    container.addTextDisplayComponents(v2Text(body));
    return { components: [container], flags: V2_FLAG };
}

function isHttpUrl(url) {
    return /^https?:\/\/\S+$/i.test(String(url || '').trim());
}

function buildCustomButtons(settings, { hasSources }) {
    const rows = [];
    for (const button of settings?.buttons || []) {
        if (button?.enabled === false) continue;
        const style = BUTTON_STYLE_MAP[button.style] ?? ButtonStyle.Secondary;
        if (button.action === 'link') {
            // Discord rejects any URL that is not absolute http(s) — and the
            // API error would fail the WHOLE card. Skip unsafe links.
            if (!isHttpUrl(button.url)) continue;
            rows.push({ link: true, label: button.label, emoji: button.emoji || null, style, url: button.url });
        } else if (button.action === 'delete') {
            rows.push({ customId: 'ai_delete', label: button.label, emoji: button.emoji || null, style: style === ButtonStyle.Link ? ButtonStyle.Danger : style });
        } else if (button.action === 'sources') {
            rows.push({ customId: 'ai_sources', label: button.label, emoji: button.emoji || null, style, disabled: !hasSources });
        }
    }
    return rows;
}

function addActionRows(container, settings, { totalPages, pageIndex, hasSources, disabled = false }) {
    const specs = [];
    if (totalPages > 1) {
        specs.push(
            { customId: 'ai_prev', emoji: '⬅️', label: null, style: ButtonStyle.Primary, disabled: disabled || pageIndex <= 0 },
            { customId: 'ai_page', emoji: null, label: `${pageIndex + 1} / ${totalPages}`, style: ButtonStyle.Secondary, disabled: true },
            { customId: 'ai_next', emoji: '➡️', label: null, style: ButtonStyle.Primary, disabled: disabled || pageIndex >= totalPages - 1 },
        );
    }
    specs.push(...buildCustomButtons(settings, { hasSources }));

    let row = [];
    const flush = () => {
        if (!row.length) return;
        try {
            const actionRow = new ActionRowBuilder();
            for (const builder of row) actionRow.addComponents(builder);
            container.addActionRowComponents(actionRow);
        } catch {
            // a broken row must never kill the whole card — drop it
        }
        row = [];
    };

    for (const spec of specs) {
        const built = makeButton(spec);
        if (!built) continue;
        row.push(built);
        if (row.length >= 5) flush();
    }
    flush();
}

function makeButton(spec) {
    try {
        const builder = new ButtonBuilder();
        if (spec.link) builder.setURL(spec.url);
        else builder.setCustomId(spec.customId);
        if (spec.label) builder.setLabel(spec.label);
        builder.setStyle(spec.style);
        if (spec.emoji) builder.setEmoji(spec.emoji);
        if (spec.disabled) builder.setDisabled(true);
        return builder;
    } catch {
        // A broken button (bad emoji/URL) is dropped — never fatal for the card.
        return null;
    }
}

/**
 * The final answer payload: template-rendered page + optional attachment
 * echo + buttons INSIDE the container.
 */
export function buildAnswerPayload(settings, state, { pageIndex = null, disabled = false } = {}) {
    // pageIndex may come from the options (button clicks) or live on the
    // state object (finalize) — options win, state is the fallback.
    const index = Number.isInteger(pageIndex)
        ? pageIndex
        : (Number.isInteger(state.pageIndex) ? state.pageIndex : 0);
    const page = state.pages[index];
    const isSources = page?.kind === 'sources';
    const container = baseContainer(settings, isSources ? 'sourcesAccentColor' : 'accentColor');

    if (isSources) {
        const title = String(settings?.layout?.sourcesTitle || '📚 Sources & Citations').slice(0, 120);
        container.addTextDisplayComponents(v2Text(`## ${title}\n\n${page.text}`));
    } else {
        container.addTextDisplayComponents(v2Text(renderTemplate(settings, {
            content: page?.text || '',
            notice: state.notice || '',
            provider: providerLabel(state.providerId, settings),
            question: state.question || '',
        })));
    }

    if (!isSources && state.attachmentUrl && settings?.layout?.echoAttachments !== false) {
        try {
            container.addMediaGalleryComponents(v2Gallery(state.attachmentUrl, 'Attached by the asker'));
        } catch {
            // gallery is cosmetic — ignore invalid URLs
        }
    }

    if (settings?.layout?.showSeparator !== false) {
        container.addSeparatorComponents(v2Separator());
    }

    const hasSources = state.pages.some((p) => p.kind === 'sources');
    addActionRows(container, settings, {
        totalPages: state.pages.length,
        pageIndex: index,
        hasSources,
        disabled,
    });

    return { components: [container], flags: V2_FLAG };
}

/** Public-safe failure card (company labels only — no model ids). */
export function buildErrorPayload(settings, friendlyDetail) {
    const container = baseContainer(settings, 'errorAccentColor');
    container.addTextDisplayComponents(v2Text(`## ⚠️ AI request failed\n\n${String(friendlyDetail || 'Every provider failed — please try again in a moment.').slice(0, 900)}`));
    return { components: [container], flags: V2_FLAG };
}

export const AI_PAGE_LIMIT = PAGE_CHAR_LIMIT;

export default {
    splitAnswerAndCitations,
    buildAnswerPages,
    buildAIAnswerPages,
    chunkText,
    renderTemplate,
    buildWaitingPayload,
    buildStreamingPayload,
    buildAnswerPayload,
    buildPlainAnswerPayload,
    buildErrorPayload,
    AI_PAGE_LIMIT,
};
