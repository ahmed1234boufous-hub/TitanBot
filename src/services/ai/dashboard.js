// dashboard.js — /ai-dashboard: edit EVERY AI tunable from Discord
// (part 7/7 of the AI overhaul).
//
// The panel is an ephemeral Components V2 card (buttons INSIDE the
// container, like every other AI card). Structure:
//
//   main panel    — live status + the section picker + quick toggles
//   section panel — a summary of one section + its ✏️ Edit button
//                   (Providers/Minors sections add a slot picker that opens
//                   the matching modal directly)
//   modals        — aidashm:<section> | aidashm:provider:<id> |
//                   aidashm:minor:<n> | aidashm:reset
//
// Custom ids used by the handlers (interactions/{buttons,selectMenus,modals}/):
//   aidash:edit:<section>   open the section's edit modal
//   aidash:tog:<sec>:<key>  flip one boolean setting
//   aidash:back             back to the main panel
//   aidash:preview          sample answer card with the current template
//   aidash:reset            open the reset confirmation modal
//   aidash_sec / aidash_prov / aidash_minor   select menus
//
// API keys NEVER appear here — they stay in env vars only.

import {
    ActionRowBuilder,
    ButtonStyle,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
} from 'discord.js';
import {
    PROVIDER_IDS,
    effectiveMinorConfig,
    settingsPersistenceInfo,
} from './settings.js';
import { providerLabel, isProviderUsable } from './providers.js';
import { getCoreStats } from './core.js';
import { getTriageStats } from './triage.js';
import {
    V2_EPHEMERAL,
    v2Container,
    v2Text,
    v2Separator,
    v2ButtonRow,
    v2Select,
    parseHexColorInput,
} from '../../utils/componentsV2.js';
import { buildAnswerPayload } from './render.js';

export const DASHBOARD_SECTIONS = [
    { id: 'branding', label: '🎨 Branding & footer', desc: 'Identity, provider line, disclaimer, footer template' },
    { id: 'layout', label: '🧱 Layout template', desc: '{content} template, accent colors, notice line' },
    { id: 'buttons', label: '🔘 Buttons', desc: 'Sources / Delete / Link buttons inside the card' },
    { id: 'phrases', label: '💬 Waiting phrases', desc: 'The rotating lines shown while the AI works' },
    { id: 'notices', label: 'ℹ️ Notices', desc: 'Static notice, low-importance notice, max length' },
    { id: 'providers', label: '🔌 Providers', desc: 'Enable slots, labels, models, timeouts' },
    { id: 'routing', label: '🧭 Routing & triage', desc: 'Provider orders, hedge delay, triage timeout' },
    { id: 'minors', label: '🧠 Minor models', desc: 'The three triage slots (keys stay in env)' },
    { id: 'importance', label: '⭐ User importance', desc: 'Base score, thresholds, per-user/role boosts' },
    { id: 'latency', label: '⚡ Latency & cache', desc: 'Streaming paint, phrase interval, answer cache' },
];

const SECTION_IDS = new Set(DASHBOARD_SECTIONS.map((s) => s.id));

const BUTTON_STYLES = new Set(['Primary', 'Secondary', 'Success', 'Danger', 'Link']);
const BUTTON_ACTIONS = new Set(['delete', 'sources', 'link']);

const ORDER_HINT = 'comma-separated provider ids: gemini, kimi, nemotron-ultra, qwen, nemotron, deepseek (chatgpt optional)';

// ---------------------------------------------------------------- helpers

function onOff(value) {
    return /^(on|true|yes|y|1|enable|enabled)$/i.test(String(value || '').trim());
}

function intOrNull(value) {
    const num = Math.round(Number(String(value ?? '').trim()));
    return Number.isFinite(num) ? num : null;
}

function slug(text) {
    return String(text || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32) || 'btn';
}

function quoted(value) {
    return `\`${String(value ?? '').trim() || '—'}\``;
}

function codeBlock(value) {
    return "```\n" + `${String(value ?? '').trim().slice(0, 1200) || '—'}` + "\n```";
}

function compRow(input) {
    return new ActionRowBuilder().addComponents(input);
}

/** Button row that reflects the current boolean value of each toggle. */
function toggleRow(settings, defs) {
    return v2ButtonRow(defs.map(([section, key, label]) => {
        const on = settings?.[section]?.[key] !== false;
        return [
            `aidash:tog:${section}:${key}`,
            `${label}: ${on ? 'on' : 'off'}`,
            on ? ButtonStyle.Success : ButtonStyle.Secondary,
        ];
    }));
}

