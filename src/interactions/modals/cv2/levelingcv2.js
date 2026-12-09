// modals/cv2/levelingcv2.js — Leveling CV2 panel modals
import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { getLevelingConfig, saveLevelingConfig } from '../../../utils/database.js';
import { buildLevelingPanel, CV2_FLAGS, isValidUrl, parseHexColor } from '../../../services/cv2Panels.js';
import { embedCodeToState } from '../../../utils/embedCodeImport.js';
import { logger } from '../../../utils/logger.js';

function guard(interaction) {
    if (!interaction.guild) return false;
    return interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild);
}

async function respondWithPanel(interaction, client, guildId) {
    const guild = client.guilds.cache.get(guildId) || interaction.guild;
    const panel = await buildLevelingPanel(client, guild);
    await interaction.reply({ components: [panel], flags: CV2_FLAGS }).catch(() => {});
}

const saveLevelUpModal = async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return;
        const guildId = args[0] || interaction.guildId;
        const title = interaction.fields.getTextInputValue('title').trim();
        const description = interaction.fields.getTextInputValue('description').trim();
        const colorStr = interaction.fields.getTextInputValue('color').trim();
        const footer = interaction.fields.getTextInputValue('footer').trim();
        const image = interaction.fields.getTextInputValue('image').trim();

        const hex = colorStr.replace('#', '');
        const color = /^[0-9A-Fa-f]{6}$/.test(hex) ? parseInt(hex, 16) : 0xFEE75C;

        if (image && !isValidUrl(image)) {
            return await interaction.reply({ content: '❌ Image URL must be a valid http(s) URL.', flags: MessageFlags.Ephemeral });
        }

        const cfg = await getLevelingConfig(client, guildId);
        await saveLevelingConfig(client, guildId, {
            ...cfg,
            levelUpEmbed: {
                title: title || '🎉 Level Up!',
                description,
                color,
                ...(footer ? { footer: { text: footer } } : {}),
                ...(image ? { image: { url: image } } : {}),
            },
        });
        await respondWithPanel(interaction, client, guildId);
    } catch (error) {
        logger.error('[lcv2 modal levelup] failed:', error);
        await interaction.reply({ content: 'Failed to save the embed.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }
};

// "Paste Code" modal: pasted embed JSON / Components V2 code turns into the
// level-up embed (placeholders like {user} {level} {xp} keep working).
const savePasteLevelUpModal = async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return;
        const guildId = args[0] || interaction.guildId;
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

        const cfg = await getLevelingConfig(client, guildId);
        const color = typeof state.color === 'number'
            ? state.color
            : (state.color ? parseHexColor(state.color, 0xFEE75C) : 0xFEE75C);

        await saveLevelingConfig(client, guildId, {
            ...cfg,
            levelUpEmbed: {
                title: state.title || '🎉 Level Up!',
                description: state.description || 'GG {user}, you reached level {level}!',
                color,
                ...(state.footer?.text ? { footer: { text: state.footer.text } } : {}),
                ...(state.image ? { image: { url: state.image } } : {}),
            },
        });
        await respondWithPanel(interaction, client, guildId);
        await interaction.followUp({
            content: `✅ ${parsed.kind === 'cv2' ? 'Components V2 code' : 'Embed code'} imported — the level-up embed was updated.`,
            flags: MessageFlags.Ephemeral,
        }).catch(() => {});
    } catch (error) {
        logger.error('[lcv2 modal paste levelup] failed:', error);
        await interaction.reply({ content: 'Failed to import the embed code.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }
};

const saveXpModal = async (interaction, client, args) => {
    try {
        if (!guard(interaction)) return;
        const guildId = args[0] || interaction.guildId;
        const cfg = await getLevelingConfig(client, guildId);

        const xpRaw = parseInt(interaction.fields.getTextInputValue('xp_per_message').trim(), 10);
        const channelRaw = interaction.fields.getTextInputValue('levelup_channel').trim();

        const updates = { ...cfg };
        if (Number.isFinite(xpRaw)) updates.xpPerMessage = Math.min(Math.max(xpRaw, 1), 100);
        if (channelRaw) {
            const guild = client.guilds.cache.get(guildId) || interaction.guild;
            const ch = guild.channels.cache.get(channelRaw);
            if (!ch) return await interaction.reply({ content: '❌ Level-up channel ID not found.', flags: MessageFlags.Ephemeral });
            updates.levelUpChannel = channelRaw;
        }

        await saveLevelingConfig(client, guildId, updates);
        await respondWithPanel(interaction, client, guildId);
    } catch (error) {
        logger.error('[lcv2 modal xp] failed:', error);
        await interaction.reply({ content: 'Failed to save settings.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }
};

export default [
    { name: 'lcv2_modal_levelup', execute: saveLevelUpModal },
    { name: 'lcv2_modal_paste_levelup', execute: savePasteLevelUpModal },
    { name: 'lcv2_modal_xp', execute: saveXpModal },
];
