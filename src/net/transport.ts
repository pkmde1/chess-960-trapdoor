import type { WireMessage } from './protocol';

export type TransportState = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

export interface TransportStatus {
  state: TransportState;
  connectedRelays: number;
  totalRelays: number;
  label: string;
}

export type MessageHandler = (msg: WireMessage, senderId: string) => void;
export type StatusHandler = (status: TransportStatus) => void;

/**
 * Swappable room transport boundary.
 * v1 uses multi-relay public Nostr WSS; can be swapped to Cloudflare partyserver without changing engine/UI.
 */
export interface RoomTransport {
  readonly selfId: string;
  connect(roomId: string): void;
  send(msg: WireMessage): Promise<void>;
  onMessage(handler: MessageHandler): () => void;
  onStatus(handler: StatusHandler): () => void;
  close(): void;
}
