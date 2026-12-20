// settings.js — the single source of truth for every AI tunable.
//
// Everything the owner may want to change lives here and is editable from
// the web dashboard (/ai-dashboard): branding, the answer layout template,
// the buttons (rendered INSIDE the Components V2 container), waiting
// phrases, provider slots (enable/order/label/model), routing + the three
// minor triage models, user-importance rules, notices and latency knobs.
//
// Storage layers:
//   1. DEFAULT_SETTINGS below (this file, safe defaults);
//   2. overrides persisted in the bot database (key 'ai:settings:v2') via
//      getFromDb/setInDb — survives restarts, and on Railway survives
//      redeploys when a PostgreSQL database is attached;
//   3. API keys NEVER live here — they stay in environment variables
//      (GEMINI_API_KEY, NVIDIA_API_KEY, KIMI_API_KEY, QWEN_API_KEY,
//      DEEPSEEK_API_KEY, MUSE_API_KEY / MUSE_EMBER_API_KEY, MINOR1..3_API_KEY)
//      so they are never exposed by the dashboard. Every company keeps its
//      OWN key: DeepSeek reads only DEEPSEEK_API_KEY and Meta's Muse Ember
//      reads only MUSE_API_KEY / MUSE_EMBER_API_KEY — neither ever borrows
//      NVIDIA_API_KEY.
//
// Model ids are deliberately NOT hard-attached to providers: every provider
// slot takes its model from settings > env > built-in default, and the
// 404 auto-heal can still discover a working id at runtime. Swapping a
// company's model (e.g. a newer Kimi) is a one-field change.

import dns from 'node:dns';
import { logger } from '../../utils/logger.js';
import { museEndpointForKey, MUSE_META_BASE_URL, MUSE_META_MODEL } from './museEndpoint.js';

// Same IPv4-first DNS preference as providers.js (see the note there).
try { dns.setDefaultResultOrder('ipv4first'); } catch { /* very old Node */ }

const DB_KEY = 'ai:settings:v2';

export const PROVIDER_IDS = ['chatgpt', 'gemini', 'kimi', 'nemotron-ultra', 'qwen', 'nemotron', 'deepseek', 'muse'];

