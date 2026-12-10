/**
 * TitanBot AI answers — gold-accented, paginated embeds with citations.
 *
 * Style: dark embed with a gold edge, bold key phrases, blockquotes for
 * sourced quotes, a "Citations" page with numbered links, a footer
 * disclaimer, and ⬅️ / ➡️ page buttons.
 *
 * Works with any OpenAI-compatible chat API:
 *   Gemini (Google), GLM (Z.ai), OpenAI, Groq, OpenRouter, DeepSeek, ...
 *
 * Google Gemini is the easiest free option: paste your Gemini key (from
 * aistudio.google.com, starts with "AIza") into Railway → Variables as
 * GEMINI_API_KEY and restart. Model gemini-2.5-flash and Google's
 * OpenAI-compatible endpoint are picked automatically.
 *
 * GLM (Z.ai) works the same way: paste GLM_API_KEY and the GLM endpoint
 * (international api.z.ai and open.bigmodel.cn are tried in turn until the
 * key is accepted) and model (glm-5.3-flash) are picked automatically.
 * The !glm command is a shortcut for !ask wired to the same engine.
 *
 * Configuration (all optional except a key):
 *   GEMINI_API_KEY    Google Gemini API key (GOOGLE_API_KEY also works)
 *   GLM_API_KEY       GLM (Z.ai / Zhipu) API key — used automatically
 *                     (GLM_KEY, ZHIPU_API_KEY and ZHIPU_KEY also work)
 *   AI_API_KEY        any OpenAI-compatible API key (a Zhipu-style key
 *                     "<id>.<secret>" routes to GLM and an "AIza..." key
 *                     routes to Gemini automatically; OPENAI_API_KEY is
 *                     accepted as a last-resort alias)
 *   AI_PROVIDER       force provider when several keys exist ('gemini', 'glm', 'openai')
 *   AI_BASE_URL       default: Gemini/GLM endpoints when those are used,
 *                     otherwise https://api.openai.com/v1
 *   AI_MODEL          default: gemini-2.5-flash (Gemini), glm-5.3-flash (GLM)
 *                     or gpt-4o-mini
 *                     GLM alternatives: glm-5.4, glm-5.3, glm-5.2,
 *                     glm-5-turbo, glm-4-flash (bigmodel.cn free tier)
 *   AI_MAX_TOKENS     default 1200
 *   AI_TIMEOUT_MS     default 60000
 *   AI_COOLDOWN_MS    default 4000 (per user)
 *   AI_ON_MENTION     default true — answer when the bot is @mentioned
 *   AI_SYSTEM_PROMPT  custom answer style/persona (defaults below)
 */

const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType } = require('discord.js');

const GOLD = '#F1C40F';
const RED = '#ED4245';
const PAGE_CHAR_LIMIT = 3600;
const COLLECTOR_MS = 5 * 60 * 1000;

// GLM is served from two OpenAI-compatible platforms; both accept the
// "<id>.<secret>" Zhipu-style keys. They are tried in turn until the key
// is accepted, and the working one is remembered for later requests.
const GLM_ENDPOINTS = [
  'https://api.z.ai/api/paas/v4',
  'https://open.bigmodel.cn/api/paas/v4'
];
const GLM_DEFAULT_MODEL = 'glm-5.3-flash';

let glmEndpointIndex = null; // memoized after the first successful request

const DEFAULT_SYSTEM_PROMPT = [
  'You are TitanBot, the server\'s AI assistant. Give accurate, well-structured answers.',
  '',
  'Formatting rules (your answer is posted inside a Discord embed):',
  '- Open with the direct answer in one or two sentences.',
  '- Use short paragraphs (2-4 sentences). Never use markdown headings (#, ##).',
  '- Bold the key phrases with **double asterisks** so the answer is easy to scan.',
  '- Put important quotes (verses, hadith, laws, documentation) in a blockquote paragraph starting with "> ".',
  '- Keep a neutral, respectful tone. Never invent quotes, names, numbers or URLs.',
  '',
  'Sources:',
  '- When you rely on a source, mention it inline like (Source: Ash-Sharh al-Mumti\', 13/182).',
  '- End the reply with a citations block formatted EXACTLY like this:',
  '**Citations**',
  '[1] Site or book name – https://example.com/source',
  '[2] Site or book name – https://example.com/source',
  '- One entry per line, real URLs only. If there are no sources, omit the citations block entirely.'
].join('\n');

