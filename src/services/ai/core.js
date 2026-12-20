// core.js — the answering engine (part 4/7 of the AI overhaul).
//
// Pipeline per question:
//   cache hit? ──────────────────────────────────────► instant answer
//   else:
//     Shamela grounding ┐ both run in parallel; the first provider attempt
//     triage (minors)   ┘ launches as soon as they are back
//     routing order (verdict × complexity × importance × needsWeb)
//     hedged race: the first usable provider launches at t=0; when nothing
//       has painted after routing.hedgeDelayMs the next provider launches
//       in parallel (up to routing.maxConcurrentAttempts). The first stream
//       to show visible text WINS and every other attempt is aborted via
//       its AbortSignal. A winner that dies mid-stream hands the baton
//       back and the race continues with the remaining providers.
//     streaming paint: the winner's text is throttled into the card while
//       it is still being generated (latency.editIntervalMs /
//       latency.minEditDeltaChars).
//     minors as last resort: when every major provider failed, a configured
//       minor model may answer (routing.minorsAnswerAsLastResort) — its
//       dashboard label is used as the "Powered by …" company name.
//
// Speed rules (what makes this feel fast):
//   * triage NEVER gates the first attempt — the first provider starts at
//     t=0 and triage only refines the rest of the chain (its verdict is
//     capped at hedgeDelayMs; a slow triage degrades to defaults);
//   * deterministic failures (401/402/403) put a provider on a cooldown —
//     the race skips it instead of waiting for its timeout (providers.js);
//   * repeat questions are served from the answer cache (latency.cache*).
//
// core.js is deliberately Discord-free: it returns answer packages plus
// ready-to-paint CV2 payloads. aiService.js owns the actual message
// editing, and the /ai-dashboard web editor (web/aiDashboard.js) shows the
// stats exported here.

import { logger } from '../../utils/logger.js';
import { getAISettings, effectiveMinorConfig } from './settings.js';
import { triageQuestion, askMinorAnswer } from './triage.js';
import { attemptProvider, isProviderUsable, providerLabel } from './providers.js';
import { searchShamela, shamelaEnabled } from '../shamelaService.js';
import { buildWaitingPayload, buildStreamingPayload } from './render.js';

// Same wording as providers.js (kept local because providers.js does not
// export it); applied to attempts for low-importance questions.
const BREVITY_INSTRUCTION = 'Answer CONCISELY this time: the direct answer plus only the essential explanation — a few sentences, no long development.';

const SHAMELA_RESULT_LIMIT = Number(process.env.AI_SHAMELA_RESULTS || 4);

// ---------------------------------------------------------------- stats

const coreStats = {
    calls: 0,
    cacheHits: 0,
    attempts: 0,
    paintedRaces: 0,
    failures: 0,
    lastError: null,
    lastErrorAt: null,
    totalMs: 0,
};

export function getCoreStats() {
    return {
        ...coreStats,
        avgMs: coreStats.calls ? Math.round(coreStats.totalMs / coreStats.calls) : 0,
        cacheEntries: answerCache.size,
    };
}

// ---------------------------------------------------------------- cache

const answerCache = new Map(); // key → { pkg, at }

function cacheKeyOf(question) {
    return String(question || '').trim().toLowerCase().slice(0, 1000);
}

function cacheGet(key, settings) {
    if (!settings.latency.cacheEnabled || !settings.latency.cacheTtlMinutes) return null;
    const hit = answerCache.get(key);
    if (!hit) return null;
    if (Date.now() - hit.at > settings.latency.cacheTtlMinutes * 60 * 1000) {
        answerCache.delete(key);
        return null;
    }
    return hit.pkg;
}

function cacheSet(key, pkg, settings) {
    if (!settings.latency.cacheEnabled || !settings.latency.cacheTtlMinutes) return;
    answerCache.set(key, { pkg, at: Date.now() });
    const cap = Math.max(1, settings.latency.cacheMaxEntries || 50);
    while (answerCache.size > cap) answerCache.delete(answerCache.keys().next().value);
}

// ---------------------------------------------------------------- grounding

