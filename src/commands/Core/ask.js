// ask.js — /ask <question>: detailed AI answers. Provider chain: ChatGPT
// browser mode (optional) → Gemini → Kimi K3.1 Pro → Nemotron 3 Ultra →
// Qwen → Nemotron 3.5 Lightning → DeepSeek — the backups only answer when
// Gemini is unavailable. Keys come from Railway Variables (GEMINI_API_KEY;
// NVIDIA_API_KEY covers the Kimi/Nemotron/Qwen NIM backups, with optional
// KIMI_API_KEY and QWEN_API_KEY overrides; DEEPSEEK_API_KEY). Answers are
// grounded in Al-Maktaba Al-Shamela (shamela.ws) passages when available,
// paginated with buttons, and end with a Sources & Citations page.
// You can also just @mention the bot or reply to one of its messages.
import { SlashCommandBuilder } from 'discord.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { isAIEnabled, aiSetupLines, sendAIAnswer } from '../../services/aiService.js';
import { successEmbed } from '../../utils/embeds.js';
import { logger } from '../../utils/logger.js';
import { replyUserError, ErrorTypes } from '../../utils/errorHandler.js';

const MAX_QUESTION_LENGTH = 1000;

export default {
    slashOnly: true,

    data: new SlashCommandBuilder()
        .setName('ask')
        .setDescription('Ask the AI a detailed question (ChatGPT/Gemini/Kimi/Nemotron/Qwen/DeepSeek + Shamela)')
        .setDMPermission(false)
        .addStringOption((option) =>
            option
                .setName('question')
                .setDescription('What do you want to ask the AI? (also works via @mention)')
                .setRequired(true)
                .setMaxLength(MAX_QUESTION_LENGTH),
        ),

    async execute(interaction, config, client) {
        try {
            const deferred = await InteractionHelper.safeDefer(interaction);
            if (!deferred) return;

            if (!isAIEnabled()) {
                return await interaction.editReply({
                    embeds: [successEmbed('AI is not configured yet', aiSetupLines())],
                }).catch(() => {});
            }

            const question = interaction.options.getString('question', true).trim();
            if (!question) {
                return await replyUserError(interaction, {
                    type: ErrorTypes.USER_INPUT,
                    message: 'Please provide a question.',
                });
            }

            await sendAIAnswer(interaction, question);
        } catch (error) {
            logger.error('ask command failed:', error);
            await replyUserError(interaction, {
                type: ErrorTypes.UNKNOWN,
                message: 'The AI request failed. Please try again in a moment.',
            });
        }
    },
};
