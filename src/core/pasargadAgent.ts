import type { ChatMessage, GerehAppState } from './types';

export interface ExternalFeedSource {
  id: string;
  title: string;
  platform: 'telegram' | 'rss' | 'instagram';
  handle: string;
  enabled: boolean;
  relayEndpoints?: string[];
}

export interface ExternalFeedPost {
  externalPostId: string;
  platform: string;
  title?: string;
  text: string;
  url: string;
  publishedAt: number;
}

export type AgentProposalType = 'ban_author' | 'spam_cluster' | 'disable_mirror';
export interface AgentProposal {
  id: string;
  createdAt: number;
  type: AgentProposalType;
  title: string;
  reason: string;
  payload: Record<string, string>;
  requiresOwnerApproval: true;
}

export interface AgentConfig {
  enabled: boolean;
  intervalMs: number;
  autoSyncMirrors: boolean;
  autoDrainInbox: boolean;
  autoRetryOutbox: boolean;
  autoPruneCache: boolean;
  autoDraftModeration: boolean;
  maxOutboxRetriesPerMsg?: number;
  tempMemoryLimit?: number;
}

export interface AgentRuntime {
  lastRunAt?: number;
  consecutiveErrors: number;
  proposals: AgentProposal[];
  tempNotes: string[];
  outboxAttempts: Record<string, number>;
  sourceBackoffUntil: Record<string, number>;
  sourceErrorStreak: Record<string, number>;
}

export interface AgentDeps {
  getState: () => GerehAppState | null;
  isOnline: () => boolean;
  checkRelayHealth: () => Promise<boolean> | boolean;
  drainInbox: () => Promise<number>;
  syncMirrorSource: (source: ExternalFeedSource) => Promise<void>;
  retryQueuedMessage: (chatId: string, message: ChatMessage) => Promise<boolean> | boolean;
  pruneMeshExpired: () => Promise<number> | number;
  onProposals: (proposals: AgentProposal[]) => void;
  onLog?: (message: string) => void;
}

const DEFAULT_CONFIG: AgentConfig = {
  enabled: true,
  intervalMs: 45_000,
  autoSyncMirrors: true,
  autoDrainInbox: true,
  autoRetryOutbox: true,
  autoPruneCache: true,
  autoDraftModeration: true,
  maxOutboxRetriesPerMsg: 5,
  tempMemoryLimit: 40,
};

export function createInitialAgentRuntime(): AgentRuntime {
  return {
    consecutiveErrors: 0,
    proposals: [],
    tempNotes: [],
    outboxAttempts: {},
    sourceBackoffUntil: {},
    sourceErrorStreak: {},
  };
}

function detectSpamAndDuplicates(state: GerehAppState): AgentProposal[] {
  const proposals: AgentProposal[] = [];
  const duplicates = new Map<string, { count: number; senderId: string; chatId: string }>();
  for (const [chatId, messages] of Object.entries(state.messages || {})) {
    for (const message of messages.slice(-80)) {
      if (message.outgoing || message.isSystem) continue;
      const normalized = (message.text || '').trim().toLowerCase().replace(/\s+/g, ' ');
      if (normalized.length < 8) continue;
      const key = `${chatId}:${normalized}`;
      const record = duplicates.get(key);
      if (record) record.count += 1;
      else duplicates.set(key, { count: 1, senderId: message.senderId, chatId });
    }
  }
  for (const [key, value] of duplicates) {
    if (value.count < 3) continue;
    proposals.push({
      id: `dup-${key.slice(0, 48)}`,
      createdAt: Date.now(),
      type: 'spam_cluster',
      title: 'احتمال پیام تکراری/اسپم',
      reason: `متنی مشابه ${value.count} بار در گفتگو دیده شده است؛ این فقط یک پیشنهاد بازبینی است.`,
      payload: { chatId: value.chatId, senderId: value.senderId, count: String(value.count) },
      requiresOwnerApproval: true,
    });
  }
  return proposals.slice(0, 20);
}