/** Same context block format the old aiService.js used. */
function shamelaContextBlock(search) {
    if (!search?.ok || !search.results?.length) return '';
    const entries = search.results.map((r, i) => {
        const meta = [r.author, r.ref].filter(Boolean).join(', ');
        return [
            `[${i + 1}] ${r.title}${meta ? ` — ${meta}` : ''}`,
            `URL: ${r.url}`,
            r.snippet,
        ].filter(Boolean).join('\n');
    });
    return [
        '[Al-Maktaba Al-Shamela (shamela.ws) search results for "' + String(search.query).replace(/["\\]/g, '') + '"]',
        'Use these real book passages as your primary sources when they relate to the question. Cite the book and page inline, and include the URLs in the citations block.',
        '---',
        entries.join('\n---\n'),
        '---',
    ].join('\n');
}

function buildPrompt(question, search) {
    const text = String(question || '');
    const context = shamelaContextBlock(search);
    return context ? `${text}\n\n${context}` : text;
}

// ---------------------------------------------------------------- routing

/**
 * Which major providers to try, in order, for this verdict. Company slots
 * (settings.providers) decide enabled/label/model/timeout; isProviderUsable
 * additionally filters by key presence and availability cooldowns.
 */
export function routingOrder(verdict, settings, hasAttachments) {
    const r = settings.routing;
    const importance = Number(verdict?.importance) || settings.importance.base || 3;
    const low = importance <= settings.importance.lowThreshold;
    const high = importance >= settings.importance.highThreshold;

    if (hasAttachments) return r.attachmentOrder.slice();

    if (verdict?.needsWeb && r.webFirst) {
        // Live-web questions keep the historical ChatGPT-browser-first
        // behavior (it is the only provider that can actually browse).
        return ['chatgpt', ...r.defaultOrder];
    }

    let order;
    if (low && settings.importance.lowPreferFast) order = r.simpleOrder;
    else if (high && settings.importance.highPreferBest) order = r.complexOrder;
    else if (verdict?.complexity === 'simple') order = r.simpleOrder;
    else if (verdict?.complexity === 'complex') order = r.complexOrder;
    else order = r.defaultOrder;

    const recommended = verdict?.recommended && verdict.recommended !== 'chatgpt' ? verdict.recommended : null;
    if (recommended) order = [recommended, ...order.filter((id) => id !== recommended)];
    return order;
}

function syntheticVerdict(settings) {
    return {
        complexity: 'medium',
        needsWeb: false,
        importance: settings.importance.base || 3,
        notice: '',
        recommended: null,
        source: 'triage-timeout',
    };
}

function pickNotice(verdict, settings) {
    const importance = Number(verdict?.importance) || 3;
    const low = importance <= settings.importance.lowThreshold;
    let notice = String(settings.notice?.staticNotice || '').trim();
    if (!notice && settings.notice?.enabled !== false) {
        notice = String(verdict?.notice || '').trim();
    }
    if (!notice && low) {
        notice = String(settings.notice?.lowImportanceNotice || '').trim();
    }
    return notice.slice(0, Math.max(20, settings.notice?.maxNoticeLength || 200));
}

// ---------------------------------------------------------------- race

/**
 * The hedged race. `painter` receives the provider-visible stream:
 *   onFirstPaint(id)      — the winner just painted (stop waiting phrases)
 *   onVisible(id, text)   — throttled progressive paint of the winner
 *   onWinnerLost(id)      — the winner died mid-stream (reset paint state)
 * Resolves { providerId, raw }; rejects with a combined error listing
 * every provider that was tried.
 */
function hedgeRace({ order, prompt, opts, settings, painter }) {
    return new Promise((resolve, reject) => {
        const queue = order.slice();
        const inflight = new Map(); // index → AbortController
        const abortedLosers = new Set();
        const failures = [];
        let winnerIndex = null;
        let settled = false;
        let nextIndex = 0;
        let hedgeTimer = null;

        const maxConcurrent = Math.min(5, Math.max(1, Number(settings.routing.maxConcurrentAttempts) || 3));
        const hedgeDelayMs = Math.max(500, Number(settings.routing.hedgeDelayMs) || 2500);
        // A webFirst ChatGPT head keeps its historical exclusive-first slot:
        // no hedge launches while it is the only in-flight attempt.
        const headExclusive = order[0] === 'chatgpt' && settings.routing.webFirst !== false;

        const stopTimer = () => {
            if (hedgeTimer) {
                clearInterval(hedgeTimer);
                hedgeTimer = null;
            }
        };

        const failAll = () => {
            if (settled) return;
            settled = true;
            stopTimer();
            for (const controller of inflight.values()) controller.abort();
            inflight.clear();
            const detail = failures
                .map((f) => `${providerLabel(f.id)}: ${f.message}`)
                .join(' | ') || 'No provider was available to answer.';
            const error = new Error(detail);
            error.statusCode = failures.find((f) => f.statusCode)?.statusCode;
            reject(error);
        };

        const maybeDone = () => {
            if (!settled && !inflight.size && !queue.length) failAll();
        };

        // Launch up to `count` new attempts (bounded by maxConcurrent).
        const launch = (count = 1) => {
            if (settled || winnerIndex !== null) return;
            let started = 0;
            while (started < count && inflight.size < maxConcurrent && queue.length) {
                const id = queue.shift();
                const myIndex = nextIndex++;
                const controller = new AbortController();
                inflight.set(myIndex, controller);
                coreStats.attempts += 1;
                started += 1;

                attemptProvider(id, prompt, {
                    ...opts,
                    signal: controller.signal,
                    onVisible: (visible) => {
                        if (settled) return;
                        // An EMPTY visible buffer (a thinking model still inside
                        // its reasoning block) must NOT win the race: it would
                        // abort healthy providers and then die itself. Only
                        // real visible text crowns a winner.
                        if (winnerIndex === null && !String(visible ?? '').trim()) return;
                        if (winnerIndex === null) {
                            winnerIndex = myIndex;
                            coreStats.paintedRaces += 1;
                            // Abort every other in-flight attempt — it lost.
                            const losers = [...inflight.keys()].filter((idx) => idx !== myIndex);
                            for (const idx of losers) {
                                abortedLosers.add(idx);
                                inflight.get(idx)?.abort();
                                inflight.delete(idx);
                            }
                            painter.onFirstPaint?.(id);
                        } else if (winnerIndex !== myIndex) {
                            return;
                        }
                        painter.onVisible?.(id, visible);
                    },
                }).then((result) => {
                    inflight.delete(myIndex);
                    if (settled) return;
                    if (winnerIndex === null || winnerIndex === myIndex) {
                        settled = true;
                        stopTimer();
                        for (const [idx, controller2] of inflight) {
                            abortedLosers.add(idx);
                            controller2.abort();
                        }
                        inflight.clear();
                        resolve({ providerId: id, raw: result.raw });
                    } else {
                        maybeDone();
                    }
                }).catch((error) => {
                    inflight.delete(myIndex);
                    if (settled) return;
                    if (abortedLosers.has(myIndex)) {
                        // Lost the race, not a provider failure — stay quiet.
                        maybeDone();
                        return;
                    }
                    if (winnerIndex === myIndex) {
                        // The winner died mid-stream — continue with the rest.
                        winnerIndex = null;
                        painter.onWinnerLost?.(id);
                    }
                    const message = String(error?.message || error).slice(0, 300);
                    failures.push({ id, message, statusCode: error?.statusCode });
                    logger.debug(`[ai-core] ${providerLabel(id)} attempt failed: ${message}`);
                    launch(1);
                    maybeDone();
                });
            }
            maybeDone();
        };

        hedgeTimer = setInterval(() => {
            if (settled || winnerIndex !== null) return;
            if (headExclusive && inflight.has(0)) return; // ChatGPT web head keeps exclusivity
            launch(1);
        }, hedgeDelayMs);

        launch(1); // first attempt at t=0
    });
}

// ---------------------------------------------------------------- engine

/**
 * Answer a question with the full pipeline.
 *
 * @param ctx {
 *   question, userId, username, roles: string[], channelName,
 *   hasAttachments: boolean,
 *   attachments: [{ mimeType, base64, url }]  // gemini vision only
 * }
 * @param hooks { onWaiting(payload), onStream(payload) } — Discord-side
 *        editing owned by aiService.js; core handles all timing.
 *
 * @returns {
 *   raw, providerId, providerLabel, shamela, notice, verdict,
 *   cached, durationMs
 * }
 */
export async function answerQuestion(ctx, hooks = {}) {
    const settings = await getAISettings();
    coreStats.calls += 1;
    const startedAt = Date.now();

    const question = String(ctx?.question || '').slice(0, 4000);
    const hasAttachments = Boolean(ctx?.attachments?.length);
    const key = cacheKeyOf(question);

    // Repeat questions (text only) are served from cache.
    if (!hasAttachments) {
        const cached = cacheGet(key, settings);
        if (cached) {
            coreStats.cacheHits += 1;
            return { ...cached, cached: true, durationMs: Date.now() - startedAt };
        }
    }

    // ---- waiting phrases (rotated until the first paint / the final) ----
    const phrases = settings.phrases?.length ? settings.phrases : ['…'];
    let phraseIndex = Math.floor(Math.random() * phrases.length);
    let waitingActive = true;
    const stopWaiting = () => { waitingActive = false; };
    hooks.onWaiting?.(buildWaitingPayload(settings, phrases[phraseIndex]));
    const phraseTimer = setInterval(() => {
        if (!waitingActive) return;
        phraseIndex = (phraseIndex + 1) % phrases.length;
        hooks.onWaiting?.(buildWaitingPayload(settings, phrases[phraseIndex]));
    }, Math.max(2000, settings.latency.phraseIntervalMs || 3500));

    // ---- streaming paint state (throttled) ----
    let lastPaintAt = 0;
    let lastPaintedLen = 0;
    const streamEnabled = settings.latency.streamEnabled !== false;
    const editIntervalMs = Math.max(900, settings.latency.editIntervalMs || 1500);
    const minDelta = Math.max(10, settings.latency.minEditDeltaChars || 60);
    const painter = {
        onFirstPaint: () => stopWaiting(),
        onVisible: (id, visible) => {
            if (!streamEnabled) return;
            const now = Date.now();
            if (now - lastPaintAt < editIntervalMs) return;
            if (visible.length - lastPaintedLen < minDelta) return;
            lastPaintAt = now;
            lastPaintedLen = visible.length;
            hooks.onStream?.(buildStreamingPayload(settings, visible));
        },
        onWinnerLost: () => {
            // The next winner must not be throttled against the dead partial.
            lastPaintAt = 0;
            lastPaintedLen = 0;
        },
    };

    try {
        // ---- grounding + triage in parallel ----
        const shamelaPromise = shamelaEnabled()
            ? searchShamela(question, { limit: SHAMELA_RESULT_LIMIT })
            : Promise.resolve(null);

        const hedgeDelayMs = Math.max(500, Number(settings.routing.hedgeDelayMs) || 2500);
        const verdict = await Promise.race([
            triageQuestion({
                question,
                username: ctx?.username,
                userId: ctx?.userId,
                roles: ctx?.roles || [],
                hasAttachments,
                channelName: ctx?.channelName,
            }),
            new Promise((resolve) => setTimeout(() => resolve(null), hedgeDelayMs)),
        ]) || syntheticVerdict(settings);

        const shamela = await shamelaPromise;
        const prompt = buildPrompt(question, shamela);

        // ---- routing ----
        let order = routingOrder(verdict, settings, hasAttachments)
            .filter((id) => isProviderUsable(id, settings));
        order = [...new Set(order)];

        let attemptOpts = {
            attachments: hasAttachments ? ctx.attachments : undefined,
        };
        if (!hasAttachments || !order.length) {
            // No usable vision provider (or a text question): route normally.
            const importance = Number(verdict.importance) || 3;
            const high = importance >= settings.importance.highThreshold;
            const low = importance <= settings.importance.lowThreshold;
            attemptOpts = {
                tokenBonus: high ? Math.max(0, settings.importance.highTokenBonus || 0) : 0,
                systemSuffix: (low && settings.importance.lowBrevityHint) ? BREVITY_INSTRUCTION : '',
            };
            if (!order.length) {
                order = routingOrder(verdict, settings, false)
                    .filter((id) => isProviderUsable(id, settings));
                order = [...new Set(order)];
            }
        }

        if (!order.length) {
            throw new Error('No AI provider is currently usable. Check the API keys in Railway → Variables (see /ask), then restart.');
        }

        // ---- the race ----
        let raceResult;
        try {
            raceResult = await hedgeRace({ order, prompt, opts: attemptOpts, settings, painter });
        } catch (raceError) {
            // Minors as last resort (their dashboard label becomes the
            // "Powered by …" company name — see buildAnswerPayload).
            if (settings.routing.minorsAnswerAsLastResort !== false) {
                for (let index = 0; index < 3; index += 1) {
                    const minor = effectiveMinorConfig(index, settings);
                    if (!minor.configured) continue;
                    try {
                        const raw = await askMinorAnswer(minor, prompt, 60000);
                        logger.warn(`[ai-core] every major provider failed — ${minor.label} answered as last resort`);
                        raceResult = { providerId: minor.label, raw };
                        break;
                    } catch (minorError) {
                        logger.debug(`[ai-core] minor ${minor.label} failed: ${minorError?.message || minorError}`);
                    }
                }
            }
            if (!raceResult) throw raceError;
        }

        // ---- package ----
        const pkg = {
            raw: raceResult.raw,
            providerId: raceResult.providerId,
            shamela,
            notice: pickNotice(verdict, settings),
            verdict,
            cached: false,
            durationMs: Date.now() - startedAt,
        };
        if (!hasAttachments && raceResult.raw) cacheSet(key, pkg, settings);
        coreStats.totalMs += pkg.durationMs;
        return pkg;
    } catch (error) {
        coreStats.failures += 1;
        coreStats.lastError = String(error?.message || error).slice(0, 300);
        coreStats.lastErrorAt = Date.now();
        throw error;
    } finally {
        stopWaiting();
        clearInterval(phraseTimer);
    }
}

export default { answerQuestion, routingOrder, getCoreStats };