// Minor triage slots. Besides their own MINORn_API_KEY, slots 2 and 3 may
// borrow their COMPANY's dedicated key when the slot key is empty —
// DeepSeek Flash falls back to DEEPSEEK_API_KEY and Muse to MUSE_API_KEY /
// MUSE_EMBER_API_KEY. These fallbacks NEVER touch NVIDIA_API_KEY, so every
// company's key stays fully separate from Nvidia's.
// fallbackDefaults: when a slot has no base URL/model of its own and the
// effective key came from a company variable, use that company's default
// host/model so ONE key variable is enough to switch the slot on.
// (Keep the URLs/ids in sync with the DEEPSEEK_* / MUSE_* constants in
// providers.js.)
export const MINOR_SLOT_ENV = [
    { label: 'MINOR1_LABEL', baseUrl: 'MINOR1_BASE_URL', apiKey: 'MINOR1_API_KEY', model: 'MINOR1_MODEL', fallbackKeys: [], fallbackDefaults: {} },
    {
        label: 'MINOR2_LABEL', baseUrl: 'MINOR2_BASE_URL', apiKey: 'MINOR2_API_KEY', model: 'MINOR2_MODEL',
        fallbackKeys: ['DEEPSEEK_API_KEY'],
        fallbackDefaults: { DEEPSEEK_API_KEY: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' } },
    },
    {
        label: 'MINOR3_LABEL', baseUrl: 'MINOR3_BASE_URL', apiKey: 'MINOR3_API_KEY', model: 'MINOR3_MODEL',
        fallbackKeys: ['MUSE_API_KEY', 'MUSE_EMBER_API_KEY'],
        // Static shape kept for reference; effectiveMinorConfig resolves the
        // Muse company default DYNAMICALLY from the key shape (OpenCode
        // "oc_sk_…" → opencode.ai, "sk-or-…" → OpenRouter, else Meta), so
        // the triage slot always calls the same gateway as the main provider.
        fallbackDefaults: {
            MUSE_API_KEY: { baseUrl: MUSE_META_BASE_URL, model: MUSE_META_MODEL },
            MUSE_EMBER_API_KEY: { baseUrl: MUSE_META_BASE_URL, model: MUSE_META_MODEL },
        },
    },
];

export const DEFAULT_SETTINGS = {
    version: 2,

    // Public identity. "I'm Ahmed's puppet" replaces the old
    // "TitanBot AI assistant" branding everywhere the answer is shown.
    branding: {
        identity: "I'm Ahmed's puppet",
        showProvider: true,
        providerTemplate: 'Powered by {company}',
        disclaimer: 'AI can make mistakes — verify important answers',
        footerTemplate: '-# {identity} · {provider} · {disclaimer}',
    },

    // Components V2 answer layout. {content} is the AI message; the other
    // tokens are optional. Buttons are appended inside the same container.
    layout: {
        template: '{content}\n\n{notice}{footer}',
        accentColor: '#F1C40F',
        sourcesAccentColor: '#57F287',
        errorAccentColor: '#ED4245',
        showSeparator: true,
        echoAttachments: true,
        noticeTemplate: '-# ℹ️ {notice}\n',
        sourcesTitle: '📚 Sources & Citations',
    },

    // Footer notices produced by the triage models (or a static one).
    notice: {
        enabled: true,
        staticNotice: '',
        maxNoticeLength: 200,
        lowImportanceNotice: 'Please keep questions clear and specific so I can help you best.',
    },

    // Rotating waiting phrases (replaced the old "🤔 Thinking…" embed).
    phrases: [
        '🧠 Pondering your question…',
        '📜 Consulting the scholars…',
        '✨ Weaving an answer…',
        '🔍 Digging for sources…',
        '⚡ Almost there…',
        '🌙 Reflecting deeply…',
    ],

    // Buttons rendered INSIDE the CV2 container, after the pagination row
    // content. action: 'delete' | 'sources' | 'link' (needs url).
    buttons: [
        { id: 'sources', label: 'Sources', emoji: '📚', style: 'Secondary', action: 'sources', url: '', enabled: true },
        { id: 'delete', label: 'Delete', emoji: '🗑️', style: 'Danger', action: 'delete', url: '', enabled: true },
    ],

    // Major provider slots. `order` is the fallback chain position; the
    // routing orders below decide the actual attempt order per question.
    providers: {
        chatgpt: { enabled: true, order: 0, label: 'ChatGPT', model: '', timeoutMs: 0, vision: false },
        gemini: { enabled: true, order: 1, label: 'Gemini', model: '', timeoutMs: 0, vision: true },
        kimi: { enabled: true, order: 2, label: 'Kimi', model: '', timeoutMs: 0, vision: false },
        'nemotron-ultra': { enabled: true, order: 3, label: 'Nemotron', model: '', timeoutMs: 0, vision: false },
        qwen: { enabled: true, order: 4, label: 'Qwen', model: '', timeoutMs: 0, vision: false },
        nemotron: { enabled: true, order: 5, label: 'Nemotron', model: '', timeoutMs: 0, vision: false },
        deepseek: { enabled: true, order: 6, label: 'DeepSeek', model: '', timeoutMs: 0, vision: false },
        muse: { enabled: true, order: 7, label: 'Muse Ember', model: '', timeoutMs: 0, vision: false },
    },

    // Routing + the three minor models that triage prompts, weigh the
    // user's importance and can attach a notice.
    routing: {
        triageEnabled: true,
        triageTimeoutMs: 3500,
        hedgeDelayMs: 2500,
        maxConcurrentAttempts: 3,
        defaultOrder: ['gemini', 'kimi', 'nemotron-ultra', 'qwen', 'nemotron', 'deepseek', 'muse'],
        simpleOrder: ['gemini', 'qwen', 'nemotron', 'kimi', 'nemotron-ultra', 'deepseek', 'muse'],
        complexOrder: ['kimi', 'nemotron-ultra', 'gemini', 'qwen', 'nemotron', 'deepseek', 'muse'],
        attachmentOrder: ['gemini'],
        webFirst: true,
        minorsAnswerAsLastResort: true,
    },

    importance: {
        base: 3,
        highThreshold: 4,
        lowThreshold: 2,
        userBoosts: {},
        roleBoosts: {},
        highPreferBest: true,
        highTokenBonus: 2048,
        lowPreferFast: true,
        lowBrevityHint: true,
    },

    // Minor triage model slots (any OpenAI-compatible API). Keys come from
    // MINOR1..3_API_KEY env vars; everything else is editable here.
    minorModels: [
        { id: 'minor1', enabled: true, label: 'GLM', baseUrl: '', model: '' },
        { id: 'minor2', enabled: true, label: 'DeepSeek Flash', baseUrl: '', model: '' },
        { id: 'minor3', enabled: true, label: 'Muse', baseUrl: '', model: '' },
    ],

    latency: {
        streamEnabled: true,
        editIntervalMs: 1500,
        minEditDeltaChars: 60,
        phraseIntervalMs: 3500,
        cacheEnabled: true,
        cacheTtlMinutes: 10,
        cacheMaxEntries: 50,
    },
};

// ---------------------------------------------------------------- merging

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Deep-merge `patch` over `base` (arrays replace wholesale, objects merge). */
export function deepMergeSettings(base, patch) {
    if (!isPlainObject(patch)) return base;
    const out = Array.isArray(base) ? [...base] : { ...base };
    for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) continue;
        if (isPlainObject(value) && isPlainObject(out[key])) {
            out[key] = deepMergeSettings(out[key], value);
        } else if (value !== null && value !== undefined) {
            out[key] = value;
        }
    }
    return out;
}