function backRow(extra = []) {
    const buttons = [...extra, ['aidash:back', 'Back', ButtonStyle.Secondary, '↩️']];
    return v2ButtonRow(buttons);
}

function dashboardCard(settings, { title, body, rows }) {
    const container = v2Container(settings?.layout?.accentColor || '#F1C40F');
    container.addTextDisplayComponents(v2Text(`## 🛠️ AI Dashboard — ${title}`));
    container.addSeparatorComponents(v2Separator());
    container.addTextDisplayComponents(v2Text(body.slice(0, 3800) || '\u200B'));
    container.addSeparatorComponents(v2Separator());
    for (const row of rows) {
        if (row) container.addActionRowComponents(row);
    }
    container.addTextDisplayComponents(v2Text(`-# ${settings?.branding?.identity || "I'm Ahmed's puppet"} · changes save instantly · /ai-dashboard`));
    return { components: [container], flags: V2_EPHEMERAL };
}

// ---------------------------------------------------------------- main panel

/** The main panel: live status + section picker + quick toggles. */
export function buildDashboardMain(settings) {
    const persistence = settingsPersistenceInfo();
    const core = getCoreStats();
    const triage = getTriageStats();

    const providerLine = PROVIDER_IDS
        .map((id) => {
            const enabled = settings?.providers?.[id]?.enabled !== false;
            const mark = enabled ? (isProviderUsable(id, settings) ? '✅' : '❌') : '⛔';
            return `${mark} ${providerLabel(id, settings)}`;
        })
        .join(' · ');

    const minorLine = [0, 1, 2]
        .map((index) => {
            const minor = effectiveMinorConfig(index, settings);
            return `${minor.configured ? '✅' : '⚠️'} ${minor.label}`;
        })
        .join(' · ');

    const body = [
        `**Identity:** ${quoted(settings?.branding?.identity)} · **Storage:** ${persistence.dbMode}`,
        '',
        '**Providers** — ✅ usable · ❌ no key/cooldown · ⛔ disabled',
        providerLine,
        '',
        '**Minor triage models** — ✅ configured · ⚠️ not configured (MINOR{n}_* env)',
        minorLine,
        '',
        `**Importance:** base ${settings?.importance?.base} · high ≥ ${settings?.importance?.highThreshold} · low ≤ ${settings?.importance?.lowThreshold} · boosts: ${Object.keys(settings?.importance?.userBoosts || {}).length} user / ${Object.keys(settings?.importance?.roleBoosts || {}).length} role`,
        '',
        `**Stats:** ${core.calls} answers · ${core.cacheHits} cache hits · avg ${core.avgMs}ms · triage ${triage.calls} calls (failures ${triage.failures})`,
        core.lastError ? `**Last answer error:** ${codeBlock(core.lastError)}` : '',
        triage.bySource && Object.keys(triage.bySource).length ? `-# triage sources: ${Object.entries(triage.bySource).map(([k, v]) => `${k}=${v}`).join(', ')}` : '',
    ].filter(Boolean).join('\n');

    return dashboardCard(settings, {
        title: 'overview',
        body,
        rows: [
            v2Select('aidash_sec', 'Pick a section to edit…', DASHBOARD_SECTIONS.map((s) => ({
                label: s.label,
                value: s.id,
                description: s.desc.slice(0, 100),
            }))),
            toggleRow(settings, [
                ['routing', 'triageEnabled', 'Triage'],
                ['notice', 'enabled', 'Notices'],
                ['latency', 'streamEnabled', 'Streaming'],
                ['routing', 'webFirst', 'Web-first'],
                ['routing', 'minorsAnswerAsLastResort', 'Minors rescue'],
            ]),
            v2ButtonRow([
                ['aidash:preview', 'Preview card', ButtonStyle.Primary, '👁️'],
                ['aidash:reset', 'Reset all', ButtonStyle.Danger, '♻️'],
                ['aidash:back', 'Refresh', ButtonStyle.Secondary, '🔄'],
            ]),
        ],
    });
}

// ---------------------------------------------------------------- sections

