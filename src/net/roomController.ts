import type { Color } from 'chessops/types';
import { opposite } from 'chessops/util';
import { randomChess960Id, STANDARD_960_ID } from '../engine/chess960';
import { TrapDoorGame, type MoveRecord } from '../engine/game';
import type { GameOutcome, RulesConfig } from '../engine/trapdoor';
import {
  parseWireMessage,
  sanitizeDisplayName,
  type RematchMode,
  type RoomInvite,
  type SerializedMove,
  type SyncSnapshot,
  type TimeControl,
  type WireMessage,
} from './protocol';
import type { RoomTransport, TransportStatus } from './transport';

export interface PendingDrawOffer {
  from: Color;
  ply: number;
}

export interface PendingTakebackOffer {
  from: Color;
  ply: number;
  toPly: number;
}

export interface PendingRematchOffer {
  from: Color;
  mode: RematchMode;
  proposedSeed: number;
}

export interface RoomEventNotification {
  kind: 'move' | 'drop' | 'gameover' | 'offer' | 'rematch' | 'takeback' | 'peer_joined' | 'error';
  text?: string;
  move?: MoveRecord;
}

export interface RoomStateView {
  roomId: string;
  gameNumber: number;
  stateRev: number;
  rules: RulesConfig;
  chess960Id: number;
  timeControl: TimeControl | null;
  game: TrapDoorGame;
  myColor: Color | null; // null = spectator
  whiteId: string | null;
  blackId: string | null;
  whiteName: string;
  blackName: string;
  opponentConnected: boolean;
  whiteMs: number;
  blackMs: number;
  clockRunningFor: Color | null;
  pendingDraw: PendingDrawOffer | null;
  pendingTakeback: PendingTakebackOffer | null;
  pendingRematch: PendingRematchOffer | null;
  transportStatus: TransportStatus;
}

export interface ClockTickView {
  whiteMs: number;
  blackMs: number;
  clockRunningFor: Color | null;
}

const DEFAULT_STORAGE_PREFIX = 'c960td_room_v1_';
const OPPONENT_FLAG_GRACE_MS = 1500;
const REMOTE_TIMEOUT_WINDOW_MS = 4000;
const CLOCK_LATENCY_SLACK_MS = 2500;

function isGenericName(name: string): boolean {
  return name === '' || name === 'White' || name === 'Black' || name === 'Spectator';
}

export class RoomController {
  readonly roomId: string;
  private readonly transport: RoomTransport;
  private readonly isHost: boolean;
  private readonly inviteHostColor: Color;
  private readonly inviteRules: RulesConfig;
  private readonly inviteTimeControl: TimeControl | null;
  private myDisplayName: string;
  private readonly useSessionStorage: boolean;

  private gameNumber = 1;
  private stateRev = 0;
  private rules: RulesConfig;
  private chess960Id: number;
  private timeControl: TimeControl | null;
  private game: TrapDoorGame;

  private whiteId: string | null = null;
  private blackId: string | null = null;
  private hostConfirmed: boolean;
  private whiteName = 'White';
  private blackName = 'Black';

  private whiteMs: number;
  private blackMs: number;
  private turnStartedAt: number | null = null;
  private clockHistory: Array<{ whiteMs: number; blackMs: number }> = [];
  private manualOutcome: GameOutcome | undefined;

  private pendingDraw: PendingDrawOffer | null = null;
  private pendingTakeback: PendingTakebackOffer | null = null;
  private pendingRematch: PendingRematchOffer | null = null;
  private offeredRematches = new Map<RematchMode, Set<number>>();
  private acceptedRematch: { gameNumber: number; seed: number } | null = null;
  private transportStatus: TransportStatus = {
    state: 'connecting',
    connectedRelays: 0,
    totalRelays: 0,
    label: 'Connecting…',
  };

  private readonly stateListeners = new Set<(view: RoomStateView) => void>();
  private readonly clockListeners = new Set<(clocks: ClockTickView) => void>();
  private readonly eventListeners = new Set<(ev: RoomEventNotification) => void>();
  private unsubMsg?: () => void;
  private unsubStatus?: () => void;
  private clockTimer?: ReturnType<typeof setInterval>;
  private helloTimer?: ReturnType<typeof setInterval>;
  private syncTimer?: ReturnType<typeof setInterval>;

  constructor(options: {
    invite: RoomInvite;
    transport: RoomTransport;
    isHost: boolean;
    playerName?: string;
    persistLocally?: boolean;
  }) {
    this.roomId = options.invite.roomId;
    this.transport = options.transport;
    this.isHost = options.isHost;
    this.hostConfirmed = options.isHost;
    this.inviteHostColor = options.invite.hostColor;
    this.inviteRules = { ...options.invite.rules };
    this.inviteTimeControl = options.invite.timeControl ? { ...options.invite.timeControl } : null;
    this.myDisplayName = sanitizeDisplayName(options.playerName ?? '');
    this.useSessionStorage = options.persistLocally ?? true;

    this.rules = { ...this.inviteRules };
    this.chess960Id = this.rules.chess960 ? options.invite.chess960Id : STANDARD_960_ID;
    this.timeControl = this.inviteTimeControl ? { ...this.inviteTimeControl } : null;
    this.whiteMs = this.timeControl?.initialMs ?? 0;
    this.blackMs = this.timeControl?.initialMs ?? 0;
    this.game = new TrapDoorGame({ rules: this.rules, chess960Id: this.chess960Id });
    this.clockHistory = [{ whiteMs: this.whiteMs, blackMs: this.blackMs }];

    // Restore per-tab snapshot on reload (sessionStorage avoids cross-tab collisions on the same browser)
    const restored = this.loadLocalSnapshot();
    if (restored && this.snapshotMatchesRoomConfig(restored.snapshot)) {
      this.applySnapshot(restored.snapshot, false, restored.turnStartedAt);
    }

    // Claim seat deterministically
    const hostColor = this.inviteHostColor;
    const guestColor = opposite(hostColor);
    if (this.isHost) {
      this.claimSeat(hostColor, this.transport.selfId, this.myDisplayName);
    } else if (this.myColor === null) {
      this.claimSeat(guestColor, this.transport.selfId, this.myDisplayName);
    }
  }

