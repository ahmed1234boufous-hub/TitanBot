// ai-dashboard.js — /ai-dashboard (part 7/7 of the AI overhaul): edit every
// AI tunable live from Discord. Administrator (or the bot owner) only.
//
// Everything the panel edits lives in services/ai/settings.js and persists
// in the bot database (key 'ai:settings:v2') — no restarts, no redeploy.
// The panel is ephemeral; the sample answer card (Preview button) opens as
// a second ephemeral message so the dashboard stays open.
import { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } from 'discord.js';
import { getAISettings } from '../../services/ai/settings.js';
import { buildDashboardMain } from '../../services/ai/dashboard.js';
import { isBotOwner } from '../../config/bot.js';

export default {
    slashOnly: true,

    data: new SlashCommandBuilder()
        .setName('ai-dashboard')
        .setDescription('Edit every AI setting — branding, template, buttons, phrases, providers, routing, minors')
        .setDMPermission(false)
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    async execute(interaction) {
        const isAdmin = Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.Administrator));
        if (!isAdmin && !isBotOwner(interaction.user?.id)) {
            return interaction.reply({
                content: 'You need the **Administrator** permission to open the AI dashboard.',
                flags: MessageFlags.Ephemeral,
            }).catch(() => {});
        }

        if (!interaction.deferred && !interaction.replied) {
            await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
        }

        try {
            const settings = await getAISettings();
            await interaction.editReply(buildDashboardMain(settings)).catch(() => {});
        } catch (error) {
            await interaction.editReply({
                content: `The AI dashboard failed to open: \`${String(error?.message || error).slice(0, 200)}\``,
            }).catch(() => {});
        }
    },
};
