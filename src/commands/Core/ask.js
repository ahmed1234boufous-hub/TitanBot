// ask.js — /ask <question>: detailed AI answers powered by your Gemini API
// key (GEMINI_API_KEY) set in Railway Variables — or, when ChatGPT browser
// mode is enabled (AI_CHATGPT_BROWSER=true), by ChatGPT first with Gemini,
// and DeepSeek (DEEPSEEK_API_KEY) as the final fallback whenever Gemini is
// unavailable. Answers are grounded in Al-Maktaba Al-Shamela (shamela.ws)
// passages when available, paginated with buttons, and end with a Sources
// & Citations page.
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
        .setDescription('Ask the AI a detailed question (ChatGPT/Gemini/DeepSeek + Shamela library)')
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
