import type { WireMessage } from './protocol';
import type { MessageHandler, RoomTransport, StatusHandler, TransportStatus } from './transport';

export class MemoryRelayBus {
  private readonly peers = new Map<string, Set<MemoryTransport>>();
  dropNextForSender: string | null = null;

  join(roomId: string, peer: MemoryTransport): void {
    let set = this.peers.get(roomId);
    if (!set) {
      set = new Set();
      this.peers.set(roomId, set);
    }
    set.add(peer);
  }

  leave(roomId: string, peer: MemoryTransport): void {
    this.peers.get(roomId)?.delete(peer);
  }

  broadcast(roomId: string, from: MemoryTransport, msg: WireMessage): void {
    if (this.dropNextForSender === from.selfId) {
      this.dropNextForSender = null;
      return;
    }
    const set = this.peers.get(roomId);
    if (!set) return;
    const cloned = JSON.parse(JSON.stringify(msg)) as WireMessage;
    for (const peer of set) {
      if (peer !== from) {
        peer.deliver(cloned, from.selfId);
      }
    }
  }
}

export class MemoryTransport implements RoomTransport {
  readonly selfId: string;
  private readonly bus: MemoryRelayBus;
  private roomId = '';
  private readonly messageHandlers = new Set<MessageHandler>();
  private readonly statusHandlers = new Set<StatusHandler>();
  private connected = false;

  constructor(bus: MemoryRelayBus, selfId: string) {
    this.bus = bus;
    this.selfId = selfId;
  }

  connect(roomId: string): void {
    this.roomId = roomId;
    this.connected = true;
    this.bus.join(roomId, this);
    this.emitStatus();
  }

  async send(msg: WireMessage): Promise<void> {
    if (!this.connected) return;
    this.bus.broadcast(this.roomId, this, msg);
  }

  deliver(msg: WireMessage, senderId: string): void {
    if (!this.connected) return;
    for (const h of this.messageHandlers) h(msg, senderId);
  }

  onMessage(handler: MessageHandler): () => void {
    this.messageHandlers.add(handler);
    return () => this.messageHandlers.delete(handler);
  }

  onStatus(handler: StatusHandler): () => void {
    this.statusHandlers.add(handler);
    handler(this.status());
    return () => this.statusHandlers.delete(handler);
  }

  private status(): TransportStatus {
    return this.connected
      ? { state: 'connected', connectedRelays: 1, totalRelays: 1, label: 'Memory connected' }
      : { state: 'disconnected', connectedRelays: 0, totalRelays: 1, label: 'Disconnected' };
  }

  private emitStatus(): void {
    const st = this.status();
    for (const h of this.statusHandlers) h(st);
  }

  close(): void {
    this.connected = false;
    if (this.roomId) this.bus.leave(this.roomId, this);
    this.emitStatus();
  }
}