function sectionBody(sectionId, settings) {
    switch (sectionId) {
        case 'branding':
            return [
                `**Identity** — ${quoted(settings?.branding?.identity)}`,
                `**Provider template** — ${quoted(settings?.branding?.providerTemplate)}  (token: {company})`,
                `**Disclaimer** — ${quoted(settings?.branding?.disclaimer)}`,
                `**Footer template** — tokens {identity} {provider} {disclaimer}`,
                codeBlock(settings?.branding?.footerTemplate),
                '',
                `**Provider line:** ${settings?.branding?.showProvider !== false ? 'on' : 'off'}`,
            ].join('\n');
        case 'layout':
            return [
                '**Template tokens** — {content} (required) · {notice} {footer} {identity} {provider} {disclaimer} {question}',
                codeBlock(settings?.layout?.template),
                '',
                `**Accent colors** — answer ${quoted(settings?.layout?.accentColor)} · sources ${quoted(settings?.layout?.sourcesAccentColor)} · errors ${quoted(settings?.layout?.errorAccentColor)}`,
                `**Notice template** — ${quoted(settings?.layout?.noticeTemplate)}  (token: {notice})`,
                `**Sources title** — ${quoted(settings?.layout?.sourcesTitle)}`,
            ].join('\n');
        case 'buttons':
            return [
                '**One button per line:** `label | emoji | style | action | url`',
                '-# style: Primary/Secondary/Success/Danger/Link · action: sources/delete/link · remove a line to delete the button · max 8',
                '',
                codeBlock((settings?.buttons || [])
                    .map((b) => [b.label, b.emoji, b.style, b.action, b.url].map((x) => String(x ?? '')).join(' | '))
                    .join('\n')),
            ].join('\n');
        case 'phrases':
            return [
                `**${settings?.phrases?.length || 0} rotating waiting phrases** (replaced the old "Thinking…" embed)`,
                '',
                codeBlock((settings?.phrases || []).join('\n')),
            ].join('\n');
        case 'notices':
            return [
                `**Enabled:** ${settings?.notice?.enabled !== false ? 'on' : 'off'} — the minor models may add a short footer notice`,
                `**Static notice** (overrides the minors) — ${quoted(settings?.notice?.staticNotice)}`,
                `**Low-importance notice** — ${quoted(settings?.notice?.lowImportanceNotice)}`,
                `**Max length** — ${settings?.notice?.maxNoticeLength} chars`,
            ].join('\n');
        case 'providers':
            return [
                '**One slot per company** — enable it, set the public label and (optionally) pin a model id.',
                '-# Empty model = newest default with 404 auto-heal. API keys stay in Railway → Variables.',
                '',
                PROVIDER_IDS.map((id) => {
                    const slot = settings?.providers?.[id] || {};
                    const mark = slot.enabled === false ? '⛔' : (isProviderUsable(id, settings) ? '✅' : '❌');
                    return `${mark} **${providerLabel(id, settings)}** (\`${id}\`) — model: ${slot.model || 'auto/default'} · timeout: ${slot.timeoutMs || 'default'}ms`;
                }).join('\n'),
            ].join('\n');
        case 'routing': {
            const r = settings?.routing || {};
            return [
                `**Triage:** ${r.triageEnabled !== false ? 'on' : 'off'} · timeout ${r.triageTimeoutMs}ms · **Hedge delay:** ${r.hedgeDelayMs}ms · **Max concurrent:** ${r.maxConcurrentAttempts}`,
                `**Web-first:** ${r.webFirst !== false ? 'on' : 'off'} · **Minors as last resort:** ${r.minorsAnswerAsLastResort !== false ? 'on' : 'off'}`,
                '',
                `**Default order** — ${codeBlock((r.defaultOrder || []).join(', '))}`,
                `**Simple order** (low importance / simple) — ${codeBlock((r.simpleOrder || []).join(', '))}`,
                `**Complex order** (high importance / complex) — ${codeBlock((r.complexOrder || []).join(', '))}`,
                `**Attachment order** (has media) — ${codeBlock((r.attachmentOrder || []).join(', '))}`,
            ].join('\n');
        }
        case 'minors':
            return [
                '**Three triage slots** — judge every prompt (complexity, needs-web, importance, notice) and can answer as a last resort.',
                '-# API keys ONLY in env: MINOR1..3_API_KEY. Label / base URL / model are editable here.',
                '',
                [0, 1, 2].map((index) => {
                    const minor = effectiveMinorConfig(index, settings);
                    return `${minor.configured ? '✅' : '⚠️'} **${minor.label}** — model: ${minor.model || '(unset)'} · url: ${minor.baseUrl || '(unset)'}`;
                }).join('\n'),
            ].join('\n');
        case 'importance': {
            const imp = settings?.importance || {};
            const boosts = [
                ...Object.entries(imp.userBoosts || {}).map(([id, v]) => `user ${id} → ${v > 0 ? '+' : ''}${v}`),
                ...Object.entries(imp.roleBoosts || {}).map(([name, v]) => `role ${name} → ${v > 0 ? '+' : ''}${v}`),
            ];
            return [
                `**Base:** ${imp.base} · **High ≥ ${imp.highThreshold}** (best model + ${imp.highTokenBonus} bonus tokens) · **Low ≤ ${imp.lowThreshold}** (fast models + brevity hint)`,
                `**Boosts** — ${boosts.length ? codeBlock(boosts.join('\n')) : 'none'}`,
                '-# set a boost to 0 in the edit modal to remove it',
            ].join('\n');
        }
        case 'latency': {
            const l = settings?.latency || {};
            return [
                `**Streaming paint:** ${l.streamEnabled !== false ? 'on' : 'off'} every ${l.editIntervalMs}ms (min ${l.minEditDeltaChars} new chars)`,
                `**Phrase rotation:** every ${l.phraseIntervalMs}ms`,
                `**Answer cache:** ${l.cacheEnabled !== false ? 'on' : 'off'} — ${l.cacheTtlMinutes}min TTL, max ${l.cacheMaxEntries} entries`,
            ].join('\n');
        }
        default:
            return '';
    }
}

