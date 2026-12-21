import { pickAvatarColor } from './encoding';
import { cleanTelegramText } from './telegramFormat';
import type { ConnectChannel, ConnectPost, ConnectPostsByChannel } from './connect';
import type { Chat, ChatMessage, GerehAppState, MediaAttachment } from './types';

export type { ConnectPostsByChannel } from './connect';

export const CONNECT_SNAPSHOT_KEY = 'pasargad_connect_snapshot_v1';
/** Imported channels and bot chats keep only the most recent messages to bound storage. */
export const MESSAGE_CAP = 20;
export const connectChatId = (channelId: string) => `connect-${channelId}`;

const trimmed = (messages: ChatMessage[]) => messages.slice(-MESSAGE_CAP);
const latestTime = (messages: ChatMessage[]) => (messages.length ? messages[messages.length - 1].timestamp : undefined);

function safeHttps(value?: string): string | undefined {
  return value && /^https:\/\//i.test(value) ? value : undefined;
}

function defaultMime(kind: ConnectPost['media'][number]['kind']): string {
  if (kind === 'photo' || kind === 'sticker') return 'image/jpeg';
  if (kind === 'video' || kind === 'roundvideo') return 'video/mp4';
  if (kind === 'voice') return 'audio/ogg';
  if (kind === 'audio') return 'audio/mpeg';
  return 'application/octet-stream';
}

function defaultName(media: ConnectPost['media'][number], index: number): string {
  if (media.name) return cleanTelegramText(media.name);
  if (media.kind === 'photo') return `عکس ${index + 1}`;
  if (media.kind === 'video') return `ویدئو ${index + 1}.mp4`;
  if (media.kind === 'roundvideo') return 'پیام ویدئویی';
  if (media.kind === 'voice') return 'پیام صوتی';
  if (media.kind === 'audio') return `فایل صوتی ${index + 1}.mp3`;
  if (media.kind === 'sticker') return 'استیکر';
  return `فایل ${index + 1}`;
}

function toMediaAttachment(post: ConnectPost, index: number, channelUsername: string): MediaAttachment | null {
  const media = post.media[index];
  if (!media) return null;
  const direct = safeHttps(media.url);
  const fallback = safeHttps(media.fallbackUrl);
  const primary = direct || fallback;
  const postLink = safeHttps(media.link) || safeHttps(post.link) || (channelUsername && post.externalId ? `https://t.me/${channelUsername}/${post.externalId}` : undefined);
  const poster = safeHttps(media.poster);
  const source = primary || '';
  const name = media.name || '';
  const mime = media.mime || '';

  // Legacy workers sometimes stored a video thumbnail as `photo`. Use all
  // available metadata (and the actual media URL) to recover the real kind.
  const isVideo = media.kind === 'video' || media.kind === 'roundvideo'
    || mime.startsWith('video/') || Boolean(poster)
    || /\.(mp4|webm|mov|m4v|mkv)(?:\?|$)/i.test(source) || /\.(mp4|webm|mov|m4v|mkv)$/i.test(name);
  const isAudio = !isVideo && (media.kind === 'voice' || media.kind === 'audio'
    || mime.startsWith('audio/') || /\.(mp3|ogg|opus|wav|m4a|flac)(?:\?|$)/i.test(source));
  const isSticker = !isVideo && !isAudio && (media.kind === 'sticker' || mime === 'image/webp');
  const subtype: ConnectPost['media'][number]['kind'] = isVideo
    ? (media.kind === 'roundvideo' ? 'roundvideo' : 'video')
    : isAudio ? (media.kind === 'voice' ? 'voice' : 'audio')
      : isSticker ? 'sticker' : media.kind === 'file' ? 'file' : 'photo';

  // Photos without a direct image cannot be rendered; other media can fall
  // back to the original Telegram post when bytes require MTProto.
  if ((subtype === 'photo' || subtype === 'sticker') && !primary) return null;
  if (!primary && !poster && !postLink) return null;

  // If an old worker stored only a jpg thumbnail for a video, show its poster
  // and Telegram link instead of handing an image to the video element.
  const directIsImage = Boolean(primary && /\.(jpg|jpeg|png|webp)(?:\?|$)/i.test(primary) && !primary.includes('/connect/media'));
  const videoSource = isVideo && directIsImage ? undefined : primary;
  const videoPoster = isVideo && directIsImage ? (poster || primary) : poster;

  return {
    kind: subtype === 'photo' || subtype === 'sticker' ? 'image' : isAudio && primary ? 'voice' : 'file',
    name: defaultName({ ...media, kind: subtype }, index),
    mimeType: mime || defaultMime(subtype),
    sizeBytes: media.size || 0,
    chunkCount: 1,
    chunkSize: media.size || 0,
    sha256Hex: '',
    // Remote media stays external (never bloats the encrypted vault).
    dataUrl: '',
    externalUrl: isVideo ? (videoSource || postLink) : (primary || postLink),
    fallbackUrl: fallback || (direct && direct !== primary ? direct : undefined),
    posterUrl: videoPoster,
    durationLabel: media.duration ? cleanTelegramText(media.duration) : undefined,
    mediaSubtype: subtype,
    postLink,
  };
}



