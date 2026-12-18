// aiDashboardSelects.js — select-menu handlers of /ai-dashboard (part 7/7).
//
//   aidash_sec    → jump to the picked section panel
//   aidash_prov   → open the edit modal of the picked provider slot
//   aidash_minor  → open the edit modal of the picked minor slot (1-3)

import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { getAISettings } from '../../services/ai/settings.js';
import {
    buildDashboardMain,
    buildSectionPanel,
    buildProviderModal,
    buildMinorModal,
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

const sectionSelect = {
    name: 'aidash_sec',

    async execute(interaction) {
        if (!canManage(interaction)) return deny(interaction);
        try {
            const sectionId = interaction.values?.[0];
            if (!SECTION_IDS.has(sectionId)) return interaction.deferUpdate().catch(() => {});
            const settings = await getAISettings();
            return await interaction.update(buildSectionPanel(sectionId, settings));
        } catch (error) {
            logger.error('[ai-dashboard] section select failed:', error?.message || error);
            return interaction.deferUpdate().catch(() => {});
        }
    },
};

const providerSelect = {
    name: 'aidash_prov',

    async execute(interaction) {
        if (!canManage(interaction)) return deny(interaction);
        try {
            const providerId = interaction.values?.[0];
            const settings = await getAISettings();
            const modal = buildProviderModal(providerId, settings);
            if (!modal) return interaction.deferUpdate().catch(() => {});
            return await interaction.showModal(modal);
        } catch (error) {
            logger.error('[ai-dashboard] provider select failed:', error?.message || error);
            return interaction.deferUpdate().catch(() => {});
        }
    },
};

const minorSelect = {
    name: 'aidash_minor',

    async execute(interaction) {
        if (!canManage(interaction)) return deny(interaction);
        try {
            const index = interaction.values?.[0];
            const settings = await getAISettings();
            const modal = buildMinorModal(index, settings);
            if (!modal) return interaction.deferUpdate().catch(() => {});
            return await interaction.showModal(modal);
        } catch (error) {
            logger.error('[ai-dashboard] minor select failed:', error?.message || error);
            return interaction.deferUpdate().catch(() => {});
        }
    },
};

export default [sectionSelect, providerSelect, minorSelect];
