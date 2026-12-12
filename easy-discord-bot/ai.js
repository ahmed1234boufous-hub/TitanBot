/*
=========================================================
 TITANBOT AI — COMPLETE AI MODULE (FIXED & OPTIMIZED)
=========================================================
*/

const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  ChannelType
} = require('discord.js');

// =======================================================
// 1. CONFIGURATION
// =======================================================

const ENDPOINT =
  'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';

const MODEL =
  process.env.AI_MODEL || 'gemini-2.5-flash';

const MAX_ANSWER_CHARS = 3600; // Safe limit for Discord embed descriptions
const MAX_TOKENS = 8192;
const MAX_TOOL_ROUNDS = 6;
const RETRIES = Number(process.env.AI_429_RETRIES || 3);

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Memory cache to remember full answers for reply context
const answerCache = new Map(); 

function cleanKey(raw) {
  return String(raw || '').trim().replace(/^["'\`]+|["'\`]+$/g, '').trim();
}

function apiKey() { return cleanKey(process.env.GEMINI_API_KEY); }
function isAIEnabled() { return Boolean(apiKey()); }
function isShamelaEnabled() { return Boolean(cleanKey(process.env.SHAMELA_MCP_URL)); }

// =======================================================
// 2. AI SYSTEM PROMPT
// =======================================================

const SYSTEM_PROMPT = `
You are TITANBOT AI.
You are an advanced conversational, educational, research and intellectual assistant operating inside a Discord server.

YOUR PERSONALITY: Intelligent, Precise, Professional, Helpful, Analytical, Respectful, Clear.

GENERAL ANSWERING RULES:
1. Give detailed and comprehensive answers. Avoid unnecessarily short responses.
2. Explain complicated subjects step by step. Include definitions, context and examples.
3. Develop arguments rather than merely listing conclusions. Use headings and structured paragraphs.
4. Answer follow-up questions using the previous conversation context.
5. Never fabricate information. Distinguish facts, interpretations and opinions.

ANSWER LENGTH:
- Simple questions: answer directly.
- Normal/Academic/Complex questions: provide detailed explanations (aim for 800-1500 words when appropriate).
- Never artificially extend an answer. Use as much detail as the subject reasonably requires.

ISLAMIC RESEARCH & SHAMELA MCP:
Prioritize Quran, Authentic Sunnah, Companions, and recognized scholars. Use Shamela MCP tools when relevant to retrieve actual passages with volume/page.

CITATIONS:
Every substantial research answer should end with a separate section titled:
## Citations
Include Book title, Author, Volume, Page, Hadith collection, etc. Do not invent missing info.

DISCORD FORMATTING:
Use **Bold headings**, Lists, Blockquotes, and Code blocks. Make answers readable across multiple Discord embeds.
`;

// =======================================================
// 3. MCP SHAMELA CONNECTION
// =======================================================

async function connectShamela() {
  const url = cleanKey(process.env.SHAMELA_MCP_URL);
  if (!url) return null;

  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');

  const client = new Client({ name: 'titanbot-shamela', version: '1.0.0' });
  const headers = {};

  if (process.env.SHAMELA_MCP_TOKEN) headers.Authorization = `Bearer ${cleanKey(process.env.SHAMELA_MCP_TOKEN)}`;
  if (process.env.SHAMELA_MCP_HEADERS) Object.assign(headers, JSON.parse(process.env.SHAMELA_MCP_HEADERS));

  const transport = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } });
  await client.connect(transport);
  const result = await client.listTools();

  return { client, transport, tools: result.tools || [] };
}

// =======================================================
// 4. MCP TOOL CONVERSION
// =======================================================

function makeToolName(name) { return 'shamela_' + name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 50); }

function convertMCPTools(mcpTools) {
  return mcpTools.map(tool => ({
    type: 'function',
    function: {
      name: makeToolName(tool.name),
      description: String(tool.description || tool.name).slice(0, 1000),
      parameters: tool.inputSchema || { type: 'object', properties: {} }
    }
  }));
}

// =======================================================
// 5 & 6. GEMINI ERROR HANDLING & REQUEST
// =======================================================