  start(): void {
    this.unsubMsg = this.transport.onMessage((msg, senderId) => {
      const validated = parseWireMessage(msg);
      if (validated) this.handleMessage(validated, senderId);
    });
    this.unsubStatus = this.transport.onStatus((status) => {
      const wasDisconnected = this.transportStatus.state !== 'connected';
      this.transportStatus = status;
      if (wasDisconnected && status.state === 'connected') {
        void this.sendHelloAndSync();
      }
      this.emitState();
    });

    this.transport.connect(this.roomId);
    void this.sendHelloAndSync();

    // Periodic hello while waiting for opponent
    this.helloTimer = setInterval(() => {
      if (!this.whiteId || !this.blackId) {
        void this.transport.send({
          type: 'hello',
          name: this.myNameForColor(this.myColor),
          isHost: this.isHost,
          preferredColor: this.myColor ?? undefined,
          gameNumber: this.gameNumber,
          stateRev: this.stateRev,
        });
      }
    }, 3000);

    // Low-rate self-heal sync heartbeat while waiting for opponent's move
    this.syncTimer = setInterval(() => {
      if (!this.game.isOver && this.whiteId && this.blackId && this.myColor && this.game.current.turn !== this.myColor) {
        void this.transport.send({
          type: 'sync_req',
          gameNumber: this.gameNumber,
          stateRev: this.stateRev,
        });
      }
    }, 8000);

    // Local clock tick + flag detection (run immediately once in case a reloaded tab already timed out)
    this.tickClock();
    this.clockTimer = setInterval(() => this.tickClock(), 200);
    this.emitState();
  }

  destroy(): void {
    this.unsubMsg?.();
    this.unsubStatus?.();
    if (this.clockTimer) clearInterval(this.clockTimer);
    if (this.helloTimer) clearInterval(this.helloTimer);
    if (this.syncTimer) clearInterval(this.syncTimer);
    this.transport.close();
  }

  onState(fn: (view: RoomStateView) => void): () => void {
    this.stateListeners.add(fn);
    fn(this.getStateView());
    return () => this.stateListeners.delete(fn);
  }

  onClock(fn: (clocks: ClockTickView) => void): () => void {
    this.clockListeners.add(fn);
    const { whiteMs, blackMs } = this.liveClockValues();
    fn({ whiteMs, blackMs, clockRunningFor: this.isClockTicking() ? this.game.current.turn : null });
    return () => this.clockListeners.delete(fn);
  }

  onEvent(fn: (ev: RoomEventNotification) => void): () => void {
    this.eventListeners.add(fn);
    return () => this.eventListeners.delete(fn);
  }

  get myColor(): Color | null {
    if (this.whiteId === this.transport.selfId) return 'white';
    if (this.blackId === this.transport.selfId) return 'black';
    return null;
  }

  private seatOf(senderId: string): Color | null {
    if (this.whiteId === senderId) return 'white';
    if (this.blackId === senderId) return 'black';
    return null;
  }

  private myNameForColor(color: Color | null): string {
    if (this.myDisplayName) return this.myDisplayName;
    if (color === 'white') return 'White';
    if (color === 'black') return 'Black';
    return 'Spectator';
  }

  private claimSeat(color: Color, id: string, name: string): void {
    const clean = sanitizeDisplayName(name);
    if (color === 'white') {
      if (!this.whiteId || this.whiteId === id) {
        this.whiteId = id;
        if (clean && (!isGenericName(clean) || isGenericName(this.whiteName))) {
          this.whiteName = clean;
        }
      }
    } else {
      if (!this.blackId || this.blackId === id) {
        this.blackId = id;
        if (clean && (!isGenericName(clean) || isGenericName(this.blackName))) {
          this.blackName = clean;
        }
      }
    }
  }

  /**
   * Clocks start ticking only once both players are seated and both have completed move 1 (ply >= 2).
   * Matches Lichess/Chess.com fairness and prevents pre-join flagging.
   */
  private isClockTicking(): boolean {
    if (!this.timeControl || this.game.isOver) return false;
    return Boolean(this.whiteId && this.blackId) && this.game.ply >= 2;
  }

  /** Raw remaining ms (may go negative while waiting out opponent latency grace). */
  private rawClockValues(): { whiteMs: number; blackMs: number } {
    let w = this.whiteMs;
    let b = this.blackMs;
    if (this.isClockTicking() && this.turnStartedAt !== null) {
      const elapsed = Math.max(0, Date.now() - this.turnStartedAt);
      if (this.game.current.turn === 'white') w -= elapsed;
      else b -= elapsed;
    }
    return { whiteMs: w, blackMs: b };
  }

  private liveClockValues(): { whiteMs: number; blackMs: number } {
    const raw = this.rawClockValues();
    return { whiteMs: Math.max(0, raw.whiteMs), blackMs: Math.max(0, raw.blackMs) };
  }

  private tickClock(): void {
    if (!this.isClockTicking()) return;
    if (this.turnStartedAt === null) {
      this.turnStartedAt = Date.now();
    }
    const raw = this.rawClockValues();
    const active = this.game.current.turn;
    const rawRem = active === 'white' ? raw.whiteMs : raw.blackMs;
    // Flag self immediately at 0ms; give opponent a 1500ms relay-latency grace window before claiming timeout
    const threshold = this.myColor === active ? 0 : -OPPONENT_FLAG_GRACE_MS;

    if (rawRem <= threshold) {
      this.whiteMs = Math.max(0, raw.whiteMs);
      this.blackMs = Math.max(0, raw.blackMs);
      this.turnStartedAt = null;
      this.game.flagTimeout(active);
      this.manualOutcome = this.game.outcome;
      this.stateRev++;
      this.saveLocalSnapshot();
      void this.transport.send({
        type: 'timeout',
        gameNumber: this.gameNumber,
        stateRev: this.stateRev,
        flagged: active,
      });
      this.emitEvent({ kind: 'gameover' });
      this.emitState();
    } else {
      const tick: ClockTickView = {
        whiteMs: Math.max(0, raw.whiteMs),
        blackMs: Math.max(0, raw.blackMs),
        clockRunningFor: active,
      };
      for (const fn of this.clockListeners) fn(tick);
    }
  }

