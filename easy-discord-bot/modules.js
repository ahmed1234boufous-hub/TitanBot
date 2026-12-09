const { EmbedBuilder, PermissionsBitField } = require('discord.js');

const warnStore = new Map();

function safeReply(message, text) {
  return message.reply({ content: text }).catch(() => {});
}

function getCustomMessage(guildConfigs, guildId, cmdName, defaultText, variables = {}) {
  const config = guildConfigs?.get(guildId);
  let text = config?.customMessages?.[cmdName] || defaultText;
  for (const [key, val] of Object.entries(variables)) {
    text = text.replace(new RegExp(`\{${key}\}`, 'g'), val);
  }
  return text;
}

// ── Embed JSON ("pure code") support ─────────────────────────────────────────
// Lets you paste raw embed code from any generator (DiscoTools, Carl-bot,
// mee6, discord-embed-builder ...) straight into a command or the dashboard
// panel. Accepts:
//   {"title": "...", "description": "...", ...}            raw embed JSON
//   {"embed": {...}}                                       single wrapper
//   {"embeds": [{...}, ...]}                               plural wrapper
//   {"content": "...", "embed": {...}}                     with a message
// Code pasted inside ```json fences or with trailing commas is tolerated.

function parseEmbedJsonCode(raw) {
  let text = String(raw || '').trim();
  if (!text) throw new Error('No code provided.');
  // Accept code pasted inside ```json ...``` fences.
  const fence = text.match(/^```[a-zA-Z]*\s*([\s\S]*?)\s*```$/);
  if (fence) text = fence[1].trim();
  // Tolerate trailing commas before } or ] (common in hand-pasted code).
  text = text.replace(/,\s*([}\]])/g, '$1');
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new Error(error.message);
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new Error('The code must be a JSON object.');
  }
  const source = data.embeds?.[0] || data.embed || data;
  if (typeof source !== 'object' || source === null || Array.isArray(source)) {
    throw new Error('No embed object found.');
  }
  if (!source.title && !source.description && !Array.isArray(source.fields) && !source.author?.name) {
    throw new Error('The embed has no title, description or fields.');
  }
  return { source, content: typeof data.content === 'string' ? data.content : null };
}

function embedCodeToState(source, content) {
  const urlOf = (value) => (typeof value === 'string' ? value : value?.url || null);
  const colorOf = (value) => {
    if (value === undefined || value === null) return null;
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 0xffffff) {
      return `#${value.toString(16).padStart(6, '0')}`.toUpperCase();
    }
    if (typeof value === 'string') {
      const hex = value.replace(/^#/, '');
      if (/^[0-9a-f]{6}$/i.test(hex)) return `#${hex}`.toUpperCase();
    }
    return null;
  };
  const fields = Array.isArray(source.fields)
    ? source.fields
        .filter((field) => field && field.name != null && field.value != null)
        .slice(0, 25)
        .map((field) => ({
          name: String(field.name).slice(0, 256),
          value: String(field.value).slice(0, 1024),
          inline: Boolean(field.inline)
        }))
    : [];
  const author = source.author?.name
    ? {
        name: String(source.author.name).slice(0, 256),
        iconUrl: urlOf(source.author.icon_url || source.author.iconURL || source.author.iconUrl),
        url: source.author.url || source.author.link || null
      }
    : null;
  const footer = source.footer?.text
    ? {
        text: String(source.footer.text).slice(0, 2048),
        iconUrl: urlOf(source.footer.icon_url || source.footer.iconURL || source.footer.iconUrl)
      }
    : null;
  return {
    title: source.title ? String(source.title).slice(0, 256) : null,
    description: source.description ? String(source.description).slice(0, 4096) : null,
    color: colorOf(source.color),
    author,
    footer,
    thumbnail: urlOf(source.thumbnail),
    image: urlOf(source.image),
    timestamp: Boolean(source.timestamp),
    fields,
    content
  };
}

