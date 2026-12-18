// aiDashboardButtons.js — button handlers of /ai-dashboard (part 7/7).
//
//   aidash:back              → back to the main panel (also Refresh)
//   aidash:edit:<section>    → open the section's edit modal
//   aidash:tog:<sec>:<key>   → flip one boolean setting, re-render
//   aidash:preview           → sample answer card (ephemeral follow-up)
//   aidash:reset             → open the reset confirmation modal
//
// Every handler re-checks the permission (Administrator or bot owner) —
// the panel is ephemeral but the custom ids are not a secret.

import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { getAISettings, saveAISettings } from '../../services/ai/settings.js';
import {
    buildDashboardMain,
    buildSectionPanel,
    buildEditModal,
    buildResetModal,
    buildPreviewPayload,
    DASHBOARD_SECTIONS,
} from '../../services/ai/dashboard.js';
import { isBotOwner } from '../../config/bot.js';
import { logger } from '../../utils/logger.js';

const SECTION_IDS = new Set(DASHBOARD_SECTIONS.map((s) => s.id));

function canManage(interaction) {
    return Boolean(
        interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)
        || isBotOwner(interaction.user?.id),
    );
}

function deny(interaction) {
    return interaction.reply({
        content: 'You need the **Administrator** permission to use the AI dashboard.',
        flags: MessageFlags.Ephemeral,
    }).catch(() => {});
}

const aiDashboard = {
    name: 'aidash',

    async execute(interaction, client, args = []) {
        if (!canManage(interaction)) return deny(interaction);
        const [action, argA, argB] = args;

        try {
            switch (action) {
                case 'back': {
                    const settings = await getAISettings();
                    return await interaction.update(buildDashboardMain(settings));
                }

                case 'edit': {
                    if (!SECTION_IDS.has(argA)) {
                        return interaction.reply({ content: 'Unknown section.', flags: MessageFlags.Ephemeral }).catch(() => {});
                    }
                    const settings = await getAISettings();
                    const modal = buildEditModal(argA, settings);
                    if (!modal) return interaction.reply({ content: 'This section has no modal.', flags: MessageFlags.Ephemeral }).catch(() => {});
                    return await interaction.showModal(modal);
                }

                case 'tog': {
                    // argA = settings section, argB = boolean key
                    const settings = await getAISettings();
                    const current = settings?.[argA]?.[argB];
                    if (typeof current !== 'boolean' && current !== undefined) {
                        return interaction.reply({ content: 'That setting is not a toggle.', flags: MessageFlags.Ephemeral }).catch(() => {});
                    }
                    const saved = await saveAISettings({ [argA]: { [argB]: current === false } });
                    return await interaction.update(buildSectionPanel(argA, saved)).catch(async () => {
                        await interaction.update(buildDashboardMain(saved)).catch(() => {});
                    });
                }

                case 'preview': {
                    const settings = await getAISettings();
                    const payload = buildPreviewPayload(settings);
                    return await interaction.followUp({
                        components: payload.components,
                        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
                    }).catch(() => {});
                }

                case 'reset': {
                    return await interaction.showModal(buildResetModal());
                }

                default:
                    logger.debug(`[ai-dashboard] unknown action "${action}"`);
                    return interaction.deferUpdate().catch(() => {});
            }
        } catch (error) {
            logger.error(`[ai-dashboard] action ${action} failed:`, error?.message || error);
            if (!interaction.replied && !interaction.deferred) {
                return interaction.reply({
                    content: `Dashboard action failed: \`${String(error?.message || error).slice(0, 160)}\``,
                    flags: MessageFlags.Ephemeral,
                }).catch(() => {});
            }
            return interaction.followUp({
                content: `Dashboard action failed: \`${String(error?.message || error).slice(0, 160)}\``,
                flags: MessageFlags.Ephemeral,
            }).catch(() => {});
        }
    },
};

export default [aiDashboard];