// ---------------------------------------------------------------- validation

const BUTTON_STYLES = new Set(['Primary', 'Secondary', 'Success', 'Danger', 'Link']);
const BUTTON_ACTIONS = new Set(['delete', 'sources', 'link']);

function clampInt(value, min, max, fallback) {
    const num = Math.round(Number(value));
    if (!Number.isFinite(num)) return fallback;
    return Math.min(max, Math.max(min, num));
}

function sanitizeOrder(list, fallback) {
    const valid = PROVIDER_IDS;
    const cleaned = (Array.isArray(list) ? list : [])
        .map((id) => String(id || '').trim())
        .filter((id) => valid.includes(id));
    for (const id of fallback) {
        if (!cleaned.includes(id)) cleaned.push(id);
    }
    return cleaned;
}

function sanitizeButton(button, index) {
    const style = BUTTON_STYLES.has(button?.style) ? button.style : 'Secondary';
    const action = BUTTON_ACTIONS.has(button?.action) ? button.action : 'link';
    return {
        id: String(button?.id || `btn${index + 1}`).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || `btn${index + 1}`,
        label: String(button?.label || 'Button').slice(0, 80),
        emoji: String(button?.emoji || '').slice(0, 16),
        style,
        action,
        // Discord rejects non-absolute link URLs with a 400 that would fail
        // the WHOLE answer card — store only safe http(s) URLs.
        url: action === 'link' && /^https?:\/\/\S+$/i.test(String(button?.url || '').trim())
            ? String(button.url).trim().slice(0, 300)
            : '',
        enabled: button?.enabled !== false,
    };
}