/**
 * One Telegram post becomes one chat message: cleaned & formatted text plus
 * all of its media (photo, video, round video, voice, audio, sticker, files, albums).
 */
export function connectPostsToMessages(channel: ConnectChannel, posts: ConnectPost[]): ChatMessage[] {
  const result: ChatMessage[] = [];
  const ordered = [...posts].sort((a, b) => a.publishedAt - b.publishedAt);
  const chatId = connectChatId(channel.id);

  for (const post of ordered) {
    const postUrl = safeHttps(post.link) || (channel.username && post.externalId ? `https://t.me/${channel.username}/${post.externalId}` : undefined);
    const cleanedText = cleanTelegramText(post.text || post.caption || '');
    const replyRef = post.replyTo?.text || post.replyTo?.author
      ? {
          id: post.replyTo.url || `reply-${post.id}`,
          senderName: cleanTelegramText(post.replyTo.author || channel.title || `@${channel.username}`),
          preview: cleanTelegramText(post.replyTo.text || 'پیام قبلی'),
        }
      : undefined;

    const attachments = (post.media || [])
      .map((_, index) => toMediaAttachment(post, index, channel.username))
      .filter((media): media is MediaAttachment => Boolean(media));

    const base: Omit<ChatMessage, 'id' | 'text'> = {
      chatId,
      senderId: `telegram:${channel.id}`,
      senderName: cleanTelegramText(channel.title || `@${channel.username}`),
      outgoing: false,
      timestamp: post.publishedAt,
      status: 'delivered',
      transport: 'manual',
      replyTo: replyRef,
      viewsLabel: post.views ? cleanTelegramText(post.views) : undefined,
      forwardedFrom: post.forwardedFrom ? cleanTelegramText(post.forwardedFrom) : undefined,
      postUrl,
    };

    if (!attachments.length) {
      if (!cleanedText) continue;
      result.push({
        ...base,
        id: `connect-post-${post.id}`,
        text: cleanedText,
      });
      continue;
    }

    result.push({
      ...base,
      id: `connect-post-${post.id}`,
      text: cleanedText,
      media: attachments[0],
      album: attachments.length > 1 ? attachments : undefined,
    });
  }
  return result;
}

export function connectChannelToChat(channel: ConnectChannel, existing?: Chat, lastMessageAt?: number): Chat {
  const cleanTitle = cleanTelegramText(channel.title || `@${channel.username}`);
  return {
    id: connectChatId(channel.id),
    kind: 'channel',
    title: cleanTitle && cleanTitle !== `@${channel.username}` ? cleanTitle : (existing?.title && existing.title !== `@${channel.username}` ? existing.title : `@${channel.username}`),
    subtitle: `@${channel.username}`,
    description: channel.description ? cleanTelegramText(channel.description) : existing?.description,
    avatarColor: existing?.avatarColor || pickAvatarColor(connectChatId(channel.id)),
    // Keep a saved picture (data URL) once stored; otherwise prefer fresh primary URL with fallback.
    avatarUrl: existing?.avatarUrl?.startsWith('data:') ? existing.avatarUrl : (channel.avatarUrl || existing?.avatarUrl),
    fallbackAvatarUrl: channel.fallbackAvatarUrl || existing?.fallbackAvatarUrl,
    pinned: existing?.pinned,
    muted: existing?.muted,
    unreadCount: existing?.unreadCount || 0,
    lastMessageAt: lastMessageAt || existing?.lastMessageAt || channel.lastSyncAt || Date.now(),
    channelHandle: channel.username,
    channelRole: 'announcement',
    isOwner: false,
    estimatedSubscribers: channel.subscribers ?? existing?.estimatedSubscribers,
    channelSettings: {
      onlyAdminsPost: true,
      slowModeSeconds: 0,
      commentsEnabled: false,
      signatureEnabled: false,
      notifySubscribers: true,
      publicDirectory: false,
    },
    connectChannelId: channel.id,
  };
}