function sectionToggles(sectionId, settings) {
    switch (sectionId) {
        case 'branding':
            return toggleRow(settings, [['branding', 'showProvider', 'Provider line']]);
        case 'layout':
            return toggleRow(settings, [
                ['layout', 'showSeparator', 'Separator'],
                ['layout', 'echoAttachments', 'Echo media'],
            ]);
        case 'notices':
            return toggleRow(settings, [['notice', 'enabled', 'Notices']]);
        case 'routing':
            return toggleRow(settings, [
                ['routing', 'triageEnabled', 'Triage'],
                ['routing', 'webFirst', 'Web-first'],
                ['routing', 'minorsAnswerAsLastResort', 'Minors rescue'],
            ]);
        case 'importance':
            return toggleRow(settings, [
                ['importance', 'highPreferBest', 'High→best'],
                ['importance', 'lowPreferFast', 'Low→fast'],
                ['importance', 'lowBrevityHint', 'Brevity hint'],
            ]);
        case 'latency':
            return toggleRow(settings, [
                ['latency', 'streamEnabled', 'Streaming'],
                ['latency', 'cacheEnabled', 'Cache'],
            ]);
        default:
            return null;
    }
}

function sectionPicker(sectionId, settings) {
    if (sectionId === 'providers') {
        return v2Select('aidash_prov', 'Pick a provider slot to edit…', PROVIDER_IDS.map((id) => ({
            label: `${providerLabel(id, settings)} (${id})`.slice(0, 100),
            value: id,
            description: settings?.providers?.[id]?.enabled === false ? 'disabled' : (isProviderUsable(id, settings) ? 'enabled + key ok' : 'enabled, key missing/cooldown'),
        })));
    }
    if (sectionId === 'minors') {
        return v2Select('aidash_minor', 'Pick a minor slot to edit…', [0, 1, 2].map((index) => {
            const minor = effectiveMinorConfig(index, settings);
            return {
                label: `Slot ${index + 1} — ${minor.label}`.slice(0, 100),
                value: String(index),
                description: minor.configured ? 'configured (key in env)' : 'needs MINOR{n}_API_KEY in env',
            };
        }));
    }
    return null;
}

/** One section's panel: summary + Edit + toggles/picker + Back. */
export function buildSectionPanel(sectionId, settings) {
    if (!SECTION_IDS.has(sectionId)) return buildDashboardMain(settings);
    const meta = DASHBOARD_SECTIONS.find((s) => s.id === sectionId);

    const rows = [];
    const picker = sectionPicker(sectionId, settings);
    if (picker) rows.push(picker);
    rows.push(v2ButtonRow([
        [`aidash:edit:${sectionId}`, '✏️ Edit', ButtonStyle.Primary],
    ]));
    const toggles = sectionToggles(sectionId, settings);
    if (toggles) rows.push(toggles);
    rows.push(backRow());

    return dashboardCard(settings, {
        title: meta.label.replace(/^\S+\s/, ''),
        body: sectionBody(sectionId, settings),
        rows,
    });
}

