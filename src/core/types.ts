export type ChatKind = 'direct' | 'group' | 'channel' | 'saved';
export type ChannelRole = 'announcement' | 'archive' | 'broadcast';
export type WallpaperStyle = 'pasargad' | 'classic' | 'plain' | 'dusk';
export type ChatFolder = 'all' | 'direct' | 'group' | 'channel';
export type TransportMode = 'nearby' | 'mesh' | 'relay' | 'manual';
export type DeliveryStatus = 'queued' | 'relayed' | 'delivered';
export type MessageMediaKind = 'image' | 'file' | 'voice';
export type ThemeMode = 'light' | 'dark';

export interface LocalIdentity {
  id: string; // short hex derived from Ed25519 pubkey
  displayName: string;
  handle: string; // e.g. ehsan·4821
  avatarColor: string;
  avatarUrl?: string; // locally stored compressed profile photo (data URL)
  ed25519Private: string; // base64url (32 bytes)
  ed25519Public: string; // base64url (32 bytes)
  x25519Private: string; // base64url (32 bytes)
  x25519Public: string; // base64url (32 bytes)
  mailboxTag: string; // opaque tag derived via SHA-256(x25519Public) for blind relays
  createdAt: number;
}

export interface ContactCard {
  v: 1;
  displayName: string;
  handle: string;
  avatarColor: string;
  avatarUrl?: string;
  ed25519Public: string;
  x25519Public: string;
}

export interface DoubleRatchetState {
  rootKey: string; // base64url 32 bytes
  sendChainKey: string;
  recvChainKey: string;
  dhSendPriv: string;
  dhSendPub: string;
  dhRecvPub: string;
  sendCount: number;
  recvCount: number;
  prevSendCount: number;
  skippedKeys: Record<string, string>; // `${dhPub}:${n}` -> messageKey base64url
}

export interface Contact {
  id: string; // fingerprint from ed25519Public
  displayName: string;
  handle: string;
  avatarColor: string;
  avatarUrl?: string;
  ed25519Public: string;
  x25519Public: string;
  mailboxTag: string;
  verified: boolean; // 4-symbol emoji check confirmed
  phone?: string; // optional local address-book label, never shared over the wire
  invitePending?: boolean; // invited from the phone book, key not received yet
  isSimulatedPeer?: boolean; // interactive local peer with its own real keypair
  isNearbyOnline?: boolean;
  lastSeenAt?: number;
  addedAt: number;
  ratchet: DoubleRatchetState;
}

export interface SimulatedPeerSecrets {
  contactId: string;
  identity: LocalIdentity;
  ratchet: DoubleRatchetState;
  seenNonces: string[];
}

export interface GroupMember {
  id: string; // ed25519 fingerprint
  displayName: string;
  handle: string;
  avatarColor: string;
  avatarUrl?: string;
  ed25519Public: string;
  x25519Public?: string;
  role: 'owner' | 'admin' | 'member';
  joinedAt: number;
}

export interface SenderKeyState {
  keyId: string;
  version: number;
  chainKey: string; // base64url 32 bytes
  iteration: number;
  createdAt: number;
  rotatedBy: string;
}

export interface MediaAttachment {
  kind: MessageMediaKind;
  name: string;
  mimeType: string;
  sizeBytes: number;
  chunkCount: number;
  chunkSize: number;
  sha256Hex: string;
  dataUrl: string; // decrypted data URI stored inside the encrypted local vault
  externalUrl?: string; // public HTTPS media URL from Pasargad Connect (not stored as a data URI)
  fallbackUrl?: string; // direct CDN fallback URL when the relay proxy is unavailable
  posterUrl?: string; // video poster/thumbnail frame from Telegram
  durationLabel?: string; // e.g. "01:24" for video / voice / audio
  mediaSubtype?: 'photo' | 'video' | 'roundvideo' | 'voice' | 'audio' | 'file' | 'sticker';
  postLink?: string; // original https://t.me/<channel>/<id> link
  transfer?: LargeMediaReference;
  width?: number;
  height?: number;
  durationSec?: number; // for voice messages
  waveform?: number[]; // normalized 0.1..1 bars for voice player
  syntheticTone?: boolean; // true if generated when browser mic is unavailable
  // Large inline media is kept outside the encrypted vault (IndexedDB) and restored on load.
  localMediaId?: string;
}

export interface LargeMediaReference {
  id: string;
  key: string;
  noncePrefix: string;
  plainSize: number;
}