/** Clean a settings patch from the dashboard/API before it is stored. */
export function sanitizeSettings(raw) {
    const s = deepMergeSettings(DEFAULT_SETTINGS, raw);

    s.branding = {
        identity: String(s.branding?.identity ?? DEFAULT_SETTINGS.branding.identity).slice(0, 100) || DEFAULT_SETTINGS.branding.identity,
        showProvider: s.branding?.showProvider !== false,
        providerTemplate: String(s.branding?.providerTemplate ?? DEFAULT_SETTINGS.branding.providerTemplate).slice(0, 200),
        disclaimer: String(s.branding?.disclaimer ?? DEFAULT_SETTINGS.branding.disclaimer).slice(0, 200),
        footerTemplate: String(s.branding?.footerTemplate ?? DEFAULT_SETTINGS.branding.footerTemplate).slice(0, 300),
    };

    const templateRaw = String(s.layout?.template ?? DEFAULT_SETTINGS.layout.template).slice(0, 2000);
    s.layout = {
        // A saved template without {content} would hide every answer — keep
        // such saves out of the store (render.js also guards at render time).
        template: /\{content\}/i.test(templateRaw) ? templateRaw : DEFAULT_SETTINGS.layout.template,
        accentColor: String(s.layout?.accentColor ?? DEFAULT_SETTINGS.layout.accentColor).slice(0, 9),
        sourcesAccentColor: String(s.layout?.sourcesAccentColor ?? DEFAULT_SETTINGS.layout.sourcesAccentColor).slice(0, 9),
        errorAccentColor: String(s.layout?.errorAccentColor ?? DEFAULT_SETTINGS.layout.errorAccentColor).slice(0, 9),
        showSeparator: s.layout?.showSeparator !== false,
        echoAttachments: s.layout?.echoAttachments !== false,
        noticeTemplate: String(s.layout?.noticeTemplate ?? DEFAULT_SETTINGS.layout.noticeTemplate).slice(0, 200),
        sourcesTitle: String(s.layout?.sourcesTitle ?? DEFAULT_SETTINGS.layout.sourcesTitle).slice(0, 120),
    };

    s.notice = {
        enabled: s.notice?.enabled !== false,
        staticNotice: String(s.notice?.staticNotice ?? '').slice(0, s.notice?.maxNoticeLength || 200),
        maxNoticeLength: clampInt(s.notice?.maxNoticeLength, 20, 1000, 200),
        lowImportanceNotice: String(s.notice?.lowImportanceNotice ?? '').slice(0, 300),
    };

    s.phrases = (Array.isArray(s.phrases) ? s.phrases : DEFAULT_SETTINGS.phrases)
        .map((p) => String(p || '').trim().slice(0, 200))
        .filter(Boolean);
    if (!s.phrases.length) s.phrases = [...DEFAULT_SETTINGS.phrases];

    s.buttons = (Array.isArray(s.buttons) ? s.buttons : DEFAULT_SETTINGS.buttons)
        .slice(0, 10)
        .map(sanitizeButton);

    const providers = {};
    for (const id of PROVIDER_IDS) {
        const def = DEFAULT_SETTINGS.providers[id];
        const rawProvider = s.providers?.[id] || {};
        providers[id] = {
            enabled: rawProvider.enabled !== false,
            order: clampInt(rawProvider.order, 0, 7, def.order),
            label: String(rawProvider.label || def.label).slice(0, 40),
            model: String(rawProvider.model || '').trim().slice(0, 120),
            timeoutMs: clampInt(rawProvider.timeoutMs, 0, 600000, 0),
            vision: rawProvider.vision === true,
        };
    }
    s.providers = providers;

    s.routing = {
        triageEnabled: s.routing?.triageEnabled !== false,
        triageTimeoutMs: clampInt(s.routing?.triageTimeoutMs, 800, 15000, 3500),
        hedgeDelayMs: clampInt(s.routing?.hedgeDelayMs, 500, 60000, 2500),
        maxConcurrentAttempts: clampInt(s.routing?.maxConcurrentAttempts, 1, 5, 3),
        defaultOrder: sanitizeOrder(s.routing?.defaultOrder, DEFAULT_SETTINGS.routing.defaultOrder),
        simpleOrder: sanitizeOrder(s.routing?.simpleOrder, DEFAULT_SETTINGS.routing.simpleOrder),
        complexOrder: sanitizeOrder(s.routing?.complexOrder, DEFAULT_SETTINGS.routing.complexOrder),
        attachmentOrder: sanitizeOrder(s.routing?.attachmentOrder, DEFAULT_SETTINGS.routing.attachmentOrder),
        webFirst: s.routing?.webFirst !== false,
        minorsAnswerAsLastResort: s.routing?.minorsAnswerAsLastResort !== false,
    };

    const boosts = (raw) => {
        const out = {};
        if (isPlainObject(raw)) {
            for (const [key, value] of Object.entries(raw)) {
                const boost = clampInt(value, -3, 3, 0);
                if (boost !== 0 && String(key).trim()) out[String(key).trim().slice(0, 100)] = boost;
            }
        }
        return out;
    };
    s.importance = {
        base: clampInt(s.importance?.base, 1, 5, 3),
        highThreshold: clampInt(s.importance?.highThreshold, 2, 5, 4),
        lowThreshold: clampInt(s.importance?.lowThreshold, 1, 4, 2),
        userBoosts: boosts(s.importance?.userBoosts),
        roleBoosts: boosts(s.importance?.roleBoosts),
        highPreferBest: s.importance?.highPreferBest !== false,
        highTokenBonus: clampInt(s.importance?.highTokenBonus, 0, 16000, 2048),
        lowPreferFast: s.importance?.lowPreferFast !== false,
        lowBrevityHint: s.importance?.lowBrevityHint !== false,
    };

    s.minorModels = (Array.isArray(s.minorModels) ? s.minorModels : DEFAULT_SETTINGS.minorModels)
        .slice(0, 3)
        .map((m, i) => ({
            id: `minor${i + 1}`,
            enabled: m?.enabled !== false,
            label: String(m?.label || `Minor ${i + 1}`).slice(0, 40),
            baseUrl: String(m?.baseUrl || '').trim().slice(0, 300).replace(/\/+$/, ''),
            model: String(m?.model || '').trim().slice(0, 120),
        }));
    while (s.minorModels.length < 3) {
        s.minorModels.push({ id: `minor${s.minorModels.length + 1}`, enabled: true, label: `Minor ${s.minorModels.length + 1}`, baseUrl: '', model: '' });
    }

    s.latency = {
        streamEnabled: s.latency?.streamEnabled !== false,
        editIntervalMs: clampInt(s.latency?.editIntervalMs, 900, 10000, 1500),
        minEditDeltaChars: clampInt(s.latency?.minEditDeltaChars, 10, 2000, 60),
        phraseIntervalMs: clampInt(s.latency?.phraseIntervalMs, 2000, 60000, 3500),
        cacheEnabled: s.latency?.cacheEnabled !== false,
        cacheTtlMinutes: clampInt(s.latency?.cacheTtlMinutes, 0, 1440, 10),
        cacheMaxEntries: clampInt(s.latency?.cacheMaxEntries, 0, 500, 50),
    };

    return s;
}