  getStateView(): RoomStateView {
    const { whiteMs, blackMs } = this.liveClockValues();
    return {
      roomId: this.roomId,
      gameNumber: this.gameNumber,
      stateRev: this.stateRev,
      rules: { ...this.rules },
      chess960Id: this.chess960Id,
      timeControl: this.timeControl ? { ...this.timeControl } : null,
      game: this.game,
      myColor: this.myColor,
      whiteId: this.whiteId,
      blackId: this.blackId,
      whiteName: this.whiteName,
      blackName: this.blackName,
      opponentConnected: Boolean(this.whiteId && this.blackId),
      whiteMs,
      blackMs,
      clockRunningFor: this.isClockTicking() ? this.game.current.turn : null,
      pendingDraw: this.pendingDraw ? { ...this.pendingDraw } : null,
      pendingTakeback: this.pendingTakeback ? { ...this.pendingTakeback } : null,
      pendingRematch: this.pendingRematch ? { ...this.pendingRematch } : null,
      transportStatus: { ...this.transportStatus },
    };
  }

  private async sendHelloAndSync(): Promise<void> {
    await this.transport.send({
      type: 'hello',
      name: this.myNameForColor(this.myColor),
      isHost: this.isHost,
      preferredColor: this.myColor ?? undefined,
      gameNumber: this.gameNumber,
      stateRev: this.stateRev,
    });
    await this.transport.send({
      type: 'sync_req',
      gameNumber: this.gameNumber,
      stateRev: this.stateRev,
    });
  }

  // ---- Local player actions -------------------------------------------------

  setDisplayName(rawName: string): void {
    const clean = sanitizeDisplayName(rawName);
    const me = this.myColor;
    if (!me) return;
    this.myDisplayName = clean;
    const resolved = clean || (me === 'white' ? 'White' : 'Black');
    if (me === 'white') this.whiteName = resolved;
    else this.blackName = resolved;
    this.saveLocalSnapshot();
    void this.transport.send({
      type: 'hello',
      name: resolved,
      explicitName: true,
      isHost: this.isHost,
      preferredColor: me,
      gameNumber: this.gameNumber,
      stateRev: this.stateRev,
    });
    this.emitState();
  }

  playLocalMove(uci: string): MoveRecord {
    const me = this.myColor;
    if (!me) throw new Error('Spectators cannot play moves');
    if (this.game.isOver) throw new Error('Game is already over');
    if (this.game.current.turn !== me) throw new Error('Not your turn');

    const now = Date.now();
    const spentMs = this.turnStartedAt !== null ? Math.max(0, now - this.turnStartedAt) : 0;

    // Prevent resurrecting a flagged player between 200ms clock ticks
    if (this.isClockTicking()) {
      const currentRem = me === 'white' ? this.whiteMs : this.blackMs;
      if (spentMs >= currentRem) {
        if (me === 'white') this.whiteMs = 0;
        else this.blackMs = 0;
        this.turnStartedAt = null;
        this.game.flagTimeout(me);
        this.manualOutcome = this.game.outcome;
        this.stateRev++;
        this.saveLocalSnapshot();
        void this.transport.send({
          type: 'timeout',
          gameNumber: this.gameNumber,
          stateRev: this.stateRev,
          flagged: me,
        });
        this.emitEvent({ kind: 'gameover' });
        this.emitState();
        throw new Error('Time expired');
      }
    }

    let newWhiteMs = this.whiteMs;
    let newBlackMs = this.blackMs;
    if (this.timeControl && this.isClockTicking()) {
      if (me === 'white') {
        newWhiteMs = Math.max(0, newWhiteMs - spentMs) + this.timeControl.incrementMs;
      } else {
        newBlackMs = Math.max(0, newBlackMs - spentMs) + this.timeControl.incrementMs;
      }
    }

    const rec = this.game.playUci(uci, spentMs);
    this.whiteMs = newWhiteMs;
    this.blackMs = newBlackMs;
    this.clockHistory.push({ whiteMs: this.whiteMs, blackMs: this.blackMs });
    this.turnStartedAt = this.game.isOver ? null : this.isClockTicking() ? Date.now() : null;
    this.stateRev++;

    // Playing any move clears both incoming and outgoing draw/takeback offers from the prior ply
    this.pendingDraw = null;
    this.pendingTakeback = null;

    this.saveLocalSnapshot();
    void this.transport.send({
      type: 'move',
      gameNumber: this.gameNumber,
      stateRev: this.stateRev,
      ply: rec.ply,
      uci: rec.uci,
      spentMs: rec.spentMs,
      whiteMs: this.whiteMs,
      blackMs: this.blackMs,
    });

    this.emitMoveNotifications(rec);
    this.emitState();
    return rec;
  }

  resign(): void {
    const me = this.myColor;
    if (!me || this.game.isOver) return;
    this.game.resign(me);
    this.manualOutcome = this.game.outcome;
    this.turnStartedAt = null;
    this.pendingDraw = null;
    this.pendingTakeback = null;
    this.stateRev++;
    this.saveLocalSnapshot();
    void this.transport.send({ type: 'resign', gameNumber: this.gameNumber, stateRev: this.stateRev });
    this.emitEvent({ kind: 'gameover' });
    this.emitState();
  }

  offerDraw(): void {
    const me = this.myColor;
    if (!me || this.game.isOver) return;
    if (this.pendingDraw?.from === opposite(me) && this.pendingDraw.ply === this.game.ply) {
      this.respondDraw(true);
      return;
    }
    this.pendingDraw = { from: me, ply: this.game.ply };
    void this.transport.send({ type: 'draw_offer', gameNumber: this.gameNumber, ply: this.game.ply });
    this.emitState();
  }

