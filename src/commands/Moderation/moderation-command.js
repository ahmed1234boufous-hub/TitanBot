// moderation-command.js — /moderation-command : every moderation action in ONE slash command
// plus a Components V2 panel (/moderation-command panel) to edit all moderation embeds.
import {
    SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder, MessageFlags,
    ChannelType,
} from 'discord.js';
import {
    buildModerationPanel, buildModActionEmbed, getModEmbeds, CV2_FLAGS,
} from '../../services/cv2Panels.js';
import { logger } from '../../utils/logger.js';

function userOption(cmd, { name = 'user', required = true } = {}) {
    return cmd.addUserOption(o => o.setName(name).setDescription('Target user').setRequired(required));
}
function reasonOption(cmd) {
    return cmd.addStringOption(o => o.setName('reason').setDescription('Reason for the action').setRequired(false));
}
function durationOption(cmd) {
    return cmd.addIntegerOption(o => o.setName('minutes').setDescription('Duration in minutes (timeout)').setRequired(true).setMinValue(1).setMaxValue(40320));
}
function numberOption(cmd) {
    return cmd.addIntegerOption(o => o.setName('amount').setDescription('Amount (messages)').setRequired(true).setMinValue(1).setMaxValue(100));
}

async function sendActionEmbed(interaction, action, vars) {
    const embeds = await getModEmbeds(interaction.client, interaction.guildId);
    const embed = buildModActionEmbed(embeds, action, EmbedBuilder, { server: interaction.guild.name, moderator: interaction.user.tag, ...vars });
    if (embed) {
        await interaction.channel.send({ embeds: [embed] }).catch(() => {});
    }
    await interaction.editReply({ content: `✅ \`${action}\` completed.`, components: [] }).catch(() => {});
}

async function targetMember(interaction) {
    const user = interaction.options.getUser('user', true);
    return { user, member: await interaction.guild.members.fetch(user.id).catch(() => null) };
}

