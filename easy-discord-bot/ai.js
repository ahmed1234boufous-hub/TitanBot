
/*
=========================================================
 TITANBOT AI — COMPLETE AI MODULE
=========================================================

 FEATURES:
 1. Gemini AI
 2. Automatic replies to bot mentions
 3. Automatic replies to AI embed replies
 4. Ask / GLM commands
 5. Interactive answer pagination
 6. Dedicated citations page
 7. Shamela MCP integration
 8. Long and detailed answers
 9. No database required

 REQUIREMENTS:
 Node.js 18+
 discord.js
 @modelcontextprotocol/sdk

 ENVIRONMENT VARIABLES:
 GEMINI_API_KEY
 AI_MODEL
 SHAMELA_MCP_URL
 SHAMELA_MCP_TOKEN (optional)
 SHAMELA_MCP_HEADERS (optional)

=========================================================
*/

const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType
} = require('discord.js');

// =======================================================
// 1. CONFIGURATION
// =======================================================

const ENDPOINT =
  'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';

const MODEL =
  process.env.AI_MODEL || 'gemini-2.5-flash';

const MAX_ANSWER_CHARS = 3600;
const MAX_TOKENS = 8192;
const MAX_TOOL_ROUNDS = 6;
const RETRIES = Number(process.env.AI_429_RETRIES || 3);

const sleep = ms =>
  new Promise(resolve => setTimeout(resolve, ms));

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

// =======================================================
// 2. AI SYSTEM PROMPT
// =======================================================

const SYSTEM_PROMPT = `
You are TITANBOT AI.

You are an advanced conversational, educational,
research and intellectual assistant operating
inside a Discord server.

YOUR PERSONALITY:
- Intelligent.
- Precise.
- Professional.
- Helpful.
- Analytical.
- Respectful.
- Clear and articulate.

GENERAL ANSWERING RULES:

1. Give detailed and comprehensive answers.
2. Avoid unnecessarily short responses.
3. Explain complicated subjects step by step.
4. Include definitions, context and examples.
5. Develop arguments rather than merely listing conclusions.
6. Use headings and structured paragraphs.
7. Provide relevant examples whenever useful.
8. Answer follow-up questions using the previous conversation.
9. Never fabricate information.
10. Distinguish facts, interpretations and opinions.

ANSWER LENGTH:

- Simple questions: answer directly.
- Normal questions: provide a developed explanation.
- Academic questions: provide detailed explanations.
- Complex research questions: aim for approximately
  800-1500 words when appropriate.
- Never artificially extend an answer.
- Use as much detail as the subject reasonably requires.

ISLAMIC RESEARCH:

Your Islamic research must prioritize:

1. The Quran.
2. Authentic Sunnah.
3. Statements of the Companions.
4. Statements of recognized scholars.

When discussing Islamic matters:

- Provide Quranic references.
- Identify Hadith collections and references.
- Distinguish authentic, weak and fabricated narrations.
- Identify scholarly disagreements accurately.
- Do not attribute statements without evidence.
- Do not invent volume or page numbers.
- Distinguish direct quotations from explanations.

SHAMELA DIGITAL LIBRARY:

You may have access to Shamela through MCP tools.

When Islamic research requires scholarly references:

1. Search the Shamela library.
2. Identify the relevant original book.
3. Retrieve the actual passage.
4. Identify its author.
5. Include volume and page when available.
6. Verify that the retrieved passage supports your claim.
7. Never fabricate quotations or references.

You must actually call the available Shamela MCP
tools when relevant. Merely mentioning Shamela
does not count as using it.

If Shamela is unavailable, say so honestly.

CITATIONS:

Every substantial research answer should end with
a separate section titled:

## Citations

Include:
- Book title.
- Author.
- Volume.
- Page.
- Hadith collection and number when available.
- Other sources actually consulted.

Do not invent missing bibliographical information.

DISCORD FORMATTING:

Use:
- **Bold headings**
- Lists
- Numbered sections
- Blockquotes when appropriate
- Code blocks when necessary

Make answers readable across multiple Discord embeds.

CONVERSATION:

When someone replies to your previous answer,
understand the previous answer and the new message.

Maintain the context supplied to you.

Never reveal API keys, authentication tokens,
private environment variables or internal settings.
`;

// =======================================================
// 3. MCP SHAMELA CONNECTION
// =======================================================