  respondDraw(accept: boolean): void {
    const me = this.myColor;
    if (!me || !this.pendingDraw || this.pendingDraw.from === me || this.game.isOver) return;
    const offerPly = this.pendingDraw.ply;
    this.pendingDraw = null;
    if (accept && offerPly === this.game.ply) {
      this.game.agreeDraw();
      this.manualOutcome = this.game.outcome;
      this.turnStartedAt = null;
      this.stateRev++;
      this.saveLocalSnapshot();
      this.emitEvent({ kind: 'gameover' });
    }
    void this.transport.send({
      type: 'draw_response',
      gameNumber: this.gameNumber,
      ply: offerPly,
      accept: accept && offerPly === this.game.ply,
      stateRev: this.stateRev,
    });
    this.emitState();
  }

  offerTakeback(): void {
    const me = this.myColor;
    if (!me || this.game.isOver || this.game.ply === 0) return;
    const pliesBack = this.game.current.turn === me ? Math.min(2, this.game.ply) : 1;
    const toPly = Math.max(0, this.game.ply - pliesBack);
    this.pendingTakeback = { from: me, ply: this.game.ply, toPly };
    void this.transport.send({
      type: 'takeback_offer',
      gameNumber: this.gameNumber,
      ply: this.game.ply,
      toPly,
    });
    this.emitState();
  }

  respondTakeback(accept: boolean): void {
    const me = this.myColor;
    if (!me || !this.pendingTakeback || this.pendingTakeback.from === me || this.game.isOver) return;
    const { ply: offerPly, toPly: targetPly } = this.pendingTakeback;
    this.pendingTakeback = null;
    const canApply = accept && offerPly === this.game.ply && targetPly < this.game.ply;
    if (canApply) {
      this.applyTakebackToPly(targetPly);
      this.stateRev++;
      this.saveLocalSnapshot();
      this.emitEvent({ kind: 'takeback' });
    }
    void this.transport.send({
      type: 'takeback_response',
      gameNumber: this.gameNumber,
      ply: offerPly,
      accept: canApply,
      toPly: targetPly,
      stateRev: this.stateRev,
    });
    if (canApply) {
      void this.transport.send({ type: 'sync_state', snapshot: this.buildSnapshot() });
    }
    this.emitState();
  }

  offerRematch(mode: RematchMode): void {
    const me = this.myColor;
    if (!me || !this.game.isOver) return;
    const effectiveMode: RematchMode = this.rules.chess960 ? mode : 'same';

    if (this.pendingRematch && this.pendingRematch.from !== me && this.pendingRematch.mode === effectiveMode) {
      this.respondRematch(true);
      return;
    }

    const existingSet = this.offeredRematches.get(effectiveMode);
    const existingSeed = existingSet && existingSet.size > 0 ? [...existingSet][0] : undefined;
    const proposedSeed =
      effectiveMode === 'same'
        ? this.chess960Id
        : (existingSeed ?? this.rollDifferentSeed(this.chess960Id));
    const bucket = existingSet ?? new Set<number>();
    bucket.add(proposedSeed);
    this.offeredRematches.set(effectiveMode, bucket);
    this.pendingRematch = { from: me, mode: effectiveMode, proposedSeed };
    void this.transport.send({
      type: 'rematch_offer',
      gameNumber: this.gameNumber,
      mode: effectiveMode,
      proposedSeed,
    });
    this.emitState();
  }

  respondRematch(accept: boolean): void {
    const me = this.myColor;
    if (!me || !this.pendingRematch || this.pendingRematch.from === me || !this.game.isOver) return;
    const offer = this.pendingRematch;
    this.pendingRematch = null;

    void this.transport.send({
      type: 'rematch_response',
      gameNumber: this.gameNumber,
      accept,
      mode: offer.mode,
      seed: offer.proposedSeed,
    });

    if (accept) {
      this.acceptedRematch = { gameNumber: this.gameNumber, seed: offer.proposedSeed };
      this.startNextGame(offer.proposedSeed);
      void this.transport.send({ type: 'sync_state', snapshot: this.buildSnapshot() });
    }
    this.emitState();
  }

  private rollDifferentSeed(current: number): number {
    if (!this.rules.chess960) return STANDARD_960_ID;
    let next = randomChess960Id();
    if (next === current) next = (next + 1) % 960;
    return next;
  }

  private startNextGame(nextSeed: number): void {
    const oldWhiteId = this.whiteId;
    const oldWhiteName = this.whiteName;
    this.whiteId = this.blackId;
    this.whiteName = this.blackName === 'Black' ? 'White' : this.blackName;
    this.blackId = oldWhiteId;
    this.blackName = oldWhiteName === 'White' ? 'Black' : oldWhiteName;

    this.gameNumber++;
    this.stateRev = 0;
    this.chess960Id = this.rules.chess960 ? nextSeed : STANDARD_960_ID;
    this.whiteMs = this.timeControl?.initialMs ?? 0;
    this.blackMs = this.timeControl?.initialMs ?? 0;
    this.turnStartedAt = null;
    this.manualOutcome = undefined;
    this.pendingDraw = null;
    this.pendingTakeback = null;
    this.pendingRematch = null;
    this.offeredRematches.clear();
    this.acceptedRematch = null;
    this.game = new TrapDoorGame({ rules: this.rules, chess960Id: this.chess960Id });
    this.clockHistory = [{ whiteMs: this.whiteMs, blackMs: this.blackMs }];
    this.saveLocalSnapshot();
    this.emitEvent({ kind: 'rematch' });
  }

  private applyTakebackToPly(toPly: number): void {
    const clamped = Math.max(0, Math.min(toPly, this.game.ply));
    const delta = this.game.ply - clamped;
    if (delta <= 0) return;
    this.game.takeback(delta);
    this.clockHistory = this.clockHistory.slice(0, clamped + 1);
    const clk = this.clockHistory[this.clockHistory.length - 1] ?? {
      whiteMs: this.timeControl?.initialMs ?? 0,
      blackMs: this.timeControl?.initialMs ?? 0,
    };
    this.whiteMs = clk.whiteMs;
    this.blackMs = clk.blackMs;
    this.manualOutcome = undefined;
    this.turnStartedAt = this.isClockTicking() ? Date.now() : null;
  }

  // ---- Incoming wire messages -----------------------------------------------