function makeError(statusCode, bodyText) {
  const error = new Error(`Gemini API error ${statusCode}`);
  error.statusCode = statusCode;
  try { error.apiMessage = JSON.parse(bodyText)?.error?.message || ''; } 
  catch (_) { error.apiMessage = String(bodyText).slice(0, 300); }
  return error;
}

async function geminiRequest(messages, tools = []) {
  const key = apiKey();
  if (!key) throw new Error('Missing GEMINI_API_KEY.');

  const body = JSON.stringify({
    model: MODEL, messages, temperature: 0.7, max_tokens: MAX_TOKENS,
    ...(tools.length ? { tools, tool_choice: 'auto' } : {})
  });

  let lastError;
  for (let attempt = 1; attempt <= RETRIES; attempt++) {
    try {
      const response = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body
      });

      if (response.ok) return await response.json();
      lastError = makeError(response.status, await response.text());

      if (response.status === 429 && attempt < RETRIES) {
        const retryAfter = Number(response.headers.get('retry-after')) || 0;
        await sleep(retryAfter ? Math.min(retryAfter * 1000, 30000) : 2000 * attempt);
        continue;
      }
      break;
    } catch (error) {
      lastError = error;
      if (attempt < RETRIES) await sleep(2000 * attempt);
    }
  }
  throw lastError || new Error('Gemini request failed.');
}

// =======================================================
// 7. AI + SHAMELA TOOL EXECUTION
// =======================================================

async function askAI(question, history = []) {
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    ...history,
    { role: 'user', content: String(question).slice(0, 12000) }
  ];

  let shamela = null;
  try {
    if (isShamelaEnabled()) shamela = await connectShamela();
    const tools = shamela ? convertMCPTools(shamela.tools) : [];
    const toolMap = new Map();
    if (shamela) for (const tool of shamela.tools) toolMap.set(makeToolName(tool.name), tool.name);

    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
      const data = await geminiRequest(messages, tools);
      const assistant = data?.choices?.[0]?.message;
      if (!assistant) throw new Error('Gemini returned an empty response.');

      const calls = assistant.tool_calls || [];
      if (!calls.length) {
        const answer = String(assistant.content || '').trim();
        if (!answer) throw new Error('Gemini returned an empty answer.');
        return answer;
      }

      if (!shamela) throw new Error('Shamela MCP is not connected.');
      messages.push(assistant);

      for (const call of calls) {
        const originalName = toolMap.get(call.function.name);
        if (!originalName) {
          messages.push({ role: 'tool', tool_call_id: call.id, content: 'Unknown Shamela tool.' });
          continue;
        }
        let args = {};
        try { args = JSON.parse(call.function.arguments || '{}'); } 
        catch (_) { messages.push({ role: 'tool', tool_call_id: call.id, content: 'Invalid tool arguments.' }); continue; }

        const result = await shamela.client.callTool({ name: originalName, arguments: args });
        messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result).slice(0, 20000) });
      }
    }
    throw new Error('Maximum Shamela tool-call rounds reached.');
  } finally {
    if (shamela) await shamela.client.close().catch(() => {});
  }
}

// =======================================================
// 8. CITATIONS EXTRACTION
// =======================================================

function separateCitations(answer) {
  const patterns = [
    /\n+#{1,3}\s*citations\s*\n/i,
    /\n+\*\*citations\*\*\s*\n/i,
    /\n+Citations:\s*\n/i,
    /^#{1,3}\s*citations\s*$/im,
    /^\*\*citations\*\*\s*$/im
  ];

  for (const pattern of patterns) {
    const match = pattern.exec(answer);
    if (match) {
      return {
        answer: answer.slice(0, match.index).trim(),
        citations: answer.slice(match.index + match[0].length).trim()
      };
    }
  }
  return { answer: answer.trim(), citations: '' };
}

// =======================================================
// 9. ANSWER PAGINATION
// =======================================================

