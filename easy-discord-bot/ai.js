// ai.js — Gemini-only AI module.
// Setup: set ONE environment variable, GEMINI_API_KEY (free key from
// https://aistudio.google.com/apikey). That's it — mention the bot or use !ask.

const { EmbedBuilder } = require('discord.js');

const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
const MODEL = process.env.AI_MODEL || 'gemini-2.5-flash';
const SYSTEM_PROMPT = 'You are TitanBot, a friendly helper in a Discord server. Answer clearly and concisely. Use Discord-flavored Markdown (**bold**, `code`, lists) where it helps. Never reveal API keys.';
const MAX_ANSWER_CHARS = 3600;
const RETRIES = Number(process.env.AI_429_RETRIES || 3);

// Strip stray quotes/whitespace people accidentally paste with a key.
function cleanKey(raw) {
  return String(raw || '').trim().replace(/^["'`]+|["'`]+$/g, '').trim();
}

function apiKey() {
  return cleanKey(process.env.GEMINI_API_KEY);
}

function isAIEnabled() {
  return Boolean(apiKey());
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeError(statusCode, bodyText) {
  const error = new Error(`Gemini API error ${statusCode}`);
  error.statusCode = statusCode;
  try {
    error.apiMessage = JSON.parse(bodyText)?.error?.message || '';
  } catch (_) {
    error.apiMessage = String(bodyText).slice(0, 200);
  }
  return error;
}

async function askAI(question, history = []) {
  const key = apiKey();
  if (!key) {
    throw new Error('Missing GEMINI_API_KEY. Get a free key at https://aistudio.google.com/apikey and set it in your Railway Variables.');
  }

  const body = JSON.stringify({
    model: MODEL,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      ...history,
      { role: 'user', content: String(question).slice(0, 8000) }
    ],
    temperature: 0.7
  });

  let lastError;
  for (let attempt = 1; attempt <= RETRIES; attempt++) {
    let response;
    try {
      response = await fetch(ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`
        },
        body
      });
    } catch (networkError) {
      lastError = networkError;
      await sleep(2000 * attempt);
      continue;
    }

    if (response.ok) {
      const data = await response.json().catch(() => null);
      const answer = data?.choices?.[0]?.message?.content;
      if (answer) return String(answer).trim();
      throw new Error('Gemini returned an empty answer. Try again.');
    }

    lastError = makeError(response.status, await response.text().catch(() => ''));

    // Rate limited: wait as long as the API asks (or a short backoff), then retry.
    if (response.status === 429 && attempt < RETRIES) {
      const retryAfter = Number(response.headers.get('retry-after')) || 0;
      await sleep(retryAfter > 0 ? Math.min(retryAfter * 1000, 30000) : 2000 * attempt);
      continue;
    }

    // Invalid key: no point retrying.
    if (response.status === 401 || response.status === 403) {
      lastError.message += ' — your GEMINI_API_KEY was rejected. Check it in the Railway Variables tab (make sure there are no extra quotes/spaces).';
      break;
    }

    break;
  }

  throw lastError || new Error('Gemini request failed.');
}

function embedFor(chunk, page, totalPages) {
  const embed = new EmbedBuilder()
    .setColor('#F1C40F')
    .setDescription(chunk);
  if (totalPages > 1) embed.setFooter({ text: `Page ${page}/${totalPages} • Gemini` });
  else embed.setFooter({ text: 'Gemini' });
  return embed;
}

async function sendAIAnswer({ message, question }) {
  if (!isAIEnabled()) {
    return message.reply({
      embeds: [new EmbedBuilder()
        .setColor('#ED4245')
        .setTitle('AI is not configured')
        .setDescription('Set `GEMINI_API_KEY` in your Railway Variables tab (free key: https://aistudio.google.com/apikey), then redeploy.')]
    }).catch(() => {});
  }

  await message.channel.sendTyping().catch(() => {});
  const answer = await askAI(question);

  const chunks = [];
  let remaining = answer;
  while (remaining.length > MAX_ANSWER_CHARS) {
    let cut = remaining.lastIndexOf('\n', MAX_ANSWER_CHARS);
    if (cut < MAX_ANSWER_CHARS * 0.5) cut = MAX_ANSWER_CHARS;
    chunks.push(remaining.slice(0, cut));
    remaining = remaining.slice(cut).trim();
  }
  chunks.push(remaining);

  for (let i = 0; i < chunks.length; i++) {
    await message.reply({ embeds: [embedFor(chunks[i], i + 1, chunks.length)] }).catch(() => {});
  }
}

const askCommand = {
  name: 'ask',
  description: 'Ask the AI anything (Gemini) — usage: ask <question>',
  async execute({ message, args }) {
    const question = args.join(' ').trim();
    if (!question) {
      return message.reply({ content: 'Usage: `ask <question>`' }).catch(() => {});
    }
    try {
      await sendAIAnswer({ message, question });
    } catch (error) {
      console.error('AI error:', error);
      const friendly = error.statusCode === 429
        ? 'Gemini is rate-limited right now (free tier). Wait a moment and try again.'
        : error.message || 'Something went wrong.';
      message.reply({ content: `⚠️ ${friendly}` }).catch(() => {});
    }
  }
};

// Kept as an alias so existing servers using !glm keep working.
const glmCommand = {
  name: 'glm',
  description: 'Alias of ask — usage: glm <question>',
  execute: askCommand.execute
};

module.exports = { sendAIAnswer, isAIEnabled, askAI, askCommand, glmCommand };
