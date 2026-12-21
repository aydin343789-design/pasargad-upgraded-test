import type { BotPlatform, BotUpdate } from './bots';
import { bytesToHex, randomBytes } from './encoding';
import { MESSAGE_CAP } from './connectChat';
import type { Chat, ChatMessage, GerehAppState } from './types';

export const BOT_PLATFORMS: { id: BotPlatform; title: string; handle: string; color: string }[] = [
  { id: 'telegram', title: 'چت بات تلگرام', handle: 'Telegram Bot', color: 'linear-gradient(135deg,#3390ec,#1c6cc0)' },
  { id: 'rubika', title: 'چت بات روبیکا', handle: 'Rubika Bot', color: 'linear-gradient(135deg,#f75c55,#e33177)' },
  { id: 'bale', title: 'چت بات بله', handle: 'Bale Bot', color: 'linear-gradient(135deg,#28c19a,#0e8f8b)' },
];

export const botChatId = (platform: BotPlatform) => `bot-${platform}`;
const BOT_OFFSET_KEY = 'pasargad_bot_offsets_v1';
export type BotOffsets = Record<string, number | string>;

const uid = () => bytesToHex(randomBytes(4));

function makeMessage(platform: BotPlatform, id: string, text: string, outgoing: boolean, timestamp: number, senderName: string): ChatMessage {
  return {
    id,
    chatId: botChatId(platform),
    senderId: outgoing ? 'me' : `bot-${platform}`,
    senderName,
    outgoing,
    text,
    timestamp,
    status: 'delivered',
    transport: 'manual',
  };
}

export function botWelcomeMessage(platform: BotPlatform): ChatMessage {
  const meta = BOT_PLATFORMS.find((item) => item.id === platform)!;
  return makeMessage(
    platform,
    `bot-welcome-${platform}`,
    `به ${meta.title} خوش آمدید.\nتوکن ربات و Chat ID مقصد را در «تنظیمات → ربات‌ها» وارد کنید. پیام‌های ارسالی و دریافتی این ربات فقط در همین چت می‌مانند و نیازی به سرور شخصی نیست.`,
    false,
    Date.now() - 30_000,
    meta.handle,
  );
}

export function botOutgoingMessage(platform: BotPlatform, text: string): ChatMessage {
  return makeMessage(platform, `bot-out-${platform}-${Date.now()}-${uid()}`, text, true, Date.now(), 'شما');
}

export function botReplyMessage(platform: BotPlatform, text: string): ChatMessage {
  return makeMessage(platform, `bot-reply-${platform}-${Date.now()}-${uid()}`, text, false, Date.now(), BOT_PLATFORMS.find((p) => p.id === platform)!.handle);
}

export function botIncomingMessage(platform: BotPlatform, update: BotUpdate): ChatMessage {
  return makeMessage(platform, `bot-update-${platform}-${update.id}`, update.text, false, update.timestamp, update.senderName || BOT_PLATFORMS.find((p) => p.id === platform)!.handle);
}

export function ensureBotChats(state: GerehAppState): GerehAppState {
  const removed = new Set(state.removedChatIds || []);
  const missing = BOT_PLATFORMS.filter((meta) => !removed.has(botChatId(meta.id)) && !state.chats.some((chat) => chat.id === botChatId(meta.id)));
  if (!missing.length) return state;
  const chats: Chat[] = [...state.chats];
  const messages = { ...state.messages };
  for (const meta of missing) {
    const id = botChatId(meta.id);
    chats.push({
      id,
      kind: 'direct',
      title: meta.title,
      subtitle: meta.handle,
      description: `ارتباط مستقیم با ${meta.handle}`,
      avatarColor: meta.color,
      botPlatform: meta.id,
      unreadCount: 0,
      lastMessageAt: Date.now() - 30_000,
    });
    messages[id] = [botWelcomeMessage(meta.id)];
  }
  return { ...state, chats, messages };
}

export function appendBotMessages(state: GerehAppState, platform: BotPlatform, incoming: ChatMessage[]): GerehAppState {
  if (!incoming.length) return state;
  const id = botChatId(platform);
  const existing = state.messages[id] || [];
  const seen = new Set(existing.map((message) => message.id));
  const fresh = incoming.filter((message) => !seen.has(message.id));
  if (!fresh.length) return state;
  const messages = [...existing, ...fresh].sort((a, b) => a.timestamp - b.timestamp).slice(-MESSAGE_CAP);
  return {
    ...state,
    messages: { ...state.messages, [id]: messages },
    chats: state.chats.map((chat) => chat.id === id
      ? { ...chat, lastMessageAt: fresh[fresh.length - 1].timestamp, unreadCount: chat.unreadCount + fresh.length }
      : chat),
  };
}

export function appendBotOutgoing(state: GerehAppState, platform: BotPlatform, message: ChatMessage): GerehAppState {
  const id = botChatId(platform);
  return {
    ...state,
    messages: { ...state.messages, [id]: [...(state.messages[id] || []), message].slice(-MESSAGE_CAP) },
    chats: state.chats.map((chat) => chat.id === id ? { ...chat, lastMessageAt: message.timestamp } : chat),
  };
}

export function markBotChatRead(state: GerehAppState, platform: BotPlatform): GerehAppState {
  const id = botChatId(platform);
  const chat = state.chats.find((item) => item.id === id);
  if (!chat || !chat.unreadCount) return state;
  return { ...state, chats: state.chats.map((item) => item.id === id ? { ...item, unreadCount: 0 } : item) };
}

export function readBotOffsets(): BotOffsets {
  try {
    const value = JSON.parse(localStorage.getItem(BOT_OFFSET_KEY) || '{}') as BotOffsets;
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

export function writeBotOffsets(offsets: BotOffsets) {
  try { localStorage.setItem(BOT_OFFSET_KEY, JSON.stringify(offsets)); } catch { /* optional cache */ }
}