// ---------------------------------------------------------------- modals

function field(id, label, style, maxLen, value, placeholder = '') {
    return new TextInputBuilder()
        .setCustomId(id)
        .setLabel(String(label).slice(0, 45))
        .setStyle(style)
        .setMaxLength(maxLen)
        .setRequired(false)
        .setValue(String(value ?? '').slice(0, maxLen))
        .setPlaceholder(String(placeholder ?? '').slice(0, 100));
}

/** Section edit modal: `aidashm:<section>` */
export function buildEditModal(sectionId, settings) {
    if (!SECTION_IDS.has(sectionId)) return null;
    const modal = new ModalBuilder().setCustomId(`aidashm:${sectionId}`);
    modal.setTitle(`AI · ${sectionId}`.slice(0, 45));

    switch (sectionId) {
        case 'branding':
            modal.addComponents(
                compRow(field('identity', 'Identity', TextInputStyle.Short, 100, settings?.branding?.identity)),
                compRow(field('providerTemplate', 'Provider template ({company})', TextInputStyle.Short, 200, settings?.branding?.providerTemplate)),
                compRow(field('disclaimer', 'Disclaimer', TextInputStyle.Short, 200, settings?.branding?.disclaimer)),
                compRow(field('footerTemplate', 'Footer template', TextInputStyle.Short, 300, settings?.branding?.footerTemplate)),
            );
            break;
        case 'layout':
            modal.addComponents(
                compRow(field('template', 'Layout template ({content} required)', TextInputStyle.Paragraph, 2000, settings?.layout?.template)),
                compRow(field('accentColor', 'Answer accent (hex, e.g. F1C40F)', TextInputStyle.Short, 9, settings?.layout?.accentColor)),
                compRow(field('sourcesAccentColor', 'Sources accent (hex)', TextInputStyle.Short, 9, settings?.layout?.sourcesAccentColor)),
                compRow(field('errorAccentColor', 'Error accent (hex)', TextInputStyle.Short, 9, settings?.layout?.errorAccentColor)),
                compRow(field('noticeTemplate', 'Notice line template ({notice})', TextInputStyle.Short, 200, settings?.layout?.noticeTemplate)),
            );
            break;
        case 'buttons':
            modal.addComponents(
                compRow(field('buttons', 'Buttons — label | emoji | style | action | url', TextInputStyle.Paragraph, 1000,
                    (settings?.buttons || []).map((b) => [b.label, b.emoji, b.style, b.action, b.url].map((x) => String(x ?? '')).join(' | ')).join('\n'),
                    'Sources | 📚 | Secondary | sources |')),
            );
            break;
        case 'phrases':
            modal.addComponents(
                compRow(field('phrases', 'Waiting phrases — one per line', TextInputStyle.Paragraph, 1000,
                    (settings?.phrases || []).join('\n'),
                    '🧠 Pondering your question…')),
            );
            break;
        case 'notices':
            modal.addComponents(
                compRow(field('staticNotice', 'Static notice (always shown, empty = off)', TextInputStyle.Paragraph, 200, settings?.notice?.staticNotice)),
                compRow(field('lowImportanceNotice', 'Low-importance notice', TextInputStyle.Paragraph, 300, settings?.notice?.lowImportanceNotice)),
                compRow(field('maxNoticeLength', 'Max notice length (chars)', TextInputStyle.Short, 5, String(settings?.notice?.maxNoticeLength || 200))),
            );
            break;
        case 'routing':
            modal.addComponents(
                compRow(field('defaultOrder', 'Default order', TextInputStyle.Paragraph, 200, (settings?.routing?.defaultOrder || []).join(', '), ORDER_HINT)),
                compRow(field('simpleOrder', 'Simple order', TextInputStyle.Paragraph, 200, (settings?.routing?.simpleOrder || []).join(', '), ORDER_HINT)),
                compRow(field('complexOrder', 'Complex order', TextInputStyle.Paragraph, 200, (settings?.routing?.complexOrder || []).join(', '), ORDER_HINT)),
                compRow(field('attachmentOrder', 'Attachment (media) order', TextInputStyle.Paragraph, 100, (settings?.routing?.attachmentOrder || []).join(', '), ORDER_HINT)),
                compRow(field('tuning', 'Tuning', TextInputStyle.Short, 120,
                    `hedge=${settings?.routing?.hedgeDelayMs} triage=${settings?.routing?.triageTimeoutMs} concurrency=${settings?.routing?.maxConcurrentAttempts}`,
                    'hedge=2500 triage=3500 concurrency=3')),
            );
            break;
        case 'importance':
            modal.addComponents(
                compRow(field('base', 'Base importance (1-5)', TextInputStyle.Short, 2, String(settings?.importance?.base ?? 3))),
                compRow(field('high', 'High threshold (best model)', TextInputStyle.Short, 2, String(settings?.importance?.highThreshold ?? 4))),
                compRow(field('low', 'Low threshold (fast models)', TextInputStyle.Short, 2, String(settings?.importance?.lowThreshold ?? 2))),
                compRow(field('highTokenBonus', 'High-importance bonus tokens', TextInputStyle.Short, 6, String(settings?.importance?.highTokenBonus ?? 2048))),
                compRow(field('boosts', 'Boosts — one per line: userId|±n or role|±n', TextInputStyle.Paragraph, 800,
                    [
                        ...Object.entries(settings?.importance?.userBoosts || {}).map(([k, v]) => `${k}|${v}`),
                        ...Object.entries(settings?.importance?.roleBoosts || {}).map(([k, v]) => `${k}|${v}`),
                    ].join('\n'),
                    '123456789012345678|+1')),
            );
            break;
        case 'latency':
            modal.addComponents(
                compRow(field('editIntervalMs', 'Stream edit interval (ms, ≥900)', TextInputStyle.Short, 6, String(settings?.latency?.editIntervalMs ?? 1500))),
                compRow(field('phraseIntervalMs', 'Phrase rotation (ms, ≥2000)', TextInputStyle.Short, 6, String(settings?.latency?.phraseIntervalMs ?? 3500))),
                compRow(field('cacheTtlMinutes', 'Cache TTL (minutes, 0 = off)', TextInputStyle.Short, 5, String(settings?.latency?.cacheTtlMinutes ?? 10))),
                compRow(field('cacheMaxEntries', 'Cache max entries', TextInputStyle.Short, 4, String(settings?.latency?.cacheMaxEntries ?? 50))),
                compRow(field('minEditDeltaChars', 'Min new chars per stream edit', TextInputStyle.Short, 5, String(settings?.latency?.minEditDeltaChars ?? 60))),
            );
            break;
        default:
            return null;
    }
    return modal;
}

