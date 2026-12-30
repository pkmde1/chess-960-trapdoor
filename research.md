# research.md: chess-960-trapdoor

Compiled 2026-12-29. Covers Chess.com's Trap Door Chess specification, FIDE Chess960 rules and hybrid interactions, and the full-tier software survey.

## 1. Chess.com Trap Door Chess specification

Trap Door Chess launched on Chess.com (`chess.com/variants/trap-door`) in collaboration with Prime Video's *Beast Games* (Season 3). Chess.com's internal variant rule string on its analysis board is `prm/p8$qrbn snk/12` (standard pawn promotion plus Shrinking Board at move 12). Note: the older "Trapdoor Chess" listed on `chessvariants.org` is a different game.

The 18 behavioral rules below were empirically tested on Chess.com's Trap Door analysis board on 2026-12-17 and 2026-12-23 and encoded in the MIT-licensed Python test suite `IchNukeDichWeg/trapdoor-chess` (`docs/rules.md`, `oracle/trapdoor.py`, `oracle/test_trapdoor.py`):

| # | Mechanic | Chess.com behavior |
|---|---|---|
| 1 | Drop trigger | Fires immediately after Black completes move 12 (tied to FEN fullmove 12 -> 13; 24 plies from a standard start). |
| 2 | Dropped squares | All 28 outer-ring squares vanish (files `a`/`h`, ranks `1`/`8`), leaving the 36-square 6x6 board `b2` to `g7` (`0x007E7E7E7E7E7E00`). |
| 3 | Both kings on rim | Immediate draw ("Kings exploded"). |
| 4 | One king on rim | That side loses ("King exploded"), even if it was their own move (e.g. `12.Ke2 d5` -> `1-0`). |
| 5 | Move-12 mate vs own king falling | King drop is evaluated BEFORE checkmate. If Black mates White on move 12 while Black's king is on the rim, Black loses (`1-0`). |
| 6 | Mate judged on 6x6 | Checkmate after move 12 is evaluated on the surviving 6x6 board. An 8x8 mate whose guard falls off the rim becomes only a check. |
| 7 | Drop creates stalemate | Draw. |
| 8 | Legality of Black's 12th move | Standard 8x8 legality. Black may not ignore a check from a rim piece that is about to fall. |
| 9 | Post-drop promotion | Mandatory promotion to Q/R/B/N when reaching the new last rank (rank 7 for White, rank 2 for Black). |
| 10 | Pawn already on rank 7 (White) or rank 2 (Black) at drop | Stays as a pawn until its owner chooses on a later turn to promote it IN PLACE (`c7=Q`), and the newly promoted piece MUST then make that turn's move (`c7=Q`, `Qc3`, UCI `c7c7qc7c3`). No other piece may move on that turn. Never forced on the immediate turn. |
| 11 | Post-drop double pawn step | Still legal from rank 2 (White) and rank 7 (Black), e.g. `13.d2-d4`. |
| 12 | En passant across the drop | Legal (`12...d7-d5`, rim drops, `13.exd6`). A rim e.p. target (e.g. `12...a7-a5`) is cleared by the drop. |
| 13 | Castling | Legal before the drop; impossible after it because rank 1 and rank 8 vanish. |
| 14 | Threefold repetition | Draw. Countdown is excluded from the repetition key; start position counts as occurrence 1. |
| 15 | Max in-place promotions per turn | One, because the promoted piece consumes the turn's move. |
| 16 | In-place promotion attacking enemy king | On Chess.com, the newly promoted piece may capture the enemy king immediately ("King captured", instant win), provided the mover's own king is not left in check. |
| 17 | In-place promotion while in check | Legal only if the newly promoted piece's move resolves the check. |
| 18 | Mate/stalemate with in-place promotion | Legal in-place promotions count as legal responses/moves when testing checkmate and stalemate. |

Unverified on Chess.com's analysis board (does not adjudicate them): insufficient material draws (e.g. K vs K), whether the drop resets the 50-move halfmove clock (at most 24 at drop), and pre-drop vs post-drop repetition equality.

## 2. FIDE Chess960 rules and Trap Door hybrid interactions

