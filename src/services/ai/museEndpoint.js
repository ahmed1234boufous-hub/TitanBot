// museEndpoint.js — routes a Muse Ember API key to the right gateway by its
// prefix. Muse Ember (Meta) is reachable through several OpenAI-compatible
// gateways and each gateway issues differently-shaped keys; sending a key to
// the wrong host is a guaranteed 401 (seen in the wild: an OpenCode key
// "oc_sk_…" sent to api.meta.ai). Shared by providers.js (the major
// provider) and settings.js (the Muse triage slot) so both always agree.
//
//   oc_sk_…   → OpenCode Console (opencode.ai)    · muse-ember-1.1
//   sk-or-…   → OpenRouter                        · meta/muse-ember-1.1
//   anything else → Meta's Model API (api.meta.ai) · muse-ember-1.1
//
// An explicit MUSE_BASE_URL / MUSE_MODEL always wins over the auto-route.
// Keys stay fully separate from NVIDIA_API_KEY — this module never touches it.

export const MUSE_META_BASE_URL = 'https://api.meta.ai/v1';
export const MUSE_META_MODEL = 'muse-ember-1.1';
export const MUSE_OPENCODE_BASE_URL = 'https://opencode.ai/inference/openai/v1';
export const MUSE_OPENCODE_MODEL = 'muse-ember-1.1';
export const MUSE_OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
export const MUSE_OPENROUTER_MODEL = 'meta/muse-ember-1.1';

/** 'opencode' | 'openrouter' | 'meta' — from the key's prefix. */
export function museKeyKind(key) {
    const k = String(key || '').trim();
    if (k.startsWith('oc_sk_')) return 'opencode';
    if (k.startsWith('sk-or-')) return 'openrouter';
    return 'meta';
}

/**
 * Resolve { baseUrl, model, kind, gateway } for a Muse Ember key.
 * `envBase` / `envModel` (MUSE_BASE_URL / MUSE_MODEL) override everything.
 */
export function museEndpointForKey(key, envBase = '', envModel = '') {
    const kind = museKeyKind(key);
    const defaults = {
        opencode: {
            baseUrl: MUSE_OPENCODE_BASE_URL,
            model: MUSE_OPENCODE_MODEL,
            gateway: 'OpenCode Console (opencode.ai)',
        },
        openrouter: {
            baseUrl: MUSE_OPENROUTER_BASE_URL,
            model: MUSE_OPENROUTER_MODEL,
            gateway: 'OpenRouter',
        },
        meta: {
            baseUrl: MUSE_META_BASE_URL,
            model: MUSE_META_MODEL,
            gateway: "Meta's Model API (api.meta.ai)",
        },
    }[kind] || { baseUrl: MUSE_META_BASE_URL, model: MUSE_META_MODEL, gateway: "Meta's Model API (api.meta.ai)" };
    const baseUrl = String(envBase || '').trim().replace(/\/+$/, '') || defaults.baseUrl;
    const model = String(envModel || '').trim() || defaults.model;
    return { ...defaults, baseUrl, model };
}

export default { museKeyKind, museEndpointForKey, MUSE_META_BASE_URL, MUSE_META_MODEL };