  private handleMessage(msg: WireMessage, senderId: string): void {
    switch (msg.type) {
      case 'hello': {
        const alreadySeated = this.seatOf(senderId) !== null;
        if (!alreadySeated) {
          const hostColor = this.inviteHostColor;
          const guestColor = opposite(hostColor);
          const seatOpen = (c: Color) => (c === 'white' ? !this.whiteId : !this.blackId);

          // Prevent a second guest from stealing the Host's reserved seat before Host's sync_state arrives
          let assigned: Color | null = null;
          if (msg.isHost === true && seatOpen(hostColor)) {
            assigned = hostColor;
          } else if (this.isHost && seatOpen(guestColor)) {
            assigned = guestColor;
          } else if (!this.isHost) {
            if (msg.preferredColor === hostColor && msg.isHost !== false && seatOpen(hostColor)) {
              assigned = hostColor;
            } else if (msg.preferredColor === guestColor && seatOpen(guestColor)) {
              assigned = guestColor;
            }
          }

          if (assigned) {
            this.claimSeat(assigned, senderId, msg.name);
            if (msg.isHost === true && assigned === hostColor) {
              this.hostConfirmed = true;
            }
            const label = sanitizeDisplayName(msg.name) || (assigned === 'white' ? 'White' : 'Black');
            this.emitEvent({ kind: 'peer_joined', text: `${label} joined as ${assigned === 'white' ? 'White' : 'Black'}` });
            if (this.isClockTicking() && this.turnStartedAt === null) {
              this.turnStartedAt = Date.now();
            }
          }
        } else {
          // Update display name when explicitly changed (including reset to default) or non-generic
          const clean = sanitizeDisplayName(msg.name);
          if (msg.explicitName === true) {
            if (this.whiteId === senderId) this.whiteName = clean || 'White';
            if (this.blackId === senderId) this.blackName = clean || 'Black';
          } else if (clean && !isGenericName(clean)) {
            if (this.whiteId === senderId) this.whiteName = clean;
            if (this.blackId === senderId) this.blackName = clean;
          }
        }
        this.saveLocalSnapshot();
        void this.transport.send({ type: 'sync_state', snapshot: this.buildSnapshot() });
        this.emitState();
        break;
      }

      case 'sync_req': {
        void this.transport.send({ type: 'sync_state', snapshot: this.buildSnapshot() });
        break;
      }

      case 'sync_state': {
        this.reconcileSnapshot(msg.snapshot, senderId);
        break;
      }

      case 'move': {
        if (msg.gameNumber !== this.gameNumber) {
          if (msg.gameNumber > this.gameNumber) {
            void this.transport.send({ type: 'sync_req', gameNumber: this.gameNumber, stateRev: this.stateRev });
          }
          return;
        }
        if (this.game.isOver) {
          // Never erase a local resignation via sync_req when an opponent move crossed in flight
          if (this.manualOutcome?.reason === 'resignation') {
            void this.transport.send({ type: 'sync_state', snapshot: this.buildSnapshot() });
          }
          return;
        }
        const senderColor = this.seatOf(senderId);
        if (!senderColor) {
          const openColor = this.game.current.turn;
          // Do not allow an unconfirmed peer to steal the reserved Host seat via a move message
          if (!this.isHost && !this.hostConfirmed && openColor === this.inviteHostColor) {
            return;
          }
          if ((openColor === 'white' && !this.whiteId) || (openColor === 'black' && !this.blackId)) {
            this.claimSeat(openColor, senderId, openColor === 'white' ? 'White' : 'Black');
          } else {
            return;
          }
        }
        const resolvedColor = this.seatOf(senderId);
        if (!resolvedColor || resolvedColor !== this.game.current.turn) return;

        if (msg.ply > this.game.ply + 1) {
          void this.transport.send({ type: 'sync_req', gameNumber: this.gameNumber, stateRev: this.stateRev });
          return;
        }
        if (msg.ply !== this.game.ply + 1) return;

        try {
          const prevWhiteMs = this.whiteMs;
          const prevBlackMs = this.blackMs;
          const live = this.liveClockValues();
          const clockWasTicking = this.isClockTicking();
          const inc = this.timeControl?.incrementMs ?? 0;

          const rec = this.game.playUci(msg.uci, msg.spentMs);

          // Mover can only update THEIR OWN clock, bounded against local elapsed time + network slack
          if (this.timeControl && clockWasTicking) {
            if (resolvedColor === 'white') {
              const maxAllowed = Math.min(prevWhiteMs + inc, live.whiteMs + inc + CLOCK_LATENCY_SLACK_MS);
              this.whiteMs = Math.min(maxAllowed, Math.max(0, msg.whiteMs));
              this.blackMs = prevBlackMs;
            } else {
              const maxAllowed = Math.min(prevBlackMs + inc, live.blackMs + inc + CLOCK_LATENCY_SLACK_MS);
              this.blackMs = Math.min(maxAllowed, Math.max(0, msg.blackMs));
              this.whiteMs = prevWhiteMs;
            }
          }

          this.clockHistory.push({ whiteMs: this.whiteMs, blackMs: this.blackMs });
          this.turnStartedAt = this.game.isOver ? null : this.isClockTicking() ? Date.now() : null;
          this.stateRev = Math.max(this.stateRev + 1, msg.stateRev);
          this.pendingDraw = null;
          this.pendingTakeback = null;
          this.saveLocalSnapshot();
          this.emitMoveNotifications(rec);
          this.emitState();
        } catch {
          void this.transport.send({ type: 'sync_req', gameNumber: this.gameNumber, stateRev: this.stateRev });
        }
        break;
      }

      case 'resign': {
        if (msg.gameNumber !== this.gameNumber || this.game.isOver) return;
        const color = this.seatOf(senderId);
        if (!color) return;
        this.game.resign(color);
        this.manualOutcome = this.game.outcome;
        this.turnStartedAt = null;
        this.pendingDraw = null;
        this.pendingTakeback = null;
        this.stateRev = Math.max(this.stateRev + 1, msg.stateRev);
        this.saveLocalSnapshot();
        void this.transport.send({ type: 'sync_state', snapshot: this.buildSnapshot() });
        this.emitEvent({ kind: 'gameover' });
        this.emitState();
        break;
      }

      case 'timeout': {
        if (msg.gameNumber !== this.gameNumber || this.game.isOver || !this.timeControl || !this.isClockTicking()) return;
        const senderColor = this.seatOf(senderId);
        if (!senderColor) return;
        // Must match the side whose turn it actually is, and either be self-reported or within clock latency window
        if (msg.flagged !== this.game.current.turn) return;
        const live = this.liveClockValues();
        const flaggedRem = msg.flagged === 'white' ? live.whiteMs : live.blackMs;
        if (senderColor !== msg.flagged && flaggedRem > REMOTE_TIMEOUT_WINDOW_MS) {
          return;
        }
        this.game.flagTimeout(msg.flagged);
        this.manualOutcome = this.game.outcome;
        if (msg.flagged === 'white') this.whiteMs = 0;
        else this.blackMs = 0;
        this.turnStartedAt = null;
        this.stateRev = Math.max(this.stateRev + 1, msg.stateRev);
        this.saveLocalSnapshot();
        this.emitEvent({ kind: 'gameover' });
        this.emitState();
        break;
      }

      case 'draw_offer': {
        if (msg.gameNumber !== this.gameNumber || this.game.isOver || msg.ply !== this.game.ply) return;
        const color = this.seatOf(senderId);
        if (!color) return;
        this.pendingDraw = { from: color, ply: msg.ply };
        this.emitEvent({ kind: 'offer', text: `${color === 'white' ? 'White' : 'Black'} offered a draw` });
        this.emitState();
        break;
      }

      case 'draw_response': {
        if (msg.gameNumber !== this.gameNumber || this.game.isOver) return;
        const color = this.seatOf(senderId);
        if (!color || !this.pendingDraw || this.pendingDraw.from === color) return;
        if (msg.ply !== this.pendingDraw.ply || msg.ply !== this.game.ply) return;
        this.pendingDraw = null;
        if (msg.accept) {
          this.game.agreeDraw();
          this.manualOutcome = this.game.outcome;
          this.turnStartedAt = null;
          this.stateRev = Math.max(this.stateRev + 1, msg.stateRev);
          this.saveLocalSnapshot();
          this.emitEvent({ kind: 'gameover' });
        }
        this.emitState();
        break;
      }

      case 'takeback_offer': {
        if (msg.gameNumber !== this.gameNumber || this.game.isOver || msg.ply !== this.game.ply) return;
        const minAllowedToPly = Math.max(0, this.game.ply - 2);
        if (msg.toPly < minAllowedToPly || msg.toPly >= this.game.ply) return;
        const color = this.seatOf(senderId);
        if (!color) return;
        this.pendingTakeback = { from: color, ply: msg.ply, toPly: msg.toPly };
        this.emitEvent({ kind: 'offer', text: `${color === 'white' ? 'White' : 'Black'} requested a takeback` });
        this.emitState();
        break;
      }

      case 'takeback_response': {
        if (msg.gameNumber !== this.gameNumber || this.game.isOver) return;
        const color = this.seatOf(senderId);
        if (!color || !this.pendingTakeback || this.pendingTakeback.from === color) return;
        if (msg.ply !== this.pendingTakeback.ply || msg.ply !== this.game.ply) return;
        const agreedTargetPly = this.pendingTakeback.toPly;
        this.pendingTakeback = null;
        if (msg.accept) {
          this.applyTakebackToPly(agreedTargetPly);
          this.stateRev = Math.max(this.stateRev + 1, msg.stateRev);
          this.saveLocalSnapshot();
          this.emitEvent({ kind: 'takeback' });
        }
        this.emitState();
        break;
      }

      case 'rematch_offer': {
        if (msg.gameNumber !== this.gameNumber || !this.game.isOver) return;
        const color = this.seatOf(senderId);
        if (!color) return;

        if (this.pendingRematch && this.pendingRematch.from !== color && this.pendingRematch.mode === msg.mode) {
          const chosenSeed = color === 'white' ? msg.proposedSeed : this.pendingRematch.proposedSeed;
          this.startNextGame(chosenSeed);
          this.emitState();
          return;
        }

        this.pendingRematch = { from: color, mode: msg.mode, proposedSeed: msg.proposedSeed };
        this.emitEvent({
          kind: 'offer',
          text: `${color === 'white' ? 'White' : 'Black'} offered a rematch (${msg.mode === 'same' ? 'same seed' : 'new seed'})`,
        });
        this.emitState();
        break;
      }

      case 'rematch_response': {
        if (msg.gameNumber !== this.gameNumber || !this.game.isOver) return;
        const color = this.seatOf(senderId);
        if (!color) return;
        if (!msg.accept) {
          if (!this.pendingRematch || this.pendingRematch.from === color) return;
          this.pendingRematch = null;
          this.emitState();
          return;
        }
        const offeredForMode = this.offeredRematches.get(msg.mode);
        const seedMatches = !this.rules.chess960
          ? msg.mode === 'same' && Boolean(offeredForMode && offeredForMode.size > 0)
          : Boolean(offeredForMode?.has(msg.seed));
        if (!seedMatches) return;
        this.pendingRematch = null;
        this.startNextGame(this.rules.chess960 ? msg.seed : STANDARD_960_ID);
        this.emitState();
        break;
      }
    }
  }