/** Provider slot modal: `aidashm:provider:<id>` */
export function buildProviderModal(providerId, settings) {
    if (!PROVIDER_IDS.includes(providerId)) return null;
    const slot = settings?.providers?.[providerId] || {};
    const modal = new ModalBuilder()
        .setCustomId(`aidashm:provider:${providerId}`)
        .setTitle(`Provider · ${providerLabel(providerId, settings)}`.slice(0, 45));
    modal.addComponents(
        compRow(field('enabled', 'Enabled (on/off)', TextInputStyle.Short, 8, slot.enabled !== false ? 'on' : 'off')),
        compRow(field('label', 'Public label (company name)', TextInputStyle.Short, 40, slot.label || providerLabel(providerId, settings))),
        compRow(field('model', 'Model id (empty = default + auto-heal)', TextInputStyle.Short, 120, slot.model || '')),
        compRow(field('timeoutMs', 'Timeout ms (0 = default)', TextInputStyle.Short, 7, String(slot.timeoutMs || 0))),
    );
    return modal;
}

/** Minor slot modal: `aidashm:minor:<index>` */
export function buildMinorModal(index, settings) {
    const idx = Math.min(2, Math.max(0, Math.round(Number(index) || 0)));
    const minor = settings?.minorModels?.[idx] || {};
    const modal = new ModalBuilder()
        .setCustomId(`aidashm:minor:${idx}`)
        .setTitle(`Minor slot ${idx + 1}`.slice(0, 45));
    modal.addComponents(
        compRow(field('enabled', 'Enabled (on/off)', TextInputStyle.Short, 8, minor.enabled !== false ? 'on' : 'off')),
        compRow(field('label', 'Public label', TextInputStyle.Short, 40, minor.label || `Minor ${idx + 1}`)),
        compRow(field('baseUrl', 'Base URL (OpenAI-compatible)', TextInputStyle.Short, 300, minor.baseUrl || '', 'https://api.example.com/v1')),
        compRow(field('model', 'Model id', TextInputStyle.Short, 120, minor.model || '')),
    );
    return modal;
}