### Core Chess960 rules
- **960 starting positions (IDs 0 to 959, Scharnagl numbering):** White's back rank has bishops on opposite-colored squares, king strictly between the two rooks, and pawns on rank 2; Black mirrors White on ranks 8 and 7. Standard chess is position #518.
- **Castling destinations:** Identical to standard chess. Kingside (`O-O`, h-side rook) puts King on `g1`/`g8` and Rook on `f1`/`f8`. Queenside (`O-O-O`, a-side rook) puts King on `c1`/`c8` and Rook on `d1`/`d8`.
- **Castling legality:** Neither king nor chosen rook has moved; all squares between king start/end and rook start/end are vacant (ignoring the castling king and rook themselves); king is not in check, does not pass through an attacked square, and does not land in check (the rook may cross an attacked square). Either piece may stay on its starting square or swap squares.
- **Input and notation:** Standard UI input is dragging the king onto the castling rook (`chessops` + `chessground` with `{ chess960: true }`). State serialization uses Shredder-FEN (file letters `A-H`/`a-h` for rooks with castling rights) or X-FEN.

### Strategic and rule interactions in the hybrid
1. **Castling stays rank 1/8 only:** All Chess960 kings and rooks start on ranks 1 and 8, so castling rights still clear automatically at the move-12 drop.
2. **Rooks are no longer always trapped in corners:** In standard Trap Door Chess, both rooks start on `a1`/`h1` and need at least 2 moves to escape the rim. In Chess960, rooks frequently start on `b` through `g` (1 move to escape).
3. **Castling becomes tactically useful:** When a rook starts on `a1` or `h1`, Chess960 castling can swing a corner rook directly to `d1` or `f1` in one move while keeping the king on `c1`/`g1` (1 move from rank 2), saving a tempo compared to moving the rook horizontally then vertically.
4. **Edge-case design decisions for our spec:**
   - **Rule 10/16 (in-place promotion + king capture):** Chess.com's engine allows a pawn stranded on rank 7/2 to promote in place and move on the same turn, including capturing the enemy king if the new piece attacks it. We should decide whether to match Chess.com 100% verbatim or use a cleaner variant rule (for example, auto-promoting rank 7/2 pawns at the drop, or matching Chess.com except forbidding direct king capture if check wasn't already present).
   - **Shrinking rule options:** Default `snk/12` (Chess.com parity), optionally configurable drop turn (e.g. move 10, 12, 15) in room creation.

## 3. Full-tier technology survey (2026-12-29)

### Channels checked
- `gh` CLI (authenticated, read-only): repo search, code/issue search, and recursive tree inspection across 14 containers.
- `search_web`: Chess.com variants/docs, Lichess API/variants, PyChess/Fairy-Stockfish, browser chess libraries, WebRTC/WSS relays, Claude Artifacts storage/CSP docs, PartyKit shutdown notice.
- `search_marketplace`: Antigravity Marketplace (`chess`, `game`, `multiplayer` -> 0 chess entries; 4 3D/game-engine plugins: Unity, Tripo 3D, Meshy, Wixel).
- Fresh reviewer: read-only `research` subagent (`Model: inherit`) given only the user question and candidate table; all 5 findings verified at primary sources.