/** Merge server data; channels the user deleted locally stay deleted. */
export function mergeConnectSnapshot(
  state: GerehAppState,
  incomingChannels: ConnectChannel[],
  postsByChannel: ConnectPostsByChannel,
): GerehAppState {
  const removed = new Set(state.removedChatIds || []);
  const channels = incomingChannels.filter((channel) => !removed.has(connectChatId(channel.id)));
  const channelById = new Map(channels.map((channel) => [channel.id, channel]));
  const activeConnectIds = new Set(channels.map((channel) => channel.id));
  const messages: GerehAppState['messages'] = { ...state.messages };

  const chats = state.chats
    .filter((chat) => !chat.connectChannelId || activeConnectIds.has(chat.connectChannelId))
    .map((chat) => {
      if (!chat.connectChannelId) return chat;
      const channel = channelById.get(chat.connectChannelId);
      if (!channel) return chat;
      if (!Object.prototype.hasOwnProperty.call(postsByChannel, channel.id)) {
        return connectChannelToChat(channel, chat, chat.lastMessageAt);
      }
      const incoming = trimmed(connectPostsToMessages(channel, postsByChannel[channel.id] || []));
      messages[chat.id] = incoming;
      return connectChannelToChat(channel, chat, latestTime(incoming) || chat.lastMessageAt);
    });

  const existingConnectIds = new Set(chats.map((chat) => chat.connectChannelId).filter(Boolean));
  for (const channel of channels) {
    if (existingConnectIds.has(channel.id)) continue;
    const id = connectChatId(channel.id);
    const incoming = trimmed(connectPostsToMessages(channel, postsByChannel[channel.id] || []));
    messages[id] = incoming;
    chats.push(connectChannelToChat(channel, undefined, latestTime(incoming) || channel.lastSyncAt));
  }

  for (const key of Object.keys(messages)) {
    if (key.startsWith('connect-') && !chats.some((chat) => chat.id === key)) delete messages[key];
  }
  return { ...state, chats, messages };
}

/** Refresh a channel's posts with clean formatting & updated media while honoring MESSAGE_CAP. */
export function mergeConnectPosts(
  state: GerehAppState,
  channel: ConnectChannel,
  posts: ConnectPost[],
): { state: GerehAppState; added: number } {
  const id = connectChatId(channel.id);
  const existing = state.messages[id] || [];
  const existingIds = new Set(existing.map((message) => message.id));
  const freshMessages = connectPostsToMessages(channel, posts);
  const added = freshMessages.filter((message) => !existingIds.has(message.id)).length;
  // Replace matching IDs with freshly cleaned/upgraded post objects (fixes old "\\n" / video thumbs!)
  const byId = new Map<string, ChatMessage>();
  for (const msg of existing) byId.set(msg.id, msg);
  for (const msg of freshMessages) byId.set(msg.id, msg);
  const messages = trimmed([...byId.values()].sort((a, b) => a.timestamp - b.timestamp));
  const current = state.chats.find((chat) => chat.id === id);
  return {
    added,
    state: {
      ...state,
      messages: { ...state.messages, [id]: messages },
      chats: current
        ? state.chats.map((chat) => (chat.id === id ? connectChannelToChat(channel, chat, latestTime(messages) || channel.lastSyncAt) : chat))
        : [...state.chats, connectChannelToChat(channel, undefined, latestTime(messages) || channel.lastSyncAt)],
    },
  };
}

/** Channels already in the vault, used when the public snapshot cache is empty. */
export function channelsFromState(state: GerehAppState): ConnectChannel[] {
  return state.chats
    .filter((chat) => chat.connectChannelId)
    .map((chat) => ({
      id: chat.connectChannelId!,
      username: chat.channelHandle || chat.connectChannelId!,
      title: chat.title,
      description: chat.description,
      status: 'active' as const,
      lastSyncAt: chat.lastMessageAt,
      postCount: (state.messages[chat.id] || []).length,
      avatarUrl: chat.avatarUrl,
      fallbackAvatarUrl: chat.fallbackAvatarUrl,
      subscribers: chat.estimatedSubscribers,
    }));
}

export function readConnectSnapshot(): { channels: ConnectChannel[]; posts: ConnectPostsByChannel } | null {
  try {
    const raw = localStorage.getItem(CONNECT_SNAPSHOT_KEY);
    if (!raw) {
      const legacy = localStorage.getItem('pasargad_connect_channels_v1');
      if (!legacy) return null;
      const channels = JSON.parse(legacy) as ConnectChannel[];
      return Array.isArray(channels) ? { channels, posts: {} } : null;
    }
    const value = JSON.parse(raw) as { channels?: ConnectChannel[]; posts?: ConnectPostsByChannel };
    if (!Array.isArray(value.channels)) return null;
    return { channels: value.channels, posts: value.posts || {} };
  } catch {
    return null;
  }
}

export function writeConnectSnapshot(channels: ConnectChannel[], posts: ConnectPostsByChannel) {
  try {
    const capped = Object.fromEntries(Object.entries(posts).map(([id, list]) => [id, list.slice(-MESSAGE_CAP)]));
    localStorage.setItem(CONNECT_SNAPSHOT_KEY, JSON.stringify({ channels, posts: capped }));
  } catch {
    // Storage full: the vault remains the source of truth.
  }
}