/** Reset confirmation modal: `aidashm:reset` */
export function buildResetModal() {
    const modal = new ModalBuilder().setCustomId('aidashm:reset').setTitle('Reset AI settings');
    modal.addComponents(
        compRow(field('confirm', 'Type RESET to confirm', TextInputStyle.Short, 10, '', 'RESET')),
    );
    return modal;
}

// ---------------------------------------------------------------- parsing

function parseList(value) {
    return String(value || '').split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
}

function parseButtons(value) {
    const out = [];
    for (const rawLine of String(value || '').split('\n')) {
        const line = rawLine.trim();
        if (!line) continue;
        const parts = line.split('|').map((p) => p.trim());
        const [label, emoji, style, action, url] = parts;
        if (!label) continue;
        out.push({
            id: slug(label),
            label: label.slice(0, 80),
            emoji: String(emoji || '').slice(0, 16),
            style: BUTTON_STYLES.has(style) ? style : 'Secondary',
            action: BUTTON_ACTIONS.has(action) ? action : 'link',
            url: String(url || '').slice(0, 300),
            enabled: true,
        });
        if (out.length >= 8) break;
    }
    return out;
}

function parseBoosts(value) {
    const userBoosts = {};
    const roleBoosts = {};
    for (const rawLine of String(value || '').split('\n')) {
        const line = rawLine.trim();
        if (!line) continue;
        const [who, boostRaw] = line.split('|').map((p) => p.trim());
        const boost = intOrNull(boostRaw);
        if (!who || boost === null) continue;
        if (/^\d{15,21}$/.test(who)) userBoosts[who] = boost;
        else roleBoosts[who] = boost;
    }
    return { userBoosts, roleBoosts };
}

function parseTuning(value) {
    const out = {};
    for (const token of String(value || '').split(/[\s,;]+/)) {
        const [key, raw] = token.split('=');
        if (!key || raw === undefined) continue;
        const num = intOrNull(raw);
        if (num === null) continue;
        const normalized = key.toLowerCase();
        if (['hedge', 'hedgedelay', 'hedgedelayms'].includes(normalized)) out.hedgeDelayMs = num;
        else if (['triage', 'triagetimeout', 'triagetimeoutms'].includes(normalized)) out.triageTimeoutMs = num;
        else if (['concurrency', 'maxconcurrent', 'maxconcurrentattempts'].includes(normalized)) out.maxConcurrentAttempts = num;
    }
    return out;
}

function colorOrNull(value) {
    if (!String(value || '').trim()) return null;
    return parseHexColorInput(value);
}

/**
 * Turn a submitted modal into a settings patch.
 * `get(name)` reads one field. Returns { patch, note } — note may warn
 * about ignored values (never throws).
 */