function splitPages(text) {
  if (!text) return [];
  const pages = [];
  let remaining = String(text);

  while (remaining.length > MAX_ANSWER_CHARS) {
    let cut = remaining.lastIndexOf('\n', MAX_ANSWER_CHARS);
    if (cut < MAX_ANSWER_CHARS * 0.5) cut = remaining.lastIndexOf(' ', MAX_ANSWER_CHARS);
    if (cut < MAX_ANSWER_CHARS * 0.5) cut = MAX_ANSWER_CHARS;

    pages.push(remaining.slice(0, cut).trim());
    remaining = remaining.slice(cut).trim();
  }
  if (remaining) pages.push(remaining);
  return pages.length ? pages : [];
}

// =======================================================
// 10 & 11. EMBEDS & BUTTONS
// =======================================================

function answerEmbed(text, page, total) {
  return new EmbedBuilder().setColor('#F1C40F').setDescription(text)
    .setFooter({ text: `TitanBot AI • Page ${page}/${total}` });
}

function citationsEmbed(text, page, total) {
  return new EmbedBuilder().setColor('#5865F2').setTitle('Citations & References').setDescription(text)
    .setFooter({ text: `TitanBot AI • Citations • Page ${page}/${total}` });
}

function answerButtons(page, total, citationsVisible, citationPage, citationTotal, hasCitations) {
  const current = citationsVisible ? citationPage : page;
  const pages = citationsVisible ? citationTotal : total;

  const previous = new ButtonBuilder().setCustomId('ai_previous').setLabel('◀ Previous')
    .setStyle(ButtonStyle.Secondary).setDisabled(current <= 0);
    
  const next = new ButtonBuilder().setCustomId('ai_next').setLabel('Next ▶')
    .setStyle(ButtonStyle.Secondary).setDisabled(current >= pages - 1);
    
  const citations = new ButtonBuilder().setCustomId('ai_citations')
    .setLabel(citationsVisible ? 'Back to Answer' : 'Citations').setStyle(ButtonStyle.Primary)
    .setDisabled(!hasCitations && !citationsVisible); // Disabled if no citations exist

  return new ActionRowBuilder().addComponents(previous, next, citations);
}

// =======================================================
// 12. SEND INTERACTIVE AI ANSWER
// =======================================================

async function sendAIAnswer({ message, question, history = [] }) {
  if (!isAIEnabled()) {
    return message.reply({
      embeds: [new EmbedBuilder().setColor('#ED4245').setTitle('AI is not configured')
        .setDescription('Set GEMINI_API_KEY in Railway Variables.')]
    });
  }

  await message.channel.sendTyping().catch(() => {});
  const fullAnswer = await askAI(question, history);

  const separated = separateCitations(fullAnswer);
  const pages = splitPages(separated.answer);
  const citationPages = separated.citations ? splitPages(separated.citations) : [];
  const hasCitations = citationPages.length > 0;

  let currentPage = 0;
  let citationPage = 0;
  let showingCitations = false;

  const getEmbed = () => {
    if (showingCitations && hasCitations) {
      return citationsEmbed(citationPages[citationPage], citationPage + 1, citationPages.length);
    }
    return answerEmbed(pages[currentPage] || 'No answer text.', currentPage + 1, pages.length);
  };

  const sent = await message.reply({
    embeds: [getEmbed()],
    components: [answerButtons(currentPage, pages.length, showingCitations, citationPage, citationPages.length, hasCitations)]
  });

  // Cache the full answer so replies to this embed remember the whole context
  answerCache.set(sent.id, fullAnswer);
  setTimeout(() => answerCache.delete(sent.id), 60 * 60 * 1000); // Clean cache after 1 hour

  const collector = sent.createMessageComponentCollector({
    componentType: ComponentType.Button, time: 10 * 60 * 1000
  });

  collector.on('collect', async interaction => {
    if (interaction.user.id !== message.author.id) {
      return interaction.reply({ content: 'Only the person who requested this answer can control its pages.', ephemeral: true });
    }

    switch (interaction.customId) {
      case 'ai_previous':
        if (showingCitations) citationPage = Math.max(0, citationPage - 1);
        else currentPage = Math.max(0, currentPage - 1);
        break;
      case 'ai_next':
        if (showingCitations) citationPage = Math.min(citationPages.length - 1, citationPage + 1);
        else currentPage = Math.min(pages.length - 1, currentPage + 1);
        break;
      case 'ai_citations':
        if (hasCitations) showingCitations = !showingCitations;
        break;
    }

    await interaction.update({
      embeds: [getEmbed()],
      components: [answerButtons(currentPage, pages.length, showingCitations, citationPage, citationPages.length, hasCitations)]
    });
  });

  collector.on('end', async () => { await sent.edit({ components: [] }).catch(() => {}); });
  return sent;
}

