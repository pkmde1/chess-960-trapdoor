# AGENTS.md: chess-960-trapdoor

Project-specific facts for `Downloads/Projects/chess-960-trapdoor`. Shared rules (`Downloads/Projects/setup/AGENTS.md`) load globally via `migrated-settings`. Full spec and build state: `task.md`. Rules research and survey log: `research.md`. Visual target: `ref/chesscom-ui-ref.png`.

## Commands
- On Windows PowerShell, `npm.ps1` is blocked by ExecutionPolicy; always call `npm.cmd` (or `npx.cmd`).
- Install dependencies: `npm.cmd install`
- Dev server: `npm.cmd run dev`
- Typecheck: `npm.cmd run typecheck`
- Unit tests: `npm.cmd test`
- Production build: `npm.cmd run build`
- Python oracle differential check: `%LOCALAPPDATA%\Python\pythoncore-3.14-64\python.exe tests\oracle\test_trapdoor.py`

## Architecture & constraints
- Licence: GPL-3.0-or-later (`chessops`, `chessground`, and original `src/assets/pieces/neo/` SVGs are GPL-3.0; `nostr-tools` is Unlicense; `tests/oracle/` is MIT from `IchNukeDichWeg/trapdoor-chess`; personal-use webfonts in `src/assets/fonts/` are excluded from GPL-3.0 per `THIRD_PARTY_NOTICES.md`). Keep `LICENSE` and `THIRD_PARTY_NOTICES.md` accurate.
- Pure engine boundary: `src/engine/` must have zero DOM or network dependencies so `vitest` and differential tests run headless in Node.
- Trap Door parity: match Chess.com's verified 18-case rules (`research.md`), including move-`N` drop after Black's move `N`, king-fall evaluated before mate, 8x8 legality on move `N`, 6x6 mate/stalemate post-drop, and rank 7/2 in-place promotion + move on the same turn (including direct king capture).
- Transport boundary: all networking stays behind `RoomTransport` in `src/net/transport.ts` so public Nostr WSS relays can be swapped for Cloudflare Workers `partyserver` without touching engine or UI code.
- GitHub account safety: never create or push remote repositories without explicit user confirmation.
