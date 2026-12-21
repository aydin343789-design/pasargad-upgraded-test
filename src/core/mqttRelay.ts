/**
 * Parallel multi-broker MQTT 3.1.1 over WebSocket client for Gereh's blind relay.
 *
 * Connects simultaneously to all configured public brokers (EMQX + HiveMQ + optional custom),
 * subscribes on every connected broker, and publishes to every connected broker.
 * This eliminates split-brain (where Alice connects to broker A and Bob to broker B)
 * and removes failover delays when one broker is slow or blocked.
 *
 * Only QoS 0 PUBLISH / SUBSCRIBE are used. Brokers only see hashed topics and
 * opaque GEREH1 ciphertext bytes — never identities, phone numbers, or plaintext.
 */

export interface RelayConnectionSnapshot {
  connected: boolean;
  connecting: boolean;
  brokerUrl: string;
  connectedBrokers: string[];
  brokersTried: number;
  publishedCount: number;
  receivedCount: number;
  lastError?: string;
  topics: string[];
}

export interface RelayHandlers {
  onStatus: (snapshot: RelayConnectionSnapshot) => void;
  onMessage: (topic: string, payload: string) => void;
}

// Override with VITE_RELAY_BROKERS (comma separated ws:// / wss:// URLs) for tests or a self-hosted relay.
const ENV_BROKERS = String(import.meta.env.VITE_RELAY_BROKERS || '')
  .split(',')
  .map((url) => url.trim())
  .filter((url) => /^wss?:\/\//i.test(url));

export const RELAY_OVERRIDE = ENV_BROKERS.length > 0;

export const PUBLIC_RELAY_BROKERS = ENV_BROKERS.length > 0
  ? ENV_BROKERS
  : [
      'wss://broker.emqx.io:8084/mqtt',
      'wss://broker.hivemq.com:8884/mqtt',
      'wss://test.mosquitto.org:8081/mqtt',
    ];

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function utf8(str: string): Uint8Array {
  return encoder.encode(str);
}

function encodeRemainingLength(length: number): number[] {
  const bytes: number[] = [];
  let x = length;
  do {
    let encoded = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) encoded = encoded | 0x80;
    bytes.push(encoded);
  } while (x > 0);
  return bytes;
}

function concat(...parts: (Uint8Array | number[])[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p instanceof Uint8Array ? p : new Uint8Array(p), offset);
    offset += p.length;
  }
  return out;
}

function utf8Field(str: string): Uint8Array {
  const bytes = utf8(str);
  return concat([(bytes.length >> 8) & 0xff, bytes.length & 0xff], bytes);
}

interface SingleBrokerCallbacks {
  onStateChange: () => void;
  onReady: (conn: SingleMqttConnection) => void;
  onMessage: (topic: string, payload: string) => void;
}

class SingleMqttConnection {
  readonly url: string;
  private cb: SingleBrokerCallbacks;
  private socket: WebSocket | null = null;
  private buffer: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
  private packetId = 1;
  private pingTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private readyTimer: number | null = null;
  private manualClose = false;
  private backoffMs = 1500;
  private clientId = `gereh-${Math.random().toString(16).slice(2, 10)}${Math.random().toString(16).slice(2, 6)}`;
  private activeTopics = new Set<string>();

  connected = false;
  connecting = false;
  ready = false;
  lastError?: string;

  constructor(url: string, cb: SingleBrokerCallbacks) {
    this.url = url;
    this.cb = cb;
  }