const lastAsk = new Map(); // userId -> timestamp, simple anti-spam cooldown

// Keys are pasted by hand into Railway Variables or .env — tolerate the usual
// paste accidents (surrounding quotes, stray spaces, embedded newlines)
// before the key is ever sent, since those all produce a 401 "invalid key".
function cleanKey(raw) {
  let key = String(raw ?? '').replace(/\s+/g, ''); // strip spaces AND newlines
  // strip one layer of symmetric surrounding quotes ("key", 'key', `key`)
  const quoted = key.match(/^(["'`])(.*)\1$/);
  if (quoted) key = quoted[2];
  return key;
}

function glmKey() {
  return cleanKey(process.env.GLM_API_KEY || process.env.ZHIPU_API_KEY || process.env.GLM_KEY || process.env.ZHIPU_KEY || '');
}

// Google Gemini: GEMINI_API_KEY (GOOGLE_API_KEY also works). Gemini keys
// start with "AIza..." and are served through Google's OpenAI-compatible
// endpoint, so they ride the same chat/completions code path.
function geminiKey() {
  return cleanKey(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '');
}

const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai';
const GEMINI_DEFAULT_MODEL = 'gemini-2.5-flash';

// Zhipu (GLM) keys look like "<32-hex id>.<secret>", unlike OpenAI's "sk-...".
function looksLikeGlmKey(key) {
  return /^[0-9a-f]{16,}\./i.test(String(key || ''));
}

function isGlmProvider() {
  const forced = (process.env.AI_PROVIDER || '').trim().toLowerCase();
  if (forced === 'glm') return true;
  if (forced) return false;
  if (process.env.AI_BASE_URL && !process.env.AI_BASE_URL.includes('bigmodel') && !process.env.AI_BASE_URL.includes('z.ai')) return false;
  if (glmKey() && !cleanKey(process.env.AI_API_KEY)) return true;
  return looksLikeGlmKey(cleanKey(process.env.AI_API_KEY || process.env.OPENAI_API_KEY || ''));
}

function isGeminiProvider() {
  const forced = (process.env.AI_PROVIDER || '').trim().toLowerCase();
  if (forced === 'gemini' || forced === 'google') return true;
  if (forced) return false;
  if (process.env.AI_BASE_URL && !process.env.AI_BASE_URL.includes('generativelanguage')) return false;
  if (geminiKey()) return true;
  return cleanKey(process.env.AI_API_KEY || '').startsWith('AIza');
}

function aiConfig() {
  const isGemini = isGeminiProvider();
  const isGlm = !isGemini && isGlmProvider();
  const apiKey = isGemini
    ? (geminiKey() || cleanKey(process.env.AI_API_KEY))
    : cleanKey(process.env.AI_API_KEY) || glmKey() || cleanKey(process.env.OPENAI_API_KEY) || '';
  return {
    apiKey,
    provider: isGemini ? 'gemini' : (isGlm ? 'glm' : 'openai-compatible'),
    baseUrl: (process.env.AI_BASE_URL || (isGemini ? GEMINI_BASE_URL : (isGlm ? GLM_ENDPOINTS[0] : 'https://api.openai.com/v1'))).replace(/\/+$/, ''),
    model: process.env.AI_MODEL || (isGemini ? GEMINI_DEFAULT_MODEL : (isGlm ? GLM_DEFAULT_MODEL : 'gpt-4o-mini')),
    systemPrompt: process.env.AI_SYSTEM_PROMPT || DEFAULT_SYSTEM_PROMPT,
    maxTokens: Number(process.env.AI_MAX_TOKENS || 1200),
    timeoutMs: Number(process.env.AI_TIMEOUT_MS || 60000),
    cooldownMs: Number(process.env.AI_COOLDOWN_MS || 4000)
  };
}

function isAIEnabled() {
  return Boolean(geminiKey() || process.env.AI_API_KEY || glmKey() || process.env.OPENAI_API_KEY);
}

// Base URLs to try for this config. A GLM key without an explicit
// AI_BASE_URL is tried against both known GLM platforms.
function baseUrlsFor(cfg) {
  if (process.env.AI_BASE_URL || cfg.provider !== 'glm') return [cfg.baseUrl];
  if (glmEndpointIndex !== null) return [GLM_ENDPOINTS[glmEndpointIndex]];
  return GLM_ENDPOINTS.slice();
}

async function requestChat(baseUrl, cfg, question, sendThinking) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
  try {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`
      },
      body: JSON.stringify({
        model: cfg.model,
        max_tokens: cfg.maxTokens,
        // GLM 4.5+/5.x think by default; a Discord bot wants fast, direct
        // answers, and reasoning tokens would silently eat the budget.
        ...(sendThinking ? { thinking: { type: 'disabled' } } : {}),
        messages: [
          { role: 'system', content: cfg.systemPrompt },
          { role: 'user', content: question }
        ]
      })
    });

    if (!response.ok) {
      let detail = '';
      try {
        const body = await response.json();
        detail = body?.error?.message || JSON.stringify(body).slice(0, 300);
      } catch (_) { /* keep empty */ }
      const error = new Error(`API returned ${response.status}${detail ? `: ${detail}` : ''}`);
      error.statusCode = response.status;
      // Honor the server's Retry-After (seconds or a date) for 429s.
      if (response.status === 429) {
        const retryAfter = response.headers.get('retry-after');
        const seconds = retryAfter && !Number.isNaN(Number(retryAfter))
          ? Number(retryAfter)
          : retryAfter ? Math.max(0, (new Date(retryAfter).getTime() - Date.now()) / 1000) : null;
        error.retryAfterMs = seconds === null ? null : Math.min(60000, Math.max(500, seconds * 1000));
      }
      throw error;
    }

    const data = await response.json();
    return data?.choices?.[0]?.message?.content?.trim() || '';
  } finally {
    clearTimeout(timer);
  }
}

async function askAI(question) {
  const cfg = aiConfig();
  if (!cfg.apiKey) {
    throw new Error('No AI key set. Add GLM_API_KEY (or AI_API_KEY) to your .env file (local) or to Variables on Railway, then restart.');
  }
  if (typeof fetch !== 'function') {
    throw new Error('This Node.js version has no fetch(). Deploy on Node 18+.');
  }

  // GLM 4.5+/5.x models accept a "thinking" toggle; older ones do not.
  const useThinkingToggle = /glm-(4\.5|4\.6|5)/.test(cfg.model);

  const urls = baseUrlsFor(cfg);
  let lastError = null;
  // 429 = rate limited: pause (server's Retry-After, or short backoff) and
  // retry a few times instead of failing the user's question outright.
  const MAX_429_RETRIES = Number(process.env.AI_429_RETRIES || 3);
  let fourTwoNines = 0;
  for (let i = 0; i < urls.length; i += 1) {
    for (const withThinking of (useThinkingToggle ? [true, false] : [false])) {
      try {
        let answer = null;
        for (;;) {
          try {
            answer = await requestChat(urls[i], cfg, question, withThinking);
            break;
          } catch (rateError) {
            if (rateError.statusCode === 429 && fourTwoNines < MAX_429_RETRIES) {
              fourTwoNines += 1;
              const waitMs = rateError.retryAfterMs ?? 2000 * fourTwoNines;
              console.warn(`AI rate limited (429); retry ${fourTwoNines}/${MAX_429_RETRIES} in ${waitMs}ms`);
              await new Promise((resolve) => setTimeout(resolve, waitMs));
              continue;
            }
            throw rateError;
          }
        }
        if (cfg.provider === 'glm' && !process.env.AI_BASE_URL) glmEndpointIndex = i;
        return answer;
      } catch (error) {
        lastError = error;
        // A 400 can mean this GLM platform rejects the "thinking" toggle —
        // retry once without it before giving up on this endpoint.
        if (withThinking && error.statusCode === 400) continue;
        // 401/403 = wrong platform for this key, 404 = wrong endpoint path —
        // worth trying the next GLM endpoint. Other errors (5xx, model
        // errors, timeouts) are real and should surface immediately.
        const retryable = [401, 403, 404].includes(error.statusCode);
        if (!retryable) throw error;
        break;
      }
    }
  }
  // Both platforms rejected the key, or a single configured endpoint did.
  // Turn the bare "API returned 401" into a diagnosis the user can act on.
  if ([401, 403].includes(lastError?.statusCode)) {
    const shown = cleanKey(cfg.apiKey);
    const masked = shown ? `${shown.slice(0, 6)}…${shown.slice(-4)} (len ${shown.length})` : '(empty)';
    const platHint = shown && !looksLikeGlmKey(shown) && !shown.startsWith('sk-')
      ? '\n• The key does not look like a GLM key (expected `<hex-id>.<secret>`) — is it from another provider?'
      : '';
    const err = new Error(
      `The API rejected the key (401). Sent key: ${masked}` +
      `\n• GLM has TWO platforms with SEPARATE keys: z.ai (GLM_API_KEY from z.ai) and bigmodel.cn (ZHIPU_API_KEY from bigmodel.cn). A key from one does NOT work on the other.` +
      `${platHint}` +
      `\n• Check for extra quotes, spaces, or a half-pasted key in Railway → Variables (GLM_API_KEY), then restart.`
    );
    err.statusCode = lastError.statusCode;
    throw err;
  }
  throw lastError;
}

function splitAnswerAndCitations(text) {
  const lines = text.split('\n');
  let splitAt = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (/^\s*(?:\*\*)?\s*citations\s*:?\s*(?:\*\*)?\s*$/i.test(lines[i])) {
      splitAt = i;
      break;
    }
  }
  if (splitAt === -1) return { answer: text.trim(), citationLines: [] };
  return {
    answer: lines.slice(0, splitAt).join('\n').replace(/\n+$/, '').trim(),
    citationLines: lines.slice(splitAt + 1).map((line) => line.trim()).filter(Boolean)
  };
}

function formatCitations(citationLines) {
  const formatted = [];
  for (const line of citationLines) {
    const match = line.match(/^\[?(\d+)\]?\s*[-–—:.]?\s*(.*)$/);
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

// Returns the index of the opening '[' if `cut` falls inside a markdown
// link [label](url), otherwise -1.
function cutInsideLink(text, cut) {
  const open = text.lastIndexOf('[', cut);
  if (open === -1) return -1;
  const mid = text.indexOf(']', open);
  if (mid === -1 || mid >= cut) return open; // cut inside the link label
  if (text[mid + 1] === '(') {
    const close = text.indexOf(')', mid);
    if (close !== -1 && close >= cut) return open; // cut inside the URL
  }
  return -1;
}

// Choose a safe place to cut `text` at or before `limit` (sentence, line,
// space — and never inside a markdown link).
function findSafeCut(text, limit) {
  let cut = -1;
  const sentence = Math.max(
    text.lastIndexOf('. ', limit),
    text.lastIndexOf('! ', limit),
    text.lastIndexOf('? ', limit)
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

function chunkText(text, limit = PAGE_CHAR_LIMIT) {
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

  for (let block of blocks) {
    if (block.length <= limit) {
      appendBlock(block);
      continue;
    }
    // Oversized block: flush pending text first (keeps order), then split safely.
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

function buildPages(answer, citationLines) {
  const pages = chunkText(answer).map((description) => ({ title: null, description }));
  const citations = citationLines.length ? formatCitations(citationLines) : '';
  if (!citations) return pages;

  const last = pages[pages.length - 1];
  if (last.description.length + citations.length + 32 <= PAGE_CHAR_LIMIT) {
    last.description = `${last.description}\n\n**Citations**\n\n${citations}`;
  } else {
    // Pack citations page(s) entry by entry so links never get split.
    const entries = citations.split('\n\n');
    let pageText = '';
    for (const entry of entries) {
      if (pageText && pageText.length + entry.length + 2 > PAGE_CHAR_LIMIT) {
        pages.push({ title: 'Citations', description: pageText });
        pageText = entry;
      } else {
        pageText = pageText ? `${pageText}\n\n${entry}` : entry;
      }
    }
    if (pageText) pages.push({ title: 'Citations', description: pageText });
  }
  return pages;
}

function renderPage(pages, index) {
  const page = pages[index];
  const embed = new EmbedBuilder()
    .setColor(GOLD)
    .setFooter({
      text: `The server's AI assistant · AI is, of course, AI, and thus can make mistakes · Page ${index + 1} of ${pages.length}`
    });
  if (page.title) embed.setTitle(page.title);
  return embed.setDescription(page.description);
}

function buildNavRow(total, index) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('titan_ai_prev')
      .setStyle(ButtonStyle.Primary)
      .setEmoji('⬅️')
      .setDisabled(index <= 0),
    new ButtonBuilder()
      .setCustomId('titan_ai_next')
      .setStyle(ButtonStyle.Primary)
      .setEmoji('➡️')
      .setDisabled(index >= total - 1)
  );
}

