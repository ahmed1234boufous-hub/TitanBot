// modals/cv2/modcv2.js — Moderation CV2 panel modals
import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { buildModerationPanel, getModEmbeds, saveModEmbeds, CV2_FLAGS, isValidUrl, parseHexColor, MOD_ACTIONS } from '../../../services/cv2Panels.js';
import { embedCodeToState } from '../../../utils/embedCodeImport.js';
import { logger } from '../../../utils/logger.js';

function guard(interaction) {
    if (!interaction.guild) return false;
    return interaction.memberPermissions?.has(PermissionFlagsBits.ModerateMembers);
}

async function respondWithPanel(interaction, client, guildId) {
    const guild = client.guilds.cache.get(guildId) || interaction.guild;
    const panel = await buildModerationPanel(client, guild);
    await interaction.reply({ components: [panel], flags: CV2_FLAGS }).catch(() => {});
}

const saveModEmbedModal = async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return;
        const guildId = args[0] || interaction.guildId;
        const action = args[1];
        if (!MOD_ACTIONS.includes(action)) return;

        const title = interaction.fields.getTextInputValue('title').trim();
        const description = interaction.fields.getTextInputValue('description').trim();
        const colorStr = interaction.fields.getTextInputValue('color').trim();
        const footer = interaction.fields.getTextInputValue('footer').trim();
        const image = interaction.fields.getTextInputValue('image').trim();

        const hex = colorStr.replace('#', '');
        const color = /^[0-9A-Fa-f]{6}$/.test(hex) ? parseInt(hex, 16) : 0xED4245;

        if (image && !isValidUrl(image)) {
            return await interaction.reply({ content: '❌ Image URL must be a valid http(s) URL.', flags: MessageFlags.Ephemeral });
        }

        const embeds = await getModEmbeds(client, guildId);
        embeds[action] = {
            title: title || `🛡️ ${action} — action taken`,
            description,
            color,
            ...(footer ? { footer } : {}),
            ...(image ? { image } : {}),
        };
        await saveModEmbeds(client, guildId, embeds);
        await respondWithPanel(interaction, client, guildId);
    } catch (error) {
        logger.error('[mcv2 modal] failed:', error);
        await interaction.reply({ content: 'Failed to save the embed.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }
};

// "Paste Code" modal: action + pasted embed JSON / Components V2 code →
// that action's moderation embed.
const savePasteCodeModal = async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return;
        const guildId = args[0] || interaction.guildId;
        const action = (interaction.fields.getTextInputValue('action') || '').trim().toLowerCase();
        if (!MOD_ACTIONS.includes(action)) {
            return await interaction.reply({
                content: `❌ Unknown action **${action}** — use one of: ${MOD_ACTIONS.join(', ')}.`,
                flags: MessageFlags.Ephemeral,
            });
        }

        const raw = interaction.fields.getTextInputValue('code');
        let parsed;
        try {
            parsed = embedCodeToState(raw);
        } catch (error) {
            return await interaction.reply({
                content: `❌ **Invalid embed code** — ${String(error.message || error).slice(0, 250)}`,
                flags: MessageFlags.Ephemeral,
            });
        }

        const { state } = parsed;
        if (state.image && !isValidUrl(state.image)) {
            return await interaction.reply({ content: '❌ Image URL must be a valid http(s) URL.', flags: MessageFlags.Ephemeral });
        }

        const color = typeof state.color === 'number'
            ? state.color
            : (state.color ? parseHexColor(state.color, 0xED4245) : 0xED4245);

        const embeds = await getModEmbeds(client, guildId);
        embeds[action] = {
            title: state.title || `🛡️ ${action} — action taken`,
            description: state.description || '**{user}** was moderated by **{moderator}**.\n**Reason:** {reason}',
            color,
            ...(state.footer?.text ? { footer: state.footer.text } : {}),
            ...(state.image ? { image: state.image } : {}),
            enabled: true,
        };
        await saveModEmbeds(client, guildId, embeds);
        await respondWithPanel(interaction, client, guildId);
        await interaction.followUp({
            content: `✅ ${parsed.kind === 'cv2' ? 'Components V2 code' : 'Embed code'} imported — the **${action}** embed was updated.`,
            flags: MessageFlags.Ephemeral,
        }).catch(() => {});
    } catch (error) {
        logger.error('[mcv2 modal paste] failed:', error);
        await interaction.reply({ content: 'Failed to import the embed code.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }
};

export default [
    { name: 'mcv2_modal', execute: saveModEmbedModal },
    { name: 'mcv2_modal_paste', execute: savePasteCodeModal },
];