  // ---- Snapshot sync & persistence -----------------------------------------

  private snapshotMatchesRoomConfig(snap: SyncSnapshot): boolean {
    if (
      snap.rules.chess960 !== this.inviteRules.chess960 ||
      snap.rules.trapDoor !== this.inviteRules.trapDoor ||
      snap.rules.dropMove !== this.inviteRules.dropMove
    ) {
      return false;
    }
    const a = snap.timeControl;
    const b = this.inviteTimeControl;
    if (Boolean(a) !== Boolean(b)) return false;
    if (a && b && (a.initialMs !== b.initialMs || a.incrementMs !== b.incrementMs)) return false;
    return true;
  }

  buildSnapshot(): SyncSnapshot {
    const moves: SerializedMove[] = this.game.moves.map((m, idx) => {
      const clk = this.clockHistory[idx + 1] ?? { whiteMs: this.whiteMs, blackMs: this.blackMs };
      return {
        ply: m.ply,
        uci: m.uci,
        spentMs: m.spentMs,
        whiteMsAfter: clk.whiteMs,
        blackMsAfter: clk.blackMs,
      };
    });
    const { whiteMs, blackMs } = this.liveClockValues();
    return {
      gameNumber: this.gameNumber,
      stateRev: this.stateRev,
      rules: { ...this.rules },
      chess960Id: this.chess960Id,
      timeControl: this.timeControl ? { ...this.timeControl } : null,
      whiteId: this.whiteId,
      blackId: this.blackId,
      whiteName: this.whiteName,
      blackName: this.blackName,
      moves,
      whiteMs,
      blackMs,
      manualOutcome: this.manualOutcome,
    };
  }