export interface EnvelopeProof {
  wirePacket: string; // GEREH1:...
  protocol: 'sealed-double-ratchet' | 'sender-key-v1' | 'ed25519-broadcast' | 'local-vault';
  cipher: 'ChaCha20-Poly1305' | 'Ed25519';
  envelopeId: string;
  mailboxTag: string;
  ephemeralPubHex?: string;
  nonceHex: string;
  ciphertextPreviewHex: string;
  totalBytes: number;
  ratchetIndex?: number;
  dhPubShort?: string;
  senderKeyVersion?: number;
  senderKeyIteration?: number;
  signatureShort?: string;
  signatureVerified?: boolean;
  transportUsed: TransportMode;
  sealedSenderHidden: boolean;
  chunkCount?: number;
  // Large encrypted wire packets are stored outside the vault as well.
  localWireId?: string;
}

export interface MessageReplyRef {
  id: string;
  senderName: string;
  preview: string;
}

export interface ChatMessage {
  id: string;
  chatId: string;
  senderId: string; // fingerprint or 'system'
  senderName: string;
  senderColor?: string;
  outgoing: boolean;
  text: string;
  media?: MediaAttachment;
  album?: MediaAttachment[]; // several media of one Telegram post, shown together
  replyTo?: MessageReplyRef;
  reactions?: Record<string, string[]>; // emoji -> array of senderIds
  timestamp: number;
  status: DeliveryStatus;
  transport: TransportMode;
  views?: number; // for channels (peer-estimated locally)
  isSystem?: boolean;
  proof?: EnvelopeProof;
  invite?: ChatInviteCard;
  viewsLabel?: string; // formatted views counter for Telegram posts (e.g. "12.4K")
  forwardedFrom?: string; // origin channel name when forwarded in Telegram
  postUrl?: string; // original Telegram message URL (https://t.me/channel/id)
}

export interface ChatInviteCard {
  kind: 'group' | 'channel';
  title: string;
  subtitle: string;
  membersLabel: string;
  avatarColor: string;
  payload: string; // encoded gereh://group?d=… or gereh://channel?d=…
  inviterName: string;
}

export interface Chat {
  id: string;
  kind: ChatKind;
  title: string;
  subtitle?: string;
  description?: string;
  avatarColor: string;
  avatarUrl?: string;
  fallbackAvatarUrl?: string;
  pinned?: boolean;
  muted?: boolean;
  unreadCount: number;
  lastMessageAt: number;
  // Direct chat reference
  contactId?: string;
  // Group properties (Stage 3: Sender Keys)
  members?: GroupMember[];
  senderKey?: SenderKeyState;
  inviteApproval?: boolean;
  // Channel properties (Stage 4: Signed Ed25519 broadcasts)
  channelId?: string;
  channelPubKey?: string; // Ed25519 public key of publisher
  channelPrivKey?: string; // only present if current user is the publisher
  isOwner?: boolean;
  estimatedSubscribers?: number;
  channelHandle?: string;
  channelRole?: ChannelRole;
  channelSettings?: ChannelSettings;
  adminIds?: string[];
  // Read-only public channel imported through Pasargad Connect (for example Telegram).
  // Deliberately separate from channelId: imported posts must not enter native relay signing.
  connectChannelId?: string;
  // Local chat dedicated to a platform bot (Telegram / Bale / Rubika).
  botPlatform?: 'telegram' | 'bale' | 'rubika';
}

export interface ChannelSettings {
  onlyAdminsPost: boolean;
  slowModeSeconds: number;
  commentsEnabled: boolean;
  signatureEnabled: boolean;
  notifySubscribers: boolean;
  publicDirectory: boolean;
}

export type PhoneBookSource = 'device' | 'manual' | 'imported';

export interface PhoneBookEntry {
  id: string;
  name: string;
  phone: string;
  source: PhoneBookSource;
  invitedAt?: number;
}

export interface AppSettings {
  textSize: number; // px, 12..20
  wallpaper: WallpaperStyle;
  readReceipts: boolean;
  typingIndicator: boolean;
  notifications: boolean;
  notificationPreview: boolean;
  systemNotifications?: boolean; // OS notifications when the app is in background
  autoLockMinutes: number;
  mediaAutoDownload: boolean;
  nearbyDiscovery: boolean;
  nearbyRoomCode?: string;
  relayAutoRetry: boolean;
  compactChats: boolean;
  archiveKeepMedia: boolean;
  acceptNewChats?: boolean;
  meshOnly?: boolean;
  meshForward?: boolean;
  cloudUrl?: string; // optional Cloudflare Worker relay (offline inbox + web push + reel cache)
  vapidKey?: string; // VAPID public key of the worker push service
  cloudUploadReels?: boolean; // cache my reels on the worker so they stay available
  bridgeUrl?: string; // optional self-hosted bridge for bot sending
  botPlatform?: 'telegram' | 'bale' | 'rubika';
  botToken?: string; // encrypted inside the vault; never bundled in the APK
  botChatId?: string;
  botConfigs?: Partial<Record<'telegram' | 'bale' | 'rubika', { token?: string; chatId?: string; bridgeUrl?: string }>>;
  artwork?: { logo?: string; wallpaper?: string };
}

