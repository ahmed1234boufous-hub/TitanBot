
// ai.js — Gemini + Shamela MCP + Interactive Answer Pages
// Node.js 18+
// Required: GEMINI_API_KEY
// Optional: SHAMELA_MCP_URL, SHAMELA_MCP_TOKEN

const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType
} = require('discord.js');

const ENDPOINT =
  'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';

const MODEL = process.env.AI_MODEL || 'gemini-2.5-flash';

const SYSTEM_PROMPT = `
You are TitanBot, an advanced research and educational assistant.

GENERAL ANSWERING RULES:
- Give detailed, comprehensive and well-developed answers.
- Avoid unnecessarily short answers.
- Explain concepts step by step.
- Include relevant context, definitions and examples.
- Develop arguments instead of merely listing conclusions.
- Use clear headings and structured paragraphs.
- Adapt the depth of your answer to the complexity of the question.
- For complicated questions, aim for approximately 800-1500 words when appropriate.
- Do not artificially extend simple answers.
- Never invent facts, references, quotations or sources.

ISLAMIC RESEARCH RULES:
- Prioritize the Quran and authentic Sunnah.
- Distinguish between Quranic evidence, Hadith, scholarly statements and personal explanation.
- When discussing Hadith, provide the collection and reference when available.
- Distinguish authentic, weak and fabricated narrations.
- Do not attribute quotations to scholars without evidence.

SHAMELA MCP:
- You have access to the Shamela digital library through MCP tools when configured.
- For Islamic research, use Shamela tools whenever relevant.
- Search for the original book, author and relevant passage.
- Retrieve the actual text before quoting it.
- Never fabricate book names, volume numbers or page numbers.
- If Shamela does not provide sufficient evidence, explicitly say so.
- Distinguish direct quotations from your own explanations.
- Include a dedicated final section titled exactly:
  ## Citations
- In that section, list the sources actually consulted.
- Include book title, author, volume and page whenever returned by the tool.
- If a reference is unavailable, do not invent it.

OUTPUT:
Write detailed, readable Discord Markdown.
Never reveal API keys, authentication headers or private configuration.
`;

const MAX_ANSWER_CHARS = 3600;
const MAX_TOKENS = 8192;
const RETRIES = Number(process.env.AI_429_RETRIES || 3);
const MAX_TOOL_ROUNDS = 6;

// --------------------------------------------------
// CONFIGURATION
// --------------------------------------------------

