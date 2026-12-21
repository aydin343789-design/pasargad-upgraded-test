import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Film, MessageCircle, Network, Radio, Settings, ShieldCheck, Users } from 'lucide-react';
import {
  createChannelKeyPair,
  createSenderKey,
  decodeChannelInvite,
  decodeContactCard,
  decodeGroupInvite,
  decodeWirePacket,
  deriveFingerprint,
  deriveMailboxTag,
  encodeChannelInvite,
  encodeContactCard,
  encodeGroupInvite,
  generateIdentity,
  identityToCard,
  initDoubleRatchet,
  sealDirectMessage,
  sealGroupMessage,
  sealLocalNoteProof,
  signChannelPost,
  unsealDirectMessage,
  unsealGroupMessage,
  verifyChannelPost,
} from './core/crypto';
import { bytesToHex, makeHandle, pickAvatarColor, randomBytes, toFaDigits } from './core/encoding';
import { EMPTY_CYRUS, readCyrusRecord, type CyrusRecord, type CyrusSettings } from './core/cyrus';
import {
  CyrusNet,
  cyrusTopics,
  isCyrusNetTopic,
  signModeration,
  type CyrusReport,
  type ModerationEvent,
  type ModerationKind,
} from './core/cyrusNet';
import { applyModeration, isOwner, ownerKeySet, OWNER_PUBKEYS } from './core/moderation';
import {
  cloudDrainInbox,
  cloudFetchAsset,
  cloudNotifyPush,
  cloudStoreEnvelope,
  cloudUploadAsset,
  cloudPublishReel,
  cloudPublishChannelMessage,
  cloudListChannelMessages,
  cloudListReels,
  resolveCloud,
} from './core/cloud';
import { claimNotificationEvent, requestNotificationPermission, setAppBadge, showSystemNotification } from './core/notifications';
import { PasargadAgent } from './core/pasargadAgent';
import { LanMesh, signMeshReceipt, verifyMeshReceipt, type MeshSnapshot } from './core/lanMesh';
import { openAsset } from './core/largeMedia';
import { makeMeshItem, type MeshItem, MESH_LIFETIME, MeshStorage } from './core/meshStorage';
import { PublicMqttRelay, type RelayConnectionSnapshot } from './core/mqttRelay';
import { buildInitialState, PROTECTED_CHAT_IDS, upgradeStateIfNeeded } from './core/seed';
import {
  buildCompactWebLink,
  buildShortWebLink,
  clearInviteFromLocation,
  extractInviteToken,
  makeShortCode,
  readInviteFromLocation,
  readShortLinkLocal,
  saveShortLinkLocal,
  sealShortLinkPayload,
  SHORT_QUERY_PREFIX,
  SHORT_TOPIC_PREFIX,
  shortCodeTopicTag,
  unsealShortLinkPayload,
} from './core/shortLinks';
import {
  depositToBlindRelay,
  PluggableTransportBus,
  pullFromBlindRelay,
  readBlindRelayPool,
} from './core/transport';
import type {
  AppSettings,
  ChannelInvitePayload,
  ChannelSettings,
  Chat,
  ChatMessage,
  Contact,
  ContactCard,
  GerehAppState,
  GroupInvitePayload,
  LocalIdentity,
  MediaAttachment,
  MessageReplyRef,
  NearbyPeerAnnouncement,
  TransportMode,
} from './core/types';
import {
  enableIsolatedDeviceTab,
  exportEncryptedBackup,
  importEncryptedBackup,
  inspectVaultStatus,
  isIsolatedDeviceTab,
  loadVault,
  readMediaSpace,
  saveVault,
  wipeVaultCompletely,
} from './core/vault';
import { clearVaultMedia, hasVaultReferences, hydrateVaultState } from './core/vaultMedia';
import { AddContactModal } from './components/AddContactModal';
import { ChatInfoDrawer } from './components/ChatInfoDrawer';
import { ChatWindow } from './components/ChatWindow';
import { ContactsModal } from './components/ContactsModal';
import { CreateGroupChannelModal } from './components/CreateGroupChannelModal';
import { IdentityModal } from './components/IdentityModal';
import { ImageLightbox } from './components/ImageLightbox';
import { LockScreen } from './components/LockScreen';
import { NavDrawer } from './components/NavDrawer';
import { Onboarding } from './components/PasargadWelcome';
import { SecondDeviceModal } from './components/SecondDeviceModal';
import { SettingsModal } from './components/SettingsModal';
import { ShareInviteModal } from './components/ShareInviteModal';
import { Sidebar } from './components/Sidebar';
import { BrandLogo, brandAsset, PASARGAD_WALLPAPER } from './components/Brand';
import { MeshPanel } from './components/MeshPanel';
import { CyrusHome } from './components/CyrusHome';
import { UpdateNotice, type AppUpdateInfo } from './components/UpdateNotice';
import { ConnectPanel } from './components/ConnectPanel';
import { PasargadShield } from './components/PasargadShield';
import { HelpContactModal } from './components/HelpContactModal';
import { avatarToDataUrl, connectAddChannel, connectListSnapshot, connectRefreshChannel, detectConnectWorkerVersion, resolveChannelAvatars, type ConnectChannel, type ConnectPostsByChannel } from './core/connect';
import {
  channelsFromState,
  connectChatId,
  mergeConnectPosts,
  mergeConnectSnapshot,
  readConnectSnapshot,
  writeConnectSnapshot,
} from './core/connectChat';
import { fetchBotUpdates, resolveBotConfig, sendBotMessage, type BotPlatform } from './core/bots';
import {
  appendBotMessages,
  appendBotOutgoing,
  BOT_PLATFORMS,
  botChatId,
  botIncomingMessage,
  botOutgoingMessage,
  botReplyMessage,
  ensureBotChats,
  markBotChatRead,
  readBotOffsets,
  writeBotOffsets,
} from './core/botChat';

const RELAY_PREFIX = 'gereh/v2';
const APP_RELEASE_NUMBER = Number(import.meta.env.VITE_RELEASE_NUMBER || 16);
const RELEASES_API = 'https://api.github.com/repos/aydin343789-design/Pasar-Guard/releases/latest';
const EMPTY_MESH: MeshSnapshot = { peers: [], pending: 0, sent: 0, received: 0 };
const CYRUS_FEED_KEY = 'pasargad_cyrus_feed_v1';
const CYRUS_REPORTS_KEY = 'pasargad_cyrus_reports_v1';
let autoGuestBooted = false;

function mergeCyrusRecords(prev: CyrusRecord[], incoming: CyrusRecord[], limit = 900) {
  if (!incoming.length) return prev;
  const seen = new Set(prev.map((r) => r.meshId));
  const fresh = incoming.filter((r) => !seen.has(r.meshId));
  return fresh.length ? [...fresh, ...prev].slice(0, limit) : prev;
}

function loadCachedRecords(): CyrusRecord[] {
  try {
    const raw = localStorage.getItem(CYRUS_FEED_KEY);
    const list = raw ? JSON.parse(raw) as CyrusRecord[] : [];
    const now = Date.now();
    return list.filter((r) => r && r.issuer && r.event && typeof r.meshId === 'string'
      && (r.event.type === 'remove' || r.event.type === 'profile' || ('expiresAt' in r.event && r.event.expiresAt > now)));
  } catch {
    return [];
  }
}

function loadCachedReports(): CyrusReport[] {
  try {
    const raw = localStorage.getItem(CYRUS_REPORTS_KEY);
    const list = raw ? JSON.parse(raw) as CyrusReport[] : [];
    return list.filter((r) => r && r.kind === 'report' && typeof r.sig === 'string');
  } catch {
    return [];
  }
}

const EMPTY_RELAY: RelayConnectionSnapshot = {
  connected: false,
  connecting: false,
  brokerUrl: '',
  connectedBrokers: [],
  brokersTried: 0,
  publishedCount: 0,
  receivedCount: 0,
  topics: [],
};

function detectIsolated(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  if (params.get('device') === '2' || params.get('isolated') === '1') {
    enableIsolatedDeviceTab();
    return true;
  }
  return isIsolatedDeviceTab();
}

function buildOwnedShortLinks(state: GerehAppState): Array<{ code: string; payload: string }> {
  if (!state.identity) return [];
  const entries: Array<{ code: string; payload: string }> = [];
  const myCard = encodeContactCard(identityToCard(state.identity));
  entries.push({ code: makeShortCode('u', state.identity.ed25519Public), payload: myCard });

  for (const chat of state.chats) {
    if (chat.kind === 'channel' && chat.channelId && chat.channelPubKey) {
      const payload = encodeChannelInvite({
        v: 1,
        kind: 'channel-invite',
        channelId: chat.channelId,
        title: chat.title,
        avatarColor: chat.avatarColor,
        avatarUrl: chat.avatarUrl,
        channelPubKey: chat.channelPubKey,
        channelHandle: chat.channelHandle,
        estimatedSubscribers: chat.estimatedSubscribers || 1,
        channelRole: chat.channelRole,
        allowMemberPosts: chat.channelSettings?.onlyAdminsPost === false,
      });
      entries.push({ code: makeShortCode('c', chat.channelPubKey), payload });
    } else if (chat.kind === 'group' && chat.senderKey) {
      const payload = encodeGroupInvite({
        v: 1,
        kind: 'group-invite',
        groupId: chat.id,
        title: chat.title,
        avatarColor: chat.avatarColor,
        avatarUrl: chat.avatarUrl,
        senderKey: chat.senderKey,
        members: [],
        inviteApproval: chat.inviteApproval,
      });
      entries.push({ code: makeShortCode('g', `${chat.id}:${chat.senderKey.keyId}`), payload });
    }
  }
  return entries;
}

function relayTopics(state: GerehAppState, cyrusExtra: string[] = []): string[] {
  if (!state.identity) return [];
  const topics = [
    `${RELAY_PREFIX}/dm/${state.identity.mailboxTag}`,
    `${RELAY_PREFIX}/ack/${state.identity.mailboxTag}`,
    cyrusTopics.feed(),
    cyrusTopics.bans(),
    cyrusTopics.takedowns(),
    ...cyrusExtra,
  ];
  for (const chat of state.chats) {
    if (chat.kind === 'group') {
      topics.push(`${RELAY_PREFIX}/g/${deriveMailboxTag(`group:${chat.id}`)}`);
    }
    if (chat.kind === 'channel' && chat.channelId) {
      topics.push(`${RELAY_PREFIX}/ch/${deriveMailboxTag(`channel:${chat.channelId}`)}`);
    }
  }
  // Listen for live short-link lookup queries for our own cards/channels/groups
  for (const item of buildOwnedShortLinks(state)) {
    topics.push(`${SHORT_QUERY_PREFIX}${shortCodeTopicTag(item.code)}`);
  }
  if (state.settings?.nearbyDiscovery && state.settings?.nearbyRoomCode) {
    topics.push(`${RELAY_PREFIX}/nearby/${state.settings.nearbyRoomCode}`);
  }
  return [...new Set(topics)];
}

function buildChatInvite(chat: Chat): { code: string; payload: string; linkUrl: string } | null {
  if (chat.kind === 'group' && chat.senderKey) {
    const payload = encodeGroupInvite({
      v: 1,
      kind: 'group-invite',
      groupId: chat.id,
      title: chat.title,
      avatarColor: chat.avatarColor,
      avatarUrl: chat.avatarUrl,
      senderKey: chat.senderKey,
      members: [],
      inviteApproval: chat.inviteApproval,
    });
    const code = makeShortCode('g', `${chat.id}:${chat.senderKey.keyId}`);
    const hasShareableAvatar = typeof chat.avatarUrl === 'string' && chat.avatarUrl.startsWith('data:image/') && chat.avatarUrl.length <= 180_000;
    return { code, payload, linkUrl: hasShareableAvatar ? buildShortWebLink(code) : buildCompactWebLink(payload) };
  }
  if (chat.kind === 'channel' && chat.channelId && chat.channelPubKey) {
    const payload = encodeChannelInvite({
      v: 1,
      kind: 'channel-invite',
      channelId: chat.channelId,
      title: chat.title,
      avatarColor: chat.avatarColor,
      avatarUrl: chat.avatarUrl,
      channelPubKey: chat.channelPubKey,
      channelHandle: chat.channelHandle,
      estimatedSubscribers: chat.estimatedSubscribers || 1,
      channelRole: chat.channelRole,
      allowMemberPosts: chat.channelSettings?.onlyAdminsPost === false,
    });
    const code = makeShortCode('c', chat.channelPubKey);
    const hasShareableAvatar = typeof chat.avatarUrl === 'string' && chat.avatarUrl.startsWith('data:image/') && chat.avatarUrl.length <= 180_000;
    return { code, payload, linkUrl: hasShareableAvatar ? buildShortWebLink(code) : buildCompactWebLink(payload) };
  }
  return null;
}