export interface BlindRelayNode {
  id: string;
  name: string;
  url: string;
  kind: 'local-blind-pool' | 'google-apps-script' | 'websocket' | 'mqtt-websocket';
  isPublic: boolean;
  enabled: boolean;
  latencyMs: number;
  storedCount: number;
  note?: string;
}

export interface BlindRelayEnvelope {
  id: string;
  mailboxTag: string; // blind routing bucket (SHA-256 hash — relay cannot map to person)
  relayId: string;
  wire: string; // GEREH1:... opaque encrypted bytes
  sizeBytes: number;
  storedAt: number;
  expiresAt: number;
  previewHex: string;
}

export interface NearbyPeerAnnouncement {
  tabId: string;
  card: ContactCard;
  mailboxTag: string;
  medium: 'wifi-direct' | 'bluetooth-le';
  signalDbm: number;
  seenAt: number;
}

export interface TransportConfig {
  online: boolean; // toggle offline mode to test blind relay queuing
  nearbyEnabled: boolean; // Wi-Fi Direct / Bluetooth LE (BroadcastChannel in browser)
  meshVolunteerEnabled: boolean; // Peer hop volunteers
  relayEnabled: boolean; // Blind relays for offline delivery
  internetPermissionGranted: boolean; // transparent toggle matching Gereh spec
}

export interface SealedEnvelopeWire {
  v: 1;
  t: 'dm' | 'group' | 'channel';
  id: string; // unique replay-guarded packet ID
  mb: string; // blind mailboxTag (or groupId/channelId hash)
  ep?: string; // ephemeral X25519 pubkey (base64url) for sealed sender
  n: string; // 12-byte ChaCha20-Poly1305 nonce (base64url)
  ct: string; // opaque ciphertext bytes (base64url)
  // Channel posts carry publisher public key & detached Ed25519 signature over canonical bytes
  pk?: string;
  sig?: string;
}

export interface GroupInvitePayload {
  v: 1;
  kind: 'group-invite';
  groupId: string;
  title: string;
  description?: string;
  avatarColor: string;
  avatarUrl?: string;
  senderKey: SenderKeyState;
  members: GroupMember[];
  inviteApproval?: boolean;
}

export interface ChannelInvitePayload {
  v: 1;
  kind: 'channel-invite';
  channelId: string;
  title: string;
  description?: string;
  avatarColor: string;
  avatarUrl?: string;
  channelPubKey: string;
  channelHandle?: string;
  estimatedSubscribers: number;
  channelRole?: ChannelRole;
  allowMemberPosts?: boolean;
}

export interface SecurityTestResult {
  id: string;
  stage: string;
  title: string;
  description: string;
  passed: boolean;
  durationMs: number;
  details: string[];
}

export interface GerehAppState {
  version: 1;
  migrations?: string[];
  identity: LocalIdentity | null;
  contacts: Contact[];
  chats: Chat[];
  messages: Record<string, ChatMessage[]>; // chatId -> messages
  seenEnvelopeIds: string[]; // replay protection cache
  // Chats the user deleted locally; imported/bot chats with these ids are not re-created.
  removedChatIds?: string[];
  simPeers: Record<string, SimulatedPeerSecrets>;
  relays: BlindRelayNode[];
  transport: TransportConfig;
  phoneBook: PhoneBookEntry[];
  settings: AppSettings;
  cyrus?: {
    profile?: { name: string; username: string; bio: string; avatar?: string };
    liked: string[];
    saved: string[];
    following: string[];
  };
  blocked?: string[]; // Ed25519 public keys hidden everywhere (Cyrus + DMs) on this device
  moderation?: {
    ownerKey?: string; // locally claimed owner key (until baked into OWNER_PUBKEYS)
    bans: Record<string, { reason: string; at: number; by: string }>;
    takedowns: Record<string, { reason: string; at: number; by: string }>;
  };
  theme: ThemeMode;
  passcodeEnabled: boolean;
  rejectedCount: {
    tampered: number;
    unknownSender: number;
    replayed: number;
  };
}
