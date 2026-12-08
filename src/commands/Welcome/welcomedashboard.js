// welcomedashboard.js — /welcome-dashboard : fully customizable Welcome module dashboard
// (Components V2 control panel for welcome & goodbye: embed editing, channels,
//  pings, card style, thumbnail, timestamp, previews, toggles and reset)
import { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } from 'discord.js';
import { buildWelcomePanel, CV2_FLAGS } from '../../services/cv2Panels.js';
import { logger } from '../../utils/logger.js';

export default {
    data: new SlashCommandBuilder()
        .setName('welcome-dashboard')
        .setDescription('Open the Welcome dashboard (fully customizable, Components V2)')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

    async execute(interaction) {
        try {
            if (!interaction.inGuild()) {
                return await interaction.reply({ content: 'This command can only be used in a server.', flags: MessageFlags.Ephemeral });
            }

            if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
                return await interaction.reply({ content: 'You need the **Manage Server** permission to use this command.', flags: MessageFlags.Ephemeral });
            }

            const panel = await buildWelcomePanel(interaction.client, interaction.guild);
            await interaction.reply({ components: [panel], flags: CV2_FLAGS });
        } catch (error) {
            logger.error('[welcome-dashboard] failed:', error);
            await interaction.reply({ content: 'An error occurred while opening the Welcome dashboard.', flags: MessageFlags.Ephemeral }).catch(() => {});
        }
    },
};
