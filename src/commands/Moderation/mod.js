// mod.js — /mod dashboard
// Thin entry to the shared Moderation Control Panel (same panel as
// /moderation dashboard and /moderation-command panel).

import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';
import { replyUserError, ErrorTypes } from '../../utils/errorHandler.js';
import { logger } from '../../utils/logger.js';
import { openModPanel, hasPanelPermission } from './modules/mod_panel.js';

export default {
  data: new SlashCommandBuilder()
    .setName('mod')
    .setDescription('Open the moderation control panel')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand(subcommand =>
      subcommand
        .setName('dashboard')
        .setDescription('Open the moderation embed editor dashboard')
    ),
  category: 'moderation',

  async execute(interaction, config, client) {
    if (!hasPanelPermission(interaction)) {
      return await replyUserError(interaction, { type: ErrorTypes.PERMISSION, message: 'You need the **Manage Server** permission to manage moderation embeds.' });
    }

    logger.info('Moderation dashboard opened via /mod', { guildId: interaction.guildId, userId: interaction.user.id });
    return await openModPanel(interaction, client);
  },
};