  private reconcileSnapshot(snap: SyncSnapshot, senderId: string): void {
    // Reject snapshots that try to mutate the room's invite rules or time control
    if (!this.snapshotMatchesRoomConfig(snap)) return;

    // Sender must actually be one of the seated players in the snapshot it sends
    const senderInSnap = snap.whiteId === senderId || snap.blackId === senderId;
    if (!senderInSnap) return;

    // Once both local seats are established and the Host is confirmed, ignore all third-party snapshots!
    const bothLocalSeated = Boolean(this.whiteId && this.blackId);
    const senderLocallySeated = this.seatOf(senderId) !== null;
    if (bothLocalSeated && !senderLocallySeated) {
      if (this.hostConfirmed || this.gameNumber > 1 || this.stateRev > 0 || this.game.ply > 0) {
        return;
      }
    }

    // Host never allows any remote snapshot that removes the Host from seated players
    if (this.isHost) {
      const hostStillSeated = snap.whiteId === this.transport.selfId || snap.blackId === this.transport.selfId;
      if (!hostStillSeated) return;
      if (snap.gameNumber === 1) {
        const snapHostId = this.inviteHostColor === 'white' ? snap.whiteId : snap.blackId;
        if (snapHostId !== this.transport.selfId) return;
      }
    }

    // Never allow a remote snapshot to erase a locally recorded resignation in the same game
    if (snap.gameNumber === this.gameNumber && this.manualOutcome?.reason === 'resignation' && !snap.manualOutcome) {
      return;
    }

    // Validate manual outcomes in remote snapshots so a peer cannot forge our resignation, draw, or premature flag
    if (snap.manualOutcome && snap.gameNumber === this.gameNumber && this.myColor) {
      const mo = snap.manualOutcome;
      const sameExisting =
        this.manualOutcome?.reason === mo.reason && this.manualOutcome?.winner === mo.winner;
      if (!sameExisting) {
        if (mo.reason === 'resignation' && mo.winner !== this.myColor) {
          return;
        }
        if (mo.reason === 'agreement' && this.pendingDraw?.from !== this.myColor) {
          return;
        }
        if (mo.reason === 'timeout' && mo.winner !== this.myColor) {
          const live = this.liveClockValues();
          const myRem = this.myColor === 'white' ? live.whiteMs : live.blackMs;
          if (!this.isClockTicking() || myRem > REMOTE_TIMEOUT_WINDOW_MS) return;
        }
        if (mo.reason === 'insufficient') {
          const live = this.liveClockValues();
          const myRem = this.myColor === 'white' ? live.whiteMs : live.blackMs;
          const oppRem = this.myColor === 'white' ? live.blackMs : live.whiteMs;
          if (!this.isClockTicking() || (myRem > REMOTE_TIMEOUT_WINDOW_MS && oppRem > REMOTE_TIMEOUT_WINDOW_MS)) {
            return;
          }
        }
      }
    }

    // Prevent an opponent from advancing to gameNumber + 1 on an unconsented rematch seed during active play
    if (snap.gameNumber > this.gameNumber && this.myColor !== null && (this.game.ply > 0 || this.stateRev > 0)) {
      if (!this.game.isOver) return;
      const offeredAny = new Set<number>();
      for (const s of this.offeredRematches.values()) {
        for (const seed of s) offeredAny.add(seed);
      }
      const consentedSeed =
        !this.rules.chess960 ||
        offeredAny.has(snap.chess960Id) ||
        (this.acceptedRematch?.gameNumber === this.gameNumber && this.acceptedRematch.seed === snap.chess960Id);
      if (!consentedSeed) return;
    }

    // Mark host confirmed when receiving a valid snapshot from the host seat
    const snapHostSeatId = this.inviteHostColor === 'white' ? snap.whiteId : snap.blackId;
    if (snapHostSeatId && snapHostSeatId === senderId) {
      this.hostConfirmed = true;
    }

    let seatsChanged = false;
    const snapHasBothSeats = Boolean(snap.whiteId && snap.blackId);
    const iAmInSnap = snap.whiteId === this.transport.selfId || snap.blackId === this.transport.selfId;

    if (!this.isHost && snapHasBothSeats && !iAmInSnap && snap.gameNumber >= this.gameNumber && snap.stateRev >= this.stateRev) {
      this.whiteId = snap.whiteId;
      this.blackId = snap.blackId;
      this.whiteName = snap.whiteName;
      this.blackName = snap.blackName;
      seatsChanged = true;
    } else if (!this.isHost && snapHasBothSeats && iAmInSnap && this.stateRev === 0 && snap.gameNumber === this.gameNumber) {
      // Reconcile host seat cleanly if a two-guest race happened before host sync arrived
      if (this.whiteId !== snap.whiteId || this.blackId !== snap.blackId) {
        this.whiteId = snap.whiteId;
        this.blackId = snap.blackId;
        this.whiteName = snap.whiteName;
        this.blackName = snap.blackName;
        seatsChanged = true;
      }
    } else {
      if (!this.whiteId && snap.whiteId) {
        this.whiteId = snap.whiteId;
        this.whiteName = snap.whiteName;
        seatsChanged = true;
      }
      if (!this.blackId && snap.blackId) {
        this.blackId = snap.blackId;
        this.blackName = snap.blackName;
        seatsChanged = true;
      }
    }

    const newerGame = snap.gameNumber > this.gameNumber;
    const newerRev = snap.gameNumber === this.gameNumber && snap.stateRev > this.stateRev;
    const sameRevTieBreak =
      snap.gameNumber === this.gameNumber &&
      snap.stateRev === this.stateRev &&
      ((!this.manualOutcome && snap.moves.length > this.game.ply) ||
        (snap.moves.length === this.game.ply && Boolean(snap.manualOutcome) && !this.manualOutcome) ||
        (snap.moves.length === 0 &&
          this.game.ply === 0 &&
          snap.chess960Id !== this.chess960Id &&
          senderId === snap.whiteId));

    if (newerGame || newerRev || sameRevTieBreak) {
      if (this.applySnapshot(snap, true)) {
        this.saveLocalSnapshot();
        this.emitState();
      }
    } else if (seatsChanged) {
      if (this.isClockTicking() && this.turnStartedAt === null) {
        this.turnStartedAt = Date.now();
      }
      this.saveLocalSnapshot();
      this.emitState();
    }
  }

