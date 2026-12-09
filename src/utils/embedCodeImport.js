// embedCodeImport.js — "paste pure code and it turns into an embed".
//
// Shared by every embed editor (the /embedbuilder panel, the Welcome,
// Leveling and Moderation dashboards). Accepts raw embed code from any
// generator (DiscoTools, Carl-bot, MEE6, discord.js `.toJSON()`, ...):
//
//   • plain embed JSON            { "title": "...", "description": "..." }
//   • wrapper objects             { "embed": {...} } / { "embeds": [{...}] }
//   • full message payloads       { "content": "...", "embeds": [...] }
//   • ```json code fences and trailing commas
//   • Components V2 payloads      { "components": [Container, TextDisplay, ...] }
//                                  or a top-level container object — these are
//                                  converted into embed state so any editor can
//                                  use them, and the original payload is kept
//                                  so the builder can re-post the real V2
//                                  message pixel-perfectly.

// CV2 component type ids (https://discord.com/developers/docs/interactions/message-components)
const CV2_TYPES = new Set([9, 10, 11, 12, 13, 14, 16, 17, 18, 19, 20]);

/** True when the text plausibly contains embed/embed-message code. */
export function looksLikeEmbedCode(raw) {
    const text = String(raw ?? '').trim();
    return text.startsWith('{') || /^```[a-zA-Z]*\s*\{/.test(text);
}

/** Strip ```json fences and tolerate trailing commas before } or ]. */
export function extractJsonText(raw) {
    let text = String(raw ?? '').trim();
    if (!text) throw new Error('No code provided.');
    const fence = text.match(/^```[a-zA-Z]*\s*([\s\S]*?)\s*```$/);
    if (fence) text = fence[1].trim();
    text = text.replace(/,\s*([}\]])/g, '$1');
    if (!text.startsWith('{')) throw new Error('The code must be a JSON object (starting with “{").');
    // Tolerate a trailing comma or stray prose after the final closing brace.
    const last = text.lastIndexOf('}');
    if (last !== -1 && text.slice(last + 1).trim() !== '') text = text.slice(0, last + 1);
    return text;
}

/** Parse the pasted text into a JSON object (throws with a readable message). */
export function parseJsonCode(raw) {
    let data;
    try {
        data = JSON.parse(extractJsonText(raw));
    } catch (error) {
        throw new Error(`Invalid JSON — ${String(error.message || error).split('\n')[0]}`);
    }
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
        throw new Error('The code must be a JSON object.');
    }
    return data;
}

/** Components in this payload use Components V2 types (container/text display/...). */
export function isCv2Payload(data) {
    if (!data || typeof data !== 'object') return false;
    if (data.type === 17) return true;
    if (!Array.isArray(data.components)) return false;
    return data.components.some((c) => CV2_TYPES.has(Number(c?.type)));
}

/** First usable http(s) URL on a media/file component value. */
function mediaUrl(value) {
    const url = typeof value === 'string' ? value : value?.url;
    return typeof url === 'string' && /^https?:\/\//i.test(url) ? url : null;
}

function colorInt(value) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 0xffffff) {
        return Math.floor(value);
    }
    if (typeof value === 'string') {
        const hex = value.replace(/^#/, '');
        if (/^[0-9a-f]{6}$/i.test(hex)) return parseInt(hex, 16);
        if (/^[0-9a-f]{1,6}$/i.test(hex)) return parseInt(hex.padStart(6, '0'), 16);
    }
    return null;
}

/** '#RRGGBB' uppercase string (what the dashboards' color inputs expect). */
function colorHex(value) {
    const int = colorInt(value);
    return int === null ? null : `#${int.toString(16).padStart(6, '0').toUpperCase()}`;
}

/**
 * Walk a Components V2 payload and flatten it into embed state:
 * headings → title, text displays → description, sections → description
 * paragraphs, the first media gallery image → image, thumbnail accessories
 * → thumbnail, container accent → color.
 */
