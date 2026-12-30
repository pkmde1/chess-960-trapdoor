# task.md: chess-960-trapdoor
Created 2026-12-29. Shared rules: Downloads/Projects/setup/AGENTS.md. Tools: setup/TOOLS.md. Rules research and survey log: `research.md`. Visual reference: `ref/chesscom-ui-ref.png`.

## Goal
Build and deploy a zero-account, static GitHub Pages 2-player remote browser chess app supporting toggleable **FIDE Chess960** and **Chess.com Trap Door Chess** (all 4 mode combinations), styled after Chess.com's Green + dark sidebar interface and shared via a single `#room=...` URL.

## Read-back
- Request (verbatim): "chess-960-trapdoor / Goal: Fully research comprehend chess.com's trapdoor chess rules / implementation as well as chess 960. Aim is to create a 2 player remote hybrid of the two (existing chess libraries / solutions etc e.g. if lichess has variation / alternative frontend support, will save us a lot of leg work.) We'll need to clearly define what features we want to be included and then plan it before deployment. Ideally I'd like it to need minimal setup, essentially like a shareable claude artifact."
- Follow-up requirements (2026-12-29):
  - Independent pre-game toggles for `Chess960` and `Trap Door` (with configurable drop move, default 12).
  - Mutual rematch consent between White and Black, choosing **same seed** or **new seed**.
  - Chess.com Green + dark sidebar interface (`ref/chesscom-ui-ref.png`).
  - Match Chess.com's Trap Door rules verbatim (including rank 7/2 in-place promotion + move on same turn).
  - Include clocks & increments with per-move time bars, draw/resign/mutual takeback, sound effects, per-player remaining-moves counter (`White: N left`, `Black: N left`), replay scrubbing (`|< < > >|`), flip board, FEN/PGN copy, and right-click arrows/highlights.
  - Exclude local pass-and-play from v1; defer premoves to v1.1.
- Success check: Two remote browsers open one GitHub Pages `#room=...` link, agree on rules (any of the 4 toggle combos), play a full game past the configured drop move with exact Chess.com Trap Door + Chess960 enforcement (backed by passing automated unit tests covering all 18 Chess.com edge cases + 960 castling), recover cleanly on page refresh, and start a mutually consented rematch (same or new seed).

## Decision
- **Compose (GPL-3.0):** `niklasf/chessops` (Lichess TS bitboards, native Chess960, Shredder/X-FEN, SAN/UCI/PGN) + `lichess-org/chessground` (headless board UI, drag/click, built-in right-click arrows/highlights) + thin `TrapDoor960` rules module (tested against `IchNukeDichWeg/trapdoor-chess` MIT oracle fixtures) + `nbd-wtf/nostr-tools` (`SimplePool` ephemeral port-443 WSS events across 4 to 5 public relays + reconnect state sync behind a swappable `RoomTransport` interface), built with Vite + TypeScript and deployed to **GitHub Pages**.
- **Options checked:** 25 candidates across hosted platforms, existing Trap Door repos, JS/TS chess libraries, board UIs, and transports/hosts (full table, pre-mortem, and fresh reviewer findings in `research.md`).
- **Not doing in v1:** Local pass-and-play mode, premoves (v1.1 candidate), engine/eval bar, user accounts/ratings, or a custom backend server.
- **Outside view (multi-session):** Custom-variant remote browser chess apps take 2 to 4 focused sessions; primary risks are subtle variant edge cases (960 castling, rank 7/2 in-place promotion, takeback across move 12) and public relay/reconnect flakiness.
- **Stop-loss (multi-session):** If public Nostr WSS relays fail to connect or drop events across two test networks more than once in 10 test games, swap `RoomTransport` to Cloudflare Workers + `partyserver` (free tier Durable Objects) instead of tuning public relays.

## Locked v1 specification

### 1. Pre-game room lobby and mode toggles
- Creator picks options before sharing `#room=XXXXXXXX` link:
  - `Chess960`: ON / OFF (when ON: random seed `0..959` or manual seed ID; when OFF: standard `#518`)
  - `Trap Door`: ON / OFF (when ON: drop move `N`, default `12`, selectable e.g. `6..20`)
  - `Time control`: presets (`3+0`, `3+2`, `5+0`, `5+3`, `10+0`, `10+5`, `15+10`, custom `M+I`, or `Untimed`)
  - `Side`: Play as White, Black, or Random
  - Optional display name (defaults to `White` / `Black`)
