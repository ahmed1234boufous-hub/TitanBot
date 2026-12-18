// aiDashboardModals.js — modal-submit handlers of /ai-dashboard (part 7/7).
//
//   aidashm:<section>          section edit modal → save + fresh panel
//   aidashm:provider:<id>      provider slot modal
//   aidashm:minor:<index>      minor slot modal
//   aidashm:reset              confirmation (must type RESET)
//
// The modal response is a NEW ephemeral dashboard panel showing the saved
// state (a modal submit cannot edit the original panel message, so the
// refreshed panel is delivered as the modal's reply).

import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { getAISettings, saveAISettings, resetAISettings } from '../../services/ai/settings.js';
import {
    buildDashboardMain,
    buildSectionPanel,
    patchForModal,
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

/** Read one modal field (empty string when absent). */
function fieldGetter(interaction) {
    return (name) => {
        try {
            return interaction.fields?.getTextInputValue(name) ?? '';
        } catch {
            return '';
        }
    };
}

async function respondWithPanel(interaction, payload, note = '') {
    if (!interaction.deferred && !interaction.replied) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
    }
    // The deferred reply MUST be edited first — a never-edited defer stays
    // "thinking…" forever; the optional note is a second ephemeral message.
    await interaction.editReply(payload).catch(() => {});
    if (note) {
        await interaction.followUp({ content: note, flags: MessageFlags.Ephemeral }).catch(() => {});
    }
}

const aiDashboardModal = {
    name: 'aidashm',

    async execute(interaction, client, args = []) {
        if (!canManage(interaction)) return deny(interaction);
        const [kind, arg] = args;
        const get = fieldGetter(interaction);

        try {
            // ---- reset confirmation ----
            if (kind === 'reset') {
                if (String(get('confirm') || '').trim().toUpperCase() !== 'RESET') {
                    return interaction.reply({ content: 'Reset cancelled — you did not type RESET.', flags: MessageFlags.Ephemeral }).catch(() => {});
                }
                const settings = await resetAISettings();
                return await respondWithPanel(interaction, buildDashboardMain(settings), '♻️ All AI settings were reset to defaults.');
            }

            // ---- everything else: patch → save → panel ----
            const settings = await getAISettings();
            const { patch, note } = patchForModal(interaction.customId, get, settings);
            const saved = await saveAISettings(patch);

            const panel = SECTION_IDS.has(kind)
                ? buildSectionPanel(kind, saved)
                : buildSectionPanel(
                    kind === 'provider' ? 'providers' : kind === 'minor' ? 'minors' : '',
                    saved,
                );

            const savedNote = note
                || (SECTION_IDS.has(kind) || kind === 'provider' || kind === 'minor' ? '✅ Saved.' : '');
            return await respondWithPanel(interaction, panel, savedNote);
        } catch (error) {
            logger.error(`[ai-dashboard] modal ${interaction.customId} failed:`, error?.message || error);
            if (!interaction.deferred && !interaction.replied) {
                await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
            }
            return interaction.editReply({
                content: `Could not save: \`${String(error?.message || error).slice(0, 200)}\``,
            }).catch(() => {});
        }
    },
};

export default [aiDashboardModal];
