// welcomepanel.js — /welcome-panel : fully customizable Components V2 control panel for the Welcome module
// (welcome & goodbye messages, channels, pings, card style, previews — all editable in one panel)
import { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } from 'discord.js';
import { buildWelcomePanel, CV2_FLAGS } from '../../services/cv2Panels.js';
import { logger } from '../../utils/logger.js';

export default {
    data: new SlashCommandBuilder()
        .setName('panel')
        .setDescription('Open the Welcome module control panel (fully customizable, Components V2)')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

    async execute(interaction) {
        try {
            if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
                return await interaction.reply({ content: 'You need the **Manage Server** permission to use this command.', flags: MessageFlags.Ephemeral });
            }

            const panel = await buildWelcomePanel(interaction.client, interaction.guild);
            await interaction.reply({ components: [panel], flags: CV2_FLAGS });
        } catch (error) {
            logger.error('[welcome-panel] failed:', error);
            await interaction.reply({ content: 'An error occurred while opening the Welcome panel.', flags: MessageFlags.Ephemeral }).catch(() => {});
        }
    },
};