export function App() {
  const [isolatedMode, setIsolatedMode] = useState<boolean>(() => detectIsolated());
  const [locked, setLocked] = useState<boolean>(() => inspectVaultStatus().locked);
  const [state, setState] = useState<GerehAppState | null>(() => {
    const status = inspectVaultStatus();
    if (status.locked) return null;
    if (!status.exists) {
      if (isIsolatedDeviceTab()) {
        autoGuestBooted = true;
        const n = String(Math.floor(1000 + Math.random() * 9000));
        return buildInitialState(generateIdentity(`مهمان ${n}`), { isGuest: true });
      }
      return null;
    }
    const loaded = loadVault();
    return loaded ? upgradeStateIfNeeded(loaded) : null;
  });

  const stateRef = useRef<GerehAppState | null>(state);
  stateRef.current = state;
  const passcodeRef = useRef<string | undefined>(undefined);
  const relayRef = useRef<PublicMqttRelay | null>(null);
  const netRef = useRef<CyrusNet | null>(null);
  const busRef = useRef<PluggableTransportBus | null>(null);
  const meshRef = useRef<LanMesh | null>(null);
  const dismissedDupRef = useRef(false);
  const outboxRef = useRef<Record<string, number>>({});
  const inviteConsumedRef = useRef(false);
  const shortWaitersRef = useRef<Map<string, Array<(wire: string) => void>>>(new Map());
  const seenIdsRef = useRef<Set<string>>(new Set(state?.seenEnvelopeIds || []));
  const envSenderMailboxRef = useRef<Map<string, string>>(new Map());
  const agentRef = useRef<PasargadAgent | null>(null);
  const connectCacheAppliedRef = useRef(false);

  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const activeChatIdRef = useRef<string | null>(null);
  activeChatIdRef.current = activeChatId;
  const [mobileShowChat, setMobileShowChat] = useState(false);
  const [section, setSection] = useState<'chats' | 'cyrus' | 'connect' | 'shield'>(() => window.location.hash.startsWith('#shield') ? 'shield' : window.location.hash.startsWith('#connect') ? 'connect' : window.location.hash.startsWith('#cyrus') ? 'cyrus' : 'chats');
  const [cyrusTarget, setCyrusTarget] = useState(() => window.location.hash.match(/^#cyrus\/([a-f0-9]{24})$/)?.[1]);
  const [mesh, setMesh] = useState<LanMesh | null>(null);
  const [meshStatus, setMeshStatus] = useState<MeshSnapshot>(EMPTY_MESH);
  const [meshOpen, setMeshOpen] = useState(() => window.location.hash.startsWith('#mesh='));
  const [meshCode, setMeshCode] = useState(() => window.location.hash.startsWith('#mesh=') ? window.location.hash.slice(6) : '');
  const [browserOnline, setBrowserOnline] = useState(() => navigator.onLine);
  const [cyrusRecords, setCyrusRecords] = useState<CyrusRecord[]>(() => loadCachedRecords());
  const [cyrusReports, setCyrusReports] = useState<CyrusReport[]>(() => loadCachedReports());
  const cyrusRecordsRef = useRef(cyrusRecords);
  cyrusRecordsRef.current = cyrusRecords;
  const [assetVersion, setAssetVersion] = useState(0);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [identityOpen, setIdentityOpen] = useState(false);
  const [addContactOpen, setAddContactOpen] = useState(false);
  const [addContactTab, setAddContactTab] = useState<'code' | 'nearby' | 'phone'>('code');
  const [createMode, setCreateMode] = useState<'group' | 'channel' | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [helpContact, setHelpContact] = useState<'help' | 'contact' | null>(null);
  const [contactsOpen, setContactsOpen] = useState(false);
  const [shareInviteChatId, setShareInviteChatId] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<{ media: MediaAttachment; caption: string } | null>(null);
  const [nearby, setNearby] = useState<NearbyPeerAnnouncement[]>([]);
  const [relayPool, setRelayPool] = useState(() => readBlindRelayPool());
  const [relayStatus, setRelayStatus] = useState<RelayConnectionSnapshot>(EMPTY_RELAY);
  const [dupDetected, setDupDetected] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [appUpdate, setAppUpdate] = useState<AppUpdateInfo | null>(null);
  const [pendingInvite, setPendingInvite] = useState<string | null>(() => readInviteFromLocation());
  const toastTimer = useRef<number | null>(null);

  // One shared UI snapshot is used by the Android/browser back handler. Keeping
  // it in a ref avoids stale state when several overlays are opened in a row.
  const navigationRef = useRef({
    section,
    mobileShowChat,
    lightbox,
    infoOpen,
    settingsOpen,
    contactsOpen,
    addContactOpen,
    identityOpen,
    createMode,
    helpContact,
    drawerOpen,
    meshOpen,
    dupDetected,
    shareInviteChatId,
  });
  navigationRef.current = {
    section,
    mobileShowChat,
    lightbox,
    infoOpen,
    settingsOpen,
    contactsOpen,
    addContactOpen,
    identityOpen,
    createMode,
    helpContact,
    drawerOpen,
    meshOpen,
    dupDetected,
    shareInviteChatId,
  };

  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3000);
  }, []);

  // Check the public GitHub Release whenever the app opens. The APK stays hosted
  // by GitHub; Android shows its own security confirmation before installation.
  useEffect(() => {
    let cancelled = false;
    void fetch(RELEASES_API, { headers: { Accept: 'application/vnd.github+json' }, credentials: 'omit' })
      .then((res) => res.ok ? res.json() as Promise<{ tag_name?: string; name?: string; html_url?: string; assets?: Array<{ name?: string; browser_download_url?: string }> }> : null)
      .then((release) => {
        if (cancelled || !release?.tag_name) return;
        const match = release.tag_name.match(/(\d+)$/);
        const number = match ? Number(match[1]) : 0;
        const apk = release.assets?.find((asset) => asset.name?.toLowerCase().endsWith('.apk') && asset.browser_download_url);
        if (number > APP_RELEASE_NUMBER && apk?.browser_download_url) {
          setAppUpdate({ tag: release.tag_name, name: release.name || release.tag_name,
            apkUrl: apk.browser_download_url,
            releaseUrl: release.html_url || 'https://github.com/aydin343789-design/Pasar-Guard/releases' });
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // Publish a short-link record locally and as a retained MQTT message
  const publishShortLink = useCallback((code: string, payload: string) => {
    saveShortLinkLocal(code, payload);
    const tag = shortCodeTopicTag(code);
    const wire = sealShortLinkPayload(code, payload);
    relayRef.current?.publish(`${SHORT_TOPIC_PREFIX}${tag}`, wire, true);
  }, []);

  // Resolve an 8-10 char short invite code (localStorage -> MQTT retained + live query)
  const resolveShortCode = useCallback(async (code: string): Promise<string | null> => {
    const local = readShortLinkLocal(code);
    if (local) return local;

    const tag = shortCodeTopicTag(code);
    const topic = `${SHORT_TOPIC_PREFIX}${tag}`;
    const queryTopic = `${SHORT_QUERY_PREFIX}${tag}`;

    return await new Promise<string | null>((resolve) => {
      let settled = false;
      const finish = (value: string | null) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        window.clearInterval(poll);
        const list = shortWaitersRef.current.get(tag) || [];
        shortWaitersRef.current.set(
          tag,
          list.filter((fn) => fn !== onWire)
        );
        relayRef.current?.removeSubscription(topic);
        resolve(value);
      };

      const onWire = (wire: string) => {
        const payload = unsealShortLinkPayload(code, wire);
        if (payload) {
          saveShortLinkLocal(code, payload);
          finish(payload);
        }
      };

      const list = shortWaitersRef.current.get(tag) || [];
      shortWaitersRef.current.set(tag, [...list, onWire]);

      const request = () => {
        relayRef.current?.addSubscription(topic);
        relayRef.current?.publish(queryTopic, '1');
      };
      request();
      const poll = window.setInterval(request, 1200);
      const timer = window.setTimeout(() => finish(null), 9000);
    });
  }, []);

  // Select initial chat on desktop
  useEffect(() => {
    if (state && (!activeChatId || !state.chats.some((c) => c.id === activeChatId)) && state.chats.length) {
      setActiveChatId(state.chats[0].id);
    }
  }, [state, activeChatId]);

  // Apply theme & wallpaper
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', state?.theme || 'light');
    document.documentElement.setAttribute('data-wallpaper', state?.settings?.wallpaper || 'pasargad');
    document.documentElement.style.setProperty('--pas-wallpaper', `url("${brandAsset(state?.settings.artwork?.wallpaper, PASARGAD_WALLPAPER)}")`);
  }, [state?.theme, state?.settings]);

  useEffect(() => {
    const changed = () => setBrowserOnline(navigator.onLine);
    window.addEventListener('online', changed);
    window.addEventListener('offline', changed);
    return () => { window.removeEventListener('online', changed); window.removeEventListener('offline', changed); };
  }, []);

  // Restore media that was moved out of the vault into IndexedDB after a reload.
  useEffect(() => {
    if (!state || !hasVaultReferences(state)) return;
    let cancelled = false;
    void hydrateVaultState(state).then((restored) => {
      if (cancelled || restored === state || stateRef.current !== state) return;
      stateRef.current = restored;
      setState(restored);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [state]);

  // Persist encrypted vault. Debounced: re-encrypting the whole state on every
  // small update made sending and typing feel slow.
  useEffect(() => {
    if (!state?.identity || locked) return;
    const timer = window.setTimeout(() => {
      try {
        saveVault(state, passcodeRef.current);
      } catch {
        notify('فضای ذخیره محلی پر شده است.');
      }
    }, 800);
    return () => window.clearTimeout(timer);
  }, [state, locked, notify]);

  // Flush the latest state when the page is hidden or closed.
  useEffect(() => {
    const flush = () => {
      const cur = stateRef.current;
      if (cur?.identity && !locked) {
        try { saveVault(cur, passcodeRef.current); } catch { /* best effort */ }
      }
    };
    window.addEventListener('pagehide', flush);
    return () => window.removeEventListener('pagehide', flush);
  }, [locked]);

  // Android/browser back always closes the topmost UI layer first. The current
  // history entry is turned into a root sentinel and a fresh active entry is
  // pushed, so even the root screen can never navigate back out of the app.
  const handleBack = useCallback(() => {
    const current = navigationRef.current;
    let nextSection = current.section;

    if (current.lightbox) {
      setLightbox(null);
    } else if (current.meshOpen) {
      setMeshOpen(false);
    } else if (current.settingsOpen) {
      setSettingsOpen(false);
    } else if (current.infoOpen) {
      setInfoOpen(false);
    } else if (current.contactsOpen) {
      setContactsOpen(false);
    } else if (current.addContactOpen) {
      setAddContactOpen(false);
    } else if (current.identityOpen) {
      setIdentityOpen(false);
    } else if (current.createMode) {
      setCreateMode(null);
    } else if (current.helpContact) {
      setHelpContact(null);
    } else if (current.drawerOpen) {
      setDrawerOpen(false);
    } else if (current.dupDetected) {
      dismissedDupRef.current = true;
      setDupDetected(false);
    } else if (current.shareInviteChatId) {
      setShareInviteChatId(null);
    } else if (current.section !== 'chats') {
      setSection('chats');
      setCyrusTarget(undefined);
      setMobileShowChat(false);
      nextSection = 'chats';
    } else if (current.mobileShowChat) {
      setMobileShowChat(false);
      setInfoOpen(false);
    }

    // Keep the URL and the React section in sync after every Back action.
    const url = new URL(window.location.href);
    url.hash = nextSection === 'chats' ? '' : `#${nextSection}`;
    window.history.replaceState({ pasargadGuard: true }, '', url);
    window.history.pushState({ pasargadGuard: false }, '', url);
  }, []);

  useEffect(() => {
    // Establish a back sentinel on first mount, including when the app was
    // opened from another page or restored by Android.
    window.history.replaceState({ pasargadGuard: true }, '');
    window.history.pushState({ pasargadGuard: false }, '');
    const onPop = () => handleBack();
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [handleBack]);

  // Guest second device opens Nearby automatically
  useEffect(() => {
    if (isolatedMode && autoGuestBooted) {
      setAddContactTab('nearby');
      setAddContactOpen(true);
    }
  }, [isolatedMode]);

  // Open invite modal when URL contains #j=... or #u~... or ?invite=...
  useEffect(() => {
    if (state?.identity && pendingInvite && !inviteConsumedRef.current) {
      inviteConsumedRef.current = true;
      setAddContactTab('code');
      setAddContactOpen(true);
    }
  }, [state?.identity, pendingInvite]);

  // Store channel pictures inside the vault, so they survive restarts and offline use.
  const hydrateAvatars = useCallback(async (channels: ConnectChannel[]) => {
    for (const channel of channels) {
      if (!channel.avatarUrl && !channel.fallbackAvatarUrl) continue;
      const id = connectChatId(channel.id);
      const chat = stateRef.current?.chats.find((c) => c.id === id);
      if (!chat || chat.avatarUrl?.startsWith('data:')) continue;
      const dataUrl = await avatarToDataUrl(channel.avatarUrl || '', channel.fallbackAvatarUrl);
      const cur = stateRef.current;
      if (!dataUrl || !cur) continue;
      const next = { ...cur, chats: cur.chats.map((c) => (c.id === id ? { ...c, avatarUrl: dataUrl } : c)) };
      stateRef.current = next;
      setState(next);
    }
  }, []);

  const applyConnectSnapshot = useCallback((channels: ConnectChannel[], posts: ConnectPostsByChannel) => {
    const current = stateRef.current;
    if (!current) return;
    writeConnectSnapshot(channels, posts);
    const next = mergeConnectSnapshot(current, channels, posts);
    stateRef.current = next;
    setState(next);
    void hydrateAvatars(channels);
  }, [hydrateAvatars]);

  // Imported Telegram channels live in the same chats/messages store as every
  // other chat. This also makes their posts available from the normal ChatWindow.
  useEffect(() => {
    const current = stateRef.current;
    if (!current?.identity || locked) return;

    if (!connectCacheAppliedRef.current) {
      connectCacheAppliedRef.current = true;
      const cached = readConnectSnapshot();
      if (cached) {
        const next = mergeConnectSnapshot(current, cached.channels, cached.posts);
        stateRef.current = next;
        setState(next);
      }
    }

    if (!browserOnline || !navigator.onLine) return;
    const { url } = resolveCloud(current.settings || { cloudUrl: '', vapidKey: '' });
    if (!url) return;
    let cancelled = false;
    void connectListSnapshot(url)
      .then((snapshot) => {
        if (!cancelled) applyConnectSnapshot(snapshot.channels, snapshot.posts);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [applyConnectSnapshot, browserOnline, locked, state?.identity?.id, state?.settings?.cloudUrl]);

  useEffect(() => {
    const onHash = () => {
      if (window.location.hash.startsWith('#shield')) {
        setSection('shield');
        return;
      }
      if (window.location.hash.startsWith('#connect')) {
        setSection('connect');
        return;
      }
      if (window.location.hash.startsWith('#cyrus')) {
        setCyrusTarget(window.location.hash.match(/^#cyrus\/([a-f0-9]{24})$/)?.[1]);
        setSection('cyrus');
        return;
      }
      if (window.location.hash.startsWith('#mesh=')) {
        setMeshCode(window.location.hash.slice(6));
        setMeshOpen(true);
        return;
      }
      const token = readInviteFromLocation();
      if (token) {
        inviteConsumedRef.current = false;
        setPendingInvite(token);
      }
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // Auto-lock timer
  useEffect(() => {
    const minutes = state?.settings?.autoLockMinutes || 0;
    if (!state?.passcodeEnabled || minutes <= 0) return;
    let timer = window.setTimeout(() => setLocked(true), minutes * 60_000);
    const reset = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setLocked(true), minutes * 60_000);
    };
    window.addEventListener('pointerdown', reset);
    window.addEventListener('keydown', reset);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointerdown', reset);
      window.removeEventListener('keydown', reset);
    };
  }, [state?.passcodeEnabled, state?.settings?.autoLockMinutes]);

  const markDelivered = useCallback((envelopeId: string, verifiedMesh = false) => {
    setState((prev) => {
      if (!prev) return prev;
      let changed = false;
      const messages: Record<string, ChatMessage[]> = {};
      for (const [id, list] of Object.entries(prev.messages)) {
        messages[id] = list.map((m) => {
          if (m.outgoing && m.proof?.envelopeId === envelopeId && m.status !== 'delivered' && (verifiedMesh || !m.media?.transfer)) {
            changed = true;
            return { ...m, status: 'delivered' };
          }
          return m;
        });
      }
      return changed ? { ...prev, messages } : prev;
    });
  }, []);

  const acknowledgeMesh = useCallback(async (identity: LocalIdentity, envelopeId: string, target: string, assetId?: string) => {
    const currentMesh = meshRef.current;
    if (!currentMesh || (assetId && !await currentMesh.storage.get(assetId))) return;
    if (assetId) await currentMesh.storage.pin(assetId);
    const receipt = signMeshReceipt(identity, envelopeId, target);
    await currentMesh.publish(await makeMeshItem('receipt', new Blob([JSON.stringify(receipt)])));
  }, []);

  const ingest = useCallback(
    (wire: string, transport: TransportMode) => {
      const current = stateRef.current;
      if (!current?.identity) return { ok: false, detail: 'هویت آماده نیست.' };
      const env = decodeWirePacket(wire);
      if (!env) return { ok: false, detail: 'قالب بسته معتبر نیست.' };

      // Synchronous dedup prevents duplicates & ratchet races when the same packet
      // arrives simultaneously from EMQX, HiveMQ, BroadcastChannel, and localStorage.
      if (seenIdsRef.current.has(env.id) || current.seenEnvelopeIds.includes(env.id)) {
        if (env.t === 'dm' && transport === 'relay') {
          const senderMb = envSenderMailboxRef.current.get(env.id);
          if (senderMb) {
            relayRef.current?.publish(`${RELAY_PREFIX}/ack/${senderMb}`, env.id);
          }
        }
        return { ok: false, detail: 'تکراری' };
      }

      if (env.t === 'dm') {
        if (env.mb !== current.identity.mailboxTag) return { ok: false, detail: 'صندوق دیگری' };
        const res = unsealDirectMessage({
          recipient: current.identity,
          wireOrEnvelope: wire,
          contacts: current.contacts,
          seenEnvelopeIds: seenIdsRef.current,
          transport,
          allowUnknownSender: current.settings.acceptNewChats !== false,
        });
        if (!res.ok) return { ok: false, detail: res.code };
        const data = res.data;
        seenIdsRef.current.add(data.envelopeId);
        envSenderMailboxRef.current.set(data.envelopeId, data.contact.mailboxTag);
        if ((current.blocked || []).includes(data.contact.ed25519Public)) {
          // Blocked sender: acknowledge silently so they stop retrying, never store the message.
          relayRef.current?.publish(`${RELAY_PREFIX}/ack/${data.contact.mailboxTag}`, data.envelopeId);
          return { ok: false, detail: 'فرستنده مسدود شده است.' };
        }

        const chatId = `dm-${data.contact.id}`;
        const viewing = activeChatIdRef.current === chatId;
        const message: ChatMessage = {
          id: data.msgId,
          chatId,
          senderId: data.contact.id,
          senderName: data.contact.displayName,
          senderColor: data.contact.avatarColor,
          outgoing: false,
          text: data.text,
          media: data.media,
          replyTo: data.replyTo,
          timestamp: data.timestamp,
          status: 'delivered',
          transport,
          proof: data.proof,
        };

        const existsInContacts = current.contacts.some((c) => c.id === data.contact.id);
        const updatedContacts = existsInContacts
          ? current.contacts.map((c) =>
              c.id === data.contact.id
                ? {
                    ...c,
                    ratchet: data.nextRatchet,
                    lastSeenAt: Date.now(),
                    isNearbyOnline: transport === 'nearby' ? true : c.isNearbyOnline,
                  }
                : c
            )
          : [
              {
                ...data.contact,
                ratchet: data.nextRatchet,
                lastSeenAt: Date.now(),
                isNearbyOnline: transport === 'nearby',
              },
              ...current.contacts,
            ];
        const updatedChats = current.chats.some((c) => c.id === chatId)
          ? current.chats.map((c) =>
              c.id === chatId
                ? { ...c, lastMessageAt: Math.max(c.lastMessageAt, data.timestamp), unreadCount: viewing ? 0 : c.unreadCount + 1 }
                : c
            )
          : [
              {
                id: chatId,
                kind: 'direct' as const,
                title: data.contact.displayName,
                subtitle: data.contact.handle,
                avatarColor: data.contact.avatarColor,
                avatarUrl: data.contact.avatarUrl,
                contactId: data.contact.id,
                unreadCount: viewing ? 0 : 1,
                lastMessageAt: data.timestamp,
              },
              ...current.chats,
            ];
        const nextState: GerehAppState = {
          ...current,
          contacts: updatedContacts,
          chats: updatedChats,
          messages: { ...current.messages, [chatId]: [...(current.messages[chatId] || []), message] },
          seenEnvelopeIds: [...current.seenEnvelopeIds.slice(-450), data.envelopeId],
        };
        stateRef.current = nextState;
        setState(nextState);

        if (transport === 'mesh' || data.media?.transfer) {
          void acknowledgeMesh(current.identity, data.envelopeId, data.contact.mailboxTag, data.media?.transfer?.id).catch(() => {});
        }
        if (transport !== 'mesh' && !data.media?.transfer) {
          busRef.current?.sendAck(data.envelopeId);
          relayRef.current?.publish(`${RELAY_PREFIX}/ack/${data.contact.mailboxTag}`, data.envelopeId);
        }

        if (current.settings.notifications && !viewing) {
          const preview = current.settings.notificationPreview
            ? `${data.contact.displayName}: ${data.text || 'رسانه جدید'}`
            : 'پیام جدید دریافت شد.';
          notify(preview);
          if (document.hidden && current.settings.systemNotifications !== false) {
            void showSystemNotification(current.settings.notificationPreview ? data.contact.displayName : 'پاسارگاد',
              data.text ? data.text.slice(0, 120) : 'رسانهٔ جدید', { tag: chatId, onClickChat: chatId });
          }
        }
        return { ok: true, chatId };
      }

      if (env.t === 'group') {
        const chat = current.chats.find(
          (c) => c.kind === 'group' && deriveMailboxTag(`group:${c.id}`) === env.mb
        );
        if (!chat?.senderKey) return { ok: false, detail: 'گروه یافت نشد' };
        const res = unsealGroupMessage({
          groupId: chat.id,
          senderKey: chat.senderKey,
          wireOrEnvelope: wire,
          seenEnvelopeIds: new Set(current.seenEnvelopeIds),
          transport,
        });
        if (!res.ok) return { ok: false, detail: res.code };
        const d = res.data;
        seenIdsRef.current.add(d.envelopeId);
        const viewing = activeChatIdRef.current === chat.id;
        const nextState: GerehAppState = {
          ...current,
          chats: current.chats.map((c) =>
            c.id === chat.id
              ? {
                  ...c,
                  senderKey: d.nextSenderKey,
                  lastMessageAt: Math.max(c.lastMessageAt, d.timestamp),
                  unreadCount: viewing ? 0 : c.unreadCount + 1,
                }
              : c
          ),
          messages: {
            ...current.messages,
            [chat.id]: [
              ...(current.messages[chat.id] || []),
              {
                id: d.msgId,
                chatId: chat.id,
                senderId: d.senderId,
                senderName: d.senderName,
                senderColor: d.senderColor,
                outgoing: d.senderId === current.identity?.id,
                text: d.text,
                media: d.media,
                replyTo: d.replyTo,
                timestamp: d.timestamp,
                status: 'delivered',
                transport,
                proof: d.proof,
              },
            ],
          },
          seenEnvelopeIds: [...current.seenEnvelopeIds.slice(-450), d.envelopeId],
        };
        stateRef.current = nextState;
        setState(nextState);
        if (d.media?.transfer && meshRef.current) void meshRef.current.storage.pin(d.media.transfer.id).catch(() => {});
        if (transport !== 'mesh') busRef.current?.sendAck(d.envelopeId);
        if (current.settings.notifications && !viewing && document.hidden && current.settings.systemNotifications !== false) {
          void showSystemNotification(chat.title, current.settings.notificationPreview
            ? `${d.senderName}: ${d.text || 'رسانهٔ جدید'}` : 'پیام جدید در گروه', { tag: chat.id, onClickChat: chat.id });
        }
        return { ok: true, chatId: chat.id };
      }

      if (env.t === 'channel') {
        const chat = current.chats.find(
          (c) => c.kind === 'channel' && c.channelId && deriveMailboxTag(`channel:${c.channelId}`) === env.mb
        );
        if (!chat?.channelPubKey) return { ok: false, detail: 'کانال یافت نشد' };
        const adminPubKeys = (chat.adminIds || [])
          .map((id) => current.contacts.find((c) => c.id === id)?.ed25519Public)
          .filter((k): k is string => Boolean(k));
        const isOfficialAnnouncements = chat.channelRole === 'announcement' && (chat.channelHandle === 'pasargad_official' || chat.title === 'کانال رسمی پاسارگاد');
        const allowAnySigner = !isOfficialAnnouncements && chat.channelSettings?.onlyAdminsPost === false;

        const res = verifyChannelPost({
          expectedPubKey: chat.channelPubKey,
          allowedPubKeys: adminPubKeys,
          allowAnySigner,
          wireOrEnvelope: wire,
          seenEnvelopeIds: new Set(current.seenEnvelopeIds),
          transport,
        });
        if (!res.ok) return { ok: false, detail: res.code };
        const d = res.data;
        seenIdsRef.current.add(d.envelopeId);
        const viewing = activeChatIdRef.current === chat.id;
        const isMine = d.senderPubKey === current.identity.ed25519Public;
        if (
          d.event === 'reaction' &&
          d.reactionTargetId &&
          d.reactionEmoji
        ) {
          const reactionUserId = deriveFingerprint(d.senderPubKey);
          const nextMessages = (current.messages[chat.id] || []).map((message) => {
            if (message.id !== d.reactionTargetId) return message;
            const reactions = { ...(message.reactions || {}) };
            const users = reactions[d.reactionEmoji!] || [];
            const nextUsers = d.reactionRemove
              ? users.filter((id) => id !== reactionUserId)
              : users.includes(reactionUserId)
                ? users
                : [...users, reactionUserId];
            if (nextUsers.length) reactions[d.reactionEmoji!] = nextUsers;
            else delete reactions[d.reactionEmoji!];
            return { ...message, reactions };
          });
          const nextState: GerehAppState = {
            ...current,
            chats: current.chats.map((c) =>
              c.id === chat.id
                ? { ...c, unreadCount: viewing ? 0 : c.unreadCount + 1 }
                : c
            ),
            messages: { ...current.messages, [chat.id]: nextMessages },
            seenEnvelopeIds: [...current.seenEnvelopeIds.slice(-450), d.envelopeId],
          };
          stateRef.current = nextState;
          setState(nextState);
          return { ok: true, chatId: chat.id };
        }
        const nextState: GerehAppState = {
          ...current,
          chats: current.chats.map((c) =>
            c.id === chat.id
              ? {
                  ...c,
                  lastMessageAt: Math.max(c.lastMessageAt, d.timestamp),
                  unreadCount: viewing ? 0 : c.unreadCount + 1,
                }
              : c
          ),
          messages: {
            ...current.messages,
            [chat.id]: [
              ...(current.messages[chat.id] || []),
              {
                id: d.msgId,
                chatId: chat.id,
                senderId: d.isOfficialPublisher ? chat.id : deriveFingerprint(d.senderPubKey),
                senderName: d.isOfficialPublisher ? chat.title : d.senderName || 'عضو کانال',
                outgoing: isMine,
                text: d.text,
                media: d.media,
                replyTo: d.replyTo,
                timestamp: d.timestamp,
                status: 'delivered',
                transport,
                views: d.isOfficialPublisher ? 1 : undefined,
                proof: d.proof,
              },
            ],
          },
          seenEnvelopeIds: [...current.seenEnvelopeIds.slice(-450), d.envelopeId],
        };
        stateRef.current = nextState;
        setState(nextState);
        if (d.media?.transfer && meshRef.current) void meshRef.current.storage.pin(d.media.transfer.id).catch(() => {});
        return { ok: true, chatId: chat.id };
      }
      return { ok: false, detail: 'نوع نامشخص' };
    },
    [acknowledgeMesh, notify]
  );

  const meshIdentityId = locked ? undefined : state?.identity?.id;
  useEffect(() => {
    setMeshStatus(EMPTY_MESH);
    if (!meshIdentityId) { setMesh(null); return; }
    const local = new LanMesh({
      space: meshIdentityId,
      identity: () => stateRef.current?.identity?.id === meshIdentityId ? stateRef.current.identity : null,
      shouldForward: () => stateRef.current?.settings.meshForward !== false,
      onStatus: setMeshStatus,
      onItem: async (item) => {
        const current = stateRef.current;
        if (!current?.identity || current.identity.id !== meshIdentityId || meshRef.current !== local) return;
        if (item.kind === 'envelope') {
          const wire = await item.body.text();
          if (meshRef.current === local) ingest(wire, 'mesh');
        } else if (item.kind === 'asset') {
          setAssetVersion((n) => n + 1);
          let referenced = false;
          for (const [chatId, list] of Object.entries(current.messages)) {
            for (const message of list) {
              if (message.media?.transfer?.id !== item.id) continue;
              referenced = true;
              if (message.outgoing || !message.proof) continue;
              const sender = current.contacts.find((c) => c.id === message.senderId);
              if (current.chats.some((c) => c.id === chatId && c.kind === 'direct') && sender) {
                void acknowledgeMesh(current.identity, message.proof.envelopeId, sender.mailboxTag, item.id).catch(() => {});
              }
            }
          }
          if (referenced) await local.storage.pin(item.id);
        } else if (item.kind === 'receipt') {
          try {
            const receipt = JSON.parse(await item.body.text()) as ReturnType<typeof signMeshReceipt>;
            if (receipt.to !== current.identity.mailboxTag || meshRef.current !== local) return;
            const target = current.chats.find((chat) => chat.kind === 'direct'
              && current.messages[chat.id]?.some((m) => m.outgoing && m.proof?.envelopeId === receipt.envelopeId));
            const contact = current.contacts.find((c) => c.id === target?.contactId);
            if (contact && verifyMeshReceipt(receipt, contact.ed25519Public)) markDelivered(receipt.envelopeId, true);
          } catch { /* Not a valid receipt. */ }
        } else if (item.kind === 'social') {
          const record = await readCyrusRecord(item);
          if (record && meshRef.current === local) {
            setCyrusRecords((prev) => mergeCyrusRecords(prev, [record]));
          }
        }
      },
    });
    meshRef.current = local;
    setMesh(local);
    void local.replay().catch(() => {});
    return () => {
      local.close();
      if (meshRef.current === local) meshRef.current = null;
    };
  }, [acknowledgeMesh, ingest, markDelivered, meshIdentityId]);

  const myCyrusPosts = useMemo(() => {
    const me = state?.identity?.ed25519Public;
    if (!me) return [];
    const latest = new Map<string, Extract<CyrusRecord['event'], { type: 'post' }>>();
    for (const record of cyrusRecords) {
      if (record.issuer !== me || record.event.type !== 'post' || record.event.expiresAt <= Date.now()) continue;
      if (!latest.has(record.event.id)) latest.set(record.event.id, record.event);
    }
    return [...latest.values()].sort((a, b) => b.createdAt - a.createdAt);
  }, [cyrusRecords, state?.identity?.ed25519Public]);
  const moderator = Boolean(state?.identity && isOwner(state.identity, state));
  const cyrusExtra = useMemo(() => {
    const list = myCyrusPosts.slice(0, 24).flatMap((post) => {
      const target = { author: state!.identity!.ed25519Public, postId: post.id };
      return [cyrusTopics.likeSub(target), cyrusTopics.commentSub(target)];
    });
    if (moderator) list.push(cyrusTopics.reports());
    return list;
  }, [myCyrusPosts, moderator, state?.identity]);
  const cyrusExtraRef = useRef<string[]>(cyrusExtra);
  cyrusExtraRef.current = cyrusExtra;
  // Global Cyrus feed engine over the public relays
  useEffect(() => {
    if (!meshIdentityId) { netRef.current = null; return; }
    const net = new CyrusNet({
      relay: () => relayRef.current,
      identity: () => stateRef.current?.identity ?? null,
      onRecords: (records) => setCyrusRecords((prev) => mergeCyrusRecords(prev, records)),
      onModeration: (event: ModerationEvent) => setState((prev) =>
        prev ? { ...prev, moderation: applyModeration(prev.moderation, event) } : prev),
      onReport: (report) => setCyrusReports((prev) =>
        prev.some((r) => r.sig === report.sig) ? prev : [report, ...prev].slice(0, 100)),
      onCommentOnMine: (comment) => {
        const cur = stateRef.current;
        if (!cur?.settings.notifications) return;
        const eventId = `cyrus-comment:${comment.issuer}:${comment.target.author}:${comment.target.postId}:${comment.id}`;
        if (!claimNotificationEvent(eventId)) return;
        const name = comment.profile.name || 'یک کاربر';
        notify(`کامنت جدید از ${name} روی ریلز شما`);
        if (document.hidden && cur.settings.systemNotifications !== false) {
          // The event was claimed above before the in-app toast. Do not claim it again.
          void showSystemNotification('کامنت جدید در کورش بزرگ', `${name}: ${comment.text.slice(0, 80)}`, { tag: eventId });
        }
      },
      loadAsset: async (id) => meshRef.current?.storage.get(id),
      saveAsset: async (item) => {
        const local = meshRef.current;
        if (!local) return;
        await local.storage.put(item).catch(() => {});
        setAssetVersion((n) => n + 1);
      },
      cloudFetch: (ref, onProgress, signal) => {
        const { url } = resolveCloud(stateRef.current?.settings || { cloudUrl: '', vapidKey: '' });
        return url ? cloudFetchAsset(url, ref, onProgress, signal) : Promise.resolve(null);
      },
    }, () => ownerKeySet(stateRef.current));
    netRef.current = net;
    return () => {
      if (netRef.current === net) netRef.current = null;
    };
  }, [meshIdentityId, notify]);

  // Re-register reel providers and my channel snapshot whenever the relays (re)connect
  useEffect(() => {
    const net = netRef.current;
    if (!net || !relayStatus.connected) return;
    for (const post of myCyrusPosts.slice(0, 24)) net.registerAsset(post.asset, post.mime);
    const cur = stateRef.current;
    if (cur) net.republishChannel(cyrusRecords.filter((r) => r.issuer === cur.identity?.ed25519Public));
  }, [relayStatus.connected, myCyrusPosts, cyrusRecords]);

  // Queue sealed DMs for peers who are offline (opaque; decrypted only on their device)
  const cloudDeliver = useCallback(async (contact: Pick<Contact, 'ed25519Public'>, envelopeId: string, wire: string) => {
    const cur = stateRef.current;
    const { url } = resolveCloud(cur?.settings || { cloudUrl: '', vapidKey: '' });
    if (!cur?.identity || !url || !navigator.onLine) return;
    try {
      const stored = await cloudStoreEnvelope(url, contact.ed25519Public, envelopeId, wire);
      if (stored) void cloudNotifyPush(url, cur.identity, contact.ed25519Public);
    } catch { /* worker unavailable: live relay + LAN mesh keep working */ }
  }, []);

  const drainInbox = useCallback(async (loud = false) => {
    const cur = stateRef.current;
    const { url } = resolveCloud(cur?.settings || { cloudUrl: '', vapidKey: '' });
    if (!cur?.identity || !url || !navigator.onLine || document.visibilityState === 'hidden') return 0;
    const pending = await cloudDrainInbox(url, cur.identity);
    let count = 0;
    for (const message of pending) if (ingest(message.wire, 'relay').ok) count += 1;
    if (loud) notify(count ? `${toFaDigits(count)} پیام منتظر تحویل شد.` : 'پیام جدیدی در صندوق نبود.');
    return count;
  }, [ingest, notify]);

  useEffect(() => {
    if (!meshIdentityId || locked) return;
    void drainInbox(false);
    const timer = window.setInterval(() => void drainInbox(false), 45_000);
    const onOnline = () => { void drainInbox(true); };
    const onVisible = () => { if (document.visibilityState === 'visible') void drainInbox(false); };
    const onServiceWorker = (event: MessageEvent) => { if (event.data?.type === 'INBOX_PULL') void drainInbox(false); };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);
    navigator.serviceWorker?.addEventListener('message', onServiceWorker);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
      navigator.serviceWorker?.removeEventListener('message', onServiceWorker);
    };
  }, [meshIdentityId, locked, drainInbox]);

  const unreadTotal = state ? state.chats.reduce((sum, c) => sum + (c.id === activeChatId ? 0 : c.unreadCount || 0), 0) : 0;
  useEffect(() => { void setAppBadge(unreadTotal); }, [unreadTotal]);

  const syncRelay = useCallback(
    (loud = false) => {
      const current = stateRef.current;
      if (!current?.identity) return;
      const tags = [current.identity.mailboxTag];
      current.chats.forEach((c) => {
        if (c.kind === 'group') tags.push(deriveMailboxTag(`group:${c.id}`));
        if (c.kind === 'channel' && c.channelId) tags.push(deriveMailboxTag(`channel:${c.channelId}`));
      });
      const pulled = pullFromBlindRelay(tags, new Set(current.seenEnvelopeIds), current.identity.mailboxTag);
      let count = 0;
      pulled.forEach((env) => {
        if (ingest(env.wire, 'relay').ok) count += 1;
      });
      setRelayPool(readBlindRelayPool());
      if (loud) notify(count ? `${toFaDigits(count)} پیام جدید دریافت شد.` : 'پیام جدیدی نبود.');
    },
    [ingest, notify]
  );

  const mqttEnabled = Boolean(
    state?.identity && browserOnline &&
      !locked && !state.settings.meshOnly &&
      state.transport.online &&
      state.transport.relayEnabled &&
      state.transport.internetPermissionGranted &&
      state.relays.some((r) => r.kind === 'mqtt-websocket' && r.enabled)
  );
  const brokerUrls = useMemo(
    () =>
      (state?.relays || [])
        .filter((r) => r.kind === 'mqtt-websocket' && r.enabled)
        .map((r) => r.url),
    [state?.relays]
  );
  const brokerKey = brokerUrls.join('|');
  const topicsKey = state ? relayTopics(state, cyrusExtra).join('|') : '';

  // Persist the public feed (reels/comments are public content; DMs stay in the encrypted vault)
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const keep = cyrusRecords.filter((r) => r.event.type !== 'like' || r.event.active).slice(0, 900);
        localStorage.setItem(CYRUS_FEED_KEY, JSON.stringify(keep));
      } catch { /* storage full — feed cache is optional */ }
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [cyrusRecords]);
  useEffect(() => {
    try { localStorage.setItem(CYRUS_REPORTS_KEY, JSON.stringify(cyrusReports.slice(0, 100))); } catch { /* noop */ }
  }, [cyrusReports]);

  useEffect(() => {
    if (!mqttEnabled) {
      relayRef.current?.close();
      relayRef.current = null;
      setRelayStatus(EMPTY_RELAY);
      return;
    }
    if (!relayRef.current) {
      relayRef.current = new PublicMqttRelay(
        {
          onStatus: setRelayStatus,
          onMessage: (topic, payload) => {
            // 0. Global Cyrus feed (reels, likes, comments, moderation, reel media)
            if (isCyrusNetTopic(topic)) {
              netRef.current?.handleMessage(topic, payload);
              return;
            }
            // 1. Short-link retained response
            if (topic.startsWith(SHORT_TOPIC_PREFIX)) {
              const tag = topic.slice(SHORT_TOPIC_PREFIX.length);
              const waiters = shortWaitersRef.current.get(tag);
              if (waiters) waiters.forEach((fn) => fn(payload));
              return;
            }
            // 2. Live short-link lookup query from another device
            if (topic.startsWith(SHORT_QUERY_PREFIX)) {
              const tag = topic.slice(SHORT_QUERY_PREFIX.length);
              const cur = stateRef.current;
              if (!cur) return;
              for (const item of buildOwnedShortLinks(cur)) {
                if (shortCodeTopicTag(item.code) === tag) {
                  relayRef.current?.publish(
                    `${SHORT_TOPIC_PREFIX}${tag}`,
                    sealShortLinkPayload(item.code, item.payload),
                    true
                  );
                }
              }
              return;
            }
            // 3. Delivery ACK
            if (topic.includes('/ack/')) return markDelivered(payload.trim());
            // 4. Nearby discovery announcement
            if (payload.startsWith('GEREH-NEARBY:')) {
              try {
                const info = JSON.parse(payload.slice('GEREH-NEARBY:'.length)) as {
                  card: ContactCard;
                  medium?: 'wifi-direct' | 'bluetooth-le';
                };
                const cur = stateRef.current;
                if (!cur || info.card.ed25519Public === cur.identity?.ed25519Public) return;
                setNearby((prev) => [
                  ...prev.filter((p) => p.card.ed25519Public !== info.card.ed25519Public),
                  {
                    tabId: `relay-${info.card.ed25519Public.slice(0, 10)}`,
                    card: info.card,
                    mailboxTag: deriveMailboxTag(info.card.x25519Public),
                    medium: info.medium || 'wifi-direct',
                    signalDbm: -48,
                    seenAt: Date.now(),
                  },
                ]);
              } catch {
                /* ignore */
              }
              return;
            }
            // 5. Encrypted / signed message envelope
            if (payload.startsWith('GEREH1:')) ingest(payload, 'relay');
          },
        },
        brokerUrls
      );
    }
    relayRef.current.connect();
    const cur = stateRef.current;
    if (cur) relayRef.current.setSubscriptions(relayTopics(cur, cyrusExtraRef.current));
  }, [mqttEnabled, brokerKey, locked, markDelivered, ingest]);

  useEffect(() => {
    if (relayRef.current && topicsKey) {
      const cur = stateRef.current;
      if (cur) relayRef.current.setSubscriptions(relayTopics(cur, cyrusExtraRef.current));
    }
  }, [topicsKey]);

  useEffect(() => {
    void meshRef.current?.replay(['envelope']).catch(() => {});
  }, [topicsKey]);

  // Publish all owned short-link records whenever connected or identity/chats change
  const shortLinksSignature = state
    ? buildOwnedShortLinks(state)
        .map((x) => `${x.code}:${x.payload}`)
        .join('|')
    : '';
  useEffect(() => {
    if (!stateRef.current) return;
    for (const item of buildOwnedShortLinks(stateRef.current)) {
      saveShortLinkLocal(item.code, item.payload);
      if (relayStatus.connected) {
        relayRef.current?.publish(
          `${SHORT_TOPIC_PREFIX}${shortCodeTopicTag(item.code)}`,
          sealShortLinkPayload(item.code, item.payload),
          true
        );
      }
    }
  }, [relayStatus.connected, shortLinksSignature]);

  useEffect(() => {
    return () => {
      relayRef.current?.close();
      relayRef.current = null;
    };
  }, []);

  // BroadcastChannel bus for instant same-browser multi-tab delivery & nearby discovery
  useEffect(() => {
    const bus = new PluggableTransportBus({
      onPeerAnnouncement: (peer) =>
        setNearby((prev) => [...prev.filter((p) => p.card.ed25519Public !== peer.card.ed25519Public), peer]),
      onSameIdentityDetected: () => {
        if (!isIsolatedDeviceTab() && !dismissedDupRef.current) setDupDetected(true);
      },
      onIncomingEnvelope: (frame) => {
        ingest(frame.wire, frame.transport);
      },
      onDeliveryAck: markDelivered,
      onPresenceQuery: () => {
        const cur = stateRef.current;
        if (cur?.identity) bus.announcePresence(identityToCard(cur.identity), cur.identity.mailboxTag);
      },
    });
    busRef.current = bus;

    const onStorage = (ev: StorageEvent) => {
      if (ev.key === 'gereh_blind_relay_pool_v1') {
        setRelayPool(readBlindRelayPool());
        syncRelay(false);
      }
    };
    window.addEventListener('storage', onStorage);

    const heartbeat = window.setInterval(() => {
      const cur = stateRef.current;
      if (cur?.identity) {
        bus.setMyEdPub(cur.identity.ed25519Public);
        bus.announcePresence(identityToCard(cur.identity), cur.identity.mailboxTag);
        if (cur.settings.nearbyRoomCode && cur.transport.online) {
          relayRef.current?.publish(
            `${RELAY_PREFIX}/nearby/${cur.settings.nearbyRoomCode}`,
            `GEREH-NEARBY:${JSON.stringify({ card: { ...identityToCard(cur.identity), avatarUrl: undefined }, at: Date.now() })}`
          );
        }
      }
      setNearby((prev) => prev.filter((p) => p.seenAt > Date.now() - 12_000));
    }, 4000);

    return () => {
      window.clearInterval(heartbeat);
      window.removeEventListener('storage', onStorage);
      bus.close();
      busRef.current = null;
    };
  }, [ingest, markDelivered, syncRelay]);

  // Persistent outbox retry
  useEffect(() => {
    if (!relayStatus.connected) return;
    const flush = () => {
      const cur = stateRef.current;
      if (!cur?.identity) return;
      const cutoff = Date.now() - 6 * 60 * 60 * 1000;
      Object.entries(cur.messages).forEach(([chatId, list]) => {
        const chat = cur.chats.find((c) => c.id === chatId);
        if (!chat) return;
        list.forEach((m) => {
          if (!m.outgoing || m.status === 'delivered' || m.timestamp < cutoff || m.media?.transfer) return;
          if (!m.proof?.wirePacket.startsWith('GEREH1:')) return;
          if ((outboxRef.current[m.id] || 0) >= 6) return;
          let topic: string | null = null;
          if (chat.kind === 'direct' && chat.contactId) {
            const c = cur.contacts.find((x) => x.id === chat.contactId);
            if (c && !c.isSimulatedPeer) topic = `${RELAY_PREFIX}/dm/${c.mailboxTag}`;
          } else if (chat.kind === 'group') {
            topic = `${RELAY_PREFIX}/g/${m.proof.mailboxTag}`;
          } else if (chat.kind === 'channel' && chat.channelId) {
            topic = `${RELAY_PREFIX}/ch/${m.proof.mailboxTag}`;
          }
          if (topic && relayRef.current?.publish(topic, m.proof.wirePacket)) {
            outboxRef.current[m.id] = (outboxRef.current[m.id] || 0) + 1;
            if (m.status === 'queued') {
              setState((prev) =>
                prev
                  ? {
                      ...prev,
                      messages: {
                        ...prev.messages,
                        [chatId]: (prev.messages[chatId] || []).map((item) =>
                          item.id === m.id && item.status === 'queued'
                            ? { ...item, status: 'relayed' }
                            : item
                        ),
                      },
                    }
                  : prev
              );
            }
          }
        });
      });
    };
    flush();
    const timer = window.setInterval(flush, 20_000);
    return () => window.clearInterval(timer);
  }, [relayStatus.connected]);

  const activeChat = useMemo(
    () => state?.chats.find((c) => c.id === activeChatId) || null,
    [state, activeChatId]
  );
  const activeContact = useMemo(
    () => (activeChat?.contactId && state ? state.contacts.find((c) => c.id === activeChat.contactId) : undefined),
    [activeChat, state]
  );

  const completeOnboarding = (identity: LocalIdentity) => {
    const initial = buildInitialState(identity, { isGuest: isolatedMode });
    seenIdsRef.current = new Set(initial.seenEnvelopeIds);
    stateRef.current = initial;
    setState(initial);
    setActiveChatId(initial.chats[0]?.id || null);
    notify(`خوش آمدید ${identity.displayName}!`);
    void requestNotificationPermission();
  };

  const unlock = (code: string) => {
    const loaded = loadVault(code);
    if (!loaded) return false;
    passcodeRef.current = code;
    const migrated = upgradeStateIfNeeded(loaded);
    seenIdsRef.current = new Set(migrated.seenEnvelopeIds);
    stateRef.current = migrated;
    setState(migrated);
    setLocked(false);
    setActiveChatId(migrated.chats[0]?.id || null);
    return true;
  };

  const wipeAll = () => {
    const space = stateRef.current?.identity?.id || readMediaSpace();
    meshRef.current?.close();
    if (space) void new MeshStorage(space).clear().catch(() => {});
    void clearVaultMedia().catch(() => {});
    wipeVaultCompletely();
    passcodeRef.current = undefined;
    seenIdsRef.current = new Set();
    stateRef.current = null;
    setState(null);
    setActiveChatId(null);
    setSettingsOpen(false);
    setLocked(false);
  };

  const selectChat = (chatId: string) => {
    setSection('chats');
    setActiveChatId(chatId);
    setMobileShowChat(true);
    const selected = stateRef.current?.chats.find((chat) => chat.id === chatId);
    if (selected?.connectChannelId) {
      // Refresh exact Telegram media when the channel is opened. If the live
      // relay is older, the cached snapshot remains available as fallback.
      window.setTimeout(() => { void refreshConnectChannel(selected.connectChannelId!).catch(() => {}); }, 0);
    }
    setState((prev) =>
      prev ? { ...prev, chats: prev.chats.map((c) => (c.id === chatId ? { ...c, unreadCount: 0 } : c)) } : prev
    );
  };

  const addContactCard = (card: ContactCard, verified = false) => {
    const cur = stateRef.current;
    if (!cur?.identity) return;
    if (card.ed25519Public === cur.identity.ed25519Public) return;
    const existing = cur.contacts.find((c) => c.ed25519Public === card.ed25519Public);
    if (existing) {
      const nextState: GerehAppState = {
        ...cur,
        contacts: cur.contacts.map((c) => c.id === existing.id ? {
          ...c,
          displayName: card.displayName || c.displayName,
          handle: card.handle || c.handle,
          avatarColor: card.avatarColor || c.avatarColor,
          avatarUrl: card.avatarUrl || c.avatarUrl,
          x25519Public: card.x25519Public || c.x25519Public,
        } : c),
        chats: cur.chats.map((c) => c.contactId === existing.id ? {
          ...c,
          title: card.displayName || c.title,
          subtitle: card.handle || c.subtitle,
          avatarColor: card.avatarColor || c.avatarColor,
          avatarUrl: card.avatarUrl || c.avatarUrl,
        } : c),
      };
      stateRef.current = nextState;
      setState(nextState);
      selectChat(`dm-${existing.id}`);
      return;
    }
    const id = deriveFingerprint(card.ed25519Public);
    const contact: Contact = {
      id,
      displayName: card.displayName,
      handle: card.handle,
      avatarColor: card.avatarColor,
      avatarUrl: card.avatarUrl,
      ed25519Public: card.ed25519Public,
      x25519Public: card.x25519Public,
      mailboxTag: deriveMailboxTag(card.x25519Public),
      verified,
      isNearbyOnline: nearby.some((p) => p.card.ed25519Public === card.ed25519Public),
      addedAt: Date.now(),
      ratchet: initDoubleRatchet(cur.identity, card.ed25519Public, card.x25519Public),
    };
    const chatId = `dm-${id}`;
    const chat: Chat = {
      id: chatId,
      kind: 'direct',
      title: card.displayName,
      subtitle: card.handle,
      avatarColor: card.avatarColor,
      avatarUrl: card.avatarUrl,
      contactId: id,
      unreadCount: 0,
      lastMessageAt: Date.now(),
    };
    const nextState: GerehAppState = {
      ...cur,
      contacts: [contact, ...cur.contacts],
      chats: [chat, ...cur.chats],
      messages: { ...cur.messages, [chatId]: [] },
    };
    stateRef.current = nextState;
    setState(nextState);
    selectChat(chatId);
    notify(`${card.displayName} به مخاطبان اضافه شد.`);
    window.setTimeout(() => syncRelay(false), 120);
  };

  const routeEnvelope = (proof: NonNullable<ChatMessage['proof']>, topic: string, localOnly: boolean, asset?: MeshItem) => {
    const local = meshRef.current;
    if (local) {
      void (async () => {
        await local.publish(await makeMeshItem('envelope', new Blob([proof.wirePacket])));
        if (asset) {
          await local.publish({ ...asset, expiresAt: Date.now() + MESH_LIFETIME, keep: true, private: false });
          setAssetVersion((n) => n + 1);
        }
      })().catch(() => notify('ثبت در صف محلی انجام نشد. فضای ذخیره‌سازی را بررسی کنید.'));
    }
    if (!asset) {
      depositToBlindRelay({ id: proof.envelopeId, mailboxTag: proof.mailboxTag,
        relayId: 'relay-local-blind', wire: proof.wirePacket, previewHex: proof.ciphertextPreviewHex });
      busRef.current?.broadcastEnvelope(proof.envelopeId, proof.mailboxTag, proof.wirePacket, 'nearby');
    }
    if (!localOnly) relayRef.current?.publish(topic, proof.wirePacket);
  };

  const downloadLarge = async (media: MediaAttachment) => {
    const local = meshRef.current;
    if (!local || !media.transfer) return;
    try {
      const item = await local.storage.get(media.transfer.id);
      if (!item) { notify('فایل هنوز کامل نرسیده است. اتصال محلی را باز نگه دارید.'); return; }
      const url = URL.createObjectURL(await openAsset(item, media.transfer));
      const link = document.createElement('a');
      link.href = url;
      link.download = media.name;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      notify('باز کردن فایل ممکن نبود. از فرستنده بخواهید فایل را دوباره بفرستد.');
    }
  };

  const sendMessage = async (payload: { text: string; media?: MediaAttachment; replyTo?: MessageReplyRef; asset?: MeshItem }) => {
    const chatId = activeChatIdRef.current;
    const botStart = stateRef.current;
    const botChat = botStart?.chats.find((c) => c.id === chatId);
    if (botChat?.botPlatform) {
      const platform = botChat.botPlatform;
      const outgoing = botOutgoingMessage(platform, payload.text);
      const withOutgoing = appendBotOutgoing(botStart!, platform, outgoing);
      stateRef.current = withOutgoing;
      setState(withOutgoing);
      const result = await sendBotMessage(withOutgoing.settings, platform, payload.text);
      const latest = stateRef.current || withOutgoing;
      const appended = appendBotMessages(
        latest,
        platform,
        [botReplyMessage(platform, result.ok ? `ارسال شد به ${BOT_PLATFORMS.find((p) => p.id === platform)?.handle}.` : result.error || 'ارسال انجام نشد.')]
      );
      const next = activeChatIdRef.current === botChatId(platform) ? markBotChatRead(appended, platform) : appended;
      stateRef.current = next;
      setState(next);
      notify(result.ok ? 'پیام مستقیم به ربات ارسال شد.' : (result.error || 'ارسال انجام نشد.'));
      return result.ok;
    }
    const ownerId = stateRef.current?.identity?.id;
    if (payload.asset) {
      const local = meshRef.current;
      if (!local) { notify('فضای فایل محلی هنوز آماده نیست.'); return false; }
      try {
        await local.storage.put({ ...payload.asset, keep: true, private: true });
        setAssetVersion((n) => n + 1);
      } catch {
        notify('فضای کافی برای ذخیرهٔ فایل وجود ندارد.');
        return false;
      }
    }
    const cur = stateRef.current;
    const activeChat = cur?.chats.find((c) => c.id === chatId) || null;
    if (activeChat?.connectChannelId) return false;
    if (!cur?.identity || cur.identity.id !== ownerId || !activeChat) return false;
    const identity = cur.identity;
    const localOnly = Boolean(cur.settings.meshOnly || payload.media?.transfer || !cur.transport.online || !navigator.onLine);
    const path: TransportMode = localOnly ? 'mesh' : 'relay';
    const sentStatus = !localOnly && relayRef.current?.getSnapshot().connected ? 'relayed' as const : 'queued' as const;
    const msgId = `msg-${bytesToHex(randomBytes(6))}`;
    const now = Date.now();
    const base = {
      id: msgId,
      chatId: activeChat.id,
      outgoing: true,
      text: payload.text,
      media: payload.media,
      replyTo: payload.replyTo,
      timestamp: now,
      transport: path,
    };

    if (activeChat.kind === 'saved') {
      const msg: ChatMessage = {
        ...base,
        senderId: identity.id,
        senderName: 'پیام‌های ذخیره‌شده',
        status: 'delivered',
        transport: 'manual',
        proof: sealLocalNoteProof(payload.text, payload.media),
      };
      setState((prev) =>
        prev
          ? {
              ...prev,
              chats: prev.chats.map((c) => (c.id === activeChat.id ? { ...c, lastMessageAt: now } : c)),
              messages: { ...prev.messages, [activeChat.id]: [...(prev.messages[activeChat.id] || []), msg] },
            }
          : prev
      );
      return;
    }

    if (activeChat.kind === 'direct' && activeChat.contactId) {
      const liveContact = cur.contacts.find((c) => c.id === activeChat.contactId);
      if (!liveContact) return;
      const sealed = sealDirectMessage({
        sender: identity,
        recipientX25519Pub: liveContact.x25519Public,
        ratchet: liveContact.ratchet,
        msgId,
        timestamp: now,
        text: payload.text,
        replyTo: payload.replyTo,
        media: payload.media,
        transport: path,
      });
      seenIdsRef.current.add(sealed.envelope.id);
      const dmTopic = `${RELAY_PREFIX}/dm/${liveContact.mailboxTag}`;
      const nextState: GerehAppState = {
        ...cur,
        contacts: cur.contacts.map((c) =>
          c.id === liveContact.id ? { ...c, ratchet: sealed.nextRatchet } : c
        ),
        chats: cur.chats.map((c) => (c.id === activeChat.id ? { ...c, lastMessageAt: now } : c)),
        messages: {
          ...cur.messages,
          [activeChat.id]: [
            ...(cur.messages[activeChat.id] || []),
            {
              ...base,
              senderId: identity.id,
              senderName: identity.displayName,
              senderColor: identity.avatarColor,
              status: sentStatus,
              proof: sealed.proof,
            },
          ],
        },
        seenEnvelopeIds: [...cur.seenEnvelopeIds.slice(-450), sealed.envelope.id],
      };
      stateRef.current = nextState;
      setState(nextState);

      routeEnvelope(sealed.proof, dmTopic, localOnly, payload.asset);
      if (!localOnly) void cloudDeliver(liveContact, sealed.envelope.id, sealed.wirePacket);
      // Fast single retry in case recipient was mid-subscribe (deduped silently by receiver)
      if (!localOnly) window.setTimeout(() => {
        const latest = stateRef.current;
        const delivered = latest?.messages[activeChat.id]?.some(
          (m) => m.proof?.envelopeId === sealed.envelope.id && m.status === 'delivered'
        );
        if (!delivered && latest?.identity?.id === ownerId && !latest.settings.meshOnly) relayRef.current?.publish(dmTopic, sealed.wirePacket);
      }, 2500);
      return;
    }

    if (activeChat.kind === 'group' && activeChat.senderKey) {
      const sealed = sealGroupMessage({
        groupId: activeChat.id,
        senderKey: activeChat.senderKey,
        sender: identity,
        msgId,
        timestamp: now,
        text: payload.text,
        replyTo: payload.replyTo,
        media: payload.media,
        transport: path,
      });
      seenIdsRef.current.add(sealed.envelope.id);
      const nextState: GerehAppState = {
        ...cur,
        chats: cur.chats.map((c) =>
          c.id === activeChat.id ? { ...c, senderKey: sealed.nextSenderKey, lastMessageAt: now } : c
        ),
        messages: {
          ...cur.messages,
          [activeChat.id]: [
            ...(cur.messages[activeChat.id] || []),
            {
              ...base,
              senderId: identity.id,
              senderName: identity.displayName,
              senderColor: identity.avatarColor,
              status: sentStatus,
              proof: sealed.proof,
            },
          ],
        },
        seenEnvelopeIds: [...cur.seenEnvelopeIds.slice(-450), sealed.envelope.id],
      };
      stateRef.current = nextState;
      setState(nextState);
      routeEnvelope(sealed.proof, `${RELAY_PREFIX}/g/${sealed.envelope.mb}`, localOnly, payload.asset);
      return;
    }

    if (activeChat.kind === 'channel' && activeChat.channelId) {
      const isOwner = Boolean(activeChat.isOwner && activeChat.channelPrivKey && activeChat.channelPubKey
        && (activeChat.channelPubKey === OWNER_PUBKEYS[0] ? identity.ed25519Public === OWNER_PUBKEYS[0] : true));
      const isAdmin = Boolean(activeChat.adminIds?.includes(identity.id));
      const isOpen = activeChat.channelSettings?.onlyAdminsPost === false;
      if (!isOwner && !isAdmin && !isOpen) return;

      const signPub = isOwner ? activeChat.channelPubKey! : identity.ed25519Public;
      const signPriv = isOwner ? activeChat.channelPrivKey! : identity.ed25519Private;
      const senderLabel = isOwner && !isOpen ? activeChat.title : identity.displayName;

        const signed = signChannelPost({
        channelId: activeChat.channelId,
        channelPubKey: signPub,
        channelPrivKey: signPriv,
        msgId,
        timestamp: now,
          text: payload.text,
          senderName: senderLabel,
          replyTo: payload.replyTo,
          event: 'post',
          media: payload.media,
        transport: path,
      });
      seenIdsRef.current.add(signed.envelope.id);
      const nextState: GerehAppState = {
        ...cur,
        chats: cur.chats.map((c) => (c.id === activeChat.id ? { ...c, lastMessageAt: now } : c)),
        messages: {
          ...cur.messages,
          [activeChat.id]: [
            ...(cur.messages[activeChat.id] || []),
            {
              ...base,
              senderId: isOwner ? activeChat.channelId! : identity.id,
              senderName: senderLabel,
              status: sentStatus,
              views: isOwner ? 1 : undefined,
              proof: signed.proof,
            },
          ],
        },
        seenEnvelopeIds: [...cur.seenEnvelopeIds.slice(-450), signed.envelope.id],
      };
      stateRef.current = nextState;
      setState(nextState);
      routeEnvelope(signed.proof, `${RELAY_PREFIX}/ch/${signed.envelope.mb}`, localOnly, payload.asset);
      if (!localOnly) {
        const { url } = resolveCloud(cur.settings || { cloudUrl: '', vapidKey: '' });
        if (url) void cloudPublishChannelMessage(url, identity, activeChat.channelId, signed.envelope.id, signed.wirePacket);
      }
    }
  };

  // Deterministic local maintenance; no AI provider or network is required.
  useEffect(() => {
    agentRef.current?.stop();
    agentRef.current = null;
    if (!meshIdentityId || locked || !state?.identity) return;
    const agent = new PasargadAgent({
      enabled: true,
      autoSyncMirrors: false,
      autoRetryOutbox: false,
      autoDrainInbox: true,
      autoPruneCache: true,
      intervalMs: 45_000,
    }, {
      getState: () => stateRef.current,
      isOnline: () => navigator.onLine,
      checkRelayHealth: () => Boolean(relayRef.current?.getSnapshot().connected),
      drainInbox: () => drainInbox(false),
      syncMirrorSource: async () => {},
      retryQueuedMessage: () => false,
      pruneMeshExpired: async () => {
        const storage = meshRef.current?.storage;
        if (!storage) return 0;
        const rows = await storage.list();
        const expired = rows.filter((row) => !row.keep && row.expiresAt <= Date.now());
        await Promise.all(expired.map((row) => storage.delete(row.id)));
        return expired.length;
      },
      onProposals: () => {},
      onLog: () => {},
    });
    agentRef.current = agent;
    agent.start();
    return () => {
      agent.stop();
      if (agentRef.current === agent) agentRef.current = null;
    };
  }, [drainInbox, locked, meshIdentityId, state?.identity]);

  const toggleReaction = (chatId: string, msgId: string, emoji: string) => {
    const cur = stateRef.current;
    const chat = cur?.chats.find((item) => item.id === chatId);
    const target = cur?.messages[chatId]?.find((item) => item.id === msgId);
    if (!cur?.identity || !chat || chat.kind !== 'channel' || chat.connectChannelId || !target) return;
    const identity = cur.identity;
    const currentUsers = target.reactions?.[emoji] || [];
    const remove = currentUsers.includes(identity.id);
    const reactions = { ...(target.reactions || {}) };
    const nextUsers = remove
      ? currentUsers.filter((id) => id !== identity.id)
      : [...currentUsers, identity.id];
    if (nextUsers.length) reactions[emoji] = nextUsers;
    else delete reactions[emoji];
    const nextState: GerehAppState = {
      ...cur,
      messages: {
        ...cur.messages,
        [chatId]: (cur.messages[chatId] || []).map((item) =>
          item.id === msgId ? { ...item, reactions } : item
        ),
      },
    };
    stateRef.current = nextState;
    setState(nextState);

    const isOwner = Boolean(chat.isOwner && chat.channelPrivKey && chat.channelPubKey
      && (chat.channelPubKey === OWNER_PUBKEYS[0] ? identity.ed25519Public === OWNER_PUBKEYS[0] : true));
    const signerPub = isOwner ? chat.channelPubKey! : identity.ed25519Public;
    const signerPriv = isOwner ? chat.channelPrivKey! : identity.ed25519Private;
    const localOnly = Boolean(cur.settings.meshOnly || !cur.transport.online || !navigator.onLine);
    const signed = signChannelPost({
      channelId: chat.channelId!,
      channelPubKey: signerPub,
      channelPrivKey: signerPriv,
      msgId: `reaction-${bytesToHex(randomBytes(6))}`,
      timestamp: Date.now(),
      text: '',
      senderName: identity.displayName,
      event: 'reaction',
      reactionTargetId: msgId,
      reactionEmoji: emoji,
      reactionRemove: remove,
      transport: localOnly ? 'mesh' : 'relay',
    });
    seenIdsRef.current.add(signed.envelope.id);
    routeEnvelope(signed.proof, `${RELAY_PREFIX}/ch/${signed.envelope.mb}`, localOnly);
  };

  const createGroup = (params: {
    title: string;
    description: string;
    avatarColor: string;
    memberIds: string[];
    inviteApproval: boolean;
    avatarUrl?: string;
  }) => {
    const cur = stateRef.current;
    if (!cur?.identity) return;
    const id = `grp-${bytesToHex(randomBytes(6))}`;
    const now = Date.now();
    const senderKey = createSenderKey(cur.identity.displayName, 1);
    const chat: Chat = {
      id,
      kind: 'group',
      title: params.title,
      description: params.description,
      avatarColor: params.avatarColor,
      avatarUrl: params.avatarUrl,
      senderKey,
      members: [
        {
          id: cur.identity.id,
          displayName: cur.identity.displayName,
          handle: cur.identity.handle,
          avatarColor: cur.identity.avatarColor,
          avatarUrl: cur.identity.avatarUrl,
          ed25519Public: cur.identity.ed25519Public,
          x25519Public: cur.identity.x25519Public,
          role: 'owner',
          joinedAt: now,
        },
        ...cur.contacts
          .filter((c) => params.memberIds.includes(c.id))
          .map((c) => ({
            id: c.id,
            displayName: c.displayName,
            handle: c.handle,
            avatarColor: c.avatarColor,
            avatarUrl: c.avatarUrl,
            ed25519Public: c.ed25519Public,
            x25519Public: c.x25519Public,
            role: 'member' as const,
            joinedAt: now,
          })),
      ],
      inviteApproval: params.inviteApproval,
      isOwner: true,
      unreadCount: 0,
      lastMessageAt: now,
    };
    setState((prev) =>
      prev ? { ...prev, chats: [chat, ...prev.chats], messages: { ...prev.messages, [id]: [] } } : prev
    );
    setCreateMode(null);
    selectChat(id);
    notify(`گروه «${params.title}» ساخته شد.`);
  };

  const createChannel = (params: {
    title: string;
    handle: string;
    description: string;
    avatarColor: string;
    avatarUrl?: string;
    channelRole: 'announcement' | 'archive' | 'broadcast';
  }) => {
    const cur = stateRef.current;
    if (!cur?.identity) return;
    const keys = createChannelKeyPair();
    const now = Date.now();
    const isOpen = params.channelRole === 'broadcast';
    const chat: Chat = {
      id: keys.channelId,
      kind: 'channel',
      title: params.title,
      channelHandle: params.handle || undefined,
      description: params.description,
      avatarColor: params.avatarColor,
      avatarUrl: params.avatarUrl,
      channelId: keys.channelId,
      channelPubKey: keys.publicKey,
      channelPrivKey: keys.privateKey,
      isOwner: true,
      channelRole: params.channelRole,
      channelSettings: {
        onlyAdminsPost: !isOpen,
        slowModeSeconds: 0,
        commentsEnabled: isOpen,
        signatureEnabled: true,
        notifySubscribers: true,
        publicDirectory: true,
      },
      adminIds: [],
      estimatedSubscribers: 1,
      unreadCount: 0,
      lastMessageAt: now,
    };
    setState((prev) =>
      prev ? { ...prev, chats: [chat, ...prev.chats], messages: { ...prev.messages, [chat.id]: [] } } : prev
    );
    setCreateMode(null);
    selectChat(chat.id);
    notify(`کانال «${params.title}» ساخته شد.`);
  };

  const joinGroupInvite = (invite: GroupInvitePayload) => {
    const cur = stateRef.current;
    if (!cur?.identity) return;
    const existingChat = cur.chats.find((c) => c.id === invite.groupId);
    if (existingChat) {
      if (invite.avatarUrl || invite.title || invite.description) {
        const nextState = { ...cur, chats: cur.chats.map((c) => c.id === invite.groupId ? {
          ...c,
          title: invite.title || c.title,
          description: invite.description ?? c.description,
          avatarColor: invite.avatarColor || c.avatarColor,
          avatarUrl: invite.avatarUrl || c.avatarUrl,
        } : c) };
        stateRef.current = nextState;
        setState(nextState);
      }
      return selectChat(invite.groupId);
    }
    const me = cur.identity;
    const members = invite.members.some((m) => m.id === me.id)
      ? invite.members
      : [
          ...invite.members,
          {
            id: me.id,
            displayName: me.displayName,
            handle: me.handle,
            avatarColor: me.avatarColor,
            avatarUrl: me.avatarUrl,
            ed25519Public: me.ed25519Public,
            x25519Public: me.x25519Public,
            role: 'member' as const,
            joinedAt: Date.now(),
          },
        ];
    const chat: Chat = {
      id: invite.groupId,
      kind: 'group',
      title: invite.title,
      description: invite.description,
      avatarColor: invite.avatarColor || pickAvatarColor(invite.groupId),
      avatarUrl: invite.avatarUrl,
      senderKey: invite.senderKey,
      members,
      inviteApproval: invite.inviteApproval,
      isOwner: false,
      unreadCount: 0,
      lastMessageAt: Date.now(),
    };
    setState((prev) =>
      prev ? { ...prev, chats: [chat, ...prev.chats], messages: { ...prev.messages, [chat.id]: [] } } : prev
    );
    setAddContactOpen(false);
    selectChat(chat.id);
    notify(`به گروه «${invite.title}» پیوستید.`);
    window.setTimeout(() => syncRelay(false), 150);
  };

  const joinChannelInvite = (invite: ChannelInvitePayload) => {
    const cur = stateRef.current;
    if (!cur?.identity) return;
    const existingChat = cur.chats.find((c) => c.id === invite.channelId);
    if (existingChat) {
      if (invite.avatarUrl || invite.title || invite.description) {
        const nextState = { ...cur, chats: cur.chats.map((c) => c.id === invite.channelId ? {
          ...c,
          title: invite.title || c.title,
          description: invite.description ?? c.description,
          avatarColor: invite.avatarColor || c.avatarColor,
          avatarUrl: invite.avatarUrl || c.avatarUrl,
        } : c) };
        stateRef.current = nextState;
        setState(nextState);
      }
      return selectChat(invite.channelId);
    }
    const allowMemberPosts = Boolean(invite.allowMemberPosts || invite.channelRole === 'broadcast');
    const chat: Chat = {
      id: invite.channelId,
      kind: 'channel',
      title: invite.title,
      channelHandle: invite.channelHandle,
      description: invite.description,
      avatarColor: invite.avatarColor || pickAvatarColor(invite.channelId),
      avatarUrl: invite.avatarUrl,
      channelId: invite.channelId,
      channelPubKey: invite.channelPubKey,
      isOwner: false,
      channelRole: allowMemberPosts ? 'broadcast' : 'announcement',
      channelSettings: {
        onlyAdminsPost: !allowMemberPosts,
        slowModeSeconds: 0,
        commentsEnabled: allowMemberPosts,
        signatureEnabled: true,
        notifySubscribers: true,
        publicDirectory: true,
      },
      estimatedSubscribers: (invite.estimatedSubscribers || 1) + 1,
      unreadCount: 0,
      lastMessageAt: Date.now(),
    };
    setState((prev) =>
      prev ? { ...prev, chats: [chat, ...prev.chats], messages: { ...prev.messages, [chat.id]: [] } } : prev
    );
    setAddContactOpen(false);
    selectChat(chat.id);
    notify(`عضو کانال «${invite.title}» شدید.`);
    window.setTimeout(() => syncRelay(false), 150);
  };

  const joinByPayload = async (raw: string) => {
    const token = extractInviteToken(raw);
    if (!token) {
      notify('لینک دعوت معتبر نیست.');
      return;
    }
    let payload: string | null = null;
    if (token.kind === 'short') {
      notify('در حال دریافت اطلاعات دعوت…');
      payload = await resolveShortCode(token.code);
      if (!payload) {
        notify('این کد کوتاه پیدا نشد.');
        return;
      }
    } else {
      payload = token.payload;
    }
    const group = decodeGroupInvite(payload);
    if (group) return joinGroupInvite(group);
    const channel = decodeChannelInvite(payload);
    if (channel) return joinChannelInvite(channel);
    const card = decodeContactCard(payload);
    if (card) return addContactCard(card, false);
    notify('لینک دعوت معتبر نیست.');
  };

  const shareInvite = (chatId: string, contactIds: string[]) => {
    const cur = stateRef.current;
    const target = cur?.chats.find((c) => c.id === chatId);
    const me = cur?.identity;
    if (!cur || !me || !target) return;
    const meta = buildChatInvite(target);
    if (!meta) return;

    publishShortLink(meta.code, meta.payload);
    const inviteText =
      target.kind === 'group'
        ? `دعوت به گروه «${target.title}»\n${meta.linkUrl}`
        : `دعوت به کانال «${target.title}»\n${meta.linkUrl}`;

    let chats = [...cur.chats];
    let contacts = [...cur.contacts];
    const messages = { ...cur.messages };
    const seen = [...cur.seenEnvelopeIds];
    const now = Date.now();

    contactIds.forEach((contactId) => {
      const contact = contacts.find((c) => c.id === contactId);
      if (!contact) return;
      const dmId = `dm-${contactId}`;
      if (!chats.some((c) => c.id === dmId)) {
        chats = [
          {
            id: dmId,
            kind: 'direct',
            title: contact.displayName,
            subtitle: contact.handle,
            avatarColor: contact.avatarColor,
            avatarUrl: contact.avatarUrl,
            contactId,
            unreadCount: 0,
            lastMessageAt: now,
          },
          ...chats,
        ];
      }

      const sealed = sealDirectMessage({
        sender: me,
        recipientX25519Pub: contact.x25519Public,
        ratchet: contact.ratchet,
        msgId: `msg-${bytesToHex(randomBytes(6))}`,
        timestamp: now,
        text: inviteText,
        transport: 'relay',
      });
      contacts = contacts.map((c) => (c.id === contactId ? { ...c, ratchet: sealed.nextRatchet } : c));
      seen.push(sealed.envelope.id);
      seenIdsRef.current.add(sealed.envelope.id);
      routeEnvelope(sealed.proof, `${RELAY_PREFIX}/dm/${contact.mailboxTag}`, Boolean(cur.settings.meshOnly || !navigator.onLine));
      if (!cur.settings.meshOnly && navigator.onLine) void cloudDeliver(contact, sealed.envelope.id, sealed.wirePacket);

      messages[dmId] = [
        ...(messages[dmId] || []),
        {
          id: `share-${now}-${contactId}`,
          chatId: dmId,
          senderId: me.id,
          senderName: me.displayName,
          senderColor: me.avatarColor,
          outgoing: true,
          text: inviteText,
          timestamp: now,
          status: 'relayed',
          transport: 'relay',
          proof: sealed.proof,
          invite: {
            kind: target.kind === 'group' ? 'group' : 'channel',
            title: target.title,
            subtitle: target.subtitle || '',
            membersLabel:
              target.kind === 'group'
                ? `${toFaDigits(target.members?.length || 1)} عضو`
                : `${toFaDigits(target.estimatedSubscribers || 1)} مشترک`,
            avatarColor: target.avatarColor,
            payload: meta.payload,
            inviterName: me.displayName,
          },
        },
      ];
      chats = chats.map((c) => (c.id === dmId ? { ...c, lastMessageAt: now } : c));
    });

    setState((prev) => (prev ? { ...prev, chats, contacts, messages, seenEnvelopeIds: seen.slice(-450) } : prev));
    notify(`لینک کوتاه دعوت برای ${toFaDigits(contactIds.length)} مخاطب ارسال شد.`);
  };

  const updateSettings = (patch: Partial<AppSettings>) =>
    setState((prev) => (prev ? { ...prev, settings: { ...prev.settings, ...patch } } : prev));

  const savePhoneBook = (entries: { name: string; phone: string }[]) =>
    setState((prev) => {
      if (!prev) return prev;
      const existing = new Set(prev.phoneBook.map((p) => `${p.phone}|${p.name}`));
      const additions = entries
        .filter((e) => !existing.has(`${e.phone}|${e.name}`))
        .map((entry, i) => ({
          id: `pb-${Date.now()}-${i}`,
          name: entry.name,
          phone: entry.phone,
          source: 'device' as const,
        }));
      return { ...prev, phoneBook: [...prev.phoneBook, ...additions] };
    });

  const joinNearbyRoom = (code: string) => {
    const clean = code.replace(/\D/g, '').slice(0, 6);
    if (clean.length < 4) return;
    updateSettings({ nearbyDiscovery: true, nearbyRoomCode: clean });
    const cur = stateRef.current;
    if (cur?.identity) {
      relayRef.current?.publish(
        `${RELAY_PREFIX}/nearby/${clean}`,
        `GEREH-NEARBY:${JSON.stringify({ card: { ...identityToCard(cur.identity), avatarUrl: undefined }, at: Date.now() })}`
      );
      busRef.current?.announcePresence(identityToCard(cur.identity), cur.identity.mailboxTag);
    }
    notify(`به اتاق ${toFaDigits(clean)} پیوستید.`);
  };

  const switchToSecondDeviceHere = () => {
    enableIsolatedDeviceTab();
    setIsolatedMode(true);
    setDupDetected(false);
    passcodeRef.current = undefined;
    const n = String(Math.floor(1000 + Math.random() * 9000));
    const initial = buildInitialState(generateIdentity(`مهمان ${n}`), { isGuest: true });
    seenIdsRef.current = new Set(initial.seenEnvelopeIds);
    stateRef.current = initial;
    setState(initial);
    setActiveChatId(initial.chats[0]?.id || null);
    setAddContactTab('nearby');
    setAddContactOpen(true);
  };

  const cyrusBlock = useCallback((pub: string, blocked: boolean) => {
    if (!/^[A-Za-z0-9_-]{43}$/.test(pub)) return;
    setState((prev) => prev ? { ...prev, blocked: blocked
      ? [...new Set([...(prev.blocked || []), pub])]
      : (prev.blocked || []).filter((key) => key !== pub) } : prev);
  }, []);
  const cyrusReport = useCallback((target: { author: string; postId: string }, reason: string) => {
    const cur = stateRef.current;
    if (!cur?.identity) throw new Error('هویت در دسترس نیست.');
    if (!netRef.current?.report(cur.identity, target, reason)) {
      throw new Error('برای ارسال گزارش، اتصال به رله‌ها لازم است. کمی بعد دوباره تلاش کنید.');
    }
  }, []);
  const cyrusModerate = useCallback((kind: ModerationKind, params: {
    author?: string;
    target?: { author: string; postId: string };
    reason?: string;
  }) => {
    const cur = stateRef.current;
    if (!cur?.identity || !isOwner(cur.identity, cur)) throw new Error('فقط مالک برنامه اجازهٔ این کار را دارد.');
    const event = signModeration(cur.identity, kind, params);
    if (!netRef.current?.publishModeration(event)) throw new Error('انتشار در رله‌ها ممکن نشد. اتصال را بررسی کنید.');
    setState((prev) => prev ? { ...prev, moderation: applyModeration(prev.moderation, event) } : prev);
  }, []);
  const dismissReport = useCallback((sig: string) => setCyrusReports((prev) => prev.filter((r) => r.sig !== sig)), []);

  // One local chat per platform bot, kept inside the encrypted vault like other chats.
  useEffect(() => {
    const current = stateRef.current;
    if (!current?.identity || locked) return;
    const next = ensureBotChats(current);
    if (next !== current) {
      stateRef.current = next;
      setState(next);
    }
  }, [locked, state?.identity?.id, state?.chats]);

  // Direct getUpdates polling; no bridge server and no shared cross-platform chat.
  useEffect(() => {
    if (!state?.identity || locked || !browserOnline) return;
    let cancelled = false;
    let inFlight = false;
    const poll = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const offsets = readBotOffsets();
        for (const meta of BOT_PLATFORMS) {
          if (cancelled || !navigator.onLine) break;
          const current = stateRef.current;
          if (!current) break;
          const config = resolveBotConfig(current.settings, meta.id);
          if (!config.token) continue;
          const result = await fetchBotUpdates(current.settings, meta.id, offsets[meta.id] || 0);
          if (cancelled) return;
          if (!result.ok) continue;
          const updates = config.chatId
            ? result.updates.filter((update) => !update.chatId || update.chatId === config.chatId)
            : result.updates;
          const latest = stateRef.current;
          if (latest) {
            const appended = appendBotMessages(latest, meta.id, updates.map((update) => botIncomingMessage(meta.id, update)));
            const next = activeChatIdRef.current === botChatId(meta.id) ? markBotChatRead(appended, meta.id) : appended;
            if (next !== latest) {
              stateRef.current = next;
              setState(next);
            }
          }
          if (result.nextOffset) {
            offsets[meta.id] = result.nextOffset;
            writeBotOffsets(offsets);
          }
        }
      } finally {
        inFlight = false;
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 20_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [browserOnline, locked, state?.identity?.id, state?.settings?.botConfigs, state?.settings?.botToken]);

  useEffect(() => {
    if (section !== 'cyrus' || !state?.identity || !navigator.onLine) return;
    const { url } = resolveCloud(state.settings || { cloudUrl: '', vapidKey: '' });
    if (!url) return;
    let cancelled = false;
    void cloudListReels(url, 50).then((records) => {
      if (!cancelled && records.length) setCyrusRecords((prev) => mergeCyrusRecords(prev, records));
    });
    return () => { cancelled = true; };
  }, [section, relayStatus.connected, state?.settings?.cloudUrl]);

  // Pull channel packets missed while MQTT was unavailable. Each packet is still
  // verified by ingest/verifyChannelPost before it can enter the local state.
  useEffect(() => {
    if (!state?.identity || !navigator.onLine || locked) return;
    const channels = state.chats.filter((chat) => chat.kind === 'channel' && chat.channelId);
    if (!channels.length) return;
    const { url } = resolveCloud(state.settings || { cloudUrl: '', vapidKey: '' });
    if (!url) return;
    let cancelled = false;
    const sync = async () => {
      for (const chat of channels) {
        if (cancelled || !chat.channelId) continue;
        const messages = await cloudListChannelMessages(url, chat.channelId, 100);
        if (cancelled) return;
        for (const message of messages) ingest(message.wire, 'relay');
      }
    };
    void sync();
    const timer = window.setInterval(() => void sync(), 45_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [ingest, locked, state?.identity, state?.chats, state?.settings?.cloudUrl]);

  const identity = state?.identity;
  if (locked) return <LockScreen onUnlock={unlock} onWipe={wipeAll} />;
  if (!state || !identity) return <Onboarding isolatedMode={isolatedMode} onComplete={completeOnboarding} />;

  const myShortCode = makeShortCode('u', identity.ed25519Public);
  const myCompactCard = encodeContactCard(identityToCard(identity));
  const myShortLink = typeof identity.avatarUrl === 'string' && identity.avatarUrl.startsWith('data:image/') && identity.avatarUrl.length <= 180_000
    ? buildShortWebLink(myShortCode) : buildCompactWebLink(myCompactCard);
  const connectedMesh = meshStatus.peers.filter((peer) => peer.state === 'connected').length;
  const displayTransport = { ...state.transport, online: state.transport.online && browserOnline && !state.settings.meshOnly };
  const refreshConnectChannel = async (connectId: string): Promise<number> => {
    const current = stateRef.current;
    if (!current?.identity) return 0;
    const { url } = resolveCloud(current.settings || { cloudUrl: '', vapidKey: '' });
    if (!url) {
      notify('آدرس رلهٔ Connect تنظیم نشده است.');
      return 0;
    }
    const [version, refreshed] = await Promise.all([
      detectConnectWorkerVersion(url),
      connectRefreshChannel(url, current.identity, connectId),
    ]);
    const { posts, subscribers, title, avatarUrl: rawAvatar, route } = refreshed;
    const cached = readConnectSnapshot();
    const known: ConnectChannel[] = cached?.channels?.length ? cached.channels : channelsFromState(current);
    const found = known.find((item) => item.id === connectId);
    const username = found?.username || connectId.replace(/^tg_/i, '');
    const avatars = resolveChannelAvatars(url, { username, avatarUrl: rawAvatar || found?.avatarUrl }, version);
    const channel: ConnectChannel = {
      ...(found || { id: connectId, username, title: `@${username}`, status: 'active' as const, postCount: posts.length }),
      title: title && title !== `@${username}` ? title : (found?.title || `@${username}`),
      avatarUrl: avatars.avatarUrl,
      fallbackAvatarUrl: avatars.fallbackAvatarUrl,
      subscribers: subscribers ?? found?.subscribers,
      route: route ?? found?.route,
      postCount: posts.length,
    };
    const merged = mergeConnectPosts(current, channel, posts);
    stateRef.current = merged.state;
    setState(merged.state);
    const cache = cached || { channels: known, posts: {} };
    writeConnectSnapshot(cache.channels, { ...cache.posts, [connectId]: posts });
    void hydrateAvatars([channel]);
    notify(merged.added ? `${toFaDigits(merged.added)} پست تازه وارد شد.` : 'پست تازهای نبود؛ کانال بهروز است.');
    return merged.added;
  };

  const closeChat = () => {
    handleBack();
  };

  const openBotChat = (platform: BotPlatform) => {
    setSettingsOpen(false);
    setSection('chats');
    setActiveChatId(botChatId(platform));
    setMobileShowChat(true);
    const url = new URL(window.location.href);
    url.hash = '';
    window.history.replaceState({ pasargadGuard: false }, '', url);
  };

  const addTelegramChannelFromShield = async (username: string) => {
    const cur = stateRef.current;
    if (!cur?.identity) return;
    const { url } = resolveCloud(cur.settings || { cloudUrl: '', vapidKey: '' });
    if (!url) {
      notify('رلهٔ Connect تنظیم نشده است.');
      return;
    }
    try {
      await connectAddChannel(url, cur.identity, username);
      const snapshot = await connectListSnapshot(url);
      applyConnectSnapshot(snapshot.channels, snapshot.posts);
      navigate('chats');
      notify(`کانال @${username} به گفتگوها اضافه شد.`);
    } catch (e) {
      notify((e as Error).message || 'افزودن کانال انجام نشد.');
    }
  };

  const navigate = (target: 'chats' | 'cyrus' | 'connect' | 'shield') => {
    setSection(target);
    if (target !== 'chats') setMobileShowChat(false);
    setContactsOpen(false);
    setSettingsOpen(false);
    if (target === 'chats') { setMobileShowChat(false); setCyrusTarget(undefined); }
    const url = new URL(window.location.href);
    url.hash = target === 'cyrus' ? 'cyrus' : target === 'connect' ? 'connect' : target === 'shield' ? 'shield' : '';
    window.history.replaceState({ pasargadGuard: false }, '', url);
  };
  const updateCyrus = (patch: Partial<CyrusSettings>) => setState((prev) => prev ? { ...prev, cyrus: { ...(prev.cyrus || EMPTY_CYRUS), ...patch } } : prev);
  const publishCyrus = async (item: MeshItem) => {
    if (!mesh) throw new Error('فضای رسانه هنوز آماده نیست.');
    await mesh.publish(item);
    const record = await readCyrusRecord(item);
    if (!record) return;
    const me = stateRef.current?.identity?.ed25519Public;
    const myRecords = mergeCyrusRecords(
      me === record.issuer ? cyrusRecordsRef.current.filter((r) => r.issuer === record.issuer) : [], [record]);
    setCyrusRecords((prev) => mergeCyrusRecords(prev, [record]));
    netRef.current?.publishRecord(record, myRecords);
    if (record.event.type === 'post' && record.event.format === 'reel') {
      const post = record.event;
      netRef.current?.registerAsset(post.asset, post.mime);
      relayRef.current?.addSubscription(cyrusTopics.commentSub({ author: record.issuer, postId: post.id }));
      const cur = stateRef.current;
      const { url } = resolveCloud(cur?.settings || { cloudUrl: '', vapidKey: '' });
      if (cur?.identity && url && cur.settings.cloudUploadReels !== false && navigator.onLine) {
        const asset = await mesh.storage.get(post.asset.id).catch(() => undefined);
        if (asset) {
          const uploaded = await cloudUploadAsset(url, cur.identity, post.asset, asset, post.mime).catch(() => false);
          if (uploaded) await cloudPublishReel(url, cur.identity, record, item).catch(() => false);
        }
      }
    }
  };


  return (
    <div
      className="pas-shell"
      style={{ backgroundColor: 'var(--tg-bg)', color: 'var(--tg-text)' }}
      dir="rtl"
    >
      {appUpdate && <UpdateNotice update={appUpdate} onClose={() => setAppUpdate(null)} />}
      <header className={`pas-topbar ${mobileShowChat && section === 'chats' ? 'hidden md:flex' : 'flex'}`}>
        <button type="button" className="pas-brand-button" onClick={() => navigate('chats')}>
          <BrandLogo src={state.settings.artwork?.logo} size={41} />
          <span><strong>پاسارگاد</strong><small dir="ltr">PASARGAD</small></span>
        </button>
        <nav className="pas-desktop-nav" aria-label="بخش‌های پاسارگاد">
          <button type="button" className={section === 'chats' ? 'is-active' : ''} onClick={() => navigate('chats')}><MessageCircle size={17} /> گفتگوها</button>
              <button type="button" className={section === 'cyrus' ? 'is-active' : ''} onClick={() => navigate('cyrus')}><Film size={17} /> کورش بزرگ</button>
              <button type="button" className={section === 'connect' ? 'is-active' : ''} onClick={() => navigate('connect')}><Radio size={17} /> Connect</button>
              <button type="button" className={section === 'shield' ? 'is-active' : ''} onClick={() => navigate('shield')}><ShieldCheck size={17} /> سپر / VPN</button>
        </nav>
        <div className="pas-top-actions">
          <button type="button" className="pas-mesh-button" onClick={() => setMeshOpen(true)} aria-label="شبکه مش"><Network size={17} /><span>شبکهٔ مش</span><i className={`pas-live-dot ${connectedMesh ? 'is-live' : ''}`} /></button>
          <button type="button" className="pas-me" aria-label="پروفایل و لینک دعوت" onClick={() => setIdentityOpen(true)}>{identity.avatarUrl ? <img src={identity.avatarUrl} alt="" /> : <span>{identity.displayName.slice(0, 1)}</span>}</button>
        </div>
      </header>
      {section === 'shield' ? <PasargadShield
        settings={state.settings}
        relayLive={relayStatus.connected}
        onAddTelegramChannel={(username) => { void addTelegramChannelFromShield(username); }}
        notify={notify}
      /> : section === 'connect' ? <ConnectPanel
        identity={identity}
        settings={state.settings}
        notify={notify}
        onSnapshot={applyConnectSnapshot}
        onAdded={() => navigate('chats')}
      /> : section === 'cyrus' ? (
        <CyrusHome identity={identity} library={state.cyrus || EMPTY_CYRUS} records={cyrusRecords} mesh={mesh}
          netRef={netRef} relayLive={relayStatus.connected} blocked={state.blocked || []}
          moderation={state.moderation} owner={moderator} onBlock={cyrusBlock} onReport={cyrusReport}
          onModerate={cyrusModerate} assetVersion={assetVersion} target={cyrusTarget} connected={connectedMesh}
          onLibrary={updateCyrus} onRecord={publishCyrus} onMesh={() => setMeshOpen(true)} notify={notify} />
      ) : <div className={`pas-workspace ${mobileShowChat ? 'pas-list-hidden' : ''}`}>
      <div className={`${mobileShowChat ? 'hidden md:flex' : 'flex'} w-full md:w-auto h-full shrink-0`}>
        <Sidebar
          chats={state.chats}
          contacts={state.contacts}
          messages={state.messages}
          activeChatId={activeChatId}
          transport={displayTransport}
          relayLive={relayStatus.connected}
          compact={state.settings.compactChats}
          duplicateTabDetected={dupDetected}
          isolatedMode={isolatedMode}
          onSelectChat={selectChat}
          onOpenDrawer={() => setDrawerOpen(true)}
          onOpenAddContact={() => {
            setAddContactTab('code');
            setAddContactOpen(true);
          }}
          onOpenCreateGroup={() => setCreateMode('group')}
          onOpenCreateChannel={() => setCreateMode('channel')}
          onSwitchToSecondDevice={switchToSecondDeviceHere}
          onDismissDuplicateBanner={() => {
            dismissedDupRef.current = true;
            setDupDetected(false);
          }}
        />
      </div>

      {/* Telegram-style mobile bottom navigation */}
      </div>}
      {(!mobileShowChat || section === 'cyrus' || section === 'connect' || section === 'shield') && (
        <nav
          className="md:hidden fixed bottom-0 inset-x-0 z-30 flex items-center justify-around border-t backdrop-blur-sm"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--tg-bg) 94%, transparent)',
            borderColor: 'var(--tg-border)',
            paddingBottom: 'env(safe-area-inset-bottom)',
          }}
        >
          {[
            {
              id: 'chats',
              label: 'گفتگوها',
              active: section === 'chats' && !contactsOpen && !settingsOpen,
              icon: <MessageCircle size={21} strokeWidth={1.9} />,
              onClick: () => {
                navigate('chats');
              },
            },
            {
              id: 'contacts',
              label: 'مخاطبین',
              active: contactsOpen,
              icon: <Users size={21} strokeWidth={1.9} />,
              onClick: () => setContactsOpen(true),
            },
            {
              id: 'cyrus',
              label: 'کورش بزرگ',
              active: section === 'cyrus' && !contactsOpen && !settingsOpen,
              icon: <Film size={21} strokeWidth={1.9} />,
              onClick: () => navigate('cyrus'),
            },
            {
              id: 'connect',
              label: 'Connect',
              active: section === 'connect' && !contactsOpen && !settingsOpen,
              icon: <Radio size={21} strokeWidth={1.9} />,
              onClick: () => navigate('connect'),
            },
            {
              id: 'shield',
              label: 'سپر VPN',
              active: section === 'shield' && !contactsOpen && !settingsOpen,
              icon: <ShieldCheck size={21} strokeWidth={1.9} />,
              onClick: () => navigate('shield'),
            },
            {
              id: 'settings',
              label: 'تنظیمات',
              active: settingsOpen,
              icon: <Settings size={21} strokeWidth={1.9} />,
              onClick: () => setSettingsOpen(true),
            },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={item.onClick}
              className="flex-1 flex flex-col items-center gap-0.5 py-2 cursor-pointer transition-colors"
              style={{ color: item.active ? 'var(--tg-accent)' : 'var(--tg-text-secondary)' }}
            >
              {item.icon}
              <span className="text-[10px] font-semibold">{item.label}</span>
            </button>
          ))}
        </nav>
      )}

      {section === 'chats' && <div className={`pas-chat-slot ${mobileShowChat ? '' : 'pas-chat-hidden'}`}>
      <div className={`${mobileShowChat ? 'flex' : 'hidden md:flex'} flex-1 min-w-0 h-full`}>
        <ChatWindow
          identity={identity}
          chat={activeChat}
          contact={activeContact}
          messages={activeChat ? state.messages[activeChat.id] || [] : []}
          transport={displayTransport}
          relayLive={relayStatus.connected}
          meshConnected={connectedMesh > 0}
          onOpenMesh={() => setMeshOpen(true)}
          onDownloadLarge={(media) => { void downloadLarge(media); }}
          textSize={state.settings.textSize}
          isPeerTyping={false}
          onBack={closeChat}
          onSendMessage={sendMessage}
          onRefreshChannel={refreshConnectChannel}
          onDeleteMessage={(chatId, msgId) =>
            setState((prev) =>
              prev
                ? {
                    ...prev,
                    messages: {
                      ...prev.messages,
                      [chatId]: (prev.messages[chatId] || []).filter((m) => m.id !== msgId),
                    },
                  }
                : prev
            )
          }
          onToggleReaction={toggleReaction}
          onOpenInfo={() => setInfoOpen((v) => !v)}
          onToggleMute={(cid) =>
            setState((prev) =>
              prev ? { ...prev, chats: prev.chats.map((c) => (c.id === cid ? { ...c, muted: !c.muted } : c)) } : prev
            )
          }
          onTogglePin={(cid) =>
            setState((prev) =>
              prev ? { ...prev, chats: prev.chats.map((c) => (c.id === cid ? { ...c, pinned: !c.pinned } : c)) } : prev
            )
          }
          onClearHistory={(cid) =>
            setState((prev) => (prev ? { ...prev, messages: { ...prev.messages, [cid]: [] } } : prev))
          }
          onPreviewImage={(media, caption) => setLightbox({ media, caption })}
          onJoinInvite={(raw) => {
            void joinByPayload(raw);
          }}
          onNotify={notify}
        />

        <ChatInfoDrawer
          open={infoOpen}
          identity={identity}
          chat={activeChat}
          contact={activeContact}
          allContacts={state.contacts}
          onClose={() => setInfoOpen(false)}
          onToggleVerifyContact={(id) =>
            setState((prev) =>
              prev
                ? { ...prev, contacts: prev.contacts.map((c) => (c.id === id ? { ...c, verified: !c.verified } : c)) }
                : prev
            )
          }
          onToggleMute={(cid) =>
            setState((prev) =>
              prev ? { ...prev, chats: prev.chats.map((c) => (c.id === cid ? { ...c, muted: !c.muted } : c)) } : prev
            )
          }
          onAddMemberToGroup={(cid, contactId) =>
            setState((prev) => {
              if (!prev) return prev;
              const c = prev.contacts.find((x) => x.id === contactId);
              if (!c) return prev;
              return {
                ...prev,
                chats: prev.chats.map((ch) =>
                  ch.id === cid
                    ? {
                        ...ch,
                        members: [
                          ...(ch.members || []),
                          {
                            id: c.id,
                            displayName: c.displayName,
                            handle: c.handle,
                            avatarColor: c.avatarColor,
                            avatarUrl: c.avatarUrl,
                            ed25519Public: c.ed25519Public,
                            x25519Public: c.x25519Public,
                            role: 'member',
                            joinedAt: Date.now(),
                          },
                        ],
                      }
                    : ch
                ),
              };
            })
          }
          onRemoveMemberFromGroup={(cid, memberId) =>
            setState((prev) =>
              prev
                ? {
                    ...prev,
                    chats: prev.chats.map((c) =>
                      c.id === cid
                        ? {
                            ...c,
                            senderKey: c.senderKey
                              ? createSenderKey(identity.displayName, c.senderKey.version + 1)
                              : c.senderKey,
                            members: (c.members || []).filter((m) => m.id !== memberId),
                          }
                        : c
                    ),
                  }
                : prev
            )
          }
          onUpdateChannelInfo={(cid, patch) =>
            setState((prev) =>
              prev ? { ...prev, chats: prev.chats.map((c) => (c.id === cid ? { ...c, ...patch } : c)) } : prev
            )
          }
          onUpdateChatAvatar={(cid, avatarUrl) =>
            setState((prev) =>
              prev
                ? {
                    ...prev,
                    chats: prev.chats.map((c) =>
                      c.id === cid && (c.kind !== 'channel' || c.isOwner) ? { ...c, avatarUrl } : c
                    ),
                  }
                : prev
            )
          }
          onUpdateChannelSettings={(cid, patch: Partial<ChannelSettings>) =>
            setState((prev) =>
              prev
                ? {
                    ...prev,
                  chats: prev.chats.map((c) =>
                      c.id === cid && (c.kind !== 'channel' || c.isOwner)
                        ? {
                            ...c,
                            channelSettings: {
                              onlyAdminsPost: true,
                              slowModeSeconds: 0,
                              commentsEnabled: false,
                              signatureEnabled: true,
                              notifySubscribers: true,
                              publicDirectory: true,
                              ...(c.channelSettings || {}),
                              ...patch,
                            },
                          }
                        : c
                    ),
                  }
                : prev
            )
          }
          onToggleChannelAdmin={(cid, contactId) => {
            const target = state.contacts.find((c) => c.id === contactId);
            setState((prev) => {
              if (!prev) return prev;
              return {
                ...prev,
                chats: prev.chats.map((c) => {
                  if (c.id !== cid || !c.isOwner) return c;
                  const admins = c.adminIds || [];
                  const exists = admins.includes(contactId);
                  return {
                    ...c,
                    adminIds: exists ? admins.filter((id) => id !== contactId) : [...admins, contactId],
                  };
                }),
              };
            });
            if (target) notify(`دسترسی مدیریت ${target.displayName} به‌روزرسانی شد.`);
          }}
          onDeleteChat={(cid) => {
            if (PROTECTED_CHAT_IDS.includes(cid)) {
              notify('این کانال رسمی پاسارگاد قابل حذف نیست.');
              return;
            }
            setState((prev) => {
              if (!prev) return prev;
              const messages = { ...prev.messages };
              delete messages[cid];
              const removedChatIds = Array.from(new Set([...(prev.removedChatIds || []), cid]));
              return { ...prev, chats: prev.chats.filter((c) => c.id !== cid), messages, removedChatIds };
            });
            setActiveChatId(state.chats.find((c) => c.id !== cid)?.id || null);
            notify('گفتگو حذف شد.');
          }}
          contactInvites={(activeChat ? state.messages[activeChat.id] || [] : [])
            .map((m) => m.invite)
            .filter((x): x is NonNullable<typeof x> => Boolean(x))}
          onJoinInviteCard={(raw) => {
            void joinByPayload(raw);
          }}
          onShareInvite={(cid) => setShareInviteChatId(cid)}
          onPublishShortLink={publishShortLink}
          onNotify={notify}
        />
      </div>
      </div>}

      <NavDrawer
        open={drawerOpen}
        identity={identity}
        theme={state.theme}
        online={state.transport.online}
        relayPoolCount={relayPool.length}
        nearbyCount={nearby.length}
        passcodeEnabled={state.passcodeEnabled}
        onClose={() => setDrawerOpen(false)}
        onToggleTheme={() =>
          setState((prev) => (prev ? { ...prev, theme: prev.theme === 'light' ? 'dark' : 'light' } : prev))
        }
        onCopyHandle={() => {
          publishShortLink(myShortCode, myCompactCard);
          navigator.clipboard?.writeText(myShortLink);
          notify('لینک دعوت شما کپی شد.');
        }}
        onOpenIdentity={() => setIdentityOpen(true)}
        onOpenAddContact={() => {
          setAddContactTab('code');
          setAddContactOpen(true);
        }}
        onOpenCreateGroup={() => setCreateMode('group')}
        onOpenCreateChannel={() => setCreateMode('channel')}
        onOpenSettings={() => setSettingsOpen(true)}
        onLockNow={() => {
          passcodeRef.current = undefined;
          setLocked(true);
          setState(null);
        }}
        onOpenHelp={() => setHelpContact('help')}
        onOpenContact={() => setHelpContact('contact')}
      />

      <ContactsModal
        open={contactsOpen}
        contacts={state.contacts}
        chats={state.chats}
        onClose={() => setContactsOpen(false)}
        onOpenChat={(cid) => {
          setContactsOpen(false);
          selectChat(cid);
        }}
        onOpenContactChat={(id) => {
          setContactsOpen(false);
          selectChat(`dm-${id}`);
        }}
        onAddContact={() => {
          setContactsOpen(false);
          setAddContactTab('code');
          setAddContactOpen(true);
        }}
        onCreateGroup={() => {
          setContactsOpen(false);
          setCreateMode('group');
        }}
        onCreateChannel={() => {
          setContactsOpen(false);
          setCreateMode('channel');
        }}
        onInviteContact={(contact) => {
          publishShortLink(myShortCode, myCompactCard);
          navigator.clipboard?.writeText(myShortLink);
          notify(`لینک دعوت شما برای ${contact.displayName} کپی شد.`);
        }}
      />

      <IdentityModal
        open={identityOpen}
        identity={identity}
        onClose={() => setIdentityOpen(false)}
        onUpdateIdentity={(patch) =>
          setState((prev) =>
            prev?.identity
              ? {
                  ...prev,
                  identity: {
                    ...prev.identity,
                    ...patch,
                    ...(patch.displayName ? { handle: makeHandle(patch.displayName, prev.identity.id) } : {}),
                  },
                  chats:
                    'avatarUrl' in patch
                      ? prev.chats.map((c) => (c.kind === 'saved' ? { ...c, avatarUrl: patch.avatarUrl } : c))
                      : prev.chats,
                }
              : prev
          )
        }
        onPublishShortLink={publishShortLink}
        onNotify={notify}
      />

      <AddContactModal
        open={addContactOpen}
        identity={identity}
        contacts={state.contacts}
        nearbyPeers={nearby}
        phoneBook={state.phoneBook}
        initialInvite={pendingInvite || undefined}
        initialTab={addContactTab}
        nearbyRoomCode={state.settings.nearbyRoomCode}
        relayLive={relayStatus.connected}
        onClose={() => {
          setAddContactOpen(false);
          if (pendingInvite) {
            setPendingInvite(null);
            clearInviteFromLocation();
          }
        }}
        onScanNearby={() => {
          busRef.current?.queryNearbyPeers();
          busRef.current?.announcePresence(identityToCard(identity), identity.mailboxTag);
        }}
        onResolveShortCode={resolveShortCode}
        onPublishShortLink={publishShortLink}
        onAddContactCard={addContactCard}
        onJoinGroupInvite={joinGroupInvite}
        onJoinChannelInvite={joinChannelInvite}
        onSavePhoneBook={savePhoneBook}
        onInvitePhone={(entry) => {
          setState((prev) =>
            prev
              ? {
                  ...prev,
                  phoneBook: prev.phoneBook.map((p) =>
                    p.phone === entry.phone ? { ...p, invitedAt: Date.now() } : p
                  ),
                }
              : prev
          );
          notify(`لینک کوتاه دعوت برای ${entry.name} کپی شد.`);
        }}
        onJoinNearbyRoom={joinNearbyRoom}
        onLeaveNearbyRoom={() => updateSettings({ nearbyRoomCode: undefined })}
        onOpenSecondDevice={() => window.open(`${window.location.pathname}?device=2`, '_blank')}
        onNotify={notify}
      />

      <CreateGroupChannelModal
        mode={createMode}
        contacts={state.contacts}
        onClose={() => setCreateMode(null)}
        onCreateGroup={createGroup}
        onCreateChannel={createChannel}
      />

      <ShareInviteModal
        chat={state.chats.find((c) => c.id === shareInviteChatId) || null}
        contacts={state.contacts}
        onClose={() => setShareInviteChatId(null)}
        onShare={(ids) => {
          if (shareInviteChatId) shareInvite(shareInviteChatId, ids);
        }}
        onCopyLink={() => {
          const target = state.chats.find((c) => c.id === shareInviteChatId);
          if (!target) return;
          const meta = buildChatInvite(target);
          if (!meta) return;
          publishShortLink(meta.code, meta.payload);
          navigator.clipboard?.writeText(meta.linkUrl);
          notify('لینک دعوت کپی شد.');
        }}
      />

      <HelpContactModal mode={helpContact} onClose={() => setHelpContact(null)} />

      <SettingsModal
        open={settingsOpen}
        identity={identity}
        settings={state.settings}
        blocked={state.blocked || []}
        moderation={state.moderation}
        reports={cyrusReports}
        owner={moderator}
        relayLive={relayStatus.connected}
        onBlock={cyrusBlock}
        onModerate={cyrusModerate}
        onDismissReport={dismissReport}
        theme={state.theme}
        passcodeEnabled={state.passcodeEnabled}
        vaultBytes={inspectVaultStatus().sizeBytes}
        phoneBookCount={state.phoneBook.length}
        onClose={() => setSettingsOpen(false)}
        onUpdateSettings={updateSettings}
        onToggleTheme={() =>
          setState((prev) => (prev ? { ...prev, theme: prev.theme === 'light' ? 'dark' : 'light' } : prev))
        }
        onSetPasscode={(pass) => {
          if (pass) {
            passcodeRef.current = pass;
            const next = { ...state, passcodeEnabled: true };
            saveVault(next, pass);
            setState(next);
          } else {
            passcodeRef.current = undefined;
            const next = { ...state, passcodeEnabled: false };
            saveVault(next, undefined);
            setState(next);
          }
        }}
        onSyncNow={() => syncRelay(true)}
        onExportBackup={(pass) => {
          const raw = exportEncryptedBackup(state, pass);
          const url = URL.createObjectURL(new Blob([raw], { type: 'application/json' }));
          const a = document.createElement('a');
          a.href = url;
          a.download = 'pasargad-backup.gereh';
          a.click();
          URL.revokeObjectURL(url);
          notify('فایل پشتیبان ساخته شد.');
        }}
        onImportBackup={(file, pass) => {
          const reader = new FileReader();
          reader.onload = () => {
            const restored = importEncryptedBackup(String(reader.result || ''), pass);
            if (!restored) return notify('رمز یا فایل پشتیبان معتبر نیست.');
            const migrated = upgradeStateIfNeeded(restored);
            saveVault(migrated, passcodeRef.current);
            setState(migrated);
            setSettingsOpen(false);
            notify('پشتیبان بازیابی شد.');
          };
          reader.readAsText(file);
        }}
        onWipeAll={wipeAll}
        onNotify={notify}
        onOpenBotChat={openBotChat}
      />

      <ImageLightbox item={lightbox} onClose={() => setLightbox(null)} />

      <MeshPanel open={meshOpen} controller={mesh} snapshot={meshStatus} only={Boolean(state.settings.meshOnly)}
        forward={state.settings.meshForward !== false} initialCode={meshCode}
        onOnly={(meshOnly) => updateSettings({ meshOnly })} onForward={(meshForward) => updateSettings({ meshForward })}
        onClose={() => {
          setMeshOpen(false);
          if (window.location.hash.startsWith('#mesh=')) {
            const url = new URL(window.location.href); url.hash = ''; window.history.replaceState({ pasargadGuard: false }, '', url);
          }
        }} onContact={(card) => { addContactCard(card); setMeshOpen(false); }} notify={notify} />

      <SecondDeviceModal
        open={dupDetected}
        relayLive={relayStatus.connected}
        onClose={() => {
          dismissedDupRef.current = true;
          setDupDetected(false);
        }}
        onCreateHere={switchToSecondDeviceHere}
        onOpenNewTab={() => window.open(`${window.location.pathname}?device=2`, '_blank')}
        onOpenInvite={() => {
          setDupDetected(false);
          setIdentityOpen(true);
        }}
      />

      {toast && (
        <div className="fixed bottom-24 md:bottom-6 left-1/2 -translate-x-1/2 z-[60] pointer-events-none px-4">
          <div role="status" className="px-4 py-2.5 rounded-2xl text-xs font-semibold text-white bg-slate-900/90 shadow-xl backdrop-blur text-center anim-modal">
            {toast}
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
