import {
  sealLocalNoteProof,
  signChannelPost,
} from './crypto';
import { bytesToHex, randomBytes } from './encoding';
import { OWNER_PUBKEYS } from './moderation';
import { DEFAULT_RELAYS } from './transport';
import type {
  AppSettings,
  Chat,
  ChatMessage,
  GerehAppState,
  LocalIdentity,
  MessageMediaKind,
} from './types';

export const OFFICIAL_PUBLIC_TITLE = 'کانال عمومی پاسارگاد';
export const OFFICIAL_NEWS_TITLE = 'کانال رسمی پاسارگاد';
const REBRAND_MIGRATION = 'v7-pasargad';
const OFFICIAL_OWNER_PUBKEY = OWNER_PUBKEYS[0];
const OFFICIAL_PUBLIC_ID = 'ch-pasargad-public';
const OFFICIAL_NEWS_ID = 'ch-pasargad-official';
/** Built-in channels that can never be deleted. */
export const PROTECTED_CHAT_IDS = [OFFICIAL_PUBLIC_ID, OFFICIAL_NEWS_ID];

export const DEFAULT_APP_SETTINGS: AppSettings = {
  textSize: 14,
  wallpaper: 'pasargad',
  readReceipts: true,
  typingIndicator: true,
  notifications: true,
  notificationPreview: true,
  autoLockMinutes: 0,
  mediaAutoDownload: true,
  nearbyDiscovery: true,
  relayAutoRetry: true,
  compactChats: false,
  archiveKeepMedia: true,
  acceptNewChats: true,
  meshForward: true,
  cloudUrl: 'https://pasargad-relay.aydin34378.workers.dev',
  botPlatform: 'telegram',
};

const CURRENT_MIGRATIONS = [
  'v2-owned-channel',
  'v2-public-relay',
  'v2-online',
  'v3-owner-channels',
  'v4-peer-communities',
  'v5-simplified',
  'v6-only-two-channels-no-arash',
  REBRAND_MIGRATION,
  'v8-fixed-system-channel-owner',
];

function createOfficialChannelBundle(
  identity: LocalIdentity,
  kind: 'public' | 'official',
  timestamp: number
): { chat: Chat; message: ChatMessage; envelopeId: string } {
  const isPublic = kind === 'public';
  // System channels use one stable publisher identity on every device. Only the
  // owner device has the matching private key and can create official posts.
  const systemChannelId = isPublic ? OFFICIAL_PUBLIC_ID : OFFICIAL_NEWS_ID;
  const systemPubKey = OFFICIAL_OWNER_PUBKEY;
  const systemPrivKey = identity.ed25519Public === OFFICIAL_OWNER_PUBKEY ? identity.ed25519Private : undefined;
  const title = isPublic ? OFFICIAL_PUBLIC_TITLE : OFFICIAL_NEWS_TITLE;
  const handle = isPublic ? 'pasargad_public' : 'pasargad_official';
  const description = isPublic
    ? 'کانال عمومی برای گفتگوی مخاطبان پاسارگاد. تنظیمات فقط در اختیار مالک و مدیران است.'
    : 'کانال رسمی اطلاع‌رسانی پاسارگاد. اطلاعیه‌ها را در این کانال دنبال کنید.';
  const text = isPublic
    ? `به ${OFFICIAL_PUBLIC_TITLE} خوش آمدید.\n\nاینجا فضای گفتگوی همهٔ اعضاست. برای ارتباط بدون اینترنت، از نوار بالا «شبکهٔ مش» را باز کنید.`
    : `به ${OFFICIAL_NEWS_TITLE} خوش آمدید.\n\nاطلاعیه‌ها و پیام‌های مهم فقط توسط ${identity.displayName} (مالک) و مدیران منتخب در این کانال منتشر می‌شود.`;

  const signed = systemPrivKey ? signChannelPost({
    channelId: systemChannelId,
    channelPubKey: systemPubKey,
    channelPrivKey: systemPrivKey,
    msgId: `seed-${kind}-${bytesToHex(randomBytes(4))}`,
    timestamp,
    text,
    senderName: title,
    transport: 'relay',
  }) : null;

  const chat: Chat = {
    id: systemChannelId,
    kind: 'channel',
    title,
    channelHandle: handle,
    description,
    avatarColor: isPublic
      ? 'linear-gradient(135deg, #34c77b 0%, #1b9b8e 100%)'
      : 'linear-gradient(135deg, #3390ec 0%, #1c6cc0 100%)',
    avatarUrl: isPublic ? '/images/channel-public.jpg' : '/images/channel-announcement.jpg',
    channelId: systemChannelId,
    channelPubKey: systemPubKey,
    ...(systemPrivKey ? { channelPrivKey: systemPrivKey } : {}),
    isOwner: identity.ed25519Public === OFFICIAL_OWNER_PUBKEY,
    pinned: true,
    channelRole: isPublic ? 'broadcast' : 'announcement',
    adminIds: [],
    channelSettings: {
      onlyAdminsPost: !isPublic,
      slowModeSeconds: 0,
      commentsEnabled: isPublic,
      signatureEnabled: true,
      notifySubscribers: true,
      publicDirectory: true,
    },
    estimatedSubscribers: 1,
    unreadCount: 0,
    lastMessageAt: timestamp,
  };

  const message: ChatMessage = {
    id: `seed-${kind}-msg-${bytesToHex(randomBytes(4))}`,
    chatId: systemChannelId,
    senderId: systemChannelId,
    senderName: title,
    outgoing: true,
    text,
    timestamp,
    status: 'delivered',
    transport: 'relay',
    views: 1,
    ...(signed ? { proof: signed.proof } : {}),
  };

  return { chat, message, envelopeId: signed?.envelope.id || `${systemChannelId}-seed` };
}