// ---------------------------------------------------------------- store

let currentSettings = null;
let loadPromise = null;
let persistenceOk = true;
let dbMode = 'unknown';

async function loadFromDb() {
    try {
        const { getFromDb } = await import('../../utils/database.js');
        const stored = await getFromDb(DB_KEY, null);
        if (stored && typeof stored === 'object') {
            currentSettings = sanitizeSettings(stored);
        } else {
            currentSettings = sanitizeSettings({});
        }
        persistenceOk = true;
        dbMode = 'connected';
    } catch (error) {
        dbMode = `unavailable (${String(error?.message || error).slice(0, 80)})`;
        persistenceOk = false;
        currentSettings = sanitizeSettings({});
        logger.warn(`[ai-settings] could not load stored settings, using defaults: ${error?.message || error}`);
    }
    return currentSettings;
}

/** Live settings (defaults + dashboard overrides). Safe to call often. */
export async function getAISettings() {
    if (currentSettings) return currentSettings;
    loadPromise ??= loadFromDb();
    return loadPromise;
}

/** Synchronous snapshot — returns defaults before the first async load. */
export function getAISettingsSync() {
    return currentSettings ?? DEFAULT_SETTINGS;
}

/**
 * Merge + validate + persist a settings patch coming from the dashboard.
 * Returns the new live settings.
 */