- Joining player sees the room settings summary and joins immediately via the link.

### 2. Rules engine (`src/engine/`)
- Pure TypeScript, zero DOM dependencies, deterministic from `(startFen, rulesConfig, moveHistory)`:
  - **Standard / Chess960:** Full `chessops` rules, Scharnagl 0..959 generator, Shredder-FEN/X-FEN, king-onto-rook castling (`chessgroundDests(pos, { chess960: true })`), threefold repetition, 50-move rule, insufficient material.
  - **Trap Door (exact Chess.com parity, all 18 cases in `research.md`):**
    - Active rim mask: 28 squares (`a`/`h` files, `1`/`8` ranks); inner 6x6 mask `b2..g7` (`0x007E7E7E7E7E7E00`).
    - Triggers immediately after Black completes move `N` (fullmove `N -> N+1`, `2*N` plies).
    - Evaluation order on drop: (1) check fallen kings first (both -> Draw `"Kings exploded"`; one -> that side loses `"King exploded"`, beating checkmate delivered on move `N`), (2) clear castling rights and rim e.p. target, (3) judge check/mate/stalemate on the surviving 6x6 board.
    - Move `N` legality uses the full 8x8 board (cannot ignore check from a rim piece about to fall).
    - Post-drop promotion: mandatory on rank 7 (White) / rank 2 (Black) to Q/R/B/N.
    - **In-place promotion (Rules #10, #15 to #18):** A pawn standing on rank 7 (White) or rank 2 (Black) after the drop may on any owner turn promote in place (`Q/R/B/N`), after which that newly promoted piece MUST make the turn's move (compound UCI e.g. `c7c7qc7c3`, SAN e.g. `c7=Q, Qc3`). Only one pawn per turn; legal while in check only if the new piece's move ends the check; if the new piece attacks the enemy king it may capture the king immediately (`"King captured"`) provided the mover's king is not left in check; mate/stalemate checks include all legal in-place promotion turns.
    - Post-drop double pawn step from rank 2/7 remains legal; en passant across the drop remains legal.
    - Threefold repetition key excludes countdown.

### 3. Board, UI, and visual design (`ref/chesscom-ui-ref.png`)
- **Theme:** Chess.com dark charcoal (`#302E2B` page, `#262522` sidebar, `#21201D` header/alt rows); classic Chess.com Green board (`#EEEED2` light, `#769656` dark, `#F6F669`/`#BACA2B` last-move highlights); open-licensed modern Neo-style SVG piece set from Lichess assets (verify exact piece licence during scaffold, fallback `cburnett`).
- **Trap Door visual UX:**
  - **Per-player remaining-moves badges** in the player bars when Trap Door is ON: e.g. `White: 7 left` / `Black: 7 left` (amber at 2 left, red pulse at 1 left; clears to `6x6 active` after drop).
  - Subtle outer-ring hazard tint pre-drop; after move `N`, the 28 rim squares visually drop into a dark void (`#1B1A18`) with a brief piece-fall animation while the intact `b2..g7` 6x6 grid stays centered with original coordinates.
  - **In-place promotion UI:** Clicking/selecting a stranded rank 7/2 pawn post-drop shows a Q/R/B/N picker on that square, then highlights only legal destination squares for the chosen piece (cancelable before completing the move).
- **Player bars & sidebar:**
  - Top/bottom player bars: name, captured pieces + material diff (`+N`), active/inactive clocks (`#D7D6D4` active vs `#262421` idle), and remaining-moves badge.
  - Right sidebar: mode + seed header (e.g. `Chess960 #418 | Trap Door (12)`), scrollable 2-column move list with alternating shading and **per-move time bars**, replay navigation (`|<`, `<`, `>`, `>|`, jumping back to live automatically on new move or button click), flip board, FEN/PGN copy, mute toggle.
  - Action bar: Draw offer, Resign (with confirm), Mutual takeback (rebuilds state cleanly even across the move-`N` drop), and post-game **Mutual Rematch** panel (`Offer Rematch: Same Seed` / `Offer Rematch: New Seed`, requiring opponent consent before resetting and swapping colors).
- **Audio:** Lightweight Web Audio API sound cues (move, capture, check, castle, promote, rim warning, rim drop, game end, request chime) + mute toggle.

### 4. Networking and hosting (`src/net/`)
- **Swappable `RoomTransport` interface:** `{ connect, send, onMessage, onStatus, close }`.
- **v1 implementation (`NostrRelayTransport`):** `nostr-tools` `SimplePool` publishing signed NIP-01 ephemeral events (`kind: 21000`, tag `['t', 'c960td-' + roomId]`) across 4 to 5 public port-443 WSS relays with event-ID deduplication.
- **Session & reconnect resilience:** Per-tab ephemeral keypair in `sessionStorage` (survives tab reload while keeping two local tabs distinct); canonical move log cached in `localStorage` keyed by `roomId`; on connect/reconnect, peers exchange `hello` / `sync_req` / `sync_state` so refreshed tabs restore full history and clocks cleanly.
- **Clock sync:** Each move message includes mover-measured `spentMs` and `remainingMs` (no dependence on synced PC wall clocks); both clients run local countdown ticks on the active side and flag timeout cleanly.
- **Deploy:** Static Vite bundle published via GitHub Actions to **GitHub Pages** (`base: '/chess-960-trapdoor/'`).

## Tool health checks (2026-12-29)
- `node`: `v26.3.0` (pass)
- `npm.cmd`: `11.16.0` (pass; PowerShell ExecutionPolicy blocks `npm.ps1`, so invoke `npm.cmd`)
- `git`: `2.54.0.windows.1` (pass)
- `gh`: authenticated, read-only by default (pass)
- `python 3.14`: `Python 3.14.6` at `%LOCALAPPDATA%\Python\pythoncore-3.14-64\python.exe` (pass; available to cross-check against `IchNukeDichWeg/trapdoor-chess` Python oracle)

## Build plan
- [x] 1. Research Trap Door Chess and Chess960 rules plus full-tier technology survey -> check: `research.md` records 18 verified Chess.com rules, Chess960 hybrid interactions, and reconciled candidate table.
- [x] 2. Lock v1 feature specification, rules choices, licence, and transport architecture -> check: signed-off spec and phased build plan recorded in `task.md`.
- [x] 3. Scaffold Vite + TypeScript project (`chessops`, `@lichess-org/chessground`, `nostr-tools`, `vitest`) and project `AGENTS.md` -> check: `npm.cmd run build` and `npm.cmd test` both exit 0.
- [x] 4. Implement `TrapDoor960` rules engine (`src/engine/`) with 960 generator, configurable drop move, and full Chess.com parity (including in-place promotion) -> check: `vitest` passes all 18 Chess.com Trap Door edge-case tests, Chess960 Scharnagl/castling/rim-rook tests (differentially verified against `chessops`), and 40-game randomized cross-check against the MIT Python oracle (`tests/oracle/trapdoor.py`).
- [x] 5. Implement `RoomTransport` (`src/net/`) over multi-relay Nostr WSS + state/clock sync + mutual consent protocol (draw, takeback, rematch same/new seed) -> check: `tests/net.test.ts` passes all unit tests plus live end-to-end 2-client relay sync and mutual rematch over public Nostr WSS relays in ~550 ms.
- [x] 6. Build Chess.com Green dark UI (`src/ui/`) with `chessground`, Apache-2.0 Chessnut SVG pieces (+ CBurnett toggle), player bars (`White/Black N left`), rim-drop void + piece-fall animation, inner 6x6 coordinates, in-place promotion picker, clocks + per-move time bars, custom time controls, inline rename, move list/scrubbing, FEN/PGN copy, and Web Audio cues -> check: live two-tab browser verification passed all 4 modes, click-to-move, Move-1 Chess960 castling (Seed #3), move-drop void + piece fall, mutual takeback across drop, Draw/Decline, Resign, Same-Seed & New-Seed mutual rematches, post-drop rank-7 in-place king capture (`f7=Q, Qxe7`), and mobile 390x844 layout.
- [x] 7. Deploy to GitHub Pages (`.github/workflows/deploy.yml`, GPL-3.0 `LICENSE`, `THIRD_PARTY_NOTICES.md`, `Every play` x Chess.com hybrid UI, and `impeccable detect` 0 findings) -> check: GitHub Actions workflow passes `npm ci`, `npm test`, `npm run build`, and publishes the live GitHub Pages site.

## Open items
- Optional 60-second check by user: verify in a logged-in `chess.com/variants/custom` session whether Chess.com already allows toggling `Shrinking Board` + `Chess960` together.
- Optional sound pack upgrade (user asked about spicier/funkier sounds).
- Open `Downloads/Projects/chess-960-trapdoor` as a Project in Antigravity (**Projects > +**) for future sessions so `AGENTS.md` loads directly.

## Log
- 2026-12-29: Project created. Completed Trap Door Chess + Chess960 rules research, full-tier survey with fresh reviewer check, and local tool checks (`node v26.3.0`, `npm.cmd 11.16.0`, `git 2.54.0`, `gh` auth, `Python 3.14.6`).
- 2026-12-29: Saved UI reference (`ref/chesscom-ui-ref.png`) and recorded confirmed requirements: independent `Chess960` and `Trap Door` toggles, mutual rematch consent (same seed / new seed), and Chess.com Green + dark sidebar layout.
- 2026-12-29: Locked full v1 specification and 7-step verified build plan in `task.md` (`chessops` + `@lichess-org/chessground` GPL-3.0, GitHub Pages, `nostr-tools` multi-relay WSS transport, exact Chess.com in-place promotion, clocks + per-move time bars, per-player remaining-moves counter, sound effects, replay scrubbing, mutual takeback/draw/rematch).
- 2026-12-29: Completed Steps 3 through 6 end-to-end. Passed 24/24 Vitest tests (including Python oracle differential verification across 40 randomized games, 100+ Chess960 castling layouts vs `chessops`, and live Nostr WSS sync). Completed 3 live two-tab browser verification rounds against `ref/chesscom-ui-ref.png`, fixing 200ms clock-tick DOM thrash, detached Chessground redraw, coordinate contrast, rim underlay z-order, inner 6x6 coordinates, and WebSocket close guards. Production build clean (`dist/`; 204.9 kB JS / 61.4 kB CSS). Local `git` repo initialized and staged; ready to commit and deploy to GitHub Pages once git author identity and push confirmation are given.
- 2026-12-29: Completed independent adversarial audit of engine, protocol, security, clocks, UI, and CI (18 findings across P0/P1/P2) and resolved all findings: strict `parseWireMessage` runtime schema validation, seated-peer `sync_state` + `hostConfirmed` anti-hijack guard, mover-only bounded clock sync, two-guest host-seat-steal fix, move-1 clock fairness (`ply >= 2` & both seated), opponent 1500ms timeout grace + `stateRev` deterministic tie-breaker, ply-tagged draw/takeback offers, `sessionStorage` snapshot isolation, `Relay({ enablePing: true })` + `AbortController` + `alreadyHaveEvent` + TTL `pendingSends` + microtask close ordering, `g1g1` null-move castling rejection, `captured=false` on castling, FIDE timeout vs insufficient material draw, `sanitizeEpSquare`, real-capture-only material icons, PGN header escaping + `[Variant "Chess960"]` + single-token in-place SAN (`b2=Q,Qxe2`), `z-index` stacking fix for dragged pieces above the 6x6 void, live `Chessnut`/`CBurnett` piece-set sync across all icons, Web Audio autoplay guard, clipboard fallback, Lobby clamping, and deterministic offline CI tests (live Nostr gated behind `RUN_LIVE_NOSTR=1`). Verified 25/25 offline + 26/26 live tests, 188 kB JS / 61.7 kB CSS production build, and Round 4 live browser check.
- 2026-12-30: Audited the user's `Every play` reference HTML and rebuilt the UI as a true `Every play` x Chess.com hybrid (`Fixture` 600 display, `ATF Book` 400 body, `ATF Demi` 600 tabular figures/labels; monochrome ink on `#302e2b`/`#262522` charcoal with colour strictly for board and game state; difference-mode `.inv` slabs; credits-style Lobby settings with single-row Clock toggles; controls-as-words; fixed-position `same seed #N | new seed` rematch toggle row; hover-only red trap rim; flat solid `#1b1a18` post-drop void; centered GPL-3.0 Neo-Staunton SVGs; `0.0px` piece/highlight alignment; `0` scrollbars at `1280x800`). Installed `pbakaus/impeccable` (`engine 0.1.57`, offline) and `vercel-labs/web-design-guidelines` globally; passed `impeccable detect` (`0` findings), `30/30` live Vitest tests, and live 2-tab browser verification across Lobby, Game Room, and fixed-position Rematch counter-offers. Published to public GitHub Pages repo.