function buildEmbedFromState(state) {
  const embed = new EmbedBuilder();
  if (state.title) embed.setTitle(state.title);
  if (state.description) embed.setDescription(state.description);
  if (state.color) embed.setColor(state.color);
  if (state.author) {
    const author = { name: state.author.name };
    if (state.author.iconUrl) author.iconURL = state.author.iconUrl;
    if (state.author.url) author.url = state.author.url;
    embed.setAuthor(author);
  }
  if (state.footer) {
    const footer = { text: state.footer.text };
    if (state.footer.iconUrl) footer.iconURL = state.footer.iconUrl;
    embed.setFooter(footer);
  }
  if (state.thumbnail) embed.setThumbnail(state.thumbnail);
  if (state.image) embed.setImage(state.image);
  if (state.timestamp) embed.setTimestamp();
  if (state.fields.length) embed.addFields(state.fields);
  return embed;
}

function embedFromRawCode(raw) {
  const { source, content } = parseEmbedJsonCode(raw);
  const state = embedCodeToState(source, content);
  return { embed: buildEmbedFromState(state), content: state.content };
}

module.exports = [
  {
    name: 'help',
    description: 'Show all commands',
    async execute({ message, prefix }) {
      const list = module.exports.map((cmd) => `**${prefix}${cmd.name}** - ${cmd.description}`).join('\n');
      const embed = new EmbedBuilder()
        .setColor('#5865F2')
        .setTitle('Bot Commands')
        .setDescription(list)
        .setFooter({ text: 'Easy Discord Bot' });
      message.reply({ embeds: [embed] }).catch(() => {});
    }
  },

  {
    name: 'ping',
    description: 'Check bot latency',
    async execute({ message }) {
      const sent = await message.reply({ content: 'Pinging...' }).catch(() => null);
      if (!sent) return;
      const latency = sent.createdTimestamp - message.createdTimestamp;
      await sent.edit(`Pong! Latency: **${latency}ms**`).catch(() => {});
    }
  },

  {
    name: 'info',
    description: 'Show guild info',
    async execute({ message }) {
      const guild = message.guild;
      const embed = new EmbedBuilder()
        .setColor('#00b894')
        .setTitle(guild.name)
        .setThumbnail(guild.iconURL({ dynamic: true }))
        .addFields(
          { name: 'Members', value: String(guild.memberCount), inline: true },
          { name: 'Owner', value: `<@${guild.ownerId}>`, inline: true },
          { name: 'Created', value: `<t:${Math.floor(guild.createdTimestamp / 1000)}:F>`, inline: true },
          { name: 'Boosts', value: String(guild.premiumSubscriptionCount || 0), inline: true }
        );
      message.reply({ embeds: [embed] }).catch(() => {});
    }
  },

  {
    name: 'user',
    description: 'Show user details',
    async execute({ message, args }) {
      const user = message.mentions.users.first() || message.author;
      const member = message.guild.members.cache.get(user.id) || await message.guild.members.fetch(user.id).catch(() => null);
      const embed = new EmbedBuilder()
        .setColor('#feca57')
        .setTitle(user.tag)
        .setThumbnail(user.displayAvatarURL({ dynamic: true }))
        .addFields(
          { name: 'ID', value: user.id, inline: true },
          { name: 'Bot', value: user.bot ? 'Yes' : 'No', inline: true },
          { name: 'Joined', value: member ? `<t:${Math.floor(member.joinedTimestamp / 1000)}:F>` : 'Unknown', inline: true }
        );
      message.reply({ embeds: [embed] }).catch(() => {});
    }
  },

  {
    name: 'avatar',
    description: 'Show a user avatar',
    async execute({ message, args }) {
      const user = message.mentions.users.first() || message.author;
      message.reply({ content: user.displayAvatarURL({ format: 'png', size: 4096, dynamic: true }) }).catch(() => {});
    }
  },

  {
    name: 'say',
    description: 'Make the bot say something',
    async execute({ message, args }) {
      const ownerId = process.env.OWNER_ID;
      if (ownerId && message.author.id !== ownerId) {
        return safeReply(message, 'Only the bot owner can use this command.');
      }
      const text = args.join(' ');
      if (!text) return safeReply(message, 'Usage: say <message>');
      await message.delete().catch(() => {});
      message.channel.send({ content: text }).catch(() => {});
    }
  },

  {
    name: 'embed',
    description: 'Send a custom embed — plain text or raw embed JSON code',
    async execute({ message, args }) {
      const ownerId = process.env.OWNER_ID;
      if (ownerId && message.author.id !== ownerId) {
        return safeReply(message, 'Only the bot owner can use this command.');
      }
      const text = args.join(' ').trim();
      if (!text) return safeReply(message, 'Usage: embed <message or embed JSON>');

      // Raw code mode: paste pure embed JSON and it turns into an embed.
      if (text.startsWith('{') || text.startsWith('```')) {
        try {
          const { embed, content } = embedFromRawCode(text);
          message.channel.send({ embeds: [embed], ...(content ? { content } : {}) }).catch(() => {});
        } catch (error) {
          safeReply(message, `**Invalid embed JSON** — ${error.message}`);
        }
        return;
      }

      const embed = new EmbedBuilder().setColor('#5865F2').setDescription(text);
      message.channel.send({ embeds: [embed] }).catch(() => {});
    }
  },

  {
    name: 'purge',
    description: 'Delete multiple messages',
    async execute({ message, args }) {
      if (!message.member.permissions.has(PermissionsBitField.Flags.ManageMessages)) {
        return safeReply(message, 'You need the Manage Messages permission.');
      }
      const count = Number(args[0] || 0);
      if (!count || count < 1 || count > 100) {
        return safeReply(message, 'Usage: purge <1-100>');
      }
      const deleted = await message.channel.bulkDelete(count, true).catch(() => null);
      if (!deleted) return safeReply(message, 'I could not delete those messages.');
      const reply = await message.channel.send({ content: `Deleted ${deleted.size} messages.` }).catch(() => null);
      if (reply) setTimeout(() => reply.delete().catch(() => {}), 5000);
    }
  },

  {
    name: 'kick',
    description: 'Kick a member',
    async execute({ message, args }) {
      if (!message.member.permissions.has(PermissionsBitField.Flags.KickMembers)) {
        return safeReply(message, 'You need the Kick Members permission.');
      }
      const target = message.mentions.members.first() || message.guild.members.cache.get(args[0]);
      if (!target) return safeReply(message, 'Mention a member or provide a user ID.');
      if (!target.kickable) return safeReply(message, 'I cannot kick that member.');
      const reason = args.slice(1).join(' ') || 'No reason provided';
      await target.kick(reason);
      const text = getCustomMessage(guildConfigs, message.guild.id, 'kick', `Kicked **{user}** for: {reason}`, {
        user: target.user.tag,
        reason: reason
      });
      safeReply(message, text);
    }
  },

  {
    name: 'ban',
    description: 'Ban a member',
    async execute({ message, args }) {
      if (!message.member.permissions.has(PermissionsBitField.Flags.BanMembers)) {
        return safeReply(message, 'You need the Ban Members permission.');
      }
      const target = message.mentions.members.first() || message.guild.members.cache.get(args[0]);
      const reason = args.slice(1).join(' ') || 'No reason provided';
      if (target) {
        if (!target.bannable) return safeReply(message, 'I cannot ban that member.');
        await target.ban({ reason });
        const text = getCustomMessage(guildConfigs, message.guild.id, 'ban', `Banned **{user}** for: {reason}`, {
          user: target.user.tag,
          reason: reason
        });
        return safeReply(message, text);
      }
      if (!args[0]) return safeReply(message, 'Usage: ban <userId|@member> [reason]');
      await message.guild.bans.create(args[0], { reason }).catch(() => null);
      const text = getCustomMessage(guildConfigs, message.guild.id, 'ban', `Banned user ID **{userId}** for: {reason}`, {
        userId: args[0],
        reason: reason
      });
      safeReply(message, text);
    }
  },

  {
    name: 'unban',
    description: 'Unban a user',
    async execute({ message, args }) {
      if (!message.member.permissions.has(PermissionsBitField.Flags.BanMembers)) {
        return safeReply(message, 'You need the Ban Members permission.');
      }
      const userId = args[0];
      if (!userId) return safeReply(message, 'Usage: unban <userId>');
      await message.guild.bans.remove(userId).catch(() => null);
      safeReply(message, `Unbanned user ID **${userId}**.`);
    }
  },

  {
    name: 'mute',
    description: 'Mute a member',
    async execute({ message, args }) {
      if (!message.member.permissions.has(PermissionsBitField.Flags.ModerateMembers)) {
        return safeReply(message, 'You need the Moderate Members permission.');
      }
      const target = message.mentions.members.first() || message.guild.members.cache.get(args[0]);
      if (!target) return safeReply(message, 'Mention a member or provide a user ID.');
      const duration = Number(args[1] || 0);
      const ms = duration > 0 ? duration * 60000 : 0;
      if (ms > 0) {
        await target.timeout(ms, 'Muted by command');
        const text = getCustomMessage(guildConfigs, message.guild.id, 'mute', `Muted **{user}** for **{duration}** minutes.`, {
          user: target.user.tag,
          duration: duration
        });
        return safeReply(message, text);
      }
      await target.timeout(null, 'Muted by command');
      const text = getCustomMessage(guildConfigs, message.guild.id, 'mute', `Muted **{user}**.`, {
        user: target.user.tag
      });
      safeReply(message, text);
    }
  },

  {
    name: 'unmute',
    description: 'Remove timeout from a member',
    async execute({ message, args }) {
      if (!message.member.permissions.has(PermissionsBitField.Flags.ModerateMembers)) {
        return safeReply(message, 'You need the Moderate Members permission.');
      }
      const target = message.mentions.members.first() || message.guild.members.cache.get(args[0]);
      if (!target) return safeReply(message, 'Mention a member or provide a user ID.');
      await target.timeout(null, 'Timeout removed by command');
      safeReply(message, `Unmuted **${target.user.tag}**.`);
    }
  },

  {
    name: 'slowmode',
    description: 'Set slowmode in seconds',
    async execute({ message, args }) {
      if (!message.member.permissions.has(PermissionsBitField.Flags.ManageChannels)) {
        return safeReply(message, 'You need the Manage Channels permission.');
      }
      const seconds = Number(args[0] || 0);
      if (!seconds || seconds < 0 || seconds > 21600) {
        return safeReply(message, 'Usage: slowmode <0-21600>');
      }
      await message.channel.setRateLimitPerUser(seconds);
      safeReply(message, `Set slowmode to **${seconds}** seconds.`);
    }
  },

  {
    name: 'lock',
    description: 'Lock a channel',
    async execute({ message }) {
      if (!message.member.permissions.has(PermissionsBitField.Flags.ManageChannels)) {
        return safeReply(message, 'You need the Manage Channels permission.');
      }
      await message.channel.permissionOverwrites.edit(message.guild.id, { SendMessages: false });
      safeReply(message, `Locked **${message.channel.name}**.`);
    }
  },

  {
    name: 'unlock',
    description: 'Unlock a channel',
    async execute({ message }) {
      if (!message.member.permissions.has(PermissionsBitField.Flags.ManageChannels)) {
        return safeReply(message, 'You need the Manage Channels permission.');
      }
      await message.channel.permissionOverwrites.edit(message.guild.id, { SendMessages: null });
      safeReply(message, `Unlocked **${message.channel.name}**.`);
    }
  },

  {
    name: 'warn',
    description: 'Warn a member',
    async execute({ message, args, warns }) {
      if (!message.member.permissions.has(PermissionsBitField.Flags.ModerateMembers)) {
        return safeReply(message, 'You need the Moderate Members permission.');
      }
      const target = message.mentions.members.first() || message.guild.members.cache.get(args[0]);
      if (!target) return safeReply(message, 'Mention a member or provide a user ID.');
      const reason = args.slice(1).join(' ') || 'No reason provided';
      const key = `${message.guild.id}:${target.id}`;
      const count = warns.get(key) || 0;
      warns.set(key, count + 1);
      const text = getCustomMessage(guildConfigs, message.guild.id, 'warn', `Warned **{user}** ({count} warning{plural}) for: {reason}`, {
        user: target.user.tag,
        count: count + 1,
        plural: count + 1 > 1 ? 's' : '',
        reason: reason
      });
      safeReply(message, text);
    }
  },

  {
    name: 'warnings',
    description: 'Check warnings for a user',
    async execute({ message, args, warns }) {
      if (!message.member.permissions.has(PermissionsBitField.Flags.ModerateMembers)) {
        return safeReply(message, 'You need the Moderate Members permission.');
      }
      const target = message.mentions.members.first() || message.guild.members.cache.get(args[0]);
      if (!target) return safeReply(message, 'Mention a member or provide a user ID.');
      const key = `${message.guild.id}:${target.id}`;
      const count = warns.get(key) || 0;
      safeReply(message, `**${target.user.tag}** has **${count}** warning(s).`);
    }
  },

  {
    name: 'welcome',
    description: 'Set the welcome channel',
    async execute({ message, guildConfigs, args }) {
      if (!message.member.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
        return safeReply(message, 'You need the Manage Server permission.');
      }
      const channel = message.mentions.channels.first() || message.guild.channels.cache.get(args[0]);
      if (!channel) return safeReply(message, 'Mention a channel or provide a channel ID.');
      const subArg = (args[1] || '').toLowerCase();
      const useEmbed = subArg === 'embed' || subArg === 'true';
      const config = guildConfigs.get(message.guild.id) || { welcomeChannelId: null, welcomeEmbed: false };
      config.welcomeChannelId = channel.id;
      config.welcomeEmbed = useEmbed;
      guildConfigs.set(message.guild.id, config);
      safeReply(message, `Welcome channel set to **${channel.name}** (Embed mode: **${useEmbed ? 'Enabled' : 'Disabled'}**).`);
    }
  },

  {
    name: 'levelup',
    description: 'Set the level up message channel',
    async execute({ message, guildConfigs, args }) {
      if (!message.member.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
        return safeReply(message, 'You need the Manage Server permission.');
      }
      const channel = message.mentions.channels.first() || message.guild.channels.cache.get(args[0]);
      if (!channel) return safeReply(message, 'Mention a channel or provide a channel ID.');
      const subArg = (args[1] || '').toLowerCase();
      const useEmbed = subArg === 'embed' || subArg === 'true';
      const config = guildConfigs.get(message.guild.id) || { levelUpChannelId: null, levelUpEmbed: false };
      config.levelUpChannelId = channel.id;
      config.levelUpEmbed = useEmbed;
      guildConfigs.set(message.guild.id, config);
      safeReply(message, `Level up channel set to **${channel.name}** (Embed mode: **${useEmbed ? 'Enabled' : 'Disabled'}**).`);
    }
  },

  {
    name: 'poll',
    description: 'Create a simple poll',
    async execute({ message, args }) {
      const text = args.join(' ');
      if (!text) return safeReply(message, 'Usage: poll <question>');
      const poll = await message.channel.send({ content: `📊 **Poll**\n${text}` }).catch(() => null);
      if (!poll) return;
      await poll.react('👍');
      await poll.react('👎');
    }
  },

  {
    name: 'coinflip',
    description: 'Flip a coin',
    async execute({ message }) {
      const result = Math.random() < 0.5 ? 'Heads' : 'Tails';
      safeReply(message, `Coinflip: **${result}**`);
    }
  },

  {
    name: 'roll',
    description: 'Roll a dice',
    async execute({ message, args }) {
      const sides = Number(args[0] || 6);
      if (!sides || sides < 1) return safeReply(message, 'Usage: roll <sides>');
      const value = Math.floor(Math.random() * sides) + 1;
      safeReply(message, `🎲 You rolled **${value}** out of **${sides}**.`);
    }
  },

  {
    name: '8ball',
    description: 'Ask the magic 8-ball',
    async execute({ message, args }) {
      const question = args.join(' ');
      if (!question) return safeReply(message, 'Usage: 8ball <question>');
      const answers = [
        'Yes.', 'No.', 'Definitely.', 'Ask again later.', 'Signs point to yes.', 'My sources say no.', 'It is certain.', 'Very doubtful.'
      ];
      const answer = answers[Math.floor(Math.random() * answers.length)];
      safeReply(message, `🎱 **${answer}**`);
    }
  },

  {
    name: 'choose',
    description: 'Choose between options',
    async execute({ message, args }) {
      if (args.length < 2) return safeReply(message, 'Usage: choose <option1> <option2> ...');
      const choice = args[Math.floor(Math.random() * args.length)];
      safeReply(message, `I choose: **${choice}**`);
    }
  },

  {
    name: 'rps',
    description: 'Play rock paper scissors',
    async execute({ message, args }) {
      const choices = ['rock', 'paper', 'scissors'];
      const userChoice = (args[0] || '').toLowerCase();
      if (!choices.includes(userChoice)) {
        return safeReply(message, 'Usage: rps <rock|paper|scissors>');
      }
      const botChoice = choices[Math.floor(Math.random() * choices.length)];
      const wins = {
        rock: 'scissors',
        paper: 'rock',
        scissors: 'paper'
      };
      let result = 'It\'s a draw!';
      if (wins[userChoice] === botChoice) result = 'You win!';
      if (wins[botChoice] === userChoice) result = 'I win!';
      safeReply(message, `You picked **${userChoice}**, I picked **${botChoice}**. ${result}`);
    }
  },

  {
    name: 'ticket',
    description: 'Create a support ticket channel',
    async execute({ message }) {
      const category = message.guild.channels.cache.find((channel) => channel.type === 4 && channel.name.toLowerCase().includes('tickets'));
      const channelName = `ticket-${message.author.username.toLowerCase()}`;
      const created = await message.guild.channels.create({
        name: channelName,
        type: 0,
        parent: category ? category.id : null,
        permissionOverwrites: [
          { id: message.guild.id, deny: [PermissionsBitField.Flags.ViewChannel] },
          { id: message.author.id, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages] }
        ]
      }).catch(() => null);
      if (!created) return safeReply(message, 'Could not create ticket channel.');
      safeReply(message, `Ticket created: <#${created.id}>`);
    }
  },

  {
    name: 'role',
    description: 'Give a role by name to yourself',
    async execute({ message, args }) {
      const roleName = args.join(' ');
      if (!roleName) return safeReply(message, 'Usage: role <role-name>');
      const role = message.guild.roles.cache.find((item) => item.name.toLowerCase() === roleName.toLowerCase());
      if (!role) return safeReply(message, `I could not find the role **${roleName}**.`);
      if (message.member.roles.cache.has(role.id)) {
        await message.member.roles.remove(role);
        return safeReply(message, `Removed the **${role.name}** role.`);
      }
      await message.member.roles.add(role);
      safeReply(message, `Added the **${role.name}** role.`);
    }
  },

  {
    name: 'servericon',
    description: 'Show the server icon',
    async execute({ message }) {
      const url = message.guild.iconURL({ dynamic: true, size: 4096 });
      message.reply({ content: url || 'No server icon available.' }).catch(() => {});
    }
  },

  {
    name: 'uptime',
    description: 'Show bot uptime',
    async execute({ message, client }) {
      const ms = client.uptime;
      const days = Math.floor(ms / (1000 * 60 * 60 * 24));
      const hours = Math.floor((ms / (1000 * 60 * 60)) % 24);
      const minutes = Math.floor((ms / (1000 * 60)) % 60);
      safeReply(message, `Uptime: **${days}d ${hours}h ${minutes}m**`);
    }
  }
];