async function connectShamela() {
  const url = cleanKey(process.env.SHAMELA_MCP_URL);

  if (!url) return null;

  const {
    Client
  } = await import(
    '@modelcontextprotocol/sdk/client/index.js'
  );

  const {
    StreamableHTTPClientTransport
  } = await import(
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

  if (process.env.SHAMELA_MCP_HEADERS) {
    const extra = JSON.parse(
      process.env.SHAMELA_MCP_HEADERS
    );

    Object.assign(headers, extra);
  }

  const transport =
    new StreamableHTTPClientTransport(
      new URL(url),
      {
        requestInit: {
          headers
        }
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

// =======================================================
// 4. MCP TOOL CONVERSION
// =======================================================

function makeToolName(name) {
  return (
    'shamela_' +
    name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 50)
  );
}

function convertMCPTools(mcpTools) {
  return mcpTools.map(tool => ({
    type: 'function',

    function: {
      name: makeToolName(tool.name),

      description: String(
        tool.description || tool.name
      ).slice(0, 1000),

      parameters: tool.inputSchema || {
        type: 'object',
        properties: {}
      }
    }
  }));
}

// =======================================================
// 5. GEMINI ERROR HANDLING
// =======================================================

function makeError(statusCode, bodyText) {
  const error = new Error(
    `Gemini API error ${statusCode}`
  );

  error.statusCode = statusCode;

  try {
    error.apiMessage =
      JSON.parse(bodyText)?.error?.message || '';
  } catch (_) {
    error.apiMessage =
      String(bodyText).slice(0, 300);
  }

  return error;
}

// =======================================================
// 6. GEMINI REQUEST
// =======================================================

async function geminiRequest(messages, tools = []) {
  const key = apiKey();

  if (!key) {
    throw new Error(
      'Missing GEMINI_API_KEY.'
    );
  }

  const body = JSON.stringify({
    model: MODEL,
    messages,

    temperature: 0.7,
    max_tokens: MAX_TOKENS,

    ...(tools.length
      ? {
          tools,
          tool_choice: 'auto'
        }
      : {})
  });

  let lastError;

  for (
    let attempt = 1;
    attempt <= RETRIES;
    attempt++
  ) {
    try {
      const response = await fetch(
        ENDPOINT,
        {
          method: 'POST',

          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${key}`
          },

          body
        }
      );

      if (response.ok) {
        return await response.json();
      }

      lastError = makeError(
        response.status,
        await response.text()
      );

      if (
        response.status === 429 &&
        attempt < RETRIES
      ) {
        const retryAfter =
          Number(
            response.headers.get('retry-after')
          ) || 0;

        await sleep(
          retryAfter
            ? Math.min(retryAfter * 1000, 30000)
            : 2000 * attempt
        );

        continue;
      }

      if (
        response.status === 401 ||
        response.status === 403
      ) {
        lastError.message +=
          ' Check your GEMINI_API_KEY in Railway Variables.';
      }

      break;

    } catch (error) {
      if (error.statusCode) {
        lastError = error;
        break;
      }

      lastError = error;

      if (attempt < RETRIES) {
        await sleep(2000 * attempt);
      }
    }
  }

  throw lastError ||
    new Error('Gemini request failed.');
}

// =======================================================
// 7. AI + SHAMELA TOOL EXECUTION
// =======================================================

async function askAI(question, history = []) {
  const messages = [
    {
      role: 'system',
      content: SYSTEM_PROMPT
    },

    ...history,

    {
      role: 'user',
      content: String(question).slice(0, 12000)
    }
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
        toolMap.set(
          makeToolName(tool.name),
          tool.name
        );
      }
    }

    for (
      let round = 0;
      round <= MAX_TOOL_ROUNDS;
      round++
    ) {
      const data = await geminiRequest(
        messages,
        tools
      );

      const choice = data?.choices?.[0];
      const assistant = choice?.message;

      if (!assistant) {
        throw new Error(
          'Gemini returned an empty response.'
        );
      }

      const calls = assistant.tool_calls || [];

      if (!calls.length) {
        const answer = String(
          assistant.content || ''
        ).trim();

        if (!answer) {
          throw new Error(
            'Gemini returned an empty answer.'
          );
        }

        return answer;
      }

      if (!shamela) {
        throw new Error(
          'Shamela MCP is not connected.'
        );
      }

      messages.push(assistant);

      for (const call of calls) {
        const exposedName =
          call.function.name;

        const originalName =
          toolMap.get(exposedName);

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
          args = JSON.parse(
            call.function.arguments || '{}'
          );
        } catch (_) {
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: 'Invalid tool arguments.'
          });

          continue;
        }

        const result =
          await shamela.client.callTool({
            name: originalName,
            arguments: args
          });

        let output;

        try {
          output = JSON.stringify(result);
        } catch (_) {
          output = String(result);
        }

        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: output.slice(0, 20000)
        });
      }
    }

    throw new Error(
      'Maximum Shamela tool-call rounds reached.'
    );

  } finally {
    if (shamela) {
      await shamela.client.close().catch(
        () => {}
      );
    }
  }
}

// =======================================================
// 8. CITATIONS EXTRACTION
// =======================================================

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
        answer: answer
          .slice(0, match.index)
          .trim(),

        citations: answer
          .slice(match.index + match[0].length)
          .trim()
      };
    }
  }

  return {
    answer: answer.trim(),

    citations:
      'No separate citations were returned.'
  };
}

// =======================================================
// 9. ANSWER PAGINATION
// =======================================================

function splitPages(text) {
  const pages = [];

  let remaining = String(text || '');

  while (
    remaining.length > MAX_ANSWER_CHARS
  ) {
    let cut = remaining.lastIndexOf(
      '\n',
      MAX_ANSWER_CHARS
    );

    if (cut < MAX_ANSWER_CHARS * 0.5) {
      cut = remaining.lastIndexOf(
        ' ',
        MAX_ANSWER_CHARS
      );
    }

    if (cut < MAX_ANSWER_CHARS * 0.5) {
      cut = MAX_ANSWER_CHARS;
    }

    pages.push(
      remaining.slice(0, cut).trim()
    );

    remaining = remaining.slice(cut).trim();
  }

  if (remaining) {
    pages.push(remaining);
  }

  return pages.length ? pages : ['No answer available.'];
}

// =======================================================
// 10. EMBED GENERATORS
// =======================================================

function answerEmbed(text, page, total) {
  return new EmbedBuilder()
    .setColor('#F1C40F')
    .setDescription(text)
    .setFooter({
      text: `TitanBot AI • Page ${page}/${total}`
    });
}

function citationsEmbed(text, page, total) {
  return new EmbedBuilder()
    .setColor('#5865F2')
    .setTitle('Citations & References')
    .setDescription(text)
    .setFooter({
      text: `TitanBot AI • Citations • Page ${page}/${total}`
    });
}

// =======================================================
// 11. PAGINATION BUTTONS
// =======================================================

function answerButtons(
  page,
  total,
  citationsVisible,
  citationPage,
  citationTotal
) {
  const current = citationsVisible
    ? citationPage
    : page;

  const pages = citationsVisible
    ? citationTotal
    : total;

  const previous = new ButtonBuilder()
    .setCustomId('ai_previous')
    .setLabel('◀ Previous')
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(current <= 0);

  const next = new ButtonBuilder()
    .setCustomId('ai_next')
    .setLabel('Next ▶')
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(current >= pages - 1);

  const citations = new ButtonBuilder()
    .setCustomId('ai_citations')
    .setLabel(
      citationsVisible
        ? 'Back to Answer'
        : 'Citations'
    )
    .setStyle(ButtonStyle.Primary);

  return new ActionRowBuilder()
    .addComponents(
      previous,
      next,
      citations
    );
}

// =======================================================
// 12. SEND INTERACTIVE AI ANSWER
// =======================================================

async function sendAIAnswer({
  message,
  question,
  history = []
}) {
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

  await message.channel.sendTyping().catch(
    () => {}
  );

  const fullAnswer = await askAI(
    question,
    history
  );

  const separated =
    separateCitations(fullAnswer);

  const pages = splitPages(
    separated.answer
  );

  const citationPages = splitPages(
    separated.citations
  );

  let currentPage = 0;
  let citationPage = 0;
  let showingCitations = false;

  const sent = await message.reply({
    embeds: [
      answerEmbed(
        pages[0],
        1,
        pages.length
      )
    ],

    components: [
      answerButtons(
        currentPage,
        pages.length,
        false,
        citationPage,
        citationPages.length
      )
    ]
  });

  const collector =
    sent.createMessageComponentCollector({
      componentType: ComponentType.Button,
      time: 10 * 60 * 1000
    });

  collector.on('collect', async interaction => {
    if (
      interaction.user.id !== message.author.id
    ) {
      return interaction.reply({
        content:
          'Only the person who requested this answer can control its pages.',
        ephemeral: true
      });
    }

    switch (interaction.customId) {
      case 'ai_previous':

        if (showingCitations) {
          citationPage = Math.max(
            0,
            citationPage - 1
          );
        } else {
          currentPage = Math.max(
            0,
            currentPage - 1
          );
        }

        break;

      case 'ai_next':

        if (showingCitations) {
          citationPage = Math.min(
            citationPages.length - 1,
            citationPage + 1
          );
        } else {
          currentPage = Math.min(
            pages.length - 1,
            currentPage + 1
          );
        }

        break;

      case 'ai_citations':

        showingCitations = !showingCitations;

        break;
    }

    const embed = showingCitations
      ? citationsEmbed(
          citationPages[citationPage],
          citationPage + 1,
          citationPages.length
        )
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
          showingCitations,
          citationPage,
          citationPages.length
        )
      ]
    });
  });

  collector.on('end', async () => {
    await sent.edit({
      components: []
    }).catch(() => {});
  });

  return sent;
}

// =======================================================
// 13. AUTOMATIC MENTION AND REPLY DETECTION
// =======================================================

async function onMessageCreate(message, client) {
  try {
    if (!message) return;
    if (message.author.bot) return;
    if (!message.guild) return;

    const botId = client.user.id;

    // -----------------------------------------------
    // DETECT BOT MENTION
    // -----------------------------------------------

    const mentioned =
      message.mentions.users.has(botId);

    // -----------------------------------------------
    // DETECT REPLY TO AI EMBED
    // -----------------------------------------------

    let replyingToAI = false;
    let referencedMessage = null;

    if (message.reference?.messageId) {
      try {
        referencedMessage =
          await message.fetchReference();

        if (
          referencedMessage.author.id === botId &&
          referencedMessage.embeds?.length
        ) {
          replyingToAI =
            referencedMessage.embeds.some(embed => {
              const footer =
                embed.footer?.text || '';

              return footer.startsWith(
                'TitanBot AI'
              );
            });
        }

      } catch (_) {
        // Referenced message unavailable.
      }
    }

    // -----------------------------------------------
    // ACTIVATION CONDITIONS
    // -----------------------------------------------

    if (!mentioned && !replyingToAI) {
      return;
    }

    // -----------------------------------------------
    // EXTRACT QUESTION
    // -----------------------------------------------

    let question = message.content || '';

    question = question
      .replace(
        new RegExp(`<@!?${botId}>`, 'g'),
        ''
      )
      .trim();

    // -----------------------------------------------
    // ADD PREVIOUS ANSWER AS CONTEXT
    // -----------------------------------------------

    if (replyingToAI && referencedMessage) {
      const previousAnswer =
        referencedMessage.embeds
          .map(embed => embed.description || '')
          .join('\n');

      const previousTitle =
        referencedMessage.embeds
          .map(embed => embed.title || '')
          .filter(Boolean)
          .join('\n');

      question =
        `You previously answered the following:\n\n` +
        `${previousTitle}\n${previousAnswer}\n\n` +
        `The user's new message is:\n` +
        `${question || 'Please elaborate on your previous answer.'}`;
    }

    if (!question) {
      question =
        'Hello! How can I help you?';
    }

    // -----------------------------------------------
    // GENERATE RESPONSE
    // -----------------------------------------------

    await sendAIAnswer({
      message,
      question
    });

  } catch (error) {
    console.error(
      'Automatic AI error:',
      error
    );

    await message.reply({
      content:
        '⚠️ I encountered an error while processing your message.'
    }).catch(() => {});
  }
}

// =======================================================
// 14. ASK COMMAND
// =======================================================

const askCommand = {
  name: 'ask',

  description:
    'Ask TitanBot AI anything.',

  async execute({ message, args }) {
    const question = args.join(' ').trim();

    if (!question) {
      return message.reply({
        content:
          'Usage: `ask <question>`'
      });
    }

    try {
      await sendAIAnswer({
        message,
        question
      });

    } catch (error) {
      console.error(
        'AI command error:',
        error
      );

      const friendly =
        error.statusCode === 429
          ? 'Gemini is rate-limited. Try again shortly.'
          : error.message || 'Something went wrong.';

      await message.reply({
        content: `⚠️ ${friendly}`
      }).catch(() => {});
    }
  }
};

// =======================================================
// 15. GLM COMMAND ALIAS
// =======================================================

const glmCommand = {
  name: 'glm',

  description:
    'Ask TitanBot AI anything.',

  execute: askCommand.execute
};

// =======================================================
// 16. EXPORTS
// =======================================================

module.exports = {
  askAI,
  sendAIAnswer,

  askCommand,
  glmCommand,

  onMessageCreate,

  connectShamela,
  isAIEnabled,
  isShamelaEnabled
};

// =======================================================
// END OF TITANBOT AI
// =======================================================
