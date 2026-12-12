// ask.js — /ask <question>: AI answers powered by your Gemini API key
// (GEMINI_API_KEY) set in Railway Variables. Gold paginated embeds with citations.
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
        .setDescription('Ask the AI a question (Gemini-powered)')
        .setDMPermission(false)
        .addStringOption((option) =>
            option
                .setName('question')
                .setDescription('What do you want to ask the AI?')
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
