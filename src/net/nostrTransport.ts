import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { Relay } from 'nostr-tools/relay';
import { parseWireMessage, type WireMessage } from './protocol';
import type { MessageHandler, RoomTransport, StatusHandler, TransportStatus } from './transport';

/**
 * Live-probed public port-443 WSS relays verified to echo NIP-01 ephemeral kind 21960 (2026-12-29).
 */
export const DEFAULT_NOSTR_RELAYS: readonly string[] = [
  'wss://relay.snort.social',
  'wss://nos.lol',
  'wss://nostr.mom',
  'wss://relay.primal.net',
  'wss://offchain.pub',
  'wss://nostr.bitcoiner.social',
];

export const NOSTR_GAME_KIND = 21960;
const PENDING_SEND_TTL_MS = 15_000;
const MAX_WIRE_BYTES = 131_072;

interface QueuedEvent {
  event: ReturnType<typeof finalizeEvent>;
  expiresAt: number;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function loadOrCreateSessionKey(roomId: string): Uint8Array {
  try {
    if (typeof sessionStorage !== 'undefined') {
      const key = `c960td_sk_${roomId}`;
      const saved = sessionStorage.getItem(key);
      if (saved && /^[0-9a-f]{64}$/.test(saved)) {
        return hexToBytes(saved);
      }
      const fresh = generateSecretKey();
      sessionStorage.setItem(key, bytesToHex(fresh));
      return fresh;
    }
  } catch {
    // Ignore restricted storage contexts
  }
  return generateSecretKey();
}

export class NostrRelayTransport implements RoomTransport {
  readonly selfId: string;
  private readonly secretKey: Uint8Array;
  private readonly relayUrls: readonly string[];
  private readonly relays = new Map<string, Relay>();
  private readonly reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly seenEvents = new Set<string>();
  private readonly messageHandlers = new Set<MessageHandler>();
  private readonly statusHandlers = new Set<StatusHandler>();
  private connectAbort = new AbortController();
  private roomTag = '';
  private closed = false;
  private pendingSends: QueuedEvent[] = [];

  constructor(options?: { roomIdForKey?: string; secretKey?: Uint8Array; relays?: readonly string[] }) {
    this.secretKey =
      options?.secretKey ??
      (options?.roomIdForKey ? loadOrCreateSessionKey(options.roomIdForKey) : generateSecretKey());
    this.selfId = getPublicKey(this.secretKey);
    this.relayUrls = options?.relays ?? DEFAULT_NOSTR_RELAYS;
  }

  connect(roomId: string): void {
    this.closed = false;
    this.connectAbort = new AbortController();
    this.roomTag = `c960td-${roomId}`;
    this.emitStatus();
    for (const url of this.relayUrls) {
      void this.connectOne(url, 0);
    }
  }

  private async connectOne(url: string, attempt: number): Promise<void> {
    if (this.closed) return;
    const relay = new Relay(url, { enablePing: true });
    try {
      await relay.connect({ timeout: 6000, abort: this.connectAbort.signal });
      if (this.closed) {
        if (relay.connected) relay.close();
        return;
      }
      this.relays.set(url, relay);
      relay.onclose = () => {
        if (this.relays.get(url) === relay) {
          this.relays.delete(url);
          this.emitStatus();
          this.scheduleReconnect(url, 1);
        }
      };

      relay.subscribe([{ kinds: [NOSTR_GAME_KIND], '#t': [this.roomTag] }], {
        // Deduplicate BEFORE nostr-tools runs JSON/Schnorr verification on duplicate events from other relays
        alreadyHaveEvent: (id) => this.seenEvents.has(id),
        onevent: (ev) => {
          if (ev.pubkey === this.selfId) return;
          if (this.seenEvents.has(ev.id)) return;
          this.seenEvents.add(ev.id);
          if (this.seenEvents.size > 4000) {
            const first = this.seenEvents.values().next().value;
            if (first) this.seenEvents.delete(first);
          }
          if (ev.content.length > MAX_WIRE_BYTES) return;
          try {
            const raw: unknown = JSON.parse(ev.content);
            const parsed = parseWireMessage(raw);
            if (parsed) {
              for (const h of this.messageHandlers) h(parsed, ev.pubkey);
            }
          } catch {
            // Ignore malformed payloads
          }
        },
        oneose: () => {
          this.flushPending(relay);
        },
      });

      this.emitStatus();
    } catch {
      try {
        relay.onclose = null;
        if (relay.connected) relay.close();
      } catch {
        // Ignore cleanup errors on failed connect
      }
      this.scheduleReconnect(url, attempt + 1);
    }
  }