  connect() {
    if (this.socket && (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.manualClose = false;
    this.openSocket();
  }

  private openSocket() {
    if (this.reconnectTimer) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.connecting = true;
    this.connected = false;
    this.ready = false;
    this.activeTopics.clear();
    this.cb.onStateChange();

    let socket: WebSocket;
    try {
      socket = new WebSocket(this.url, 'mqtt');
    } catch {
      this.scheduleReconnect('ساخت اتصال WebSocket ممکن نشد.');
      return;
    }
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    this.buffer = new Uint8Array(0);

    const connectTimeout = window.setTimeout(() => {
      if (this.socket === socket && !this.connected) {
        try {
          socket.close();
        } catch {
          /* noop */
        }
      }
    }, 4500);

    socket.onopen = () => {
      const vh = concat(utf8Field('MQTT'), [4, 0x02], [0, 60]);
      const pl = utf8Field(this.clientId);
      this.sendRaw(concat([0x10], encodeRemainingLength(vh.length + pl.length), vh, pl));
    };

    socket.onmessage = (ev: MessageEvent) => {
      const raw = ev.data instanceof ArrayBuffer ? new Uint8Array(ev.data) : new Uint8Array(0);
      this.consumeBytes(raw, () => window.clearTimeout(connectTimeout));
    };

    socket.onerror = () => {
      this.lastError = 'خطا در اتصال.';
    };

    socket.onclose = () => {
      window.clearTimeout(connectTimeout);
      if (this.pingTimer) {
        window.clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      if (this.readyTimer) {
        window.clearTimeout(this.readyTimer);
        this.readyTimer = null;
      }
      if (this.socket === socket) this.socket = null;
      this.connected = false;
      this.connecting = false;
      this.ready = false;
      this.activeTopics.clear();
      this.cb.onStateChange();
      if (!this.manualClose) {
        this.reconnectTimer = window.setTimeout(() => this.openSocket(), this.backoffMs);
        this.backoffMs = Math.min(20_000, Math.round(this.backoffMs * 1.6));
      }
    };
  }

  private scheduleReconnect(err: string) {
    this.connected = false;
    this.connecting = false;
    this.ready = false;
    this.lastError = err;
    this.cb.onStateChange();
    if (!this.manualClose) {
      this.reconnectTimer = window.setTimeout(() => this.openSocket(), this.backoffMs);
      this.backoffMs = Math.min(20_000, Math.round(this.backoffMs * 1.6));
    }
  }

  private sendRaw(bytes: Uint8Array): boolean {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      try {
        this.socket.send(bytes);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  subscribe(topic: string, force = false) {
    if (!this.connected) return;
    if (!force && this.activeTopics.has(topic)) return;
    this.activeTopics.add(topic);
    this.packetId = (this.packetId % 65000) + 1;
    const pid = this.packetId;
    const payload = concat([(pid >> 8) & 0xff, pid & 0xff], utf8Field(topic), [0]);
    this.sendRaw(concat([0x82], encodeRemainingLength(payload.length), payload));
  }

  publish(topic: string, payloadStr: string, retain = false): boolean {
    if (!this.connected) return false;
    const payload = utf8(payloadStr);
    const body = concat(utf8Field(topic), payload);
    return this.sendRaw(concat([retain ? 0x31 : 0x30], encodeRemainingLength(body.length), body));
  }

  private consumeBytes(chunk: Uint8Array, onConnack: () => void) {
    this.buffer = concat(this.buffer, chunk);
    while (this.buffer.length >= 2) {
      const buffer = this.buffer;
      let multiplier = 1;
      let remaining = 0;
      let index = 1;
      let encodedByte = 0;
      do {
        if (index >= buffer.length) return;
        encodedByte = buffer[index];
        remaining += (encodedByte & 0x7f) * multiplier;
        multiplier *= 128;
        index += 1;
        if (multiplier > 128 * 128 * 128) return;
      } while ((encodedByte & 0x80) !== 0);

      const total = index + remaining;
      if (buffer.length < total) return;
      const packet = buffer.slice(0, total);
      this.buffer = buffer.slice(total);
      this.handlePacket(packet, index, onConnack);
    }
  }

  private handlePacket(packet: Uint8Array, headerLen: number, onConnack: () => void) {
    const type = packet[0] >> 4;
    if (type === 2) {
      // CONNACK — verify return code === 0 (Connection Accepted)
      const rc = packet.length > headerLen + 1 ? packet[headerLen + 1] : 0;
      onConnack();
      if (rc !== 0) {
        this.lastError = `اتصال رد شد (کد ${rc})`;
        try {
          this.socket?.close();
        } catch {
          /* noop */
        }
        return;
      }
      this.connected = true;
      this.connecting = false;
      this.lastError = undefined;
      this.backoffMs = 2500;
      this.cb.onStateChange();
      this.cb.onReady(this);

      if (this.readyTimer) window.clearTimeout(this.readyTimer);
      this.readyTimer = window.setTimeout(() => {
        this.ready = true;
      }, 600);

      if (this.pingTimer) window.clearInterval(this.pingTimer);
      this.pingTimer = window.setInterval(() => {
        this.sendRaw(new Uint8Array([0xc0, 0x00]));
      }, 25_000);
      return;
    }

    if (type === 3) {
      const qos = (packet[0] >> 1) & 0x03;
      const body = packet.slice(headerLen);
      if (body.length < 2) return;
      const topicLen = (body[0] << 8) | body[1];
      const payloadOffset = 2 + topicLen + (qos > 0 ? 2 : 0);
      if (body.length < payloadOffset) return;
      const topic = decoder.decode(body.slice(2, 2 + topicLen));
      const payload = decoder.decode(body.slice(payloadOffset));
      if (payload.length > 0) {
        this.cb.onMessage(topic, payload);
      }
      return;
    }

    if (type === 9) {
      this.ready = true;
      if (this.readyTimer) {
        window.clearTimeout(this.readyTimer);
        this.readyTimer = null;
      }
    }
  }

  close() {
    this.manualClose = true;
    if (this.pingTimer) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.reconnectTimer) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.readyTimer) {
      window.clearTimeout(this.readyTimer);
      this.readyTimer = null;
    }
    try {
      this.socket?.close();
    } catch {
      /* noop */
    }
    this.socket = null;
    this.connected = false;
    this.connecting = false;
    this.ready = false;
    this.activeTopics.clear();
  }
}

export class PublicMqttRelay {
  private handlers: RelayHandlers;
  private connections: SingleMqttConnection[] = [];
  private baseSubscriptions = new Set<string>();
  private extraSubscriptions = new Set<string>();
  private pendingQueue: Array<{ topic: string; payload: string; retain?: boolean; at: number }> = [];
  private publishedCount = 0;
  private receivedCount = 0;

  constructor(handlers: RelayHandlers, brokerUrls?: string | string[]) {
    this.handlers = handlers;
    const rawList = RELAY_OVERRIDE
      ? [...ENV_BROKERS]
      : Array.isArray(brokerUrls)
      ? brokerUrls
      : brokerUrls
        ? [brokerUrls, ...PUBLIC_RELAY_BROKERS]
        : [...PUBLIC_RELAY_BROKERS];
    const unique = [...new Set(rawList.filter((u) => typeof u === 'string' && /^wss?:\/\//i.test(u) && !u.includes('.invalid')))];
    const urls = unique.length > 0 ? unique : [...PUBLIC_RELAY_BROKERS];

    this.connections = urls.map(
      (url) =>
        new SingleMqttConnection(url, {
          onStateChange: () => this.emitStatus(),
          onReady: (conn) => this.handleBrokerReady(conn),
          onMessage: (topic, payload) => {
            this.receivedCount += 1;
            this.handlers.onMessage(topic, payload);
            this.emitStatus();
          },
        })
    );
  }

  private allTopics(): string[] {
    return [...new Set([...this.baseSubscriptions, ...this.extraSubscriptions])];
  }

  private handleBrokerReady(conn: SingleMqttConnection) {
    for (const topic of this.allTopics()) {
      conn.subscribe(topic, true);
    }
    // Flush queued messages (wait briefly so broker registers our ACK subscriptions first)
    window.setTimeout(() => {
      if (!conn.connected) return;
      const now = Date.now();
      const fresh = this.pendingQueue.filter((item) => now - item.at < 120_000);
      this.pendingQueue = [];
      let sent = 0;
      for (const item of fresh) {
        if (conn.publish(item.topic, item.payload, item.retain)) {
          sent += 1;
        }
      }
      if (sent > 0) {
        this.publishedCount += sent;
        this.emitStatus();
      }
    }, 350);
  }

  getSnapshot(): RelayConnectionSnapshot {
    const connectedBrokers = this.connections.filter((c) => c.connected).map((c) => c.url);
    const connecting = this.connections.some((c) => c.connecting);
    const lastError = connectedBrokers.length === 0
      ? this.connections.find((c) => c.lastError)?.lastError
      : undefined;
    return {
      connected: connectedBrokers.length > 0,
      connecting: connectedBrokers.length === 0 && connecting,
      brokerUrl: connectedBrokers[0] || this.connections[0]?.url || '',
      connectedBrokers,
      brokersTried: this.connections.length,
      publishedCount: this.publishedCount,
      receivedCount: this.receivedCount,
      lastError,
      topics: this.allTopics(),
    };
  }

  private emitStatus() {
    this.handlers.onStatus(this.getSnapshot());
  }

  connect() {
    for (const conn of this.connections) {
      conn.connect();
    }
  }

  setSubscriptions(topics: string[]) {
    const next = new Set(topics.filter(Boolean));
    this.baseSubscriptions = next;
    for (const topic of next) {
      for (const conn of this.connections) {
        conn.subscribe(topic);
      }
    }
    this.emitStatus();
  }

  addSubscription(topic: string) {
    if (!topic) return;
    this.extraSubscriptions.add(topic);
    for (const conn of this.connections) {
      conn.subscribe(topic, true);
    }
    this.emitStatus();
  }

  removeSubscription(topic: string) {
    if (this.extraSubscriptions.delete(topic)) {
      this.emitStatus();
    }
  }

  publish(topic: string, payload: string, retain = false): boolean {
    let anySent = false;
    for (const conn of this.connections) {
      if (conn.publish(topic, payload, retain)) {
        anySent = true;
      }
    }
    if (anySent) {
      this.publishedCount += 1;
      this.emitStatus();
      return true;
    }
    // Queue while connecting so user sends aren't dropped on startup
    this.pendingQueue.push({ topic, payload, retain, at: Date.now() });
    if (this.pendingQueue.length > 80) this.pendingQueue.shift();
    return false;
  }

  close() {
    for (const conn of this.connections) {
      conn.close();
    }
    this.emitStatus();
  }

  retry() {
    for (const conn of this.connections) {
      conn.close();
    }
    for (const conn of this.connections) {
      conn.connect();
    }
  }
}