### Containers inspected internally (`gh api git/trees/HEAD?recursive=1`)
1. `IchNukeDichWeg/trapdoor-chess` (rules, oracle, C engine, local web UI)
2. `The-Hornswoggling-Bandit/trapdoor-chess` (Stockfish 16 patch + WASM site)
3. `spidychoipro/chess-variants-lab` (static JS variants + `docs/fairy-stockfish.md`)
4. `Spentine/Fairy-Stockfish-Trap-Door` (commit `f1e86d6`: 9 C++ files needed for `shrinkPly`)
5. `pychess/pychess-variants` (variant list, `*960` files; no trapdoor/shrink)
6. `fairy-stockfish/Fairy-Stockfish` (`variants.ini`, `variant.cpp`; no dynamic mid-game shrink)
7. `lichess-org/scalachess` (10 built-in variant `.scala` files; fixed set)
8. `niklasf/chessops` (`src/chess.ts`, `src/compat.ts`, `src/variant.ts`; native 960 + `chessgroundDests`)
9. `lichess-org/chessground` (`src/` tree; headless 8x8 board)
10. `gbtami/chessgroundx` (`src/` tree; arbitrary board dimensions up to 16x16)
11. `jhlywa/chess.js` (tree + issues #122 open for 960, #536 closed for custom board sizes)
12. `yagu0/vchess` (1,979 files, 202 variant files including `Chess960.js`; no trapdoor/shrink)
13. `dmotz/trystero` (`packages/`: core, firebase, mqtt, nostr, supabase, torrent, trystero, ws-relay)
14. `abhineet97/webrtc-chess` (WebRTC chess reference repo)

### Reconciled candidate table

| Candidate | Category | Maintenance / Adoption | Licence | Fit / Notes | Data leaves machine |
|---|---|---|---|---|---|
| Chess.com Variants (`trap-door`, `custom`) | Hosted platform | Active, commercial | Proprietary | Official Trap Door (`prm/p8$qrbn snk/12`) and Chess960 exist separately; requires Chess.com accounts. Live logged-in check needed on whether `custom` allows both toggles together. | Yes (Chess.com) |
| Lichess (`lila` / `scalachess`) | Hosted platform | 19.2k / 792 stars, pushed 2026-12-29 | AGPL-3.0 / MIT | Native Chess960, but fixed built-in variant list only; no custom variants or shrinking board via API or alt frontend. | Yes (Lichess) |
| PyChess + Fairy-Stockfish | Hosted variant platform | 330 / 968 stars, pushed 2026-12-29 | AGPL-3.0 / GPL-3.0 | Supports `*960` and `variants.ini`, but upstream Fairy-Stockfish cannot express mid-game shrinking boards (`Spentine/Fairy-Stockfish-Trap-Door` required 9 C++ edits). | Yes (PyChess) |
| vchess.club (`yagu0/vchess`) | Hosted variant platform | 20 stars, pushed 2023-09-22 | ISC | 202 variant files including `Chess960.js`; no trapdoor or shrinking-board variant. | Yes |
| Chessperiment / CustomChess / Chess Remix | Hosted variant sandboxes | Active web/mobile apps | Proprietary / OSS | Custom piece/board sandboxes; not verified for move-12 shrink + in-place rank 7/2 promotion + FIDE Chess960 castling. | Yes |
| PlayingCards.io | Generic virtual tabletop | Active, free | Proprietary | Zero-account room links for manual playtesting, but enforces zero chess rules. | Yes |
| `IchNukeDichWeg/trapdoor-chess` | Engine + Python oracle + local web UI | 1 star, pushed 2026-12-29 | MIT | Best rules oracle and 18-case test suite; standard start only, no Chess960, no remote 2P. | Local |
| `spidychoipro/chess-variants-lab` | Static browser JS app | 0 stars, pushed 2026-12-18 | None | Browser Trap Door vs JS AI or local 2P; no Chess960, no remote 2P, no licence. | Local |
| `The-Hornswoggling-Bandit/trapdoor-chess` | Stockfish 16 WASM site | 0 stars, pushed 2026-12-21 | GPL-3.0 | Single-player vs ~40 MB NNUE WASM (untested WASM build); no Chess960, no remote 2P. | Static |
| `Spentine/Fairy-Stockfish-Trap-Door` (+ `ffish.wasm`) | C++ variant engine fork | 0 stars, pushed 2026-12-17 | GPL-3.0 | Adds `shrinkPly = 24`; compiling to WASM is heavy and lacks Chess.com's verified in-place promotion rule. | Local / WASM |
| `niklasf/chessops` | TS/JS rules library (Lichess) | 181 stars, pushed 2026-12-02 | GPL-3.0 | Bitboards, native Chess960, Shredder/X-FEN, SAN/UCI/PGN, `chessgroundDests({ chess960: true })`. Best base for a thin Trap Door layer. | Local |
| `jhlywa/chess.js` | TS/JS rules library | 4,504 stars, pushed 2026-08-11 | BSD-2-Clause | Standard 8x8 only; Chess960 issue #122 still open (2026-01-14); custom board sizes closed. | Local |
| `yo35/kokopu` | TS/JS rules library | 35 stars, pushed 2026-12-06 | LGPL-3.0 | Native Chess960, X-FEN/Shredder-FEN, PGN; permissive-adjacent alternative to `chessops`. | Local |
| `shaack/chess.mjs` | ES6 rules fork (`chess.js` v0.13) | 3 stars, pushed 2026-10-01 | MIT | Lightweight ES6 with Chess960; smaller community and less bitboard/variant infrastructure than `chessops`. | Local |
| `lichess-org/chessground` | Headless board UI (Lichess) | 1,405 stars, pushed 2026-12-13 | GPL-3.0 | Zero built-in rules, drag/click/arrows/premove/anim, native `chessops` pairing. 8x8 grid lets rim squares visually collapse while keeping `b2` to `g7` coordinates. | Local |
| `gbtami/chessgroundx` | Board UI fork | 46 stars, pushed 2026-10-19 | GPL-3.0 | Arbitrary dimensions up to 16x16; needed only if shrinking the rendered grid to 6x6 rather than masking the rim. | Local |
| `shaack/cm-chessboard` | SVG ES6 board UI | 314 stars, pushed 2026-11-19 | MIT (code) | Zero-dep SVG board; best non-GPL alternative (bundled piece SVGs carry CC BY-SA / CC BY-NC-SA). | Local |
| `oakmac/chessboard2` / `chessboard-element` / `react-chessboard` | Board UIs | 116 / 124 / 551 stars | ISC / MIT / MIT | Older (`chessboard2`, 2024) or React-coupled (`react-chessboard`); weaker fit for custom rim overlays than `chessground` or `cm-chessboard`. | Local |
| Direct public WSS relays (`nbd-wtf/nostr-tools`, `mqttjs/MQTT.js`) | Zero-backend 2P transport | 859 / 9,140 stars, pushed 2026-12 | Unlicense / MIT | Port-443 WebSockets for ~50-byte move payloads from static HTML; zero server/accounts and avoids WebRTC NAT/TURN failures. | Move payloads over public relay |
| `dmotz/trystero` | Serverless WebRTC P2P | 2,919 stars, pushed 2026-12-29 | MIT | Zero-backend signaling (Nostr/MQTT/Torrent) + E2E encrypted WebRTC data channel; ~10 to 15% of strict corporate/CGNAT networks need TURN. | Signaling public, moves P2P |
| `peers/peerjs` | WebRTC P2P wrapper | 13,538 stars, pushed 2026-02-27 | MIT | Free PeerServer cloud signaling; same WebRTC NAT/TURN tradeoff as Trystero. | Signaling cloud, moves P2P |
| `partyserver` (`cloudflare/partykit`) | Cloudflare Worker + Durable Object | 1,339 stars, pushed 2026-08-03 | ISC | Replaces hosted `*.partykit.dev` (shut down 2026-10-23). 100% firewall-safe WebSockets + authoritative clock/reconnect; requires deploying a Worker on a Cloudflare account. | Yes (Cloudflare) |
| Playroom Kit (`playroomkit`) | Managed multiplayer SDK | Commercial | Proprietary | Single CDN script + shareable room URL + `{ turnBased: true }`; free up to 10 DAU, third-party SaaS dependency. | Yes (Playroom) |
| `boardgameio/boardgame.io` | Turn-based game framework | 12,520 stars, pushed 2026-10-30 | MIT | Overkill for 2P chess; remote multiplayer requires hosting a Node server. | Yes |
| Claude Artifacts (`window.storage` `shared: true`) | Sandboxed artifact host | Commercial | Proprietary | Supports cross-user turn-based state via polling a shared ~20 MB KV pool (no WebSockets/WebRTC due to CSP). Requires paid Claude plan to publish, Claude accounts for viewers, first-time storage prompt, and turn-keyed writes (no atomic CAS). | Yes (Anthropic) |
| GitHub Pages / Cloudflare Pages (+ `vite-plugin-singlefile`) | Static hosting | Standard web | Free tier / MIT | Artifact-like single shareable URL, zero accounts for players, full WebSocket/WebRTC access. | Static assets only |

### Unchecked items
- Live logged-in check of `chess.com/variants/custom` (`Edit rules`) to confirm whether `snk/12` (Shrinking Board) and `Chess960` can be toggled simultaneously.
- Direct hands-on test of `chessperiment.app`, `customchess.io`, and `Chess Remix` rule editors (no public docs confirming move-12 rim shrink + Chess960 castling).

### Pre-mortem
- **Risk 1 (missed zero-code platform):** `chess.com/variants/custom` might already allow combining `snk/12` + Chess960 for logged-in users. Checked via web search; docs confirm `Edit rules` merges modifiers, but public docs do not list `snk/12` + `960` together. Flagged for a 60-second manual check before building.
- **Risk 2 (stale assumption on Claude Artifacts / PartyKit):** Initial pass assumed Claude Artifacts blocked all remote multiplayer and that hosted `partykit.dev` was still live. Fresh reviewer caught both: Claude Artifacts supports shared KV polling via `window.storage` (`shared: true`), and hosted `partykit.dev` shut down 2026-10-23 in favor of `partyserver` on Cloudflare Workers. Both verified at primary sources.
- **Risk 3 (WebRTC NAT reliability):** Public-signaling WebRTC (`trystero`/`peerjs`) fails on ~10 to 15% of strict corporate/CGNAT networks without a TURN server. Fresh reviewer identified direct public WSS relays (`nostr-tools` / `mqtt.js`) over port 443 as a zero-backend alternative better suited to ~50-byte turn-based chess moves, with `partyserver` on Cloudflare Workers as the authoritative fallback.

## 5. Full-tier survey: anti-"vibe-coded" UI skills and linters (2026-12-30)

- **Need & constraints:** Prevent AI-generated UI tells (rounded pill buttons, excessive transparency/glassmorphism, overused default fonts, card-in-card nesting, tracked ALL-CAPS eyebrows, middot metadata chains, missing focus/reduced-motion/scrollbar theming) on Windows 11 + Google Antigravity (`SKILL.md` / native plugins), preferring maintained, permissively licensed, local-first options.
- **Routes checked:**
  1. Antigravity Marketplace (`search_marketplace`): returned `modern-web-guidance-plugin`, `mobbin`, `stitch`, `figma` (`0` dedicated standalone anti-slop skills).
  2. GitHub repo searches (`gh search repos` across 10 capability queries) and tree/file inspection inside top containers (`pbakaus/impeccable`, `miqdadbadjuber/anti-slop`, `Nutlope/hallmark`, `Leonxlnx/taste-skill`, `heydamir/unslop`, `emilkowalski/skills`, `vercel-labs/agent-skills`, `anthropics/skills`, `nextlevelbuilder/ui-ux-pro-max-skill`, `Dammyjay93/interface-design`, `plugin87/ux-ui-agent-skills`, `ibelick/ui-skills`, `addyosmani/agent-skills`, `VoltAgent/awesome-design-md`, `google-labs-code/design.md`, `dembrandt/dembrandt`).
  3. Web search (`search_web`, 4 queries including pre-mortem on setup friction, landing-page bias, telemetry, and Antigravity compatibility).
  4. Independent fresh coverage reviewer (`research` subagent, `Model: inherit`), whose 5 findings were verified directly via GitHub API on 2026-12-30.
- **Decision (Compose, pending user approval before any global install):**
  - Primary skill + deterministic mechanical checker: `pbakaus/impeccable` (Apache-2.0, `132,993` stars, native `.agent/skills/impeccable/` + `windows-x64` 63-rule detector binary; run with `IMPECCABLE_OFFLINE=1` / `IMPECCABLE_NO_UPDATE_CHECK=1` if zero outbound traffic is required) **or** `miqdadbadjuber/anti-slop` (MIT, `12,066` stars, native `.antigravity-plugin/plugin.json`, 7 modular skills, 100% local, zero telemetry, paired with `DESIGN.md`).
  - Mechanical craft & a11y floor supplement: `vercel-labs/agent-skills` (`web-design-guidelines`, bundled offline) and optionally `plugin87/ux-ui-agent-skills` (MIT, 52 local build-failing gates including `slop_tells.mjs`, `lint_taste.py`, `lint_hardcodes.py`, `axe_audit.mjs`, explicit Gemini/Antigravity init).
  - Reference-based `DESIGN.md` direction layer: `VoltAgent/awesome-design-md` / `google-labs-code/design.md` / `dembrandt/dembrandt` when starting new projects from a concrete visual direction.

## 6. Full-tier survey and primary-source audio audit (2026-12-30)

- **Need & constraints:** Rebuild 3 cohesive, loudness-matched sound packs (`Vanilla` default -> `Funk` -> `Acid House`, 10 cues each including separate `victory` and `defeat`) for a static `GPL-3.0-or-later` GitHub Pages browser chess app, zero external runtime CDNs, Safari/iOS/Chrome/Firefox compatible, using only GPL-3.0-compatible licenses (CC0-1.0, Unlicense, MIT, CC-BY-4.0, GPL-3.0).
- **Primary-source track audits (official 30 s Apple/iTunes previews auditioned directly in `scratch/track-audit/`):**
  - *Colin McRae Rally 2.0* (`Colin McRae Rally 2 Theme`, `FMV`, `Selection 1` by Jonathan Colling): 134 BPM sleek, clean, liquid 2000 UK acid house and breakbeat (bubbling high-resonance diode-ladder 303 with zero harsh fuzz distortion, glossy four-on-the-floor kick, ticking off-beat hi-hats, dry metallic rim-clicks, minimal glossy menu taps).
  - *Funky D* (Victor Wooten, Dennis Chambers, Bob Franceschini on *Trypnotyx*): ~128-130 BPM full-band 70s pocket funk in D minor/D7 (warm bouncy electric bass with ghost slaps, tight dry acoustic snare/rim/hi-hat pocket, punchy staccato saxophone and brass call-and-response stabs).
- **Routes checked:** Antigravity Marketplace (`search_marketplace`: 0 dedicated game-audio/SFX packs; returned `gemini-api`), GitHub repo search and recursive tree/license inspection across 18 audio containers (`lichess-org/lila`, `pychess/pychess`, `franciscoBSalgueiro/en-croissant`, `danigb/smplr`, `Tonejs/Tone.js`, `surikov/webaudiofont`, `gleitz/midi-js-soundfonts`, `tidalcycles/Dirt-Samples`, `tidalcycles/uzu-drumkit`, `matthewcieplak/er-99`, `midilab/jc303`, `RobinSchmidt/Open303`, `thedjinn/js303`, `sgossner/VCSL`, `sgossner/VSCO-2-CE`, `sfzinstruments/virtuosity_drums`, `sfzinstruments/karoryfer.black-and-blue-basses`, `spessasus/SpessaSynth`), web search (chess audio UX differentiation, Kenney CC0, SoundFont licenses, Open303 filter physics), and an independent read-only fresh reviewer (`research` subagent, `Model: inherit`).
- **Fresh reviewer catches verified at primary sources:**
  1. `lichess-org/lila` `standard`, `thud`, and `woodland` sounds fall under `COPYING.md` `## Exceptions (non-free)` and are excluded from AGPL-3.0 -> excluded.
  2. `midilab/jc303`'s `dfl_DiodeLadderFilter` is `AGPL-3.0-or-later` -> used upstream `RobinSchmidt/Open303` (`rosic_TeeBeeFilter`, `MIT`) instead.
  3. `FatBoy`/`MusyngKite` (`CC-BY-SA-3.0`) are not GPL-3.0 compatible, `GeneralUser GS` uses a custom non-OSI license, and `Dirt-Samples`/`drum-abuse-vol3` lack license files -> excluded.
  4. Added verified `CC0-1.0` acoustic libraries (`sgossner/VCSL`, `sgossner/VSCO-2-CE`, `sfzinstruments/karoryfer.black-and-blue-basses`, `sfzinstruments/virtuosity_drums`) and `Unlicense` `tidalcycles/uzu-drumkit`.
- **Decision (Compose):** Pre-mix 30 calibrated 32 kHz 16-bit mono PCM WAV cues (`906 KB` total across 3 packs, lazily fetched per pack) from verified `CC0-1.0` (`VCSL`, `VSCO-2-CE`, `karoryfer.black-and-blue-basses`), `Unlicense` (`uzu-drumkit`), and `MIT` (`RobinSchmidt/Open303` `rosic_TeeBeeFilter`), played via native Web Audio `AudioBufferSourceNode` with zero added npm dependencies and zero third-party runtime CDNs.
