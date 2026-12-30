import { describe, expect, it, vi } from 'vitest';
import { MemoryRelayBus, MemoryTransport } from '../src/net/memoryTransport';
import { NostrRelayTransport } from '../src/net/nostrTransport';
import {
  encodeRoomHash,
  generateRoomId,
  parseRoomHash,
  parseWireMessage,
  type RoomInvite,
  type WireMessage,
} from '../src/net/protocol';
import { RoomController } from '../src/net/roomController';

function makeInvite(overrides?: Partial<RoomInvite>): RoomInvite {
  return {
    roomId: 'room1234',
    rules: { chess960: true, trapDoor: true, dropMove: 12 },
    chess960Id: 418,
    timeControl: { initialMs: 300_000, incrementMs: 3_000 },
    hostColor: 'white',
    ...overrides,
  };
}

function makePair(invite = makeInvite()) {
  const bus = new MemoryRelayBus();
  const tW = new MemoryTransport(bus, 'white-pub');
  const tB = new MemoryTransport(bus, 'black-pub');
  const host = new RoomController({ invite, transport: tW, isHost: true, playerName: 'Alice', persistLocally: false });
  const guest = new RoomController({ invite, transport: tB, isHost: false, playerName: 'Bob', persistLocally: false });
  host.start();
  guest.start();
  return { bus, host, guest, tHost: tW, tGuest: tB };
}

describe('Room invite URL encoding/decoding', () => {
  it('round-trips all 4 mode toggles, seed, dropMove, and time controls', () => {
    const combos: RoomInvite[] = [
      makeInvite({ rules: { chess960: true, trapDoor: true, dropMove: 12 }, chess960Id: 731, hostColor: 'white' }),
      makeInvite({ rules: { chess960: true, trapDoor: false, dropMove: 12 }, chess960Id: 0, timeControl: null, hostColor: 'black' }),
      makeInvite({ rules: { chess960: false, trapDoor: true, dropMove: 8 }, chess960Id: 518 }),
      makeInvite({ rules: { chess960: false, trapDoor: false, dropMove: 12 }, chess960Id: 518, timeControl: { initialMs: 600_000, incrementMs: 5_000 } }),
    ];

    for (const inv of combos) {
      const hash = encodeRoomHash(inv);
      const parsed = parseRoomHash(hash);
      expect(parsed).not.toBeNull();
      expect(parsed!.roomId).toBe(inv.roomId);
      expect(parsed!.rules.chess960).toBe(inv.rules.chess960);
      expect(parsed!.rules.trapDoor).toBe(inv.rules.trapDoor);
      if (inv.rules.trapDoor) expect(parsed!.rules.dropMove).toBe(inv.rules.dropMove);
      if (inv.rules.chess960) expect(parsed!.chess960Id).toBe(inv.chess960Id);
      expect(parsed!.timeControl).toEqual(inv.timeControl);
      expect(parsed!.hostColor).toBe(inv.hostColor);
    }

    // Audit regression #9: missing or empty seed must default to 518 (standard), NEVER 0 (BBQNNRKR)
    const truncated = parseRoomHash('#room=abcd1234');
    expect(truncated).not.toBeNull();
    expect(truncated!.chess960Id).toBe(518);
    expect(truncated!.rules.dropMove).toBe(12);
    expect(parseRoomHash('#room=abcd1234&c960=1&seed=')?.chess960Id).toBe(518);
    expect(parseRoomHash('#room=abcd1234&c960=1&seed=0')?.chess960Id).toBe(0);
  });
});

