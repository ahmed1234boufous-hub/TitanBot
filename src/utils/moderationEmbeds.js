// moderationEmbeds.js — editable embed templates for every moderation action.
// Fixed: buildModerationActionEmbed previously used `await import()` inside a
// non-async function (hard SyntaxError that crashed the whole module).
// Extended: templates now exist for ALL actions shipped by /moderation-command.

import { EmbedBuilder } from 'discord.js';

export const DEFAULT_MODERATION_TEMPLATES = {
  timeout: {
    title: '⏳ User Timed Out',
    description: '**Target:** {target}\n**Moderator:** {moderator}\n**Duration:** {duration}\n**Reason:** {reason}',
    color: '#5865F2',
    footer: 'TitanBot Moderation'
  },
  untimeout: {
    title: '✅ Timeout Removed',
    description: '**Target:** {target}\n**Moderator:** {moderator}\n**Reason:** {reason}',
    color: '#57F287',
    footer: 'TitanBot Moderation'
  },
  warn: {
    title: '⚠️ User Warned',
    description: '**Target:** {target}\n**Moderator:** {moderator}\n**Reason:** {reason}\n**Total Warns:** {totalWarns}',
    color: '#FAA61A',
    footer: 'TitanBot Moderation'
  },
  ban: {
    title: '🚫 User Banned',
    description: '**Target:** {target}\n**Moderator:** {moderator}\n**Reason:** {reason}\n**Case ID:** #{caseId}',
    color: '#ED4245',
    footer: 'TitanBot Moderation'
  },
  unban: {
    title: '✅ User Unbanned',
    description: '**Target:** {target}\n**Moderator:** {moderator}\n**Reason:** {reason}\n**Case ID:** #{caseId}',
    color: '#57F287',
    footer: 'TitanBot Moderation'
  },
  kick: {
    title: '👢 User Kicked',
    description: '**Target:** {target}\n**Moderator:** {moderator}\n**Reason:** {reason}\n**Case ID:** #{caseId}',
    color: '#E67E22',
    footer: 'TitanBot Moderation'
  },
  purge: {
    title: '🧹 Messages Purged',
    description: '**Channel:** {channel}\n**Moderator:** {moderator}\n**Deleted:** {amount} messages',
    color: '#99AAB5',
    footer: 'TitanBot Moderation'
  },
  lock: {
    title: '🔒 Channel Locked',
    description: '**Channel:** {channel}\n**Moderator:** {moderator}\n**Reason:** {reason}',
    color: '#ED4245',
    footer: 'TitanBot Moderation'
  },
  unlock: {
    title: '🔓 Channel Unlocked',
    description: '**Channel:** {channel}\n**Moderator:** {moderator}',
    color: '#57F287',
    footer: 'TitanBot Moderation'
  },
  dm: {
    title: '📨 Staff DM Delivered',
    description: '**Recipient:** {target}\n**Moderator:** {moderator}\n**Message:** {message}',
    color: '#5865F2',
    footer: 'TitanBot Moderation'
  },
  say: {
    title: '💬 Message Sent',
    description: '**Channel:** {channel}\n**Moderator:** {moderator}\n**Message:** {message}',
    color: '#3498DB',
    footer: 'TitanBot Moderation'
  },
  massban: {
    title: '⛔ Mass Ban Executed',
    description: '**Moderator:** {moderator}\n**Reason:** {reason}\n**Users:** {targets}',
    color: '#ED4245',
    footer: 'TitanBot Moderation'
  },
  masskick: {
    title: '👢 Mass Kick Executed',
    description: '**Moderator:** {moderator}\n**Reason:** {reason}\n**Users:** {targets}',
    color: '#E67E22',
    footer: 'TitanBot Moderation'
  },
  warnings: {
    title: '📜 Warning History',
    description: '**Target:** {target}\n**Total warns:** {totalWarns}\n**Requested by:** {moderator}',
    color: '#FAA61A',
    footer: 'TitanBot Moderation'
  },
};

