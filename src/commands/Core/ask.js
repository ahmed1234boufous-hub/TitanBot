// ask.js — /ask <question>: detailed AI answers through the hedged-race
// engine (ChatGPT browser mode optional → Gemini → Kimi → Nemotron Ultra →
// Qwen → Nemotron Lightning → DeepSeek). Attach an image with the optional
// `image` option and Gemini vision will look at it; "draw …" prompts get a
// generated picture instead. Answers are grounded in Al-Maktaba Al-Shamela
// (shamela.ws) passages when available, paginated with buttons inside the
// Components V2 card, and end with a Sources & Citations page.
// You can also just @mention the bot or reply to one of its messages.
import { SlashCommandBuilder } from 'discord.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { isAIEnabled, aiSetupLines, sendAIAnswer, collectAttachment } from '../../services/aiService.js';
import { successEmbed } from '../../utils/embeds.js';
import { logger } from '../../utils/logger.js';
import { replyUserError, ErrorTypes } from '../../utils/errorHandler.js';

const MAX_QUESTION_LENGTH = 1000;

export default {
    slashOnly: true,

    data: new SlashCommandBuilder()
        .setName('ask')
        .setDescription('Ask the AI a detailed question (Gemini/Kimi/Nemotron/Qwen + Shamela, images welcome)')
        .setDMPermission(false)
        .addStringOption((option) =>
            option
                .setName('question')
                .setDescription('What do you want to ask the AI? (also works via @mention)')
                .setRequired(true)
                .setMaxLength(MAX_QUESTION_LENGTH),
        )
        .addAttachmentOption((option) =>
            option
                .setName('image')
                .setDescription('Optional image/video the AI can look at (Gemini vision)')
                .setRequired(false),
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

            const attachment = interaction.options.getAttachment('image');
            const attachments = attachment ? [await collectAttachment(attachment)].filter(Boolean) : [];
            await sendAIAnswer(interaction, question, { attachments });
        } catch (error) {
            logger.error('ask command failed:', error);
            await replyUserError(interaction, {
                type: ErrorTypes.UNKNOWN,
                message: 'The AI request failed. Please try again in a moment.',
            });
        }
    },
};