  private applySnapshot(snap: SyncSnapshot, emitChanges: boolean, restoredTurnStartedAt?: number | null): boolean {
    try {
      const rebuilt = new TrapDoorGame({ rules: this.inviteRules, chess960Id: snap.chess960Id });
      const history: Array<{ whiteMs: number; blackMs: number }> = [
        { whiteMs: this.inviteTimeControl?.initialMs ?? 0, blackMs: this.inviteTimeControl?.initialMs ?? 0 },
      ];
      for (const m of snap.moves) {
        rebuilt.playUci(m.uci, m.spentMs);
        history.push({ whiteMs: m.whiteMsAfter, blackMs: m.blackMsAfter });
      }

      if (snap.manualOutcome && !rebuilt.isOver) {
        if (snap.manualOutcome.reason === 'resignation' && snap.manualOutcome.winner) {
          rebuilt.resign(opposite(snap.manualOutcome.winner));
        } else if (snap.manualOutcome.reason === 'agreement') {
          rebuilt.agreeDraw();
        } else if (snap.manualOutcome.reason === 'timeout' && snap.manualOutcome.winner) {
          rebuilt.flagTimeout(opposite(snap.manualOutcome.winner));
        } else if (snap.manualOutcome.reason === 'insufficient') {
          rebuilt.flagTimeout(rebuilt.current.turn);
        }
      }

      const prevGameNumber = this.gameNumber;
      this.gameNumber = snap.gameNumber;
      this.stateRev = snap.stateRev;
      this.rules = { ...this.inviteRules };
      this.chess960Id = this.rules.chess960 ? snap.chess960Id : STANDARD_960_ID;
      this.timeControl = this.inviteTimeControl ? { ...this.inviteTimeControl } : null;
      this.whiteId = snap.whiteId;
      this.blackId = snap.blackId;
      this.whiteName = snap.whiteName;
      this.blackName = snap.blackName;
      this.game = rebuilt;
      this.clockHistory = history;
      this.whiteMs = snap.whiteMs;
      this.blackMs = snap.blackMs;
      this.manualOutcome = rebuilt.outcome && snap.manualOutcome ? snap.manualOutcome : undefined;
      if (this.isClockTicking()) {
        this.turnStartedAt =
          typeof restoredTurnStartedAt === 'number' &&
          Number.isFinite(restoredTurnStartedAt) &&
          restoredTurnStartedAt > 0 &&
          restoredTurnStartedAt <= Date.now()
            ? restoredTurnStartedAt
            : Date.now();
      } else {
        this.turnStartedAt = null;
      }

      if (snap.gameNumber !== prevGameNumber) {
        this.pendingDraw = null;
        this.pendingTakeback = null;
        this.pendingRematch = null;
        this.offeredRematches.clear();
        this.acceptedRematch = null;
        if (emitChanges) this.emitEvent({ kind: 'rematch' });
      }
      return true;
    } catch {
      return false;
    }
  }

  private saveLocalSnapshot(): void {
    if (!this.useSessionStorage) return;
    try {
      if (typeof sessionStorage !== 'undefined') {
        const stored = {
          snapshot: this.buildSnapshot(),
          turnStartedAt: this.turnStartedAt,
        };
        sessionStorage.setItem(`${DEFAULT_STORAGE_PREFIX}${this.roomId}`, JSON.stringify(stored));
      }
    } catch {
      // Ignore quota/sandbox issues
    }
  }

  private loadLocalSnapshot(): { snapshot: SyncSnapshot; turnStartedAt: number | null } | null {
    if (!this.useSessionStorage) return null;
    try {
      if (typeof sessionStorage !== 'undefined') {
        const raw = sessionStorage.getItem(`${DEFAULT_STORAGE_PREFIX}${this.roomId}`);
        if (raw) {
          const decoded: unknown = JSON.parse(raw);
          const candidate =
            decoded && typeof decoded === 'object' && 'snapshot' in decoded
              ? (decoded as { snapshot: unknown; turnStartedAt?: unknown })
              : { snapshot: decoded, turnStartedAt: null };
          const parsed = parseWireMessage({ type: 'sync_state', snapshot: candidate.snapshot });
          if (parsed && parsed.type === 'sync_state') {
            const turnStartedAt =
              typeof candidate.turnStartedAt === 'number' && Number.isFinite(candidate.turnStartedAt)
                ? candidate.turnStartedAt
                : null;
            return { snapshot: parsed.snapshot, turnStartedAt };
          }
        }
      }
    } catch {
      // Ignore corrupt storage
    }
    return null;
  }

  private emitMoveNotifications(rec: MoveRecord): void {
    this.emitEvent({ kind: 'move', move: rec });
    if (rec.droppedPieces.length > 0 || (this.rules.trapDoor && rec.color === 'black' && rec.fullmove === this.rules.dropMove)) {
      this.emitEvent({ kind: 'drop', move: rec });
    }
    if (this.game.isOver) {
      this.emitEvent({ kind: 'gameover', move: rec });
    }
  }

  private emitState(): void {
    const view = this.getStateView();
    for (const fn of this.stateListeners) fn(view);
  }

  private emitEvent(ev: RoomEventNotification): void {
    for (const fn of this.eventListeners) fn(ev);
  }
}