export const MODERATION_ACTIONS = {
  timeout: 'Timeout',
  untimeout: 'Untimeout',
  warn: 'Warn',
  ban: 'Ban',
  unban: 'Unban',
  kick: 'Kick',
  purge: 'Purge',
  lock: 'Lock',
  unlock: 'Unlock',
  dm: 'DM',
  say: 'Say',
  massban: 'Mass Ban',
  masskick: 'Mass Kick',
  warnings: 'Warnings',
};

/** Tokens each action accepts in title/description/footer. */
export const MODERATION_ACTION_TOKENS = {
  timeout: '{target} {moderator} {reason} {duration}',
  untimeout: '{target} {moderator} {reason}',
  warn: '{target} {moderator} {reason} {totalWarns}',
  ban: '{target} {moderator} {reason} {caseId}',
  unban: '{target} {moderator} {reason} {caseId}',
  kick: '{target} {moderator} {reason} {caseId}',
  purge: '{channel} {moderator} {amount}',
  lock: '{channel} {moderator} {reason}',
  unlock: '{channel} {moderator}',
  dm: '{target} {moderator} {message}',
  say: '{channel} {moderator} {message}',
  massban: '{moderator} {reason} {targets}',
  masskick: '{moderator} {reason} {targets}',
  warnings: '{target} {moderator} {totalWarns}',
};

function replaceTokens(value, variables = {}) {
  if (typeof value !== 'string') return value;
  let result = value;
  for (const [key, variable] of Object.entries(variables)) {
    const token = `{${key}}`;
    const raw = variable == null ? '' : String(variable);
    result = result.split(token).join(raw);
  }
  return result;
}

function normalizeHexColor(color) {
  if (typeof color === 'number') return color;
  if (typeof color !== 'string') return undefined;
  const trimmed = color.trim();
  if (!trimmed) return undefined;
  const normalized = trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
  if (/^#[0-9A-Fa-f]{6}$/.test(normalized)) {
    return Number.parseInt(normalized.slice(1), 16);
  }
  return undefined;
}

function getActionDefaults(action) {
  return DEFAULT_MODERATION_TEMPLATES[action] || DEFAULT_MODERATION_TEMPLATES.timeout;
}

export function getModerationEmbedConfig(guildConfig, action) {
  const actionKey = action || 'timeout';
  const config = guildConfig?.moderationEmbeds || {};
  const defaults = getActionDefaults(actionKey);
  const saved = config[actionKey] || {};
  return {
    ...defaults,
    ...saved,
    title: saved.title || defaults.title,
    description: saved.description || defaults.description,
    color: saved.color || defaults.color,
    footer: saved.footer || defaults.footer,
    image: saved.image || undefined,
  };
}

export function buildModerationActionEmbed(guildConfig, action, variables = {}) {
  const template = getModerationEmbedConfig(guildConfig, action);
  const description = replaceTokens(template.description || '', variables);
  const title = replaceTokens(template.title || '', variables);
  const footer = replaceTokens(template.footer || '', variables);
  const color = normalizeHexColor(template.color) ?? 0x5865F2;

  const embed = new EmbedBuilder()
    .setTitle(title)
    .setDescription(description)
    .setColor(color);

  if (footer) {
    embed.setFooter({ text: footer });
  }

  if (template.image) {
    embed.setImage(template.image);
  }

  return embed;
}

export function buildModerationDashboardPreview(guildConfig, action, variables = {}) {
  return buildModerationActionEmbed(guildConfig, action, variables);
}

/** Count customized fields for one action (for panel status lines). */
export function countModerationOverrides(guildConfig, action) {
  const saved = guildConfig?.moderationEmbeds?.[action] || {};
  return ['title', 'description', 'color', 'footer', 'image']
    .filter((key) => saved[key] !== undefined && saved[key] !== '').length;
}