async function sendAIAnswer({ message, question }) {
  const cfg = aiConfig();

  if (!cfg.apiKey) {
    return message.reply({
      embeds: [new EmbedBuilder()
        .setColor(GOLD)
        .setTitle('AI is not configured yet')
        .setDescription([
          'Add one of these keys and restart the bot:',
          '',
          '**Google Gemini — free tier**',
          '```env',
          'GEMINI_API_KEY=your-gemini-key',
          '```',
          '→ Get a free key at aistudio.google.com (keys start with "AIza").',
          'Model **gemini-2.5-flash** is used automatically (change with AI_MODEL).',
          '',
          '**GLM (Z.ai)**',
          '```env',
          'GLM_API_KEY=your-glm-key',
          '```',
          '→ Model **glm-5.3-flash** is used automatically (needs balance on the GLM account).',
          '',
          '**Any OpenAI-compatible API**',
          '```env',
          'AI_API_KEY=your-key',
          'AI_BASE_URL=https://api.openai.com/v1',
          'AI_MODEL=gpt-4o-mini',
          '```',
          '',
          '**Where:** Railway → your service → **Variables** (or `.env` locally).'
        ].join('\n'))
      ]
    }).catch(() => {});
  }

  const now = Date.now();
  const previous = lastAsk.get(message.author.id) || 0;
  if (now - previous < cfg.cooldownMs) {
    return message.reply({ content: 'Easy there — ask again in a few seconds.' }).catch(() => {});
  }
  lastAsk.set(message.author.id, now);

  const questionLabel = question.length > 150 ? `${question.slice(0, 150)}…` : question;
  const thinking = await message.reply({
    embeds: [new EmbedBuilder().setColor(GOLD).setDescription(`🤔 Thinking about **${questionLabel}**…`)]
  }).catch(() => null);
  if (!thinking) return;

  try {
    const raw = await askAI(question);
    if (!raw) throw new Error('The AI returned an empty answer.');

    const { answer, citationLines } = splitAnswerAndCitations(raw);
    const pages = buildPages(answer, citationLines);
    if (!pages.length) throw new Error('The AI returned an empty answer.');

    let index = 0;
    const components = pages.length > 1 ? [buildNavRow(pages.length, index)] : [];
    const sent = await thinking.edit({ embeds: [renderPage(pages, index)], components }).catch(() => null);
    if (!sent || pages.length === 1) return;

    const collector = sent.createMessageComponentCollector({ componentType: ComponentType.Button, time: COLLECTOR_MS });
    collector.on('collect', async (interaction) => {
      if (interaction.customId === 'titan_ai_prev') index = Math.max(0, index - 1);
      else if (interaction.customId === 'titan_ai_next') index = Math.min(pages.length - 1, index + 1);
      await interaction.update({ embeds: [renderPage(pages, index)], components: [buildNavRow(pages.length, index)] }).catch(() => {});
    });
    collector.on('end', () => {
      sent.edit({ components: [] }).catch(() => {});
    });
  } catch (error) {
    const detail = String(error.message || error).slice(0, 800);
    await thinking.edit({
      embeds: [new EmbedBuilder().setColor(RED).setTitle('AI request failed').setDescription(`\`\`\`\n${detail}\n\`\`\``)],
      components: []
    }).catch(() => {});
  }
}

const askCommand = {
  name: 'ask',
  description: 'Ask the AI a question (usage: ask <question>)',
  async execute({ message, args }) {
    const question = args.join(' ').trim();
    if (!question) {
      return message.reply({ content: 'Usage: **ask <question>** — or just @mention me.' }).catch(() => {});
    }
    await sendAIAnswer({ message, question });
  }
};

// !glm — the same gold-embed answers, named after the GLM (Z.ai) model family.
const glmCommand = {
  name: 'glm',
  description: 'Ask GLM (Z.ai) a question (usage: glm <question>)',
  async execute({ message, args }) {
    const question = args.join(' ').trim();
    if (!question) {
      return message.reply({ content: 'Usage: **glm <question>** — or just @mention me.' }).catch(() => {});
    }
    await sendAIAnswer({ message, question });
  }
};

module.exports = { sendAIAnswer, isAIEnabled, askAI, askCommand, glmCommand };
