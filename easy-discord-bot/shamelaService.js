// shamelaService.js — Al-Maktaba Al-Shamela (shamela.ws) integration for AI answers.
//
// Shamela is the largest online Arabic Islamic library (tafsir, hadith, fiqh,
// history...). The bot uses it to:
//   1. ground AI answers in real book passages — search results are injected
//      into the AI prompt as sources, and
//   2. show direct book links on a dedicated Sources page in the answer.
//
// The public search endpoint (POST /ajax/search — the same one shamela.ws
// itself uses) returns HTML, so the results are parsed defensively. The site
// sits behind Cloudflare: when the request is blocked (hosting IPs can be
// challenged) or times out, every function degrades gracefully to "no
// results" — an AI answer never fails because of Shamela.
//
// Configuration (all optional):
//   AI_SHAMELA=false        disable the integration entirely
//   AI_SHAMELA_RESULTS=4    how many book passages to feed the AI
//   AI_SHAMELA_TIMEOUT_MS   search timeout (default 8000)

import { logger } from '../utils/logger.js';

const SHAMELA_BASE = 'https://shamela.ws';
const SEARCH_ENDPOINT = `${SHAMELA_BASE}/ajax/search`;
// The site challenges plain fetch() requests with a Cloudflare JS challenge;
// a normal browser user-agent + the X-Requested-With header (what the site's
// own JS sends) gets through.
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_LIMIT = 4;
const SNIPPET_MAX = 600;
const TERM_MAX = 200;
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 100;

/** True unless AI_SHAMELA=false — the integration is on by default. */
export function shamelaEnabled() {
    return process.env.AI_SHAMELA !== 'false';
}

/** Deep link to the Shamela search page; it auto-runs the query (?q=). */
export function shamelaSearchUrl(term) {
    const q = String(term || '').trim().slice(0, TERM_MAX);
    return `${SHAMELA_BASE}/search?q=${encodeURIComponent(q)}`;
}

const NAMED_ENTITIES = {
    '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"',
    '&#39;': "'", '&apos;': "'", '&nbsp;': ' ', '&hellip;': '…',
    '&laquo;': '«', '&raquo;': '»', '&ndash;': '–', '&mdash;': '—',
};

function decodeEntities(html) {
    return String(html || '')
        .replace(/&#(\d+);/g, (_, code) => {
            try { return String.fromCodePoint(Number(code)); } catch { return ''; }
        })
        .replace(/&[a-z]+;/gi, (entity) => NAMED_ENTITIES[entity.toLowerCase()] ?? entity);
}

function stripTags(html) {
    return decodeEntities(String(html || '').replace(/<[^>]*>/g, ' '))
        .replace(/\s+/g, ' ')
        .trim();
}

function cleanUrl(href) {
    const url = String(href || '').trim();
    if (!url) return null;
    const absolute = url.startsWith('http') ? url : `${SHAMELA_BASE}${url}`;
    // Only real book passages are useful as sources.
    return /shamela\.ws\/book\/\d+/.test(absolute) ? absolute : null;
}

/**
 * Parse the HTML returned by POST /ajax/search into structured results.
 * Exported for tests. Format of each <article>:
 *   <article class="srch-result">
 *     <a href="https://shamela.ws/book/ID/PAGE"><b><span class="text-primaryy">Title</span></b>
 *        <span class="text-gray">[Author]</span></a>
 *     <span class="text-gray srch-page-ref">(ج 13، ص 753)</span>
 *     <p class="srch-snippet"><span class="srch-snippet-text">…text…</span>…</p>
 *   </article>
 */
export function parseShamelaResults(html, limit = DEFAULT_LIMIT) {
    const blocks = String(html || '').split(/<article[^>]*class="srch-result"[^>]*>/).slice(1);
    const results = [];
    const seen = new Set();
    for (const block of blocks) {
        if (results.length >= limit) break;

        const href = block.match(/<a[^>]*href="([^"]+)"/i);
        const url = cleanUrl(href?.[1]);
        if (!url || seen.has(url)) continue;

        const bold = block.match(/<b[^>]*>([\s\S]*?)<\/b>/i);
        const title = stripTags(bold?.[1] || '').slice(0, 256);
        const author = stripTags((block.match(/class="text-gray"[^>]*>\s*\[([\s\S]*?)\]/i) || [])[1] || '').slice(0, 128);
        const ref = stripTags((block.match(/class="[^"]*srch-page-ref"[^>]*>\s*\(([\s\S]*?)\)/i) || [])[1] || '').slice(0, 128);
        const snippet = stripTags((block.match(/class="[^"]*srch-snippet-text"[^>]*>([\s\S]*?)<\/span>/i) || [])[1] || '').slice(0, SNIPPET_MAX);

        if (!title && !snippet) continue;
        seen.add(url);
        results.push({ title: title || 'Untitled passage', author, ref, snippet, url });
    }
    return results;
}

// Recent searches are cached for a few minutes: repeat questions (FAQ
// patterns, /ask + mention of the same question) should not re-hit Shamela.
const searchCache = new Map();

/**
 * Search the Shamela library. NEVER throws — on any failure it returns
 * { ok: false, results: [] } so the caller can answer without Shamela.
 *
 * @returns {{ ok: boolean, results: Array<{title,author,ref,snippet,url}>, query: string, searchUrl: string }}
 */
export async function searchShamela(rawTerm, { limit = DEFAULT_LIMIT, timeoutMs = Number(process.env.AI_SHAMELA_TIMEOUT_MS || DEFAULT_TIMEOUT_MS) } = {}) {
    const query = String(rawTerm || '').trim().slice(0, TERM_MAX);
    const searchUrl = shamelaSearchUrl(query);
    if (!query) return { ok: false, results: [], query, searchUrl };

    const cached = searchCache.get(query);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
        return { ok: true, results: cached.results, query, searchUrl, cached: true };
    }

    try {
        const response = await fetch(SEARCH_ENDPOINT, {
            method: 'POST',
            signal: AbortSignal.timeout(timeoutMs),
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                'X-Requested-With': 'XMLHttpRequest',
                Accept: 'text/html, */*; q=0.01',
                'User-Agent': BROWSER_UA,
                Referer: `${SHAMELA_BASE}/search`,
            },
            body: new URLSearchParams({ term: query }).toString(),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const html = await response.text();
        if (!html || !html.includes('srch-result')) throw new Error('unrecognised response');

        const results = parseShamelaResults(html, limit);
        searchCache.set(query, { at: Date.now(), results });
        if (searchCache.size > CACHE_MAX) {
            searchCache.delete(searchCache.keys().next().value);
        }
        return { ok: true, results, query, searchUrl };
    } catch (error) {
        // Expected on Cloudflare challenges / downtime — answer without Shamela.
        logger.warn(`Shamela search failed for "${query.slice(0, 40)}": ${error.message || error}`);
        return { ok: false, results: [], query, searchUrl };
    }
}

export default { shamelaEnabled, shamelaSearchUrl, searchShamela, parseShamelaResults };
