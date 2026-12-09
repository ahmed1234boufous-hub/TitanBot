/**
 * TitanBot AI answers — gold-accented, paginated embeds with citations.
 *
 * Style: dark embed with a gold edge, bold key phrases, blockquotes for
 * sourced quotes, a "Citations" page with numbered links, a footer
 * disclaimer, and ⬅️ / ➡️ page buttons.
 *
 * Works with any OpenAI-compatible chat API:
 *   OpenAI, Groq, OpenRouter, DeepSeek, local LLM gateways, ...
 *
 * Configuration (all optional except AI_API_KEY):
 *   AI_API_KEY        API key (put it in .env locally, or Railway → Variables)
 *   AI_BASE_URL       default https://api.openai.com/v1
 *   AI_MODEL          default gpt-4o-mini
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

function aiConfig() {
  return {
    apiKey: process.env.AI_API_KEY || '',
    baseUrl: (process.env.AI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
    model: process.env.AI_MODEL || 'gpt-4o-mini',
    systemPrompt: process.env.AI_SYSTEM_PROMPT || DEFAULT_SYSTEM_PROMPT,
    maxTokens: Number(process.env.AI_MAX_TOKENS || 1200),
    timeoutMs: Number(process.env.AI_TIMEOUT_MS || 60000),
    cooldownMs: Number(process.env.AI_COOLDOWN_MS || 4000)
  };
}

function isAIEnabled() {
  return Boolean(process.env.AI_API_KEY);
}

async function askAI(question) {
  const cfg = aiConfig();
  if (!cfg.apiKey) {
    throw new Error('AI_API_KEY is not set. Add it to your .env file (local) or to Variables on Railway, then restart.');
  }
  if (typeof fetch !== 'function') {
    throw new Error('This Node.js version has no fetch(). Deploy on Node 18+.');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
  try {
    const response = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`
      },
      body: JSON.stringify({
        model: cfg.model,
        max_tokens: cfg.maxTokens,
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
      throw new Error(`API returned ${response.status}${detail ? `: ${detail}` : ''}`);
    }

    const data = await response.json();
    return data?.choices?.[0]?.message?.content?.trim() || '';
  } finally {
    clearTimeout(timer);
  }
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

async function sendAIAnswer({ message, question }) {
  const cfg = aiConfig();

  if (!cfg.apiKey) {
    return message.reply({
      embeds: [new EmbedBuilder()
        .setColor(GOLD)
        .setTitle('AI is not configured yet')
        .setDescription([
          'Add these keys and restart the bot:',
          '',
          '**Locally** → in the `.env` file next to `index.js`:',
          '```env',
          'AI_API_KEY=your-key-here',
          'AI_BASE_URL=https://api.openai.com/v1',
          'AI_MODEL=gpt-4o-mini',
          '```',
          '**Railway** → your bot service → **Variables** → same names.'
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

module.exports = { sendAIAnswer, isAIEnabled, askAI, askCommand };