export function cv2ToEmbedState(data) {
    const state = {
        title: null,
        description: null,
        color: null,
        author: null,
        footer: null,
        thumbnail: null,
        image: null,
        timestamp: false,
        fields: [],
    };

    const paragraphs = [];
    let title = null;

    const textOf = (content) => String(content ?? '').trim();

    const walk = (components, depth = 0) => {
        if (!Array.isArray(components) || depth > 8) return;
        for (const component of components) {
            if (!component || typeof component !== 'object') continue;
            switch (Number(component.type)) {
                case 17: { // container
                    const accent = colorHex(component.accent_color ?? component.accentColor);
                    if (accent !== null && state.color === null) state.color = accent;
                    walk(component.components, depth + 1);
                    break;
                }
                case 10: { // text display
                    const content = textOf(component.content);
                    if (!content) break;
                    const heading = content.match(/^#{1,3}\s+(.*)$/s);
                    if (heading && title === null && paragraphs.length === 0) {
                        title = heading[1].trim().slice(0, 256);
                    } else if (heading) {
                        paragraphs.push(`**${heading[1].trim().slice(0, 250)}**`);
                    } else {
                        paragraphs.push(content);
                    }
                    break;
                }
                case 9: { // section
                    if (component.accessory?.type === 11) {
                        const url = mediaUrl(component.accessory.media ?? component.accessory.thumbnail);
                        if (url && !state.thumbnail) state.thumbnail = url;
                    }
                    walk(component.components, depth + 1);
                    break;
                }
                case 11: { // bare thumbnail component
                    const url = mediaUrl(component.media ?? component.thumbnail);
                    if (url && !state.thumbnail) state.thumbnail = url;
                    break;
                }
                case 12: { // media gallery
                    for (const item of component.items ?? []) {
                        const url = mediaUrl(item.media);
                        if (url) {
                            if (!state.image) state.image = url;
                            else if (!state.thumbnail) state.thumbnail = url;
                            break;
                        }
                    }
                    break;
                }
                case 13: { // file
                    const url = mediaUrl(component.file?.url ?? component.file);
                    if (url && !state.image) state.image = url;
                    break;
                }
                case 14: // separator
                case 1: // classic action row (buttons/selects) — not embed content
                default:
                    break;
            }
        }
    };

    walk(data.type === 17 ? [data] : data.components);

    state.title = title;
    const description = paragraphs.join('\n\n').slice(0, 4096);
    state.description = description || null;
    if (!state.title && !state.description && !state.image) {
        throw new Error('No embeddable content found in this Components V2 code (no text, image or gallery).');
    }
    return state;
}

/** Normalize a classic embed JSON object into embed state. */
export function embedSourceToState(source, content = null) {
    if (typeof source !== 'object' || source === null || Array.isArray(source)) {
        throw new Error('No embed object found.');
    }
    if (!source.title && !source.description && !Array.isArray(source.fields) && !source.author?.name) {
        throw new Error('The embed has no title, description or fields.');
    }
    const urlOf = (value) => (typeof value === 'string' ? value : value?.url || null);
    const color = colorInt(source.color) === null ? null : `#${colorInt(source.color).toString(16).padStart(6, '0').toUpperCase()}`;
    const fields = Array.isArray(source.fields)
        ? source.fields
            .filter((field) => field && field.name != null && field.value != null)
            .slice(0, 25)
            .map((field) => ({
                name: String(field.name).slice(0, 256),
                value: String(field.value).slice(0, 1024),
                inline: Boolean(field.inline),
            }))
        : [];
    const author = source.author?.name
        ? {
            name: String(source.author.name).slice(0, 256),
            iconUrl: urlOf(source.author.icon_url || source.author.iconURL || source.author.iconUrl),
            url: source.author.url || source.author.link || null,
        }
        : null;
    const footer = source.footer?.text
        ? {
            text: String(source.footer.text).slice(0, 2048),
            iconUrl: urlOf(source.footer.icon_url || source.footer.iconURL || source.footer.iconUrl),
        }
        : null;
    let description = source.description ? String(source.description).slice(0, 4096) : null;
    if (content) description = `${content}\n\n${description || ''}`.slice(0, 4096);
    return {
        title: source.title ? String(source.title).slice(0, 256) : null,
        description,
        color,
        author,
        footer,
        thumbnail: urlOf(source.thumbnail),
        image: urlOf(source.image),
        timestamp: Boolean(source.timestamp),
        fields,
    };
}

/**
 * The main entry point: paste code → embed state.
 * Returns { kind: 'embed' | 'cv2', state, cv2Payload } — `cv2Payload` keeps
 * the original V2 components so callers can re-post the exact V2 message.
 */
export function embedCodeToState(raw) {
    const data = parseJsonCode(raw);
    const content = typeof data.content === 'string' ? data.content : null;

    if (isCv2Payload(data)) {
        const state = cv2ToEmbedState(data);
        if (content) {
            state.description = `${content}\n\n${state.description || ''}`.slice(0, 4096);
        }
        return {
            kind: 'cv2',
            state,
            cv2Payload: { components: data.type === 17 ? [data] : data.components },
        };
    }

    const source = data.embeds?.[0] || data.embed || data;
    return { kind: 'embed', state: embedSourceToState(source, content), cv2Payload: null };
}

export default {
    looksLikeEmbedCode,
    extractJsonText,
    parseJsonCode,
    isCv2Payload,
    cv2ToEmbedState,
    embedSourceToState,
    embedCodeToState,
};
