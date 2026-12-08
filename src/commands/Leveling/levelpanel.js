// levelpanel.js — /leveling-panel : Components V2 control panel for the Leveling module
import { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } from 'discord.js';
import { buildLevelingPanel, CV2_FLAGS } from '../../services/cv2Panels.js';
import { logger } from '../../utils/logger.js';

export default {
    data: new SlashCommandBuilder()
        .setName('panel')
        .setDescription('Open the Leveling module control panel (editable CV2 embeds)')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

    async execute(interaction) {
        try {
            if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
                return await interaction.reply({ content: 'You need the **Manage Server** permission to use this command.', flags: MessageFlags.Ephemeral });
            }

            const panel = await buildLevelingPanel(interaction.client, interaction.guild);
            await interaction.reply({ components: [panel], flags: CV2_FLAGS });
        } catch (error) {
            logger.error('[leveling-panel] failed:', error);
            await interaction.reply({ content: 'An error occurred while opening the Leveling panel.', flags: MessageFlags.Ephemeral }).catch(() => {});
        }
    },
};