export default {
    data: new SlashCommandBuilder()
        .setName('moderation-command')
        .setDescription('All moderation commands in one place')
        .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)

        .addSubcommand(sc => sc.setName('panel').setDescription('Open the moderation embed control panel'))

        .addSubcommand(sc => { userOption(sc); reasonOption(sc); return sc.setName('ban').setDescription('Ban a member'); })
        .addSubcommand(sc => { userOption(sc); reasonOption(sc); return sc.setName('kick').setDescription('Kick a member'); })
        .addSubcommand(sc => { userOption(sc); durationOption(sc); reasonOption(sc); return sc.setName('timeout').setDescription('Timeout a member'); })
        .addSubcommand(sc => { userOption(sc); return sc.setName('untimeout').setDescription('Remove a timeout'); })
        .addSubcommand(sc => { userOption(sc); reasonOption(sc); return sc.setName('unban').setDescription('Unban a user by ID'); })
        .addSubcommand(sc => { userOption(sc); reasonOption(sc); return sc.setName('warn').setDescription('Warn a member'); })
        .addSubcommand(sc => { numberOption(sc); return sc.setName('purge').setDescription('Bulk delete messages'); })
        .addSubcommand(sc => {
            return sc.setName('lock')
                .setDescription('Lock a channel')
                .addChannelOption(o => o.setName('channel').setDescription('Channel to lock').addChannelTypes(ChannelType.GuildText).setRequired(false));
        })
        .addSubcommand(sc => {
            return sc.setName('unlock')
                .setDescription('Unlock a channel')
                .addChannelOption(o => o.setName('channel').setDescription('Channel to unlock').addChannelTypes(ChannelType.GuildText).setRequired(false));
        })
        .addSubcommand(sc => {
            return sc.setName('say')
                .setDescription('Send a message as the bot')
                .addStringOption(o => o.setName('message').setDescription('Message to send').setRequired(true));
        })
        .addSubcommand(sc => {
            return sc.setName('dm')
                .setDescription('DM a member as the bot')
                .addUserOption(o => o.setName('user').setDescription('Member to DM').setRequired(true))
                .addStringOption(o => o.setName('message').setDescription('Message to send').setRequired(true));
        }),

    async execute(interaction, guildConfig, client) {
        const sub = interaction.options.getSubcommand();

        try {
            if (sub === 'panel') {
                if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
                    return await interaction.reply({ content: 'You need the **Manage Server** permission to open the panel.', flags: MessageFlags.Ephemeral });
                }
                const panel = await buildModerationPanel(client, interaction.guild);
                return await interaction.reply({ components: [panel], flags: CV2_FLAGS });
            }

            await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});

            const vars = { moderator: interaction.user.tag, server: interaction.guild.name };

            switch (sub) {
                case 'ban': {
                    const { user } = await targetMember(interaction);
                    const reason = interaction.options.getString('reason') || 'No reason provided';
                    await interaction.guild.members.ban(user.id, { reason: `${interaction.user.tag}: ${reason}` });
                    await sendActionEmbed(interaction, 'ban', { ...vars, user: user.tag, reason });
                    break;
                }
                case 'kick': {
                    const { user, member } = await targetMember(interaction);
                    const reason = interaction.options.getString('reason') || 'No reason provided';
                    if (!member) throw new Error('Member not in this server.');
                    await member.kick(`${interaction.user.tag}: ${reason}`);
                    await sendActionEmbed(interaction, 'kick', { ...vars, user: user.tag, reason });
                    break;
                }
                case 'timeout': {
                    const { user, member } = await targetMember(interaction);
                    const minutes = interaction.options.getInteger('minutes', true);
                    const reason = interaction.options.getString('reason') || 'No reason provided';
                    if (!member) throw new Error('Member not in this server.');
                    await member.timeout(minutes * 60_000, `${interaction.user.tag}: ${reason}`);
                    await sendActionEmbed(interaction, 'timeout', { ...vars, user: user.tag, reason, duration: `${minutes} min` });
                    break;
                }
                case 'untimeout': {
                    const { user, member } = await targetMember(interaction);
                    if (!member) throw new Error('Member not in this server.');
                    await member.timeout(null);
                    await interaction.editReply({ content: `✅ Timeout removed for **${user.tag}**.` });
                    break;
                }
                case 'unban': {
                    const user = interaction.options.getUser('user', true);
                    const reason = interaction.options.getString('reason') || 'No reason provided';
                    await interaction.guild.members.unban(user.id, `${interaction.user.tag}: ${reason}`);
                    await sendActionEmbed(interaction, 'unban', { ...vars, user: user.tag, reason });
                    break;
                }
                case 'warn': {
                    const { user } = await targetMember(interaction);
                    const reason = interaction.options.getString('reason') || 'No reason provided';
                    await sendActionEmbed(interaction, 'warn', { ...vars, user: user.tag, reason });
                    break;
                }
                case 'purge': {
                    const amount = interaction.options.getInteger('amount', true);
                    await interaction.channel.bulkDelete(amount, true);
                    await sendActionEmbed(interaction, 'purge', { ...vars, reason: `${amount} messages deleted` });
                    break;
                }
                case 'lock':
                case 'unlock': {
                    const channel = interaction.options.getChannel('channel') || interaction.channel;
                    const reason = interaction.options.getString('reason') || (sub === 'lock' ? 'Locked by moderator' : 'Unlocked by moderator');
                    await channel.permissionOverwrites.edit(interaction.guild.roles.everyone, { SendMessages: sub === 'lock' ? false : null });
                    await sendActionEmbed(interaction, sub, { ...vars, reason });
                    break;
                }
                case 'say': {
                    const message = interaction.options.getString('message', true);
                    await interaction.channel.send({ content: message.slice(0, 2000) });
                    await interaction.editReply({ content: '✅ Message sent.' });
                    break;
                }
                case 'dm': {
                    const user = interaction.options.getUser('user', true);
                    const message = interaction.options.getString('message', true);
                    const ok = await user.send(message.slice(0, 2000)).then(() => true).catch(() => false);
                    await interaction.editReply({ content: ok ? `✅ DM sent to **${user.tag}**.` : `❌ Could not DM **${user.tag}** (DMs closed).` });
                    break;
                }
                default:
                    await interaction.editReply({ content: 'Unknown subcommand.' });
            }
        } catch (error) {
            logger.error(`[moderation-command:${sub}] failed:`, error);
            const msg = { content: `❌ ${error.message || 'Something went wrong.'}`, components: [] };
            if (interaction.deferred || interaction.replied) await interaction.editReply(msg).catch(() => {});
            else await interaction.reply({ ...msg, flags: MessageFlags.Ephemeral }).catch(() => {});
        }
    },
};
