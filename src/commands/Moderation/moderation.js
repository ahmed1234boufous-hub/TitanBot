// moderation.js — /moderation
// Components V2 dashboard for every moderation embed template.
// `dashboard` opens the shared panel; `edit <action>` jumps straight into
// the editor modal for one action.

import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';
import { replyUserError, ErrorTypes } from '../../utils/errorHandler.js';
import { logger } from '../../utils/logger.js';
import { MODERATION_ACTIONS } from '../../utils/moderationEmbeds.js';
import { openModPanel, openEmbedEditorDirect, hasPanelPermission } from './modules/mod_panel.js';

export default {
  data: new SlashCommandBuilder()
    .setName('moderation')
    .setDescription('Manage moderation command embeds')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand(subcommand =>
      subcommand
        .setName('dashboard')
        .setDescription('Open the moderation embed dashboard')
    )
    .addSubcommand(subcommand =>
      subcommand
        .setName('edit')
        .setDescription('Edit one moderation embed template')
        .addStringOption(option =>
          option
            .setName('action')
            .setDescription('Which moderation action to edit')
            .setRequired(true)
            .addChoices(...Object.entries(MODERATION_ACTIONS).map(([value, label]) => ({ name: label, value })))
        )
    ),
  category: 'moderation',

  async execute(interaction, config, client) {
    if (!hasPanelPermission(interaction)) {
      return await replyUserError(interaction, { type: ErrorTypes.PERMISSION, message: 'You need the **Manage Server** permission to manage moderation embeds.' });
    }

    const subcommand = interaction.options.getSubcommand();

    if (subcommand === 'edit') {
      const action = interaction.options.getString('action');
      logger.info(`Moderation embed editor opened for ${action}`, { guildId: interaction.guildId });
      return await openEmbedEditorDirect(interaction, client, action);
    }

    return await openModPanel(interaction, client);
  },
};