export class PasargadAgent {
  private config: AgentConfig;
  private timer: number | null = null;
  private running = false;
  private wasOffline = true;
  readonly runtime = createInitialAgentRuntime();

  constructor(config: Partial<AgentConfig>, private readonly deps: AgentDeps) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  updateConfig(patch: Partial<AgentConfig>) { this.config = { ...this.config, ...patch }; }

  start(sources: ExternalFeedSource[] = []) {
    this.stop();
    if (!this.config.enabled) return;
    const loop = async () => {
      await this.runOnce(sources);
      this.timer = window.setTimeout(loop, Math.max(15_000, this.config.intervalMs));
    };
    this.timer = window.setTimeout(loop, 3_000);
  }

  stop() {
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
  }

  private note(text: string) {
    this.runtime.tempNotes = [`${new Date().toLocaleTimeString()} — ${text}`, ...this.runtime.tempNotes]
      .slice(0, this.config.tempMemoryLimit || 40);
  }

  async runOnce(sources: ExternalFeedSource[] = []) {
    if (this.running || !this.config.enabled) return;
    const state = this.deps.getState();
    if (!state?.identity) return;
    this.running = true;
    const now = Date.now();
    try {
      const online = this.deps.isOnline();
      const becameActive = this.wasOffline && online;
      this.wasOffline = !online;

      if (this.config.autoPruneCache) {
        const removed = await this.deps.pruneMeshExpired();
        if (removed) this.note(`پاک‌سازی ${removed} آیتم منقضی‌شدهٔ Mesh`);
      }
      if (this.config.autoDraftModeration) {
        const proposals = detectSpamAndDuplicates(state);
        if (proposals.length) {
          this.runtime.proposals = proposals;
          this.deps.onProposals(proposals);
        }
      }
      if (online && this.config.autoSyncMirrors) {
        for (const source of sources) {
          if (!source.enabled || (this.runtime.sourceBackoffUntil[source.id] || 0) > now) continue;
          try {
            await this.deps.syncMirrorSource(source);
            this.runtime.sourceErrorStreak[source.id] = 0;
            delete this.runtime.sourceBackoffUntil[source.id];
          } catch {
            const streak = (this.runtime.sourceErrorStreak[source.id] || 0) + 1;
            this.runtime.sourceErrorStreak[source.id] = streak;
            const wait = Math.min(30 * 60_000, 60_000 * 2 ** Math.min(streak, 5));
            this.runtime.sourceBackoffUntil[source.id] = now + wait;
            this.note(`تلاش مجدد برای آینهٔ ${source.title} بعداً انجام می‌شود`);
          }
        }
      }
      if (online) {
        const healthy = await this.deps.checkRelayHealth();
        if (this.config.autoDrainInbox && (becameActive || healthy)) await this.deps.drainInbox();
        if (this.config.autoRetryOutbox && healthy) {
          let sent = 0;
          for (const [chatId, messages] of Object.entries(state.messages || {})) {
            for (const message of messages) {
              if (!message.outgoing || message.status !== 'queued' || message.media?.transfer) continue;
              const attempts = this.runtime.outboxAttempts[message.id] || 0;
              if (attempts >= (this.config.maxOutboxRetriesPerMsg || 5)) continue;
              this.runtime.outboxAttempts[message.id] = attempts + 1;
              if (await this.deps.retryQueuedMessage(chatId, message)) sent += 1;
              if (sent >= 8) break;
            }
            if (sent >= 8) break;
          }
        }
      }
      this.runtime.lastRunAt = now;
      this.runtime.consecutiveErrors = 0;
    } catch (error) {
      this.runtime.consecutiveErrors += 1;
      this.deps.onLog?.(error instanceof Error ? error.message : 'خطا در اجرای ایجنت');
    } finally {
      this.running = false;
    }
  }
}