export function buildInitialState(
  identity: LocalIdentity,
  options?: { isGuest?: boolean }
): GerehAppState {
  const now = Date.now();
  const seenEnvelopeIds: string[] = [];
  const chats: Chat[] = [];
  const messages: Record<string, ChatMessage[]> = {};

  if (!options?.isGuest) {
    const official = createOfficialChannelBundle(identity, 'official', now - 1000 * 60 * 2);
    const pub = createOfficialChannelBundle(identity, 'public', now - 1000 * 60 * 1);
    chats.push(pub.chat, official.chat);
    messages[pub.chat.id] = [pub.message];
    messages[official.chat.id] = [official.message];
    seenEnvelopeIds.push(pub.envelopeId, official.envelopeId);
  }

  // Saved Messages (private on-device notepad — not a channel)
  const savedId = 'saved-local';
  const savedText = 'یادداشت‌های شخصی خود را اینجا نگه دارید. این پیام‌ها فقط روی دستگاه شما ذخیره می‌شوند.';
  chats.push({
    id: savedId,
    kind: 'saved',
    title: 'پیام‌های ذخیره‌شده',
    description: 'فضای شخصی روی همین دستگاه',
    avatarColor: 'linear-gradient(135deg, #4fa8f6 0%, #247bd7 100%)',
    avatarUrl: identity.avatarUrl,
    unreadCount: 0,
    lastMessageAt: now - 1000 * 60 * 10,
  });
  messages[savedId] = [
    {
      id: 'seed-saved-1',
      chatId: savedId,
      senderId: identity.id,
      senderName: 'پیام‌های ذخیره‌شده',
      outgoing: true,
      text: savedText,
      timestamp: now - 1000 * 60 * 10,
      status: 'delivered',
      transport: 'manual',
      proof: sealLocalNoteProof(savedText),
    },
  ];

  return {
    version: 1,
    migrations: [...CURRENT_MIGRATIONS],
    identity,
    contacts: [],
    chats,
    messages,
    seenEnvelopeIds,
    simPeers: {},
    relays: DEFAULT_RELAYS.map((r) => ({ ...r })),
    phoneBook: [],
    settings: { ...DEFAULT_APP_SETTINGS },
    transport: {
      online: true,
      nearbyEnabled: true,
      meshVolunteerEnabled: true,
      relayEnabled: true,
      internetPermissionGranted: true,
    },
    theme: 'light',
    passcodeEnabled: false,
    rejectedCount: {
      tampered: 0,
      unknownSender: 0,
      replayed: 0,
    },
  };
}

