require('dotenv').config();
const { Client, GatewayIntentBits, Partials, Collection } = require('discord.js');
const commands = require('./modules');
const { sendAIAnswer, isAIEnabled, askCommand, glmCommand } = require('./ai');

// Register the AI commands alongside the module commands (also shows up in !help).
commands.push(askCommand, glmCommand);

const PREFIX = process.env.PREFIX || '!';
const TOKEN = process.env.DISCORD_TOKEN;

if (!TOKEN) {
  console.error('Missing DISCORD_TOKEN in environment.');
  process.exit(1);
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMessageReactions
  ],
  partials: [Partials.Channel]
});

client.commands = new Collection();
for (const command of commands) {
  client.commands.set(command.name, command);
}

const guildConfigs = new Map();
const warns = new Map();

function getGuildConfig(guildId) {
  if (!guildConfigs.has(guildId)) guildConfigs.set(guildId, { welcomeChannelId: null });
  return guildConfigs.get(guildId);
}

client.once('ready', () => {
  console.log(`Logged in as ${client.user.tag}${isAIEnabled() ? ' | AI answers: on' : ' | AI answers: off (set GLM_API_KEY or AI_API_KEY)'}`);
  client.user.setPresence({ activities: [{ name: `${PREFIX}help | easy bot`, type: 0 }], status: 'online' });
});

client.on('guildMemberAdd', async (member) => {
  const config = getGuildConfig(member.guild.id);
  if (!config.welcomeChannelId) return;
  const channel = member.guild.channels.cache.get(config.welcomeChannelId);
  if (!channel || !channel.isTextBased()) return;
  const msg = `Welcome ${member.user} to **${member.guild.name}**!\nYou are member #${member.guild.memberCount}.`;
  channel.send({ content: msg }).catch(() => {});
});

client.on('messageCreate', async (message) => {
  if (message.author.bot || !message.guild) return;

  // AI answers when the bot is mentioned directly: "@TitanBot how does X work?"
  const mentionMatch = message.content.match(new RegExp(`^<@!?${client.user.id}>\\s*`));
  if (process.env.AI_ON_MENTION !== 'false' && mentionMatch) {
    const question = message.content.slice(mentionMatch[0].length).trim();
    if (question) {
      try {
        await sendAIAnswer({ message, question });
      } catch (error) {
        console.error('AI mention error:', error);
      }
      return;
    }
  }

  if (!message.content.startsWith(PREFIX)) return;

  const args = message.content.slice(PREFIX.length).trim().split(/\s+/);
  const commandName = args.shift()?.toLowerCase();
  if (!commandName) return;

  const command = client.commands.get(commandName);
  if (!command) return;

  try {
    await command.execute({ client, message, args, guildConfigs, warns, prefix: PREFIX });
  } catch (error) {
    console.error('Command error:', error);
    message.reply({ content: 'There was an error while running that command.' }).catch(() => {});
  }
});

client.login(TOKEN);