export function patchForModal(customId, get, settings) {
    const [, kind, arg] = String(customId).split(':');

    if (kind === 'provider') {
        const id = PROVIDER_IDS.includes(arg) ? arg : null;
        if (!id) return { patch: {}, note: 'Unknown provider slot.' };
        const enabledInput = String(get('enabled') || '').trim();
        const timeoutMs = intOrNull(get('timeoutMs'));
        return {
            patch: {
                providers: {
                    [id]: {
                        ...(enabledInput ? { enabled: onOff(enabledInput) } : {}),
                        label: String(get('label') || '').trim().slice(0, 40),
                        model: String(get('model') || '').trim().slice(0, 120),
                        ...(timeoutMs !== null ? { timeoutMs } : {}),
                    },
                },
            },
            note: '',
        };
    }

    if (kind === 'minor') {
        const index = Math.min(2, Math.max(0, Math.round(Number(arg) || 0)));
        const list = (settings?.minorModels || []).map((m) => ({ ...m }));
        const enabledInput = String(get('enabled') || '').trim();
        list[index] = {
            ...list[index],
            ...(enabledInput ? { enabled: onOff(enabledInput) } : {}),
            label: String(get('label') || '').trim().slice(0, 40) || list[index]?.label,
            baseUrl: String(get('baseUrl') || '').trim().slice(0, 300).replace(/\/+$/, ''),
            model: String(get('model') || '').trim().slice(0, 120),
        };
        return { patch: { minorModels: list }, note: `API key stays in MINOR${index + 1}_API_KEY (env only).` };
    }

    switch (kind) {
        case 'branding': {
            const patch = { branding: {} };
            const identity = String(get('identity') || '').trim();
            if (identity) patch.branding.identity = identity.slice(0, 100);
            const providerTemplate = String(get('providerTemplate') ?? '').trim();
            if (providerTemplate) patch.branding.providerTemplate = providerTemplate.slice(0, 200);
            const disclaimer = String(get('disclaimer') ?? '').trim();
            if (disclaimer) patch.branding.disclaimer = disclaimer.slice(0, 200);
            const footerTemplate = String(get('footerTemplate') ?? '').trim();
            if (footerTemplate) patch.branding.footerTemplate = footerTemplate.slice(0, 300);
            return { patch, note: '' };
        }
        case 'layout': {
            const patch = { layout: {} };
            const template = String(get('template') ?? '').trim();
            if (template) patch.layout.template = template.slice(0, 2000);
            for (const name of ['accentColor', 'sourcesAccentColor', 'errorAccentColor']) {
                const color = colorOrNull(get(name));
                if (color) patch.layout[name] = color;
            }
            const noticeTemplate = String(get('noticeTemplate') ?? '').trim();
            if (noticeTemplate) patch.layout.noticeTemplate = noticeTemplate.slice(0, 200);
            return { patch, note: '' };
        }
        case 'buttons': {
            const parsed = parseButtons(get('buttons'));
            return { patch: { buttons: parsed }, note: parsed.length ? '' : 'No valid button lines found — nothing changed.' };
        }
        case 'phrases': {
            const parsed = parseList(get('phrases')).map((p) => p.slice(0, 200));
            return { patch: { phrases: parsed }, note: parsed.length ? '' : 'No phrases found — nothing changed.' };
        }
        case 'notices': {
            const patch = { notice: {} };
            patch.notice.staticNotice = String(get('staticNotice') ?? '').trim().slice(0, 200);
            patch.notice.lowImportanceNotice = String(get('lowImportanceNotice') ?? '').trim().slice(0, 300);
            const maxLen = intOrNull(get('maxNoticeLength'));
            if (maxLen !== null) patch.notice.maxNoticeLength = maxLen;
            return { patch, note: '' };
        }
        case 'routing': {
            const patch = { routing: {} };
            for (const name of ['defaultOrder', 'simpleOrder', 'complexOrder', 'attachmentOrder']) {
                const list = parseList(get(name));
                if (list.length) patch.routing[name] = list;
            }
            Object.assign(patch.routing, parseTuning(get('tuning')));
            return { patch, note: '' };
        }
        case 'importance': {
            const patch = { importance: {} };
            for (const [name, key] of [['base', 'base'], ['high', 'highThreshold'], ['low', 'lowThreshold'], ['highTokenBonus', 'highTokenBonus']]) {
                const num = intOrNull(get(name));
                if (num !== null) patch.importance[key] = num;
            }
            const { userBoosts, roleBoosts } = parseBoosts(get('boosts'));
            patch.importance.userBoosts = userBoosts;
            patch.importance.roleBoosts = roleBoosts;
            return { patch, note: '' };
        }
        case 'latency': {
            const patch = { latency: {} };
            for (const [name, key] of [['editIntervalMs', 'editIntervalMs'], ['phraseIntervalMs', 'phraseIntervalMs'], ['cacheTtlMinutes', 'cacheTtlMinutes'], ['cacheMaxEntries', 'cacheMaxEntries'], ['minEditDeltaChars', 'minEditDeltaChars']]) {
                const num = intOrNull(get(name));
                if (num !== null) patch.latency[key] = num;
            }
            return { patch, note: '' };
        }
        default:
            return { patch: {}, note: 'Unknown section.' };
    }
}

/** The sample answer card shown by the Preview button. */
export function buildPreviewPayload(settings) {
    const state = {
        pages: [
            {
                text: 'This is **how every AI answer will look** with your current template, colors and buttons.\n\n- Layout tokens resolved ({content}, {notice}, {footer})\n- Buttons live INSIDE the container\n- Company names only — never the exact model id',
                kind: 'answer',
            },
        ],
        pageIndex: 0,
        notice: settings?.notice?.staticNotice || 'Preview notice — the minors can add short footer remarks like this.',
        providerId: 'gemini',
        question: 'How will my answers look?',
        attachmentUrl: null,
        askerId: null,
    };
    return buildAnswerPayload(settings, state);
}