/**
 * Migrates previously saved vaults:
 * - Removes Arash, Maryam, demo group, and all legacy/extra channels.
 * - Keeps strictly the two owner channels: «کانال عمومی گره» and «کانال رسمی گره»
 *   (preserving any posts already written in them).
 * - Preserves real user-added contacts and real conversations.
 * - Places HiveMQ first so retained short invite links work across devices.
 */
export function upgradeStateIfNeeded(input: GerehAppState): GerehAppState {
  if (!input.identity) return input;
  const identity = input.identity;
  let state: GerehAppState = input;
  const applied = new Set(state.migrations || []);
  const rebrand = !applied.has(REBRAND_MIGRATION);

  if (!applied.has('v6-only-two-channels-no-arash') || !applied.has('v8-fixed-system-channel-owner')) {
    // 1. Remove Arash & Maryam contacts and their simulated peer secrets
    const removedContactIds = new Set(
      state.contacts
        .filter(
          (c) =>
            c.displayName.includes('آرش') ||
            c.displayName.includes('مریم') ||
            c.isSimulatedPeer
        )
        .map((c) => c.id)
    );
    const contacts = state.contacts.filter((c) => !removedContactIds.has(c.id));
    const simPeers = { ...state.simPeers };
    for (const id of removedContactIds) delete simPeers[id];

    // 2. Clean up chats & messages
    const messages: Record<string, ChatMessage[]> = { ...state.messages };
    const isLegacyDemoChannel = (c: Chat) => {
      if (c.kind !== 'channel') return false;
      const t = c.title.trim();
      if (t.includes('آرش') || t.includes('MLMVPN')) return true;
      if (c.channelRole === 'archive') return true;
      if (t === `کانال ${identity.displayName}` && c.isOwner) return true;
      if (t === 'گره رسمی · MLMVPN') return true;
      return false;
    };
    const isLegacyDemoGroup = (c: Chat) =>
      c.kind === 'group' &&
      (c.title.trim() === 'تیم گره محلی' || c.title.includes('آرش'));

    let chats = state.chats.filter((c) => {
      if (c.kind === 'direct' && c.contactId && removedContactIds.has(c.contactId)) {
        delete messages[c.id];
        return false;
      }
      if (isLegacyDemoChannel(c) || isLegacyDemoGroup(c)) {
        delete messages[c.id];
        return false;
      }
      return true;
    });

    // Also remove Arash/Maryam from any remaining group member lists & messages
    chats = chats.map((c) =>
      c.kind === 'group' && c.members
        ? {
            ...c,
            members: c.members.filter(
              (m) =>
                !removedContactIds.has(m.id) &&
                !m.displayName.includes('آرش') &&
                !m.displayName.includes('مریم')
            ),
          }
        : c
    );
    for (const cid of Object.keys(messages)) {
      messages[cid] = messages[cid].filter(
        (m) =>
          !removedContactIds.has(m.senderId) &&
          !m.senderName.includes('آرش') &&
          !m.senderName.includes('مریم')
      );
    }

    // 3. Normalize the two official channels (rename «کانال اطلاع‌رسانی» -> «کانال رسمی گره»)
    let keptPublic: Chat | null = null;
    let keptOfficial: Chat | null = null;
    const otherChats: Chat[] = [];

    for (const c of chats) {
      if (c.kind === 'channel' && c.isOwner && [OFFICIAL_PUBLIC_TITLE, 'کانال عمومی گره'].includes(c.title.trim())) {
        if (!keptPublic) {
          keptPublic = {
            ...c,
            channelHandle: 'gereh_public',
            channelRole: 'broadcast',
            pinned: true,
            avatarUrl: c.avatarUrl || '/images/channel-public.jpg',
            avatarColor: 'linear-gradient(135deg, #34c77b 0%, #1b9b8e 100%)',
            adminIds: c.adminIds || [],
            channelSettings: {
              onlyAdminsPost: false,
              slowModeSeconds: c.channelSettings?.slowModeSeconds ?? 0,
              commentsEnabled: true,
              signatureEnabled: c.channelSettings?.signatureEnabled ?? true,
              notifySubscribers: c.channelSettings?.notifySubscribers ?? true,
              publicDirectory: true,
            },
          };
        } else {
          delete messages[c.id];
        }
        continue;
      }
      if (
        c.kind === 'channel' &&
        c.isOwner &&
        [OFFICIAL_NEWS_TITLE, 'کانال رسمی گره', 'کانال اطلاع‌رسانی'].includes(c.title.trim())
      ) {
        if (!keptOfficial) {
          keptOfficial = {
            ...c,
            title: OFFICIAL_NEWS_TITLE,
            channelHandle: 'gereh_official',
            channelRole: 'announcement',
            pinned: true,
            avatarUrl: c.avatarUrl || '/images/channel-announcement.jpg',
            avatarColor: 'linear-gradient(135deg, #3390ec 0%, #1c6cc0 100%)',
            description:
              'کانال رسمی اطلاع‌رسانی گره. فقط مالک و مدیران منتخب می‌توانند پیام منتشر کنند.',
            adminIds: c.adminIds || [],
            channelSettings: {
              onlyAdminsPost: true,
              slowModeSeconds: c.channelSettings?.slowModeSeconds ?? 0,
              commentsEnabled: false,
              signatureEnabled: c.channelSettings?.signatureEnabled ?? true,
              notifySubscribers: c.channelSettings?.notifySubscribers ?? true,
              publicDirectory: true,
            },
          };
        } else {
          delete messages[c.id];
        }
        continue;
      }
      otherChats.push(c);
    }

    const now = Date.now();
    const seen = [...state.seenEnvelopeIds];
    if (!keptPublic) {
      const bundle = createOfficialChannelBundle(identity, 'public', now - 1000 * 60);
      keptPublic = bundle.chat;
      messages[bundle.chat.id] = [bundle.message];
      seen.push(bundle.envelopeId);
    }
    if (!keptOfficial) {
      const bundle = createOfficialChannelBundle(identity, 'official', now - 1000 * 60 * 2);
      keptOfficial = bundle.chat;
      messages[bundle.chat.id] = [bundle.message];
      seen.push(bundle.envelopeId);
    }

    // Ensure saved messages exists
    if (!otherChats.some((c) => c.kind === 'saved')) {
      otherChats.push({
        id: 'saved-local',
        kind: 'saved',
        title: 'پیام‌های ذخیره‌شده',
        description: 'فضای شخصی روی همین دستگاه',
        avatarColor: 'linear-gradient(135deg, #4fa8f6 0%, #247bd7 100%)',
        avatarUrl: identity.avatarUrl,
        unreadCount: 0,
        lastMessageAt: now - 1000 * 60 * 10,
      });
      messages['saved-local'] = messages['saved-local'] || [];
    }

    const publicMessageHistory = keptPublic ? (messages[keptPublic.id] || []) : [];
    const officialMessageHistory = keptOfficial ? (messages[keptOfficial.id] || []) : [];
    const normalizeOfficial = (chat: Chat, kind: 'public' | 'official'): Chat => {
      const systemId = kind === 'public' ? OFFICIAL_PUBLIC_ID : OFFICIAL_NEWS_ID;
      const owner = identity.ed25519Public === OFFICIAL_OWNER_PUBKEY;
      return { ...chat, id: systemId, channelId: systemId, channelPubKey: OFFICIAL_OWNER_PUBKEY,
        ...(owner ? { channelPrivKey: identity.ed25519Private } : { channelPrivKey: undefined }),
        isOwner: owner };
    };
    keptPublic = normalizeOfficial(keptPublic, 'public');
    keptOfficial = normalizeOfficial(keptOfficial, 'official');
    const remappedMessages: Record<string, ChatMessage[]> = { ...messages,
      [keptPublic.id]: publicMessageHistory, [keptOfficial.id]: officialMessageHistory };
    state = {
      ...state,
      contacts,
      simPeers,
      chats: [keptPublic, keptOfficial, ...otherChats],
      messages: remappedMessages,
      seenEnvelopeIds: seen,
    };

    for (const m of CURRENT_MIGRATIONS) applied.add(m);
  }

  if (rebrand) {
    // Keep mailbox, channel ids and publishing keys stable across the rename.
    applied.add(REBRAND_MIGRATION);
    state = {
      ...state,
      chats: state.chats.map((chat) => {
        if (chat.kind !== 'channel') return chat;
        const publicChannel = [OFFICIAL_PUBLIC_TITLE, 'کانال عمومی گره'].includes(chat.title);
        const official = [OFFICIAL_NEWS_TITLE, 'کانال رسمی گره'].includes(chat.title);
        if (!publicChannel && !official) return chat;
        return { ...chat, title: publicChannel ? OFFICIAL_PUBLIC_TITLE : OFFICIAL_NEWS_TITLE,
          channelHandle: publicChannel ? 'pasargad_public' : 'pasargad_official',
          description: chat.description?.replace(/گره/g, 'پاسارگاد') };
      }),
    };
  }

  // Ensure EMQX (fast primary) and HiveMQ (parallel backup) are both present and enabled
  const existingRelays = (state.relays || []).map((r) =>
    r.url.includes('test.mosquitto.org') ? { ...r, enabled: false } : r
  );
  const emqx = existingRelays.find((r) => r.url.includes('broker.emqx.io')) || { ...DEFAULT_RELAYS[0] };
  const hive = existingRelays.find((r) => r.url.includes('broker.hivemq.com')) || { ...DEFAULT_RELAYS[1] };
  const relays = [
    { ...emqx, enabled: true, kind: 'mqtt-websocket' as const },
    { ...hive, enabled: true, kind: 'mqtt-websocket' as const },
    ...existingRelays.filter(
      (r) => !r.url.includes('broker.emqx.io') && !r.url.includes('broker.hivemq.com')
    ),
  ];

  // Merge any missing default relays (Google backup slots, etc.)
  const existingIds = new Set(relays.map((r) => r.id));
  const existingUrls = new Set(relays.map((r) => r.url));
  for (const def of DEFAULT_RELAYS) {
    if (!existingIds.has(def.id) && !existingUrls.has(def.url)) {
      relays.push({ ...def });
    }
  }

  return {
    ...state,
    migrations: [...applied],
    phoneBook: state.phoneBook || [],
    settings: { ...DEFAULT_APP_SETTINGS, ...(state.settings || {}),
      ...(rebrand && state.settings?.wallpaper === 'classic' ? { wallpaper: 'pasargad' as const } : {}) },
    relays,
    transport: {
      ...state.transport,
      online: true,
      relayEnabled: true,
      internetPermissionGranted: true,
    },
  };
}

export function craftPeerReplyText(
  text: string,
  mediaKind?: MessageMediaKind
): string {
  if (mediaKind === 'image') return 'عکس رسید، ممنون!';
  if (mediaKind === 'voice') return 'پیام صوتی‌ات رسید.';
  if (mediaKind === 'file') return 'فایل دریافت شد.';
  if (/سلام|درود|خوبی|چطوری|hi|hello/i.test(text.trim())) {
    return 'سلام! پیامت رسید.';
  }
  return 'دریافت شد ✓';
}