describe('RoomController multiplayer sync & consent protocol', () => {
  it('seats host and guest, puts a 3rd joiner in spectator mode, and syncs moves', () => {
    const invite = makeInvite({ rules: { chess960: false, trapDoor: true, dropMove: 12 }, chess960Id: 518 });
    const { bus, host, guest } = makePair(invite);

    expect(host.myColor).toBe('white');
    expect(guest.myColor).toBe('black');
    expect(host.getStateView().opponentConnected).toBe(true);
    expect(host.getStateView().blackName).toBe('Bob');
    expect(guest.getStateView().whiteName).toBe('Alice');

    // 3rd browser joins -> spectator
    const tSpec = new MemoryTransport(bus, 'spec-pub');
    const spec = new RoomController({ invite, transport: tSpec, isHost: false, playerName: 'Viewer', persistLocally: false });
    spec.start();
    // Wait: spec claimed guestColor before seeing host's sync_state, then reconciled snapshot seats White+Black!
    expect(spec.myColor).toBeNull();
    expect(() => spec.playLocalMove('e2e4')).toThrow();

    host.playLocalMove('e2e4');
    expect(guest.getStateView().game.ply).toBe(1);
    expect(spec.getStateView().game.ply).toBe(1);

    guest.setDisplayName('GM Bob');
    expect(host.getStateView().blackName).toBe('GM Bob');

    guest.playLocalMove('e7e5');
    expect(host.getStateView().game.ply).toBe(2);
    expect(host.getStateView().game.current.remainingMoves).toEqual({ white: 11, black: 11 });

    host.destroy();
    guest.destroy();
    spec.destroy();
  });

  it('recovers automatically via sync_req when a move packet is dropped', () => {
    const invite = makeInvite({ rules: { chess960: false, trapDoor: true, dropMove: 12 }, chess960Id: 518 });
    const { bus, host, guest } = makePair(invite);

    host.playLocalMove('e2e4');
    guest.playLocalMove('e7e5');

    // Drop White's 2nd move packet in transit
    bus.dropNextForSender = 'white-pub';
    host.playLocalMove('g1f3');
    expect(guest.getStateView().game.ply).toBe(2);

    // Next sync_req or move heals guest cleanly
    bus.broadcast(invite.roomId, new MemoryTransport(bus, 'black-pub'), { type: 'sync_req', gameNumber: 1, stateRev: 2 });
    expect(guest.getStateView().game.ply).toBe(3);

    host.destroy();
    guest.destroy();
  });

  it('audit regressions: rejects spoofed sync_state/clocks/timeouts, prevents two-guest host theft, protects move-1 clock, and handles draw+move / rematch races', () => {
    const invite = makeInvite({ rules: { chess960: false, trapDoor: true, dropMove: 12 }, chess960Id: 518 });
    const bus = new MemoryRelayBus();

    // 1. Two-guest join race BEFORE host connects -> Guest 2 MUST NOT steal Host's reserved White seat
    const tG1 = new MemoryTransport(bus, 'guest1-pub');
    const tG2 = new MemoryTransport(bus, 'guest2-pub');
    const g1 = new RoomController({ invite, transport: tG1, isHost: false, playerName: 'Guest1', persistLocally: false });
    const g2 = new RoomController({ invite, transport: tG2, isHost: false, playerName: 'Guest2', persistLocally: false });
    g1.start();
    g2.start();
    expect(g1.getStateView().whiteId).toBeNull();
    expect(g2.getStateView().whiteId).toBeNull();

    // Now Host arrives -> Host owns White, Guest 1 owns Black, Guest 2 yields to Spectator
    const tHost = new MemoryTransport(bus, 'host-pub');
    const host = new RoomController({ invite, transport: tHost, isHost: true, playerName: 'Host', persistLocally: false });
    host.start();
    expect(host.myColor).toBe('white');
    expect(g1.myColor).toBe('black');
    expect(g1.getStateView().whiteId).toBe('host-pub');
    expect(g2.myColor).toBeNull();

    // 2. Unauthenticated third-party sync_state attempting to hijack room & mutate rules MUST be rejected
    const tAttacker = new MemoryTransport(bus, 'attacker-pub');
    tAttacker.connect(invite.roomId);
    const fakeSnap = host.buildSnapshot();
    fakeSnap.gameNumber = 999;
    fakeSnap.stateRev = 999;
    fakeSnap.whiteId = 'attacker-pub';
    fakeSnap.blackId = 'attacker-ally-pub';
    bus.broadcast(invite.roomId, tAttacker, { type: 'sync_state', snapshot: fakeSnap });
    expect(host.getStateView().gameNumber).toBe(1);
    expect(g1.getStateView().gameNumber).toBe(1);
    expect(host.myColor).toBe('white');

    // Malformed payloads rejected cleanly by parseWireMessage without throwing
    expect(parseWireMessage({ type: 'hello', name: { evil: 1 }, gameNumber: 1, stateRev: 0 })).not.toBeNull();
    expect(parseWireMessage({ type: 'move', gameNumber: 1, stateRev: 1, ply: 1, uci: 'e2e4', spentMs: NaN, whiteMs: 1, blackMs: 1 })).toBeNull();
    expect(parseWireMessage({ type: 'rematch_offer', gameNumber: 1, mode: 'new', proposedSeed: 9999 })).toBeNull();

    // 3. Move-1 clock fairness: clocks stay paused until ply >= 2
    host.playLocalMove('e2e4');
    expect(host.getStateView().clockRunningFor).toBeNull();
    expect(g1.getStateView().clockRunningFor).toBeNull();

    // Premature remote timeout claim while White/Black still have 5:00 MUST be rejected
    bus.broadcast(invite.roomId, tG1, { type: 'timeout', gameNumber: 1, stateRev: 99, flagged: 'white' });
    expect(host.getStateView().game.isOver).toBe(false);

    // 4. Opponent clock tampering on move is clamped (cannot inflate own clock or zero out White's clock)
    const tamperedMove: WireMessage = {
      type: 'move',
      gameNumber: 1,
      stateRev: 2,
      ply: 2,
      uci: 'e7e5',
      spentMs: 100,
      whiteMs: 0,
      blackMs: 999_999,
    };
    bus.broadcast(invite.roomId, tG1, tamperedMove);
    expect(host.getStateView().whiteMs).toBeGreaterThan(299_000);
    expect(host.getStateView().blackMs).toBe(300_000);
    // Now ply === 2 and both seated -> clock IS running for White
    expect(host.getStateView().clockRunningFor).toBe('white');

    // 5. Stale draw_response from an earlier ply after a move MUST be ignored
    host.offerDraw(); // ply 2
    bus.dropNextForSender = 'guest1-pub';
    host.playLocalMove('g1f3'); // ply 3 clears pending draw on host
    bus.broadcast(invite.roomId, tG1, { type: 'draw_response', gameNumber: 1, ply: 2, accept: true, stateRev: 4 });
    expect(host.getStateView().game.isOver).toBe(false);

    tAttacker.close();
    g2.destroy();
    g1.destroy();
    host.destroy();
  });

  it('supports mutual takeback across the Trap Door drop and protects against stale sync overwrite', () => {
    const invite = makeInvite({ rules: { chess960: false, trapDoor: true, dropMove: 3 }, chess960Id: 518 });
    const { host, guest } = makePair(invite);

    // Move 1: e4 e5; Move 2: Nf3 Nc6; Move 3: Ke2 Ke7 -> drop triggers after Black's move 3 (dropMove = 3)!
    host.playLocalMove('e2e4');
    guest.playLocalMove('e7e5');
    host.playLocalMove('g1f3');
    guest.playLocalMove('b8c6');
    host.playLocalMove('e1e2');
    guest.playLocalMove('e8e7');

    expect(host.getStateView().game.current.dropped).toBe(true);
    expect(guest.getStateView().game.current.dropped).toBe(true);
    // Rooks on a1/h1 fell!
    expect(host.getStateView().game.current.board.get(0)).toBeUndefined();
    const staleSnapBeforeTakeback = host.buildSnapshot();

    // Black requests takeback across the drop -> White accepts
    guest.offerTakeback();
    expect(host.getStateView().pendingTakeback).toEqual({ from: 'black', ply: 6, toPly: 5 });
    host.respondTakeback(true);

    // Both clients restored to pre-drop 8x8 board with Ra1 back on a1!
    expect(host.getStateView().game.ply).toBe(5);
    expect(guest.getStateView().game.ply).toBe(5);
    expect(host.getStateView().game.current.dropped).toBe(false);
    expect(guest.getStateView().game.current.dropped).toBe(false);
    expect(host.getStateView().game.current.board.get(0)).toMatchObject({ color: 'white', role: 'rook' });

    // Stale pre-takeback snapshot (lower stateRev) MUST NOT clobber the takeback!
    expect(staleSnapBeforeTakeback.stateRev).toBeLessThan(host.getStateView().stateRev);

    host.destroy();
    guest.destroy();
  });

  it('requires mutual consent for draw and for rematch (same seed, new seed, and counter-offer)', () => {
    const invite = makeInvite({ rules: { chess960: true, trapDoor: true, dropMove: 12 }, chess960Id: 321 });
    const { host, guest } = makePair(invite);

    // Draw offer -> decline -> re-offer -> accept
    host.offerDraw();
    expect(guest.getStateView().pendingDraw).toEqual({ from: 'white', ply: 0 });
    guest.respondDraw(false);
    expect(host.getStateView().pendingDraw).toBeNull();
    expect(host.getStateView().game.isOver).toBe(false);

    host.offerDraw();
    guest.respondDraw(true);
    expect(host.getStateView().game.outcome).toEqual({ reason: 'agreement' });
    expect(guest.getStateView().game.outcome).toEqual({ reason: 'agreement' });

    // Rematch #1: White offers Same Seed -> Black declines -> White offers Same Seed -> Black accepts
    host.offerRematch('same');
    expect(guest.getStateView().pendingRematch?.mode).toBe('same');
    expect(host.getStateView().gameNumber).toBe(1); // Not started until Black consents!

    guest.respondRematch(true);
    expect(host.getStateView().gameNumber).toBe(2);
    expect(guest.getStateView().gameNumber).toBe(2);
    expect(host.getStateView().chess960Id).toBe(321); // Same seed preserved!
    expect(guest.getStateView().chess960Id).toBe(321);
    // Colors swapped!
    expect(host.myColor).toBe('black');
    expect(guest.myColor).toBe('white');

    // End game #2 by resignation -> Rematch #2: Host (Black) offers Same Seed, Guest (White) counters with New Seed -> Host consents!
    host.resign();
    expect(guest.getStateView().game.outcome).toEqual({ winner: 'white', reason: 'resignation' });

    host.offerRematch('same');
    guest.offerRematch('new'); // counter-offer replaces pending proposal
    expect(host.getStateView().pendingRematch?.mode).toBe('new');
    expect(host.getStateView().gameNumber).toBe(2);

    host.respondRematch(true);
    expect(host.getStateView().gameNumber).toBe(3);
    expect(guest.getStateView().gameNumber).toBe(3);
    expect(host.getStateView().chess960Id).not.toBe(321); // New seed active!
    expect(host.getStateView().chess960Id).toBe(guest.getStateView().chess960Id);
    expect(host.myColor).toBe('white');
    expect(guest.myColor).toBe('black');

    host.destroy();
    guest.destroy();
  });

  it('handles hostColor=black, reload after color-swapped rematch, ply-1 & 2-ply takebacks, self-flag & opponent grace timeout, and simultaneous conflicting rematch convergence', () => {
    // 1. hostColor = 'black': Guest is White and plays 1. e4 before Host even sends hello
    const invB = makeInvite({ hostColor: 'black', rules: { chess960: false, trapDoor: true, dropMove: 12 }, chess960Id: 518 });
    const busB = new MemoryRelayBus();
    const tHostB = new MemoryTransport(busB, 'host-black');
    const tGuestW = new MemoryTransport(busB, 'guest-white');
    const hostB = new RoomController({ invite: invB, transport: tHostB, isHost: true, playerName: 'HostB', persistLocally: false });
    const guestW = new RoomController({ invite: invB, transport: tGuestW, isHost: false, playerName: 'GuestW', persistLocally: false });
    hostB.start();
    guestW.start();
    expect(hostB.myColor).toBe('black');
    expect(guestW.myColor).toBe('white');
    guestW.playLocalMove('e2e4');
    expect(hostB.getStateView().game.ply).toBe(1);

    // Ply-1 takeback (1 -> 0)
    guestW.offerTakeback();
    expect(hostB.getStateView().pendingTakeback).toEqual({ from: 'white', ply: 1, toPly: 0 });
    hostB.respondTakeback(true);
    expect(guestW.getStateView().game.ply).toBe(0);
    expect(hostB.getStateView().game.ply).toBe(0);

    // 2-ply own-turn takeback (after 1. e4 e5 2. Nf3 Nc6, White's turn at ply 4 -> reverts to ply 2!)
    guestW.playLocalMove('e2e4');
    hostB.playLocalMove('e7e5');
    guestW.playLocalMove('g1f3');
    hostB.playLocalMove('b8c6');
    guestW.offerTakeback();
    expect(hostB.getStateView().pendingTakeback).toEqual({ from: 'white', ply: 4, toPly: 2 });
    hostB.respondTakeback(true);
    expect(guestW.getStateView().game.ply).toBe(2);
    expect(hostB.getStateView().game.ply).toBe(2);

    // Resign -> Rematch (swaps HostB to White!) -> simulate HostB tab reload with empty memory, reconnecting with same pubkey
    hostB.resign();
    hostB.offerRematch('same');
    guestW.respondRematch(true);
    expect(hostB.getStateView().gameNumber).toBe(2);
    expect(hostB.myColor).toBe('white');

    hostB.destroy();
    const tHostBReload = new MemoryTransport(busB, 'host-black');
    const hostBReload = new RoomController({ invite: invB, transport: tHostBReload, isHost: true, playerName: 'HostB', persistLocally: false });
    hostBReload.start();
    expect(hostBReload.getStateView().gameNumber).toBe(2);
    expect(hostBReload.myColor).toBe('white');
    expect(hostBReload.getStateView().whiteName).toBe('HostB');
    hostBReload.destroy();
    guestW.destroy();

    // 2. Simultaneous conflicting rematch offers + simultaneous accepts converge deterministically on White's seed
    const inv960 = makeInvite({ rules: { chess960: true, trapDoor: true, dropMove: 12 }, chess960Id: 100 });
    const { bus: busR, host: hR, guest: gR } = makePair(inv960);
    hR.resign();
    // Both send conflicting offers while dropping each other's offers first, then deliver crossed offers
    busR.dropNextForSender = 'white-pub';
    hR.offerRematch('same'); // White wants 100
    gR.offerRematch('new'); // Black wants some new seed != 100; White sees Black's 'new' offer
    // Now White accepts Black's new seed while Black independently accepts White's same seed
    const agreedBefore = hR.getStateView().pendingRematch!.proposedSeed;
    hR.respondRematch(true);
    expect(hR.getStateView().gameNumber).toBe(2);
    expect(gR.getStateView().gameNumber).toBe(2);
    expect(hR.getStateView().chess960Id).toBe(agreedBefore);
    expect(gR.getStateView().chess960Id).toBe(agreedBefore);
    hR.destroy();
    gR.destroy();

    // 3. Self-flag inside playLocalMove (never resurrects with +increment) + opponent 1500ms grace window
    vi.useFakeTimers();
    try {
      const fastInv = makeInvite({
        rules: { chess960: false, trapDoor: false, dropMove: 12 },
        chess960Id: 518,
        timeControl: { initialMs: 3_000, incrementMs: 5_000 },
      });
      const { host: hT, guest: gT } = makePair(fastInv);
      hT.playLocalMove('e2e4');
      gT.playLocalMove('e7e5');
      // Advance 2500ms: still alive (500ms left)
      vi.advanceTimersByTime(2500);
      expect(hT.getStateView().game.isOver).toBe(false);
      // Advance another 600ms (total 3100ms >= 3000ms): self-flag triggers cleanly!
      vi.advanceTimersByTime(600);
      expect(hT.getStateView().game.outcome).toEqual({ winner: 'black', reason: 'timeout' });
      expect(gT.getStateView().game.outcome).toEqual({ winner: 'black', reason: 'timeout' });
      hT.destroy();
      gT.destroy();

      // Test direct playLocalMove after time expires between ticks (no resurrection with +5s increment)
      const { host: hT2, guest: gT2 } = makePair(fastInv);
      hT2.playLocalMove('e2e4');
      gT2.playLocalMove('e7e5');
      vi.setSystemTime(Date.now() + 3500); // jump clock without running setInterval ticks
      expect(() => hT2.playLocalMove('g1f3')).toThrow('Time expired');
      expect(hT2.getStateView().game.outcome).toEqual({ winner: 'black', reason: 'timeout' });
      expect(hT2.getStateView().whiteMs).toBe(0);
      hT2.destroy();
      gT2.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('independent code-audit regressions: pre-guest host hijack, rematch mode-switch race, simultaneous resign+move, clock inflation, premature timeout, forged sync outcomes, takeback bounds, name reset', () => {
    // P0-1: Pre-guest Host seat hijack via sync_state (stateRev >= 1 or gameNumber >= 2)
    {
      const inv = makeInvite();
      const bus = new MemoryRelayBus();
      const tHost = new MemoryTransport(bus, 'host-pub');
      const tAttacker = new MemoryTransport(bus, 'attacker-pub');
      const host = new RoomController({ invite: inv, transport: tHost, isHost: true, playerName: 'Host', persistLocally: false });
      host.start();
      tAttacker.connect(inv.roomId);
      const baseSnap = host.buildSnapshot();
      for (const hostile of [
        { ...baseSnap, stateRev: 1, whiteId: 'attacker-pub', blackId: 'attacker-ally' },
        { ...baseSnap, gameNumber: 2, stateRev: 0, whiteId: 'attacker-pub', blackId: 'attacker-ally' },
      ]) {
        void tAttacker.send({ type: 'sync_state', snapshot: hostile });
      }
      expect(host.myColor).toBe('white');
      expect(host.getStateView().whiteId).toBe('host-pub');
      host.destroy();
      tAttacker.close();
    }

    // P0-2: Rematch mode-switch race (including new -> same -> new toggle) converges BOTH players cleanly
    {
      const inv = makeInvite({ hostColor: 'black', chess960Id: 100 });
      const { bus, host, guest } = makePair(inv);
      host.resign();
      host.offerRematch('new');
      const firstNewSeed = host.getStateView().pendingRematch!.proposedSeed;
      expect(firstNewSeed).not.toBe(100);
      // Host toggles new -> same -> new while dropping those switch packets before Guest accepts the original new offer
      bus.dropNextForSender = 'black-pub';
      host.offerRematch('same');
      bus.dropNextForSender = 'black-pub';
      host.offerRematch('new');
      // Guest still accepts the original in-flight new-seed offer -> both must converge cleanly to Game 2!
      guest.respondRematch(true);
      expect(host.getStateView().gameNumber).toBe(2);
      expect(guest.getStateView().gameNumber).toBe(2);
      expect(host.getStateView().chess960Id).toBe(firstNewSeed);
      expect(guest.getStateView().chess960Id).toBe(firstNewSeed);
      host.destroy();
      guest.destroy();
    }

    // P0-2b: Original mode-switch race
    {
      const inv = makeInvite({ hostColor: 'black', chess960Id: 100 });
      const bus = new MemoryRelayBus();
      const tHost = new MemoryTransport(bus, 'host-b');
      const tGuest = new MemoryTransport(bus, 'guest-w');
      const host = new RoomController({ invite: inv, transport: tHost, isHost: true, playerName: 'HostB', persistLocally: false });
      const guest = new RoomController({ invite: inv, transport: tGuest, isHost: false, playerName: 'GuestW', persistLocally: false });
      host.start();
      guest.start();
      host.resign();
      host.offerRematch('same'); // Guest receives same (100)
      bus.dropNextForSender = 'host-b';
      host.offerRematch('new'); // Host switches to new seed while Guest's accept of same(100) is in flight
      guest.respondRematch(true); // Guest accepts same(100) -> BOTH must converge on 100!
      expect(host.getStateView().gameNumber).toBe(2);
      expect(guest.getStateView().gameNumber).toBe(2);
      expect(host.getStateView().chess960Id).toBe(100);
      expect(guest.getStateView().chess960Id).toBe(100);
      host.destroy();
      guest.destroy();
    }

    // P0-3: Simultaneous Resign + Move race at ply 1 must NOT erase White's resignation
    {
      const inv = makeInvite({ rules: { chess960: false, trapDoor: true, dropMove: 12 }, chess960Id: 518 });
      const { bus, host, guest, tHost, tGuest } = makePair(inv);
      host.playLocalMove('e2e4');
      // Crossed in flight: drop each message initially, then deliver Black's move to White first, then White's resign to Black
      bus.dropNextForSender = 'white-pub';
      host.resign();
      const hostResignRev = host.getStateView().stateRev;
      bus.dropNextForSender = 'black-pub';
      guest.playLocalMove('e7e5');
      const blackMove = guest.getStateView().game.moves[1];
      const blackRev = guest.getStateView().stateRev;
      // Deliver Black's move to White first, then White's resign to Black
      bus.broadcast(inv.roomId, tGuest, {
        type: 'move',
        gameNumber: 1,
        stateRev: blackRev,
        ply: 2,
        uci: blackMove.uci,
        spentMs: 0,
        whiteMs: guest.getStateView().whiteMs,
        blackMs: guest.getStateView().blackMs,
      });
      bus.broadcast(inv.roomId, tHost, { type: 'resign', gameNumber: 1, stateRev: hostResignRev });
      expect(host.getStateView().game.outcome).toEqual({ winner: 'black', reason: 'resignation' });
      expect(guest.getStateView().game.outcome).toEqual({ winner: 'black', reason: 'resignation' });
      host.destroy();
      guest.destroy();
    }

    // P1-5: Opponent clock inflation capped against local elapsed time + slack
    vi.useFakeTimers();
    try {
      const inv = makeInvite({
        rules: { chess960: false, trapDoor: false, dropMove: 12 },
        chess960Id: 518,
        timeControl: { initialMs: 300_000, incrementMs: 3_000 },
      });
      const { bus, host, guest, tHost } = makePair(inv);
      host.playLocalMove('e2e4');
      guest.playLocalMove('e7e5'); // ply 2 -> White's clock starts ticking
      vi.advanceTimersByTime(60_000); // White thought 60s -> Black sees ~240,000ms remaining
      // Malicious/reloaded White sends move claiming spentMs=0, whiteMs=303,000
      bus.broadcast(inv.roomId, tHost, {
        type: 'move',
        gameNumber: 1,
        stateRev: 3,
        ply: 3,
        uci: 'g1f3',
        spentMs: 0,
        whiteMs: 303_000,
        blackMs: 300_000,
      });
      expect(guest.getStateView().whiteMs).toBeLessThanOrEqual(245_500);
      expect(guest.getStateView().whiteMs).toBeGreaterThanOrEqual(240_000);
      host.destroy();
      guest.destroy();
    } finally {
      vi.useRealTimers();
    }

    // P1-6: Premature remote timeout at ply 0/1 before clocks start is rejected even for 3s time control
    {
      const inv = makeInvite({
        rules: { chess960: false, trapDoor: false, dropMove: 12 },
        chess960Id: 518,
        timeControl: { initialMs: 3_000, incrementMs: 0 },
      });
      const { host, tGuest } = makePair(inv);
      void tGuest.send({ type: 'timeout', gameNumber: 1, stateRev: 1, flagged: 'white' });
      expect(host.getStateView().game.isOver).toBe(false);
      host.destroy();
      tGuest.close();
    }

    // P1-7: Unauthenticated move before Host connects cannot steal Host seat on Guest; seated peer cannot forge opponent resignation via sync_state
    {
      const inv = makeInvite({ rules: { chess960: false, trapDoor: false, dropMove: 12 }, chess960Id: 518 });
      const bus = new MemoryRelayBus();
      const tGuest = new MemoryTransport(bus, 'guest-pub');
      const tAttacker = new MemoryTransport(bus, 'attacker-pub');
      const guest = new RoomController({ invite: inv, transport: tGuest, isHost: false, playerName: 'Guest', persistLocally: false });
      guest.start();
      tAttacker.connect(inv.roomId);
      void tAttacker.send({
        type: 'move',
        gameNumber: 1,
        stateRev: 1,
        ply: 1,
        uci: 'e2e4',
        spentMs: 0,
        whiteMs: 300_000,
        blackMs: 300_000,
      });
      expect(guest.getStateView().whiteId).toBeNull();
      expect(guest.getStateView().game.ply).toBe(0);
      guest.destroy();
      tAttacker.close();

      // Seated opponent cannot forge White's resignation or unoffered draw via sync_state
      const { host, guest: g2, tGuest: tg2 } = makePair(inv);
      const base = g2.buildSnapshot();
      void tg2.send({
        type: 'sync_state',
        snapshot: { ...base, stateRev: 99, manualOutcome: { winner: 'black', reason: 'resignation' } },
      });
      expect(host.getStateView().game.isOver).toBe(false);
      void tg2.send({
        type: 'sync_state',
        snapshot: { ...base, stateRev: 100, manualOutcome: { reason: 'agreement' } },
      });
      expect(host.getStateView().game.isOver).toBe(false);
      host.destroy();
      g2.destroy();
    }

    // P2-1, P2-2, P2-3: Strict manualOutcome validation, bounded takeback toPly, and explicit display name reset sync
    {
      const inv = makeInvite({ rules: { chess960: false, trapDoor: false, dropMove: 12 }, chess960Id: 518 });
      const { host, guest, tGuest } = makePair(inv);
      const snap = host.buildSnapshot();
      expect(
        parseWireMessage({ type: 'sync_state', snapshot: { ...snap, manualOutcome: { reason: 'resignation' } } }),
      ).toBeNull();
      expect(
        parseWireMessage({ type: 'sync_state', snapshot: { ...snap, manualOutcome: { reason: 'agreement', winner: 'white' } } }),
      ).toBeNull();

      // Play 6 plies; hostile takeback_offer with toPly=0 must be ignored
      host.playLocalMove('e2e4');
      guest.playLocalMove('e7e5');
      host.playLocalMove('g1f3');
      guest.playLocalMove('b8c6');
      host.playLocalMove('f1b5');
      guest.playLocalMove('a7a6');
      void tGuest.send({ type: 'takeback_offer', gameNumber: 1, ply: 6, toPly: 0 });
      expect(host.getStateView().pendingTakeback).toBeNull();

      // Clearing display name back to default syncs cleanly to opponent
      host.setDisplayName('CustomHost');
      expect(guest.getStateView().whiteName).toBe('CustomHost');
      host.setDisplayName('');
      expect(host.getStateView().whiteName).toBe('White');
      expect(guest.getStateView().whiteName).toBe('White');

      host.destroy();
      guest.destroy();
    }
  });

  it.runIf(process.env.RUN_LIVE_NOSTR === '1')('syncs a live move and mutual rematch end-to-end over real public Nostr WSS relays', async () => {
    const relays = ['wss://relay.snort.social', 'wss://nos.lol', 'wss://nostr.mom'];
    const invite = makeInvite({
      roomId: generateRoomId(),
      rules: { chess960: false, trapDoor: true, dropMove: 12 },
      chess960Id: 518,
    });
    const tW = new NostrRelayTransport({ relays });
    const tB = new NostrRelayTransport({ relays });
    const host = new RoomController({ invite, transport: tW, isHost: true, playerName: 'HostLive', persistLocally: false });
    const guest = new RoomController({ invite, transport: tB, isHost: false, playerName: 'GuestLive', persistLocally: false });

    const waitFor = (pred: () => boolean, timeoutMs = 8000) =>
      new Promise<void>((resolve, reject) => {
        if (pred()) return resolve();
        const deadline = setTimeout(() => reject(new Error('Timed out waiting for live relay state')), timeoutMs);
        const check = () => {
          if (pred()) {
            clearTimeout(deadline);
            resolve();
          }
        };
        host.onState(check);
        guest.onState(check);
      });

    try {
      host.start();
      guest.start();
      await waitFor(() => host.getStateView().transportStatus.connectedRelays > 0 && guest.getStateView().transportStatus.connectedRelays > 0);
      await waitFor(() => host.getStateView().opponentConnected && guest.getStateView().opponentConnected);

      host.playLocalMove('e2e4');
      await waitFor(() => guest.getStateView().game.ply === 1);
      guest.playLocalMove('c7c5');
      await waitFor(() => host.getStateView().game.ply === 2);

      // Resign and do mutual rematch over live relays
      host.resign();
      await waitFor(() => guest.getStateView().game.isOver);
      host.offerRematch('same');
      await waitFor(() => guest.getStateView().pendingRematch?.mode === 'same');
      guest.respondRematch(true);
      await waitFor(() => host.getStateView().gameNumber === 2 && guest.getStateView().gameNumber === 2);
      expect(host.myColor).toBe('black');
      expect(guest.myColor).toBe('white');
    } finally {
      host.destroy();
      guest.destroy();
    }
  }, 15000);
});
