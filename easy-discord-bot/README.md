# Easy Discord Bot

A small, original Discord bot designed for easy hosting on Railway.

Features included
- AI answers: mention the bot or use `!ask` / `!glm` (Google Gemini, free tier)
- Moderation: warn, kick, ban, unban, mute, unmute, purge, slowmode, lock, unlock
- Utility: help, ping, info, user, avatar, server icon, welcome channel, uptime
- Fun: coinflip, roll, 8ball, choose, rock-paper-scissors, poll
- Misc: say, embed, role assignment, ticket creation

Quick start
1. Open the `easy-discord-bot` folder.
2. Copy `.env.example` to `.env` and fill in your values.
3. Run:
   npm install
   npm start

Environment variables
- DISCORD_TOKEN (required)
- GEMINI_API_KEY (required for AI answers — free key from https://aistudio.google.com/apikey)
- PREFIX (optional, default: !)
- OWNER_ID (optional)
- AI_MODEL (optional, default: gemini-2.5-flash)
- AI_429_RETRIES (optional, default: 3)

Railway
- Set `DISCORD_TOKEN` and `GEMINI_API_KEY` in Railway → Variables.
- Keep `npm start` as the start command.

Notes
- This project is original and compact.
- It is built for easy deployment and quick editing.
- Code + one API key (GEMINI_API_KEY) = the bot answers questions.
