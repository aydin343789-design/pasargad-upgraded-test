/**
 * Cyrus moderation: owner (app maintainer) bans + post takedowns + personal blocks.
 *
 * - Personal blocks are stored locally in the encrypted vault and hide an
 *   author's reels, stories, comments and direct messages on this device.
 * - Owner bans / takedowns are signed by the owner key and published as
 *   retained records on the public relays, so every installed app applies them.
 *
 * Only keys embedded in OWNER_PUBKEYS are trusted for global moderation.
 */
import type { GerehAppState } from './types';
import type { ModerationEvent } from './cyrusNet';

export const OWNER_PUBKEYS: string[] = [
  // آیدین (app owner) — key from his own invite card, shown in پروفایل و لینک دعوت.
  '2Oi-qhUNAI9CJyHfrUSqhcG9_4UIWAw6Y298_aHnlI4',
];

export interface ModerationEntry {
  reason: string;
  at: number;
  by: string;
}

export interface ModerationState {
  ownerKey?: string;
  bans: Record<string, ModerationEntry>;
  takedowns: Record<string, ModerationEntry>;
}

export const EMPTY_MODERATION: ModerationState = { bans: {}, takedowns: {} };

export type ModerationContext = Pick<GerehAppState, 'blocked' | 'moderation'>;

export function ownerKeySet(context: Pick<GerehAppState, 'moderation'> | null | undefined): Set<string> {
  void context; // Legacy persisted ownerKey values are intentionally not trusted.
  return new Set(OWNER_PUBKEYS);
}

export function isOwner(identity: { ed25519Public: string } | null | undefined,
  context: Pick<GerehAppState, 'moderation'> | null | undefined) {
  return Boolean(identity && ownerKeySet(context).has(identity.ed25519Public));
}

export function isBlocked(pub: string | undefined | null, context: ModerationContext | null | undefined) {
  if (!pub || !context) return false;
  return (context.blocked || []).includes(pub) || Boolean(context.moderation?.bans?.[pub]);
}

/** Apply a verified owner event. Newer events win (events carry `at`). */
export function applyModeration(state: ModerationState | undefined, event: ModerationEvent): ModerationState {
  const current: ModerationState = { ...EMPTY_MODERATION, ...(state || {}), bans: { ...(state?.bans || {}) },
    takedowns: { ...(state?.takedowns || {}) } };
  const entry = { reason: event.reason, at: event.at, by: event.by };
  if (event.kind === 'ban' && event.author) {
    if (!current.bans[event.author] || current.bans[event.author].at < event.at) current.bans[event.author] = entry;
  } else if (event.kind === 'unban' && event.author) {
    if (current.bans[event.author] && current.bans[event.author].at < event.at) delete current.bans[event.author];
  } else if (event.kind === 'takedown' && event.postKey) {
    if (!current.takedowns[event.postKey] || current.takedowns[event.postKey].at < event.at) {
      current.takedowns[event.postKey] = entry;
    }
  } else if (event.kind === 'untakedown' && event.postKey) {
    if (current.takedowns[event.postKey] && current.takedowns[event.postKey].at < event.at) {
      delete current.takedowns[event.postKey];
    }
  }
  return current;
}

export function isTakenDown(context: ModerationContext | null | undefined, postKey: string) {
  return Boolean(context?.moderation?.takedowns?.[postKey]);
}