  private scheduleReconnect(url: string, attempt: number): void {
    if (this.closed) return;
    const prev = this.reconnectTimers.get(url);
    if (prev) clearTimeout(prev);
    const delay = Math.min(15000, 1200 * Math.pow(1.6, Math.min(attempt, 6)));
    const timer = setTimeout(() => {
      this.reconnectTimers.delete(url);
      void this.connectOne(url, attempt);
    }, delay);
    this.reconnectTimers.set(url, timer);
  }

  private prunePending(): void {
    const now = Date.now();
    this.pendingSends = this.pendingSends.filter((q) => q.expiresAt > now);
  }

  private flushPending(relay: Relay): void {
    if (this.closed || !relay.connected) return;
    this.prunePending();
    for (const q of this.pendingSends) {
      if (!relay.connected) break;
      relay.publish(q.event).catch(() => {});
    }
  }

  async send(msg: WireMessage): Promise<void> {
    if (this.closed || !this.roomTag) return;
    const ev = finalizeEvent(
      {
        kind: NOSTR_GAME_KIND,
        created_at: Math.floor(Date.now() / 1000),
        tags: [['t', this.roomTag]],
        content: JSON.stringify(msg),
      },
      this.secretKey,
    );
    this.seenEvents.add(ev.id);

    this.prunePending();
    const active = [...this.relays.values()].filter((r) => r.connected);
    const queued: QueuedEvent = { event: ev, expiresAt: Date.now() + PENDING_SEND_TTL_MS };
    this.pendingSends.push(queued);
    if (this.pendingSends.length > (active.length === 0 ? 12 : 4)) {
      this.pendingSends.shift();
    }

    if (active.length === 0) return;
    await Promise.allSettled(active.map((r) => (r.connected ? r.publish(ev) : Promise.resolve())));
  }

  onMessage(handler: MessageHandler): () => void {
    this.messageHandlers.add(handler);
    return () => this.messageHandlers.delete(handler);
  }

  onStatus(handler: StatusHandler): () => void {
    this.statusHandlers.add(handler);
    handler(this.currentStatus());
    return () => this.statusHandlers.delete(handler);
  }

  private currentStatus(): TransportStatus {
    const connected = [...this.relays.values()].filter((r) => r.connected).length;
    const total = this.relayUrls.length;
    if (this.closed) {
      return { state: 'disconnected', connectedRelays: 0, totalRelays: total, label: 'Disconnected' };
    }
    if (connected > 0) {
      return {
        state: 'connected',
        connectedRelays: connected,
        totalRelays: total,
        label: `${connected}/${total} relays`,
      };
    }
    return {
      state: 'connecting',
      connectedRelays: 0,
      totalRelays: total,
      label: `Connecting (0/${total})...`,
    };
  }

  private emitStatus(): void {
    const st = this.currentStatus();
    for (const h of this.statusHandlers) h(st);
  }

  close(): void {
    this.closed = true;
    this.connectAbort.abort();
    for (const timer of this.reconnectTimers.values()) clearTimeout(timer);
    this.reconnectTimers.clear();
    for (const r of this.relays.values()) {
      try {
        r.onclose = null;
        // Close subscriptions while socket is still OPEN, then close the socket on the next microtask
        // (avoids nostr-tools's send() microtask racing against ws.close()).
        for (const sub of r.openSubs.values()) {
          sub.close();
        }
        queueMicrotask(() => {
          try {
            if (r.connected) r.close();
          } catch {
            // Ignore close errors
          }
        });
      } catch {
        // Ignore close errors
      }
    }
    this.relays.clear();
    this.pendingSends = [];
    this.emitStatus();
  }
}