export async function saveAISettings(patch) {
    const base = await getAISettings();
    const merged = sanitizeSettings(deepMergeSettings(base, patch));
    currentSettings = merged;
    try {
        const { setInDb } = await import('../../utils/database.js');
        await setInDb(DB_KEY, merged);
        persistenceOk = true;
        dbMode = 'connected';
    } catch (error) {
        persistenceOk = false;
        logger.error('[ai-settings] failed to persist settings:', error?.message || error);
    }
    return merged;
}

/** Reset everything to defaults (keeps nothing). */
export async function resetAISettings() {
    currentSettings = sanitizeSettings({});
    try {
        const { setInDb } = await import('../../utils/database.js');
        await setInDb(DB_KEY, currentSettings);
        persistenceOk = true;
    } catch (error) {
        persistenceOk = false;
    }
    return currentSettings;
}

export function settingsPersistenceInfo() {
    return { persistenceOk, dbMode };
}

/**
 * Effective config for a minor model slot: dashboard values on top of the
 * MINOR{n}_* env vars. The API key comes from the slot's own MINORn_API_KEY
 * first; when that is empty the slot borrows its COMPANY's dedicated key
 * (DEEPSEEK_API_KEY for the DeepSeek Flash slot, MUSE_API_KEY /
 * MUSE_EMBER_API_KEY for the Muse slot) — never NVIDIA_API_KEY, so these
 * keys stay fully separate from Nvidia's. With only the company key set,
 * the slot also picks up that company's default host/model automatically.
 */
export function effectiveMinorConfig(index, settings) {
    const slot = settings?.minorModels?.[index] || DEFAULT_SETTINGS.minorModels[index];
    const env = MINOR_SLOT_ENV[index] || {};
    const envBase = String(process.env[env.baseUrl] || '').trim().replace(/\/+$/, '');
    const envModel = String(process.env[env.model] || '').trim();
    const envLabel = String(process.env[env.label] || '').trim();
    let keySource = env.apiKey;
    let apiKey = String(process.env[env.apiKey] || '').trim();
    if (!apiKey) {
        for (const name of env.fallbackKeys || []) {
            const candidate = String(process.env[name] || '').trim();
            if (candidate) {
                apiKey = candidate;
                keySource = name;
                break;
            }
        }
    }
    // The Muse slot resolves its company default from the KEY SHAPE so an
    // OpenCode/OpenRouter key is sent to its own gateway, not to Meta.
    const isMuseSlot = keySource === 'MUSE_API_KEY' || keySource === 'MUSE_EMBER_API_KEY';
    const companyDefault = isMuseSlot
        ? museEndpointForKey(apiKey)
        : ((env.fallbackDefaults || {})[keySource] || null);
    const baseUrl = slot.baseUrl || envBase || String(companyDefault?.baseUrl || '');
    const model = slot.model || envModel || String(companyDefault?.model || '');
    return {
        id: `minor${index + 1}`,
        enabled: slot.enabled,
        label: envLabel || slot.label,
        baseUrl,
        model,
        apiKey,
        configured: Boolean(slot.enabled && baseUrl && model && apiKey),
    };
}

export default {
    DEFAULT_SETTINGS,
    PROVIDER_IDS,
    getAISettings,
    getAISettingsSync,
    saveAISettings,
    resetAISettings,
    deepMergeSettings,
    sanitizeSettings,
    effectiveMinorConfig,
    settingsPersistenceInfo,
};