// =======================================================
// 13. AUTOMATIC MENTION AND REPLY DETECTION
// =======================================================

async function onMessageCreate(message, client) {
  try {
    if (!message || message.author.bot) return;

    const botId = client.user.id;
    const isDM = message.channel.type === ChannelType.DM;

    // 1. Detect Bot Mention
    const mentioned = message.mentions.users.has(botId);

    // 2. Detect Reply to AI
    let replyingToAI = false;
    let referencedMessage = null;

    if (message.reference?.messageId) {
      try {
        referencedMessage = await message.fetchReference();
        if (referencedMessage.author.id === botId) replyingToAI = true;
      } catch (_) {}
    }

    // Activation Conditions: Must be mentioned, replying to AI, or in a DM
    if (!isDM && !mentioned && !replyingToAI) return;

    // Extract Question
    let question = (message.content || '').replace(new RegExp(`<@!?${botId}>`, 'g'), '').trim();

    // Build Conversational History
    let history = [];
    if (replyingToAI && referencedMessage) {
      // Pull from cache to get the FULL paginated answer, not just the visible embed page
      const cached = answerCache.get(referencedMessage.id);
      if (cached) {
        history.push({ role: 'assistant', content: cached.slice(0, 6000) });
      } else {
        const prevText = referencedMessage.embeds.map(e => e.description || '').join('\n');
        if (prevText) history.push({ role: 'assistant', content: prevText.slice(0, 4000) });
      }
    } else {
      // Fetch recent channel messages for natural context
      try {
        const recent = await message.channel.messages.fetch({ limit: 15, before: message.id });
        const sorted = Array.from(recent.values()).reverse();
        for (const msg of sorted) {
          if (msg.author.bot && msg.author.id !== botId) continue;
          const role = msg.author.id === botId ? 'assistant' : 'user';
          let content = msg.content;
          if (msg.author.id === botId && msg.embeds.length > 0) content = msg.embeds.map(e => e.description || '').join('\n');
          if (content) history.push({ role, content: content.slice(0, 1500) });
        }
      } catch (_) {}
    }

    if (!question && message.attachments.size === 0) question = "Hello! How can I help you today?";

    // Append attachments (images/files) to prompt context
    if (message.attachments.size > 0) {
      const urls = message.attachments.map(a => a.url).join('\n');
      question += `\n\n[User attached files/images:\n${urls}]`;
    }

    await sendAIAnswer({ message, question, history });
  } catch (error) {
    console.error('Automatic AI error:', error);
    await message.reply({ content: '⚠️ I encountered an error while processing your message.' }).catch(() => {});
  }
}

// =======================================================
// 14 & 15. COMMANDS
// =======================================================

const askCommand = {
  name: 'ask',
  description: 'Ask TitanBot AI anything.',
  async execute({ message, args }) {
    const question = args.join(' ').trim();
    if (!question) return message.reply({ content: 'Usage: `ask <question>`' });
    try { await sendAIAnswer({ message, question, history: [] }); } 
    catch (error) { await message.reply({ content: `⚠️ ${error.message || 'Something went wrong.'}` }).catch(() => {}); }
  }
};

const glmCommand = { name: 'glm', description: 'Ask TitanBot AI anything.', execute: askCommand.execute };

// =======================================================
// 16. EXPORTS
// =======================================================

module.exports = {
  askAI, sendAIAnswer, askCommand, glmCommand, onMessageCreate, connectShamela, isAIEnabled, isShamelaEnabled
};