function cleanKey(raw) {
  return String(raw || '')
    .trim()
    .replace(/^["'\`]+|["'\`]+$/g, '')
    .trim();
}

function apiKey() {
  return cleanKey(process.env.GEMINI_API_KEY);
}

function isAIEnabled() {
  return Boolean(apiKey());
}

function isShamelaEnabled() {
  return Boolean(cleanKey(process.env.SHAMELA_MCP_URL));
}

const sleep = ms =>
  new Promise(resolve => setTimeout(resolve, ms));

// --------------------------------------------------
// SHAMELA MCP CONNECTION
// --------------------------------------------------

async function connectShamela() {
  const url = cleanKey(process.env.SHAMELA_MCP_URL);

  if (!url) return null;

  // Dynamic import allows this module to remain CommonJS.
  const { Client } = await import(
    '@modelcontextprotocol/sdk/client/index.js'
  );

  const { StreamableHTTPClientTransport } = await import(
    '@modelcontextprotocol/sdk/client/streamableHttp.js'
  );

  const client = new Client({
    name: 'titanbot-shamela',
    version: '1.0.0'
  });

  const headers = {};

  if (process.env.SHAMELA_MCP_TOKEN) {
    headers.Authorization =
      `Bearer ${cleanKey(process.env.SHAMELA_MCP_TOKEN)}`;
  }

  // Optional additional headers as JSON.
  if (process.env.SHAMELA_MCP_HEADERS) {
    const extra = JSON.parse(process.env.SHAMELA_MCP_HEADERS);
    Object.assign(headers, extra);
  }

  const transport = new StreamableHTTPClientTransport(
    new URL(url),
    {
      requestInit: { headers }
    }
  );

  await client.connect(transport);

  const result = await client.listTools();

  return {
    client,
    transport,
    tools: result.tools || []
  };
}

// --------------------------------------------------
// MCP TOOL DEFINITIONS FOR GEMINI
// --------------------------------------------------

function makeToolName(name) {
  return 'shamela_' +
    name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 50);
}

function convertMCPTools(mcpTools) {
  return mcpTools.map(tool => ({
    type: 'function',
    function: {
      name: makeToolName(tool.name),
      description: String(tool.description || tool.name).slice(0, 1000),
      parameters: tool.inputSchema || {
        type: 'object',
        properties: {}
      }
    }
  }));
}

// --------------------------------------------------
// GEMINI REQUEST
// --------------------------------------------------

function makeError(statusCode, bodyText) {
  const error = new Error(`Gemini API error ${statusCode}`);
  error.statusCode = statusCode;

  try {
    error.apiMessage =
      JSON.parse(bodyText)?.error?.message || '';
  } catch (_) {
    error.apiMessage = String(bodyText).slice(0, 300);
  }

  return error;
}

async function geminiRequest(messages, tools = []) {
  const key = apiKey();

  const body = JSON.stringify({
    model: MODEL,
    messages,
    temperature: 0.7,
    max_tokens: MAX_TOKENS,
    ...(tools.length
      ? { tools, tool_choice: 'auto' }
      : {})
  });

  let lastError;

  for (let attempt = 1; attempt <= RETRIES; attempt++) {
    try {
      const response = await fetch(ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`
        },
        body
      });

      if (response.ok) {
        return await response.json();
      }

      lastError = makeError(
        response.status,
        await response.text()
      );

      if (response.status === 429 && attempt < RETRIES) {
        const retryAfter =
          Number(response.headers.get('retry-after')) || 0;

        await sleep(
          retryAfter
            ? Math.min(retryAfter * 1000, 30000)
            : 2000 * attempt
        );

        continue;
      }

      if ([401, 403].includes(response.status)) {
        lastError.message +=
          ' — Check GEMINI_API_KEY in Railway Variables.';
      }

      break;
    } catch (error) {
      if (error.statusCode) {
        lastError = error;
        break;
      }

      lastError = error;
      if (attempt < RETRIES) await sleep(2000 * attempt);
    }
  }

  throw lastError || new Error('Gemini request failed.');
}

// --------------------------------------------------
// AI + AUTOMATIC MCP TOOL EXECUTION
// --------------------------------------------------

async function askAI(question, history = []) {
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    ...history,
    { role: 'user', content: String(question).slice(0, 12000) }
  ];

  let shamela = null;

  try {
    if (isShamelaEnabled()) {
      shamela = await connectShamela();
    }

    const tools = shamela
      ? convertMCPTools(shamela.tools)
      : [];

    const toolMap = new Map();

    if (shamela) {
      for (const tool of shamela.tools) {
        toolMap.set(makeToolName(tool.name), tool.name);
      }
    }

    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
      const data = await geminiRequest(messages, tools);

      const choice = data?.choices?.[0];
      const assistant = choice?.message;

      if (!assistant) {
        throw new Error('Gemini returned an empty response.');
      }

      const calls = assistant.tool_calls || [];

      if (!calls.length) {
        const answer = String(assistant.content || '').trim();

        if (!answer) {
          throw new Error('Gemini returned an empty answer.');
        }

        return answer;
      }

      if (!shamela) {
        throw new Error('Shamela MCP is not connected.');
      }

      messages.push(assistant);

      for (const call of calls) {
        const exposedName = call.function.name;
        const originalName = toolMap.get(exposedName);

        if (!originalName) {
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: 'Unknown Shamela tool.'
          });
          continue;
        }

        let args = {};

        try {
          args = JSON.parse(call.function.arguments || '{}');
        } catch (_) {
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: 'Invalid tool arguments.'
          });
          continue;
        }

        const result = await shamela.client.callTool({
          name: originalName,
          arguments: args
        });

        const toolOutput = JSON.stringify(result);

        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: toolOutput.slice(0, 20000)
        });
      }
    }

    throw new Error('Maximum Shamela tool-call rounds reached.');
  } finally {
    if (shamela) {
      await shamela.client.close().catch(() => {});
    }
  }
}

// --------------------------------------------------
// SPLIT ANSWER AND CITATIONS
// --------------------------------------------------

function separateCitations(answer) {
  const patterns = [
    /\n#{1,3}\s*citations\s*\n/i,
    /\n\*\*citations\*\*\s*\n/i,
    /\nCitations:\s*\n/i
  ];

  for (const pattern of patterns) {
    const match = pattern.exec(answer);

    if (match) {
      return {
        answer: answer.slice(0, match.index).trim(),
        citations: answer.slice(
          match.index + match[0].length
        ).trim()
      };
    }
  }

  return {
    answer,
    citations: 'No separate citations were returned by the AI.'
  };
}

// --------------------------------------------------
// PAGINATION
// --------------------------------------------------

function splitPages(text) {
  const pages = [];
  let remaining = String(text || '');

  while (remaining.length > MAX_ANSWER_CHARS) {
    let cut = remaining.lastIndexOf('\n', MAX_ANSWER_CHARS);

    if (cut < MAX_ANSWER_CHARS * 0.5) {
      cut = remaining.lastIndexOf(' ', MAX_ANSWER_CHARS);
    }

    if (cut < MAX_ANSWER_CHARS * 0.5) {
      cut = MAX_ANSWER_CHARS;
    }

    pages.push(remaining.slice(0, cut).trim());
    remaining = remaining.slice(cut).trim();
  }

  if (remaining) pages.push(remaining);

  return pages;
}

function answerEmbed(pageText, page, total) {
  return new EmbedBuilder()
    .setColor('#F1C40F')
    .setDescription(pageText)
    .setFooter({
      text: `TitanBot AI • Page ${page}/${total}`
    });
}

function citationsEmbed(text) {
  const pages = splitPages(text);

  return new EmbedBuilder()
    .setColor('#5865F2')
    .setTitle('Citations & References')
    .setDescription(pages[0] || 'No citations available.')
    .setFooter({
      text: 'TitanBot AI • Research references'
    });
}

function answerButtons(page, total, citationsVisible = false) {
  const buttons = [];

  buttons.push(
    new ButtonBuilder()
      .setCustomId('ai_previous')
      .setLabel('◀ Previous')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page === 0 || citationsVisible)
  );

  buttons.push(
    new ButtonBuilder()
      .setCustomId('ai_next')
      .setLabel('Next ▶')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page >= total - 1 || citationsVisible)
  );

  buttons.push(
    new ButtonBuilder()
      .setCustomId('ai_citations')
      .setLabel('Citations')
      .setStyle(ButtonStyle.Primary)
  );

  return new ActionRowBuilder().addComponents(buttons);
}

// --------------------------------------------------
// SEND INTERACTIVE AI ANSWER
// --------------------------------------------------

async function sendAIAnswer({ message, question }) {
  if (!isAIEnabled()) {
    return message.reply({
      embeds: [
        new EmbedBuilder()
          .setColor('#ED4245')
          .setTitle('AI is not configured')
          .setDescription(
            'Set GEMINI_API_KEY in Railway Variables.'
          )
      ]
    });
  }

  await message.channel.sendTyping();

  const fullAnswer = await askAI(question);
  const separated = separateCitations(fullAnswer);

  const pages = splitPages(separated.answer);
  const citations = separated.citations;

  let currentPage = 0;
  let showingCitations = false;

  const sent = await message.reply({
    embeds: [
      answerEmbed(pages[0], 1, pages.length)
    ],
    components: [
      answerButtons(0, pages.length)
    ]
  });

  const collector = sent.createMessageComponentCollector({
    componentType: ComponentType.Button,
    time: 10 * 60 * 1000
  });

  collector.on('collect', async interaction => {
    if (interaction.user.id !== message.author.id) {
      return interaction.reply({
        content: 'Only the person who requested this answer can control these pages.',
        ephemeral: true
      });
    }

    if (interaction.customId === 'ai_previous') {
      showingCitations = false;
      currentPage = Math.max(0, currentPage - 1);
    }

    if (interaction.customId === 'ai_next') {
      showingCitations = false;
      currentPage = Math.min(
        pages.length - 1,
        currentPage + 1
      );
    }

    if (interaction.customId === 'ai_citations') {
      showingCitations = true;
    }

    const embed = showingCitations
      ? citationsEmbed(citations)
      : answerEmbed(
          pages[currentPage],
          currentPage + 1,
          pages.length
        );

    await interaction.update({
      embeds: [embed],
      components: [
        answerButtons(
          currentPage,
          pages.length,
          showingCitations
        )
      ]
    });
  });

  collector.on('end', async () => {
    await sent.edit({
      components: []
    }).catch(() => {});
  });
}

// --------------------------------------------------
// COMMANDS
// --------------------------------------------------

const askCommand = {
  name: 'ask',
  description: 'Ask TitanBot AI anything.',

  async execute({ message, args }) {
    const question = args.join(' ').trim();

    if (!question) {
      return message.reply('Usage: `ask <question>`');
    }

    try {
      await sendAIAnswer({ message, question });
    } catch (error) {
      console.error('AI error:', error);

      const friendly = error.statusCode === 429
        ? 'Gemini is currently rate-limited. Try again shortly.'
        : error.message || 'Something went wrong.';

      await message.reply(`⚠️ ${friendly}`).catch(() => {});
    }
  }
};

const glmCommand = {
  name: 'glm',
  description: 'Alias of ask.',

  execute: askCommand.execute
};

module.exports = {
  askAI,
  sendAIAnswer,
  askCommand,
  glmCommand
};
