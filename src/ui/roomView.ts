import type { Color, Role, SquareName } from 'chessops/types';
import { makeSquare, opposite } from 'chessops/util';
import { outcomeLabel, outcomeResultString, type MoveRecord } from '../engine/game';
import { formatTimeControl, formatTimeControlPgn } from '../net/protocol';
import {
  RoomController,
  type ClockTickView,
  type RoomEventNotification,
  type RoomStateView,
} from '../net/roomController';
import { BoardView, pieceIconHtml } from './boardView';
import { copyToClipboard } from './clipboard';
import { sound } from './sound';

const ICONS = {
  flip: `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" stroke-linejoin="miter"><path d="M7 16V4m0 0L3 8m4-4 4 4M17 8v12m0 0 4-4m-4 4-4-4"/></svg>`,
  soundOn: `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" stroke-linejoin="miter"><path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a9 9 0 0 1 0 14"/></svg>`,
  soundOff: `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" stroke-linejoin="miter"><path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="m22 9-6 6M16 9l6 6"/></svg>`,
  soundPack: `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="square" stroke-linejoin="miter"><path d="M4 15v-6M9 19V5M14 16V8M19 18V6"/></svg>`,
  pieces: `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" stroke-linejoin="miter"><path d="M6 20h12M7 17h10l-1-6 3-3-3-4-4 2-3-1 1 3-3 3 2 1-2 5z"/></svg>`,
  link: `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" stroke-linejoin="miter"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>`,
  edit: `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" stroke-linejoin="miter"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>`,
  first: `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="square" stroke-linejoin="miter"><path d="M6 5v14M18 6l-7 6 7 6"/></svg>`,
  prev: `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="square" stroke-linejoin="miter"><path d="m15 6-6 6 6 6"/></svg>`,
  next: `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="square" stroke-linejoin="miter"><path d="m9 6 6 6-6 6"/></svg>`,
  last: `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="square" stroke-linejoin="miter"><path d="M18 5v14M6 6l7 6-7 6"/></svg>`,
};

function formatClock(ms: number): string {
  const clamped = Math.max(0, ms);
  const totalSec = Math.floor(clamped / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (clamped < 20_000 && clamped > 0) {
    const tenths = Math.floor((clamped % 1000) / 100);
    return `${mins}:${String(secs).padStart(2, '0')}.${tenths}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function formatSpentSec(ms: number): string {
  const sec = ms / 1000;
  if (sec < 10) return sec.toFixed(1);
  return String(Math.round(sec));
}

export class RoomView {
  readonly element: HTMLElement;
  private readonly boardView: BoardView;
  private readonly topBar: HTMLElement;
  private readonly bottomBar: HTMLElement;
  private readonly headerVariantEl: HTMLElement;
  private readonly headerPlateEl: HTMLElement;
  private readonly headerSubEl: HTMLElement;
  private readonly bannerStack: HTMLElement;
  private readonly dynamicBannersEl: HTMLElement;
  private readonly gameoverBannerEl: HTMLElement;
  private readonly movesScroll: HTMLElement;
  private readonly actionsRow: HTMLElement;
  private readonly tbBtn: HTMLButtonElement;
  private readonly drawBtn: HTMLButtonElement;
  private readonly resignBtn: HTMLButtonElement;
  private readonly newRoomBtn: HTMLButtonElement;
  private readonly navFirstBtn: HTMLButtonElement;
  private readonly navPrevBtn: HTMLButtonElement;
  private readonly navNextBtn: HTMLButtonElement;
  private readonly navLastBtn: HTMLButtonElement;
  private readonly muteRailBtn: HTMLButtonElement;
  private readonly soundPackRailBtn: HTMLButtonElement;
  private readonly pieceRailBtn: HTMLButtonElement;

  // Persistent Game Over / Rematch controls so focus stays intact across offers/counters
  private readonly resultScoreEl: HTMLElement;
  private readonly resultReasonEl: HTMLElement;
  private readonly rematchWrapEl: HTMLElement;
  private readonly rematchPromptEl: HTMLElement;
  private readonly rematchNoteEl: HTMLElement;
  private readonly rematchGridEl: HTMLElement;
  private readonly rematchSameBtn: HTMLButtonElement;
  private readonly rematchNewBtn: HTMLButtonElement;
  private readonly rematchSubActsEl: HTMLElement;
  private readonly rematchDeclineBtn: HTMLButtonElement;

  // Cached move buttons keyed by ply (1..N) for zero-flicker scrubbing
  private readonly moveButtons = new Map<number, HTMLButtonElement>();

  private latestView: RoomStateView | null = null;
  private viewPly: number | null = null; // null = follow live ply
  private flipped = false;
  private confirmResign = false;
  private confirmResignTimer?: ReturnType<typeof setTimeout>;
  private confirmNewRoom = false;
  private confirmNewRoomTimer?: ReturnType<typeof setTimeout>;
  private readonly soundTimers = new Set<ReturnType<typeof setTimeout>>();
  private editingNameColor: Color | null = null;
  private lastPlayedPly = 0;
  private lastGameNumber = 1;
  private lastHeaderKey = '';
  private lastMovesStructureKey = '';
  private lastActiveMovePly = -1;
  private lastBoardKey = '';
  private lastDynamicBannersKey = '';
  private lastGameoverKey = '';
  private lastActionsKey = '';
  private lastPlayerBarsKey = '';
  private unsubState?: () => void;
  private unsubClock?: () => void;
  private unsubEvent?: () => void;
  private onKeyDownBound: (e: KeyboardEvent) => void;

  constructor(
    private readonly controller: RoomController,
    private readonly callbacks: {
      initialPieceSetLabel: string;
      onNewRoom: () => void;
      onToast: (msg: string, isDrop?: boolean) => void;
      onTogglePieceSet: () => string;
    },
  ) {
    this.element = document.createElement('div');
    this.element.className = 'room-shell';

    const skip = document.createElement('a');
    skip.className = 'skip';
    skip.href = '#main';
    skip.textContent = 'Skip to board';
    this.element.appendChild(skip);

    // Left column (<main> landmark): top bar, board + rail, bottom bar
    const boardCol = document.createElement('main');
    boardCol.className = 'board-column';
    boardCol.id = 'main';
    boardCol.tabIndex = -1;
    this.element.appendChild(boardCol);

    this.topBar = document.createElement('div');
    this.topBar.className = 'player-bar';
    boardCol.appendChild(this.topBar);

    const boardWithRail = document.createElement('div');
    boardWithRail.className = 'board-with-rail';
    boardCol.appendChild(boardWithRail);

    // Bind dimensionTarget to .room-shell so both player bars AND mobile sidebar match exact snapped board width
    this.boardView = new BoardView({
      dimensionTarget: this.element,
      onMove: (uci) => {
        try {
          this.viewPly = null;
          this.controller.playLocalMove(uci);
        } catch (err) {
          this.callbacks.onToast(err instanceof Error ? err.message : 'Illegal move');
          this.lastBoardKey = '';
          if (this.latestView) this.renderBoard(this.latestView);
        }
      },
    });
    boardWithRail.appendChild(this.boardView.element);

    // Side rail icon buttons
    const rail = document.createElement('div');
    rail.className = 'board-rail';

    const flipBtn = this.makeRailBtn(ICONS.flip, 'Flip board (F)', () => {
      this.flipped = !this.flipped;
      if (this.latestView) this.renderAll(this.latestView);
    });
    const initMuted = sound.isMuted();
    this.muteRailBtn = this.makeRailBtn(
      initMuted ? ICONS.soundOff : ICONS.soundOn,
      initMuted ? 'Unmute sound' : 'Mute sound',
      () => {
        const muted = sound.toggleMute();
        this.muteRailBtn.innerHTML = muted ? ICONS.soundOff : ICONS.soundOn;
        const label = muted ? 'Unmute sound' : 'Mute sound';
        this.muteRailBtn.title = label;
        this.muteRailBtn.setAttribute('aria-label', label);
        this.muteRailBtn.setAttribute('aria-pressed', String(muted));
      },
    );
    this.muteRailBtn.setAttribute('aria-pressed', String(initMuted));

    this.soundPackRailBtn = this.makeRailBtn(
      ICONS.soundPack,
      `Sound pack: ${sound.getPackLabel()} (click to switch)`,
      () => {
        sound.cyclePack();
        const label = sound.getPackLabel();
        const tip = `Sound pack: ${label} (click to switch)`;
        this.soundPackRailBtn.title = tip;
        this.soundPackRailBtn.setAttribute('aria-label', tip);
        this.callbacks.onToast(`Sound: ${label}`);
      },
    );
    this.pieceRailBtn = this.makeRailBtn(
      ICONS.pieces,
      `Piece style: ${this.callbacks.initialPieceSetLabel} (click to switch)`,
      () => {
        const nextSet = this.callbacks.onTogglePieceSet();
        const tip = `Piece style: ${nextSet} (click to switch)`;
        this.pieceRailBtn.title = tip;
        this.pieceRailBtn.setAttribute('aria-label', tip);
        this.callbacks.onToast(`Piece set: ${nextSet}`);
      },
    );
    const copyLinkRailBtn = this.makeRailBtn(ICONS.link, 'Copy invite link', () => this.copyInviteLink());

    rail.append(flipBtn, this.muteRailBtn, this.soundPackRailBtn, this.pieceRailBtn, copyLinkRailBtn);
    boardWithRail.appendChild(rail);

    this.bottomBar = document.createElement('div');
    this.bottomBar.className = 'player-bar';
    boardCol.appendChild(this.bottomBar);

    // Right sidebar
    const sidebar = document.createElement('aside');
    sidebar.className = 'sidebar';
    sidebar.setAttribute('aria-label', 'Game controls and moves');
    this.element.appendChild(sidebar);

    const header = document.createElement('div');
    header.className = 'sidebar-header';
    header.innerHTML = `
      <div class="header-top">
        <h1 class="variant-title" translate="no"></h1>
        <span class="plate"></span>
      </div>
      <div class="header-sub"></div>
    `;
    this.headerVariantEl = header.querySelector('.variant-title')!;
    this.headerPlateEl = header.querySelector('.plate')!;
    this.headerSubEl = header.querySelector('.header-sub')!;
    sidebar.appendChild(header);

    this.bannerStack = document.createElement('div');
    this.bannerStack.className = 'banner-stack';
    this.dynamicBannersEl = document.createElement('div');
    this.dynamicBannersEl.className = 'banner-dynamic';
    this.bannerStack.appendChild(this.dynamicBannersEl);

    // Persistent Game Over + Fixed-Position Rematch DOM (never torn down across offers/counters)
    this.gameoverBannerEl = document.createElement('div');
    this.gameoverBannerEl.className = 'banner gameover';
    this.gameoverBannerEl.setAttribute('role', 'status');
    this.gameoverBannerEl.setAttribute('aria-live', 'polite');
    this.gameoverBannerEl.hidden = true;
    this.gameoverBannerEl.innerHTML = `
      <div class="result-head">
        <span class="result-score"></span>
        <span class="result-reason"></span>
      </div>
    `;
    this.resultScoreEl = this.gameoverBannerEl.querySelector('.result-score')!;
    this.resultReasonEl = this.gameoverBannerEl.querySelector('.result-reason')!;

    this.rematchWrapEl = document.createElement('div');
    this.rematchWrapEl.className = 'rematch-block';

    const rematchHead = document.createElement('div');
    rematchHead.className = 'rematch-head';
    this.rematchPromptEl = document.createElement('span');
    this.rematchPromptEl.className = 'rematch-prompt';
    this.rematchNoteEl = document.createElement('span');
    this.rematchNoteEl.className = 'rematch-note';
    this.rematchNoteEl.textContent = 'colors swap';
    rematchHead.append(this.rematchPromptEl, this.rematchNoteEl);
    this.rematchWrapEl.appendChild(rematchHead);

    this.rematchGridEl = document.createElement('div');
    this.rematchGridEl.className = 'rematch-grid';
    this.rematchGridEl.setAttribute('role', 'group');
    this.rematchGridEl.setAttribute('aria-label', 'Rematch choice');

    this.rematchSameBtn = document.createElement('button');
    this.rematchSameBtn.type = 'button';
    this.rematchSameBtn.className = 'rematch-btn';
    this.rematchSameBtn.addEventListener('click', () => {
      const v = this.latestView;
      if (!v || !v.myColor) return;
      if (v.pendingRematch && v.pendingRematch.from !== v.myColor && (!v.rules.chess960 || v.pendingRematch.mode === 'same')) {
        this.controller.respondRematch(true);
      } else {
        this.controller.offerRematch('same');
      }
    });

    this.rematchNewBtn = document.createElement('button');
    this.rematchNewBtn.type = 'button';
    this.rematchNewBtn.className = 'rematch-btn';
    this.rematchNewBtn.addEventListener('click', () => {
      const v = this.latestView;
      if (!v || !v.myColor) return;
      if (v.pendingRematch && v.pendingRematch.from !== v.myColor && v.pendingRematch.mode === 'new') {
        this.controller.respondRematch(true);
      } else {
        this.controller.offerRematch('new');
      }
    });

    this.rematchGridEl.append(this.rematchSameBtn, this.rematchNewBtn);
    this.rematchWrapEl.appendChild(this.rematchGridEl);

    this.rematchSubActsEl = document.createElement('div');
    this.rematchSubActsEl.className = 'rematch-sub-acts';
    this.rematchDeclineBtn = document.createElement('button');
    this.rematchDeclineBtn.type = 'button';
    this.rematchDeclineBtn.className = 'act';
    this.rematchDeclineBtn.textContent = 'decline';
    this.rematchDeclineBtn.addEventListener('click', () => this.controller.respondRematch(false));
    this.rematchSubActsEl.appendChild(this.rematchDeclineBtn);
    this.rematchWrapEl.appendChild(this.rematchSubActsEl);

    this.gameoverBannerEl.appendChild(this.rematchWrapEl);
    this.bannerStack.appendChild(this.gameoverBannerEl);
    sidebar.appendChild(this.bannerStack);

    this.movesScroll = document.createElement('div');
    this.movesScroll.className = 'moves-scroll';
    sidebar.appendChild(this.movesScroll);

    // Persistent piped word actions (preserves keyboard focus across resign -> confirm resign?)
    this.actionsRow = document.createElement('div');
    this.actionsRow.className = 'sidebar-actions act-pipes';
    this.tbBtn = document.createElement('button');
    this.tbBtn.type = 'button';
    this.tbBtn.className = 'act';
    this.tbBtn.textContent = 'takeback';
    this.tbBtn.addEventListener('click', () => this.controller.offerTakeback());

    this.drawBtn = document.createElement('button');
    this.drawBtn.type = 'button';
    this.drawBtn.className = 'act';
    this.drawBtn.textContent = 'offer draw';
    this.drawBtn.addEventListener('click', () => this.controller.offerDraw());

    this.resignBtn = document.createElement('button');
    this.resignBtn.type = 'button';
    this.resignBtn.className = 'act';
    this.resignBtn.textContent = 'resign';
    this.resignBtn.addEventListener('click', () => {
      if (!this.confirmResign) {
        this.confirmResign = true;
        clearTimeout(this.confirmResignTimer);
        this.confirmResignTimer = setTimeout(() => {
          this.confirmResign = false;
          if (this.latestView) this.renderActions(this.latestView);
        }, 4000);
        if (this.latestView) this.renderActions(this.latestView);
      } else {
        this.confirmResign = false;
        clearTimeout(this.confirmResignTimer);
        this.controller.resign();
      }
    });
    this.actionsRow.append(this.tbBtn, this.drawBtn, this.resignBtn);
    sidebar.appendChild(this.actionsRow);

    // Bottom toolbar (piped lowercase words: fen | pgn | new room  +  |< < > >|)
    const toolbar = document.createElement('div');
    toolbar.className = 'sidebar-toolbar';
    const leftGroup = document.createElement('div');
    leftGroup.className = 'toolbar-group act-pipes';

    const fenBtn = document.createElement('button');
    fenBtn.type = 'button';
    fenBtn.className = 'act';
    fenBtn.textContent = 'fen';
    fenBtn.title = 'Copy current FEN';
    fenBtn.addEventListener('click', () => this.copyFen());

    const pgnBtn = document.createElement('button');
    pgnBtn.type = 'button';
    pgnBtn.className = 'act';
    pgnBtn.textContent = 'pgn';
    pgnBtn.title = 'Copy game PGN';
    pgnBtn.addEventListener('click', () => this.copyPgn());

    this.newRoomBtn = document.createElement('button');
    this.newRoomBtn.type = 'button';
    this.newRoomBtn.className = 'act';
    this.newRoomBtn.textContent = 'new room';
    this.newRoomBtn.addEventListener('click', () => {
      const v = this.latestView;
      const inProgress = Boolean(v && v.myColor && !v.game.isOver && v.game.ply > 0);
      if (inProgress && !this.confirmNewRoom) {
        this.confirmNewRoom = true;
        this.updateNewRoomButton();
        clearTimeout(this.confirmNewRoomTimer);
        this.confirmNewRoomTimer = setTimeout(() => {
          this.confirmNewRoom = false;
          this.updateNewRoomButton();
        }, 4000);
        return;
      }
      this.confirmNewRoom = false;
      clearTimeout(this.confirmNewRoomTimer);
      this.callbacks.onNewRoom();
    });

    leftGroup.append(fenBtn, pgnBtn, this.newRoomBtn);

    const navGroup = document.createElement('div');
    navGroup.className = 'toolbar-group nav-group';
    this.navFirstBtn = this.makeNavBtn(ICONS.first, 'First move (Home)', () => this.scrubTo(0));
    this.navPrevBtn = this.makeNavBtn(ICONS.prev, 'Previous move (Left)', () => this.stepScrub(-1));
    this.navNextBtn = this.makeNavBtn(ICONS.next, 'Next move (Right)', () => this.stepScrub(1));
    this.navLastBtn = this.makeNavBtn(ICONS.last, 'Latest move (End)', () => this.scrubTo(null));
    navGroup.append(this.navFirstBtn, this.navPrevBtn, this.navNextBtn, this.navLastBtn);

    toolbar.append(leftGroup, navGroup);
    sidebar.appendChild(toolbar);

    // CMR2-style help line: this screen's keys + source link
    const help = document.createElement('div');
    help.className = 'help';
    help.innerHTML =
      `<span class="help-keys"><kbd>←</kbd> <kbd>→</kbd> step <i></i> <kbd>home</kbd> <kbd>end</kbd> <i></i> <kbd>f</kbd> flip</span>` +
      `<a class="source-link" href="https://github.com/pkmde1/chess-960-trapdoor" target="_blank" rel="noopener noreferrer">source</a>`;
    sidebar.appendChild(help);

    this.onKeyDownBound = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        this.stepScrub(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        this.stepScrub(1);
      } else if (e.key === 'Home') {
        e.preventDefault();
        this.scrubTo(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        this.scrubTo(null);
      } else if (e.key === 'f' || e.key === 'F') {
        this.flipped = !this.flipped;
        if (this.latestView) this.renderAll(this.latestView);
      }
    };
    window.addEventListener('keydown', this.onKeyDownBound);

    this.unsubEvent = this.controller.onEvent((ev) => this.handleRoomEvent(ev));
    this.unsubState = this.controller.onState((view) => {
      if (view.gameNumber !== this.lastGameNumber) {
        this.lastGameNumber = view.gameNumber;
        this.viewPly = null;
        this.lastPlayedPly = view.game.ply;
        this.lastBoardKey = '';
        this.confirmResign = false;
        this.confirmNewRoom = false;
        this.updateNewRoomButton();
      } else if (view.game.ply !== this.lastPlayedPly) {
        this.viewPly = null;
        this.lastPlayedPly = view.game.ply;
      }
      if (view.game.isOver && this.confirmNewRoom) {
        this.confirmNewRoom = false;
        this.updateNewRoomButton();
      }
      this.latestView = view;
      this.renderAll(view);
    });
    this.unsubClock = this.controller.onClock((tick) => this.renderClockTick(tick));
  }

  private updateNewRoomButton(): void {
    this.newRoomBtn.textContent = this.confirmNewRoom ? 'leave game?' : 'new room';
    this.newRoomBtn.classList.toggle('danger', this.confirmNewRoom);
  }

  private scheduleSound(kind: Parameters<typeof sound.play>[0], delayMs: number): void {
    const id = setTimeout(() => {
      this.soundTimers.delete(id);
      sound.play(kind);
    }, delayMs);
    this.soundTimers.add(id);
  }

  private makeRailBtn(iconSvg: string, title: string, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'rail-btn';
    btn.innerHTML = iconSvg;
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.addEventListener('click', onClick);
    return btn;
  }

  private makeNavBtn(iconSvg: string, title: string, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'nav-btn';
    btn.innerHTML = iconSvg;
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.addEventListener('click', onClick);
    return btn;
  }

  private orientationFor(view: RoomStateView): Color {
    const base: Color = view.myColor ?? 'white';
    return this.flipped ? opposite(base) : base;
  }

  private activePly(view: RoomStateView): number {
    return this.viewPly === null ? view.game.ply : Math.max(0, Math.min(this.viewPly, view.game.ply));
  }

  private scrubTo(ply: number | null): void {
    if (!this.latestView) return;
    if (ply === null || ply >= this.latestView.game.ply) {
      this.viewPly = null;
    } else {
      this.viewPly = Math.max(0, ply);
    }
    this.renderAll(this.latestView);
  }

  private stepScrub(delta: number): void {
    if (!this.latestView) return;
    const cur = this.activePly(this.latestView);
    const next = Math.max(0, Math.min(this.latestView.game.ply, cur + delta));
    const prevPos = this.latestView.game.positionAt(cur);
    const nextPos = this.latestView.game.positionAt(next);
    this.viewPly = next === this.latestView.game.ply ? null : next;
    this.renderAll(this.latestView);

    if (delta > 0 && !prevPos.dropped && nextPos.dropped && nextPos.droppedPieces.length > 0) {
      this.boardView.triggerDropAnimation(nextPos.droppedPieces, this.orientationFor(this.latestView));
    }
  }

  private handleRoomEvent(ev: RoomEventNotification): void {
    if (ev.kind === 'drop') {
      // Stagger slightly after the triggering move sound so SFX/Funk cues never clip at t=0
      this.scheduleSound('drop', 110);
      const fellCount = ev.move?.droppedPieces.length ?? 0;
      const msg =
        fellCount > 0
          ? `Outer ring dropped! ${fellCount} piece${fellCount === 1 ? '' : 's'} fell into the abyss.`
          : 'Outer ring dropped! Game continues on 6x6.';
      this.callbacks.onToast(msg, true);
      if (this.latestView && ev.move?.droppedPieces.length) {
        this.boardView.triggerDropAnimation(ev.move.droppedPieces, this.orientationFor(this.latestView));
      }
      return;
    }

    if (ev.kind === 'move' && ev.move) {
      const stateAfter = this.controller.getStateView();
      const curPos = stateAfter.game.current;
      // Avoid playing both check stab and checkmate gameover chord simultaneously
      if (ev.move.isCheck && !stateAfter.game.isOver) sound.play('check');
      else if (ev.move.isPromotion) sound.play('promote');
      else if (ev.move.isCastle) sound.play('castle');
      else if (ev.move.captured) sound.play('capture');
      else sound.play('move');

      // Staggered warning pulse when 1 move remains before the drop
      if (curPos.rules.trapDoor && !curPos.dropped && curPos.countdownPlies === 2 && !stateAfter.game.isOver) {
        this.scheduleSound('drop_warning', 165);
      }
      return;
    }

    if (ev.kind === 'gameover') {
      const stateNow = this.controller.getStateView();
      const outcome = stateNow.game.outcome;
      const winner = outcome?.winner;
      const isDefeat = Boolean(
        !winner || (stateNow.myColor && winner && winner !== stateNow.myColor),
      );
      const endCue = isDefeat ? 'defeat' : 'victory';
      const justDropped = Boolean(
        ev.move &&
          (ev.move.droppedPieces.length > 0 ||
            (stateNow.rules.trapDoor &&
              ev.move.color === 'black' &&
              ev.move.fullmove === stateNow.rules.dropMove)),
      );
      if (justDropped) {
        this.scheduleSound(endCue, 480);
      } else if (ev.move) {
        this.scheduleSound(endCue, 210);
      } else {
        sound.play(endCue);
      }
      if (outcome) {
        this.callbacks.onToast(outcomeLabel(outcome));
      }
    } else if (ev.kind === 'offer') {
      sound.play('offer');
      if (ev.text) this.callbacks.onToast(ev.text);
    } else if (ev.kind === 'rematch') {
      sound.play('castle');
      this.confirmResign = false;
      this.callbacks.onToast('Rematch started! Colors swapped.');
    } else if (ev.kind === 'takeback') {
      sound.play('move');
      this.callbacks.onToast('Takeback accepted');
    } else if (ev.kind === 'peer_joined' && ev.text) {
      sound.play('offer');
      this.callbacks.onToast(ev.text);
    }
  }

  private renderAll(view: RoomStateView): void {
    this.renderHeader(view);
    this.renderPlayerBars(view);
    this.renderBoard(view);
    this.renderBanners(view);
    this.renderMoveList(view);
    this.renderActions(view);
    this.renderNavButtons(view);
  }

  private renderHeader(view: RoomStateView): void {
    const key = `${view.rules.chess960}:${view.chess960Id}:${view.rules.trapDoor}:${view.rules.dropMove}:${view.gameNumber}:${view.myColor ?? 's'}:${formatTimeControl(view.timeControl)}:${view.transportStatus.state}:${view.transportStatus.label}`;
    if (key === this.lastHeaderKey) return;
    this.lastHeaderKey = key;

    if (view.rules.chess960) {
      this.headerVariantEl.innerHTML = `<span>Chess960</span><span class="variant-seed">#${view.chess960Id}</span>`;
    } else {
      this.headerVariantEl.textContent = 'Standard chess';
    }
    this.headerPlateEl.textContent = view.rules.trapDoor ? `trap door ${view.rules.dropMove}` : '';
    this.headerPlateEl.hidden = !view.rules.trapDoor;
    this.headerPlateEl.title = view.rules.trapDoor ? `Outer ring drops after Black's move ${view.rules.dropMove}` : '';

    const st = view.transportStatus.state;
    const dotCls = st === 'connected' ? ' ok' : st === 'disconnected' ? ' err' : '';
    const seatText = view.myColor === null ? 'spectating' : `playing ${view.myColor}`;
    const tcText = formatTimeControl(view.timeControl).toLowerCase();
    this.headerSubEl.innerHTML =
      `<span class="header-sub-item">${this.escapeHtml(tcText)}</span>` +
      `<span class="header-sub-item">game ${view.gameNumber}</span>` +
      `<span class="header-sub-item">${seatText}</span>` +
      `<span class="header-sub-item relay-status"><span class="relay-dot${dotCls}" aria-hidden="true"></span>${this.escapeHtml(view.transportStatus.label.toLowerCase())}</span>`;
  }

  private renderPlayerBars(view: RoomStateView): void {
    const orientation = this.orientationFor(view);
    const topColor: Color = opposite(orientation);
    const bottomColor: Color = orientation;
    const ply = this.activePly(view);
    const pos = view.game.positionAt(ply);
    const mat = view.game.materialAt(ply);

    const barsKey = JSON.stringify({
      o: orientation,
      g: view.gameNumber,
      ply,
      wn: view.whiteName,
      bn: view.blackName,
      ws: Boolean(view.whiteId),
      bs: Boolean(view.blackId),
      me: view.myColor,
      turn: view.game.current.turn,
      over: view.game.outcome ?? null,
      rem: pos.remainingMoves,
      drop: pos.dropped,
      mat,
      tc: Boolean(view.timeControl),
      run: view.clockRunningFor,
      edit: this.editingNameColor,
    });
    if (barsKey === this.lastPlayerBarsKey) return;
    this.lastPlayerBarsKey = barsKey;

    // Clear external rim hover before replacing badge DOM so hover never sticks when a move arrives
    this.boardView.setExternalRimHover(false);

    if (this.editingNameColor !== topColor) {
      this.fillPlayerBar(this.topBar, topColor, view, pos.remainingMoves, mat);
    }
    if (this.editingNameColor !== bottomColor) {
      this.fillPlayerBar(this.bottomBar, bottomColor, view, pos.remainingMoves, mat);
    }
  }

  private fillPlayerBar(
    el: HTMLElement,
    color: Color,
    view: RoomStateView,
    rem: { white: number; black: number } | null,
    mat: { capturedByWhite: Role[]; capturedByBlack: Role[]; balance: number },
  ): void {
    const name = color === 'white' ? view.whiteName : view.blackName;
    const isMe = view.myColor === color;
    const seated = color === 'white' ? Boolean(view.whiteId) : Boolean(view.blackId);
    const captured = color === 'white' ? mat.capturedByWhite : mat.capturedByBlack;
    const oppColor = opposite(color);
    const adv = color === 'white' ? mat.balance : -mat.balance;

    let remHtml = '';
    if (rem) {
      const left = color === 'white' ? rem.white : rem.black;
      if (left === 0 && view.game.positionAt(this.activePly(view)).dropped) {
        remHtml = `<span class="td-moves-badge dropped"><span class="lab">board</span><span class="td-n">6x6</span></span>`;
      } else {
        const cls = left <= 1 ? ' critical' : left <= 3 ? ' warn' : '';
        remHtml = `<span class="td-moves-badge${cls}" title="${color === 'white' ? 'White' : 'Black'} has ${left} move${left === 1 ? '' : 's'} before the outer ring drops"><span class="lab">drop in</span><span class="td-n">${left}</span></span>`;
      }
    }

    const clockIconSvg = `<svg aria-hidden="true" class="clock-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" stroke-linejoin="miter"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`;

    let clockHtml = '';
    if (view.timeControl) {
      const ms = color === 'white' ? view.whiteMs : view.blackMs;
      const isTurn = !view.game.isOver && view.game.current.turn === color;
      const isLow = ms < 20_000 && view.clockRunningFor === color;
      clockHtml = `<div class="clock-box${isTurn ? ' active' : ''}${isLow ? ' low-time' : ''}" data-clock-color="${color}">${clockIconSvg}<span class="clock-val">${formatClock(ms)}</span></div>`;
    } else {
      const isTurn = !view.game.isOver && view.game.current.turn === color;
      let statusLabel = isTurn ? 'to move' : 'waiting';
      if (view.game.outcome) {
        if (!view.game.outcome.winner) statusLabel = 'draw';
        else statusLabel = view.game.outcome.winner === color ? 'won' : 'lost';
      }
      clockHtml = `<div class="clock-box status-box${isTurn ? ' active' : ''}" data-clock-color="${color}">${statusLabel}</div>`;
    }

    const capImgs = captured.map((r) => pieceIconHtml(oppColor, r, 'captured-piece')).join('');

    el.innerHTML = `
      <div class="player-meta">
        <div class="player-avatar ${color}" aria-hidden="true">${color === 'white' ? 'W' : 'B'}</div>
        <div class="player-info">
          <div class="player-name-row">
            <span class="player-name-text">${this.escapeHtml(seated ? name : `Waiting for ${color}…`)}</span>
            ${isMe ? `<span class="you-tag">you</span><button type="button" class="rename-btn" title="Edit your display name" aria-label="Edit display name">${ICONS.edit}</button>` : ''}
          </div>
          <div class="captured-row">
            ${capImgs}
            ${adv > 0 ? `<span class="mat-diff">+${adv}</span>` : ''}
          </div>
        </div>
      </div>
      <div class="player-right">
        ${remHtml}
        ${clockHtml}
      </div>
    `;

    const renameBtn = el.querySelector<HTMLButtonElement>('.rename-btn');
    if (renameBtn) {
      renameBtn.addEventListener('click', () => this.startInlineRename(el, color, name));
    }

    const remBadge = el.querySelector<HTMLElement>('.td-moves-badge:not(.dropped)');
    if (remBadge) {
      remBadge.addEventListener('mouseenter', () => this.boardView.setExternalRimHover(true));
      remBadge.addEventListener('mouseleave', () => this.boardView.setExternalRimHover(false));
    }
  }

  private startInlineRename(barEl: HTMLElement, color: Color, currentName: string): void {
    const nameRow = barEl.querySelector<HTMLElement>('.player-name-row');
    if (!nameRow) return;
    this.editingNameColor = color;
    nameRow.innerHTML = '';

    const inp = document.createElement('input');
    inp.type = 'text';
    inp.name = 'display-name';
    inp.className = 'inline-name-input';
    inp.maxLength = 24;
    inp.autocomplete = 'off';
    inp.spellcheck = false;
    inp.setAttribute('aria-label', 'Display name');
    inp.value = currentName === 'White' || currentName === 'Black' ? '' : currentName;
    inp.placeholder = color === 'white' ? 'White' : 'Black';

    let finished = false;
    const finish = (commit: boolean) => {
      if (finished) return;
      finished = true;
      this.editingNameColor = null;
      this.lastPlayerBarsKey = '';
      if (commit) {
        const next = inp.value.trim();
        this.controller.setDisplayName(next);
        try {
          localStorage.setItem('c960td_name', next.slice(0, 24));
        } catch {
          // Ignore
        }
      } else if (this.latestView) {
        this.renderPlayerBars(this.latestView);
      }
    };

    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        finish(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        finish(false);
      }
    });
    inp.addEventListener('blur', () => finish(true));

    nameRow.appendChild(inp);
    inp.focus();
    inp.select();
  }

  private renderClockTick(tick: ClockTickView): void {
    if (!this.latestView || !this.latestView.timeControl) return;
    for (const bar of [this.topBar, this.bottomBar]) {
      const box = bar.querySelector<HTMLElement>('.clock-box[data-clock-color]');
      if (!box) continue;
      const color = box.dataset.clockColor as Color;
      const ms = color === 'white' ? tick.whiteMs : tick.blackMs;
      const valEl = box.querySelector('.clock-val');
      if (valEl) valEl.textContent = formatClock(ms);
      const isLow = ms < 20_000 && tick.clockRunningFor === color;
      box.classList.toggle('low-time', isLow);
    }
  }

  private renderBoard(view: RoomStateView): void {
    const ply = this.activePly(view);
    const pos = view.game.positionAt(ply);
    const isLive = ply === view.game.ply;
    const orientation = this.orientationFor(view);
    const interactive = isLive && !view.game.isOver;
    const lastRec: MoveRecord | undefined = ply > 0 ? view.game.moves[ply - 1] : undefined;
    const lastMove: [SquareName, SquareName] | undefined = lastRec
      ? [makeSquare(lastRec.from), makeSquare(lastRec.to)]
      : undefined;

    const boardKey = `${view.gameNumber}:${ply}:${pos.toFen()}:${orientation}:${interactive}:${view.myColor ?? 's'}:${lastMove?.join('') ?? ''}`;
    if (boardKey === this.lastBoardKey) return;
    this.lastBoardKey = boardKey;

    this.boardView.render({
      position: pos,
      orientation,
      interactive,
      localColor: view.myColor,
      lastMove,
    });
  }

  private renderBanners(view: RoomStateView): void {
    // Compute in-place promotable squares once per render
    const inPlaceList =
      this.viewPly === null && !view.game.isOver && view.myColor === view.game.current.turn
        ? view.game.current.inPlacePromotableSquares()
        : [];
    const inPlaceSqs = inPlaceList.join(',');

    const dynKey = JSON.stringify({
      opp: view.opponentConnected,
      vp: this.viewPly,
      ply: view.game.ply,
      g: view.gameNumber,
      c960: view.rules.chess960,
      me: view.myColor,
      ip: inPlaceSqs,
      pd: view.pendingDraw,
      pt: view.pendingTakeback,
      over: view.game.isOver,
    });

    if (dynKey !== this.lastDynamicBannersKey) {
      this.lastDynamicBannersKey = dynKey;
      this.dynamicBannersEl.innerHTML = '';

      // 1. Waiting for opponent invite link
      if (!view.opponentConnected) {
        const box = document.createElement('div');
        box.className = 'banner invite';
        const url = window.location.href;
        box.innerHTML = `
          <label class="lab" for="room-invite-url">Invite link</label>
          <div class="invite-row">
            <input id="room-invite-url" name="invite-link" class="line-input invite-input" type="text" readonly value="${this.escapeAttr(url)}" />
            <button type="button" class="ink-btn copy-invite-btn">copy link</button>
          </div>
        `;
        box.querySelector('.copy-invite-btn')!.addEventListener('click', () => this.copyInviteLink());
        const inp = box.querySelector('input')!;
        inp.addEventListener('focus', () => inp.select());
        this.dynamicBannersEl.appendChild(box);
      }

      // 2. Scrubbing notice
      if (this.viewPly !== null && this.viewPly < view.game.ply) {
        const box = document.createElement('div');
        box.className = 'banner notice';
        box.innerHTML = `<div class="banner-inline-row">
          <span>Viewing move ${this.viewPly} of ${view.game.ply}</span>
          <button type="button" class="act back-live-btn">back to live</button>
        </div>`;
        box.querySelector('.back-live-btn')!.addEventListener('click', () => this.scrubTo(null));
        this.dynamicBannersEl.appendChild(box);
      }

      // 3. In-place promotion availability hint (post-drop stranded pawns — Trap Door amber state)
      if (inPlaceList.length > 0) {
        const sqs = inPlaceList.map((s) => makeSquare(s)).join(', ');
        const box = document.createElement('div');
        box.className = 'banner td-hint';
        box.textContent = `Stranded pawn on ${sqs}. Click the gold =Q badge to promote in place and move this turn.`;
        this.dynamicBannersEl.appendChild(box);
      }

      // 4. Chess960 castling tip for seated players while early castling rights remain
      if (
        view.myColor &&
        view.rules.chess960 &&
        view.game.ply < 6 &&
        view.game.current.castles.castlingRights.nonEmpty() &&
        !view.game.isOver
      ) {
        const box = document.createElement('p');
        box.className = 'banner-note';
        box.textContent = 'Chess960 castling: drag your king onto the rook you want to castle with.';
        this.dynamicBannersEl.appendChild(box);
      }

      // 5. Pending Draw offer
      if (view.pendingDraw && !view.game.isOver && view.myColor) {
        if (view.pendingDraw.from === view.myColor) {
          const note = document.createElement('p');
          note.className = 'banner-note';
          note.textContent = 'Draw offer sent. Waiting for opponent…';
          this.dynamicBannersEl.appendChild(note);
        } else {
          const box = document.createElement('div');
          box.className = 'banner offer-in';
          box.innerHTML = `
            <div class="offer-title">Draw offered</div>
            <div class="offer-acts">
              <button type="button" class="act accept-draw">accept draw</button>
              <button type="button" class="act decline-draw">decline</button>
            </div>
          `;
          box.querySelector('.accept-draw')!.addEventListener('click', () => this.controller.respondDraw(true));
          box.querySelector('.decline-draw')!.addEventListener('click', () => this.controller.respondDraw(false));
          this.dynamicBannersEl.appendChild(box);
        }
      }

      // 6. Pending Takeback offer
      if (view.pendingTakeback && !view.game.isOver && view.myColor) {
        const pliesBack = Math.max(1, view.pendingTakeback.ply - view.pendingTakeback.toPly);
        const depthLabel = pliesBack === 1 ? '1 half-move' : `${pliesBack} half-moves`;
        if (view.pendingTakeback.from === view.myColor) {
          const note = document.createElement('p');
          note.className = 'banner-note';
          note.textContent = `Takeback requested (${depthLabel}). Waiting for opponent…`;
          this.dynamicBannersEl.appendChild(note);
        } else {
          const box = document.createElement('div');
          box.className = 'banner offer-in';
          box.innerHTML = `
            <div class="offer-title">Takeback requested</div>
            <div class="offer-sub">Step back ${depthLabel}</div>
            <div class="offer-acts">
              <button type="button" class="act accept-tb">accept</button>
              <button type="button" class="act decline-tb">decline</button>
            </div>
          `;
          box.querySelector('.accept-tb')!.addEventListener('click', () => this.controller.respondTakeback(true));
          box.querySelector('.decline-tb')!.addEventListener('click', () => this.controller.respondTakeback(false));
          this.dynamicBannersEl.appendChild(box);
        }
      }
    }

    // 7. Persistent Game Over + Fixed-Position Rematch block (patched in place so .inv wipe animates & focus stays!)
    const goKey = JSON.stringify({
      out: view.game.outcome ?? null,
      g: view.gameNumber,
      c960: view.rules.chess960,
      seed: view.chess960Id,
      me: view.myColor,
      pr: view.pendingRematch,
    });
    if (goKey !== this.lastGameoverKey) {
      this.lastGameoverKey = goKey;
      if (!view.game.outcome) {
        this.gameoverBannerEl.hidden = true;
        this.gameoverBannerEl.classList.remove('is-win', 'is-loss', 'is-draw');
      } else {
        this.gameoverBannerEl.hidden = false;
        const winner = view.game.outcome.winner;
        const isWin = Boolean(view.myColor && winner && winner === view.myColor);
        const isLoss = Boolean(view.myColor && winner && winner !== view.myColor);
        const isDraw = !isWin && !isLoss;
        this.gameoverBannerEl.classList.toggle('is-win', isWin);
        this.gameoverBannerEl.classList.toggle('is-loss', isLoss);
        this.gameoverBannerEl.classList.toggle('is-draw', isDraw);
        const rawRes = outcomeResultString(view.game.outcome);
        this.resultScoreEl.textContent = rawRes === '1/2-1/2' ? '½–½' : rawRes.replace('-', '–');
        this.resultReasonEl.textContent = outcomeLabel(view.game.outcome);

        if (!view.myColor) {
          this.rematchWrapEl.hidden = true;
        } else {
          this.rematchWrapEl.hidden = false;
          const pr = view.pendingRematch;
          const incoming = Boolean(pr && pr.from !== view.myColor);
          const outgoing = Boolean(pr && pr.from === view.myColor);

          if (view.rules.chess960) {
            const seedId = `#${view.chess960Id}`;
            this.rematchGridEl.classList.remove('single');
            this.rematchNewBtn.hidden = false;
            this.rematchNoteEl.textContent = 'colors swap';

            if (incoming && pr?.mode === 'same') {
              this.rematchPromptEl.textContent = `Opponent wants ${seedId}`;
              this.rematchSameBtn.textContent = `Accept ${seedId}`;
              this.rematchSameBtn.className = 'rematch-btn is-accept';
              this.rematchSameBtn.disabled = false;

              this.rematchNewBtn.textContent = 'Counter: new seed';
              this.rematchNewBtn.className = 'rematch-btn';
              this.rematchNewBtn.disabled = false;
              this.rematchSubActsEl.hidden = false;
            } else if (incoming && pr?.mode === 'new') {
              this.rematchPromptEl.textContent = 'Opponent wants new seed';
              this.rematchSameBtn.textContent = `Counter: ${seedId}`;
              this.rematchSameBtn.className = 'rematch-btn';
              this.rematchSameBtn.disabled = false;

              this.rematchNewBtn.textContent = 'Accept new seed';
              this.rematchNewBtn.className = 'rematch-btn is-accept';
              this.rematchNewBtn.disabled = false;
              this.rematchSubActsEl.hidden = false;
            } else if (outgoing && pr?.mode === 'same') {
              this.rematchPromptEl.textContent = 'Waiting for opponent…';
              this.rematchSameBtn.textContent = `Same ${seedId} · sent`;
              this.rematchSameBtn.className = 'rematch-btn is-sent';
              this.rematchSameBtn.disabled = true;

              this.rematchNewBtn.textContent = 'New seed';
              this.rematchNewBtn.className = 'rematch-btn';
              this.rematchNewBtn.disabled = false;
              this.rematchSubActsEl.hidden = true;
            } else if (outgoing && pr?.mode === 'new') {
              this.rematchPromptEl.textContent = 'Waiting for opponent…';
              this.rematchSameBtn.textContent = `Same seed ${seedId}`;
              this.rematchSameBtn.className = 'rematch-btn';
              this.rematchSameBtn.disabled = false;

              this.rematchNewBtn.textContent = 'New seed · sent';
              this.rematchNewBtn.className = 'rematch-btn is-sent';
              this.rematchNewBtn.disabled = true;
              this.rematchSubActsEl.hidden = true;
            } else {
              this.rematchPromptEl.textContent = 'Rematch';
              this.rematchSameBtn.textContent = `Same seed ${seedId}`;
              this.rematchSameBtn.className = 'rematch-btn';
              this.rematchSameBtn.disabled = false;

              this.rematchNewBtn.textContent = 'New seed';
              this.rematchNewBtn.className = 'rematch-btn';
              this.rematchNewBtn.disabled = false;
              this.rematchSubActsEl.hidden = true;
            }
          } else {
            this.rematchGridEl.classList.add('single');
            this.rematchNewBtn.hidden = true;
            this.rematchNoteEl.textContent = 'colors swap';

            if (incoming) {
              this.rematchPromptEl.textContent = 'Opponent wants a rematch';
              this.rematchSameBtn.textContent = 'Accept rematch';
              this.rematchSameBtn.className = 'rematch-btn is-accept';
              this.rematchSameBtn.disabled = false;
              this.rematchSubActsEl.hidden = false;
            } else if (outgoing) {
              this.rematchPromptEl.textContent = 'Waiting for opponent…';
              this.rematchSameBtn.textContent = 'Rematch · sent';
              this.rematchSameBtn.className = 'rematch-btn is-sent';
              this.rematchSameBtn.disabled = true;
              this.rematchSubActsEl.hidden = true;
            } else {
              this.rematchPromptEl.textContent = 'Rematch';
              this.rematchSameBtn.textContent = 'Rematch';
              this.rematchSameBtn.className = 'rematch-btn is-accept';
              this.rematchSameBtn.disabled = false;
              this.rematchSubActsEl.hidden = true;
            }
          }
        }
      }
    }
  }

  private renderMoveList(view: RoomStateView): void {
    const active = this.activePly(view);
    const structureKey = `${view.gameNumber}:${view.game.ply}:${view.rules.trapDoor ? view.rules.dropMove : 0}:${view.game.isOver}`;

    if (structureKey !== this.lastMovesStructureKey) {
      this.lastMovesStructureKey = structureKey;
      this.lastActiveMovePly = -1;
      this.moveButtons.clear();
      this.movesScroll.innerHTML = '';

      const moves = view.game.moves;
      if (moves.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'moves-empty';
        empty.textContent = view.game.isOver ? 'Game ended before move 1.' : 'No moves yet. White moves first.';
        this.movesScroll.appendChild(empty);
        return;
      }

      const maxSpent = Math.max(2000, ...moves.map((m) => m.spentMs));

      for (let i = 0; i < moves.length; i += 2) {
        const w = moves[i];
        const b = moves[i + 1];
        const row = document.createElement('div');
        row.className = 'move-row';

        const num = document.createElement('span');
        num.className = 'move-num';
        num.textContent = `${w.fullmove}.`;
        row.appendChild(num);

        const wBtn = this.makeMoveButton(w);
        this.moveButtons.set(w.ply, wBtn);
        row.appendChild(wBtn);

        if (b) {
          const bBtn = this.makeMoveButton(b);
          this.moveButtons.set(b.ply, bBtn);
          row.appendChild(bBtn);
        } else {
          row.appendChild(document.createElement('span'));
        }

        const bars = document.createElement('div');
        bars.className = 'time-bars';
        bars.appendChild(this.makeTimeBar(w.spentMs, maxSpent, false));
        if (b) bars.appendChild(this.makeTimeBar(b.spentMs, maxSpent, true));
        row.appendChild(bars);

        this.movesScroll.appendChild(row);

        if (view.rules.trapDoor && b && b.fullmove === view.rules.dropMove) {
          const div = document.createElement('div');
          div.className = 'drop-divider';
          const fell = b.droppedPieces.length;
          div.innerHTML = `<span>outer ring dropped</span><span class="drop-n">${fell} piece${fell === 1 ? '' : 's'} fell</span>`;
          this.movesScroll.appendChild(div);
        }
      }
    }

    // Update active move button in place (zero DOM rebuild, preserves focus, scrolls into view!)
    if (active !== this.lastActiveMovePly) {
      const prevBtn = this.moveButtons.get(this.lastActiveMovePly);
      if (prevBtn) {
        prevBtn.classList.remove('active');
        prevBtn.removeAttribute('aria-current');
      }
      const nextBtn = this.moveButtons.get(active);
      if (nextBtn) {
        nextBtn.classList.add('active');
        nextBtn.setAttribute('aria-current', 'step');
        // Scroll ONLY inside .moves-scroll so narrow/stacked layouts never jump away from the board
        const box = this.movesScroll;
        const boxRect = box.getBoundingClientRect();
        const btnRect = nextBtn.getBoundingClientRect();
        if (boxRect.height > 0) {
          const relTop = btnRect.top - boxRect.top;
          const relBottom = btnRect.bottom - boxRect.top;
          if (relTop < 0) {
            box.scrollTop += relTop;
          } else if (relBottom > box.clientHeight) {
            box.scrollTop += relBottom - box.clientHeight;
          }
        }
      } else if (active === 0) {
        this.movesScroll.scrollTop = 0;
      }
      this.lastActiveMovePly = active;
    }
  }

  private makeMoveButton(rec: MoveRecord): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'move-cell';
    btn.textContent = rec.san;
    btn.title = `${rec.san} (${rec.uci})`;
    btn.addEventListener('click', () => this.scrubTo(rec.ply));
    return btn;
  }

  private makeTimeBar(spentMs: number, maxSpent: number, isBlack: boolean): HTMLElement {
    const line = document.createElement('div');
    line.className = 'time-bar-line';
    const pct = Math.min(100, Math.max(4, Math.round((spentMs / maxSpent) * 100)));
    const widthPx = Math.max(2, Math.round((pct / 100) * 42));
    line.innerHTML = `
      <span class="time-bar-fill${isBlack ? ' black' : ''}" style="width:${widthPx}px"></span>
      <span class="time-bar-txt">${formatSpentSec(spentMs)}</span>
    `;
    return line;
  }

  private renderActions(view: RoomStateView): void {
    const actionsKey = `${view.myColor ?? 's'}:${view.game.isOver}:${view.game.ply > 0}:${Boolean(view.pendingTakeback)}:${view.pendingDraw?.from ?? ''}:${this.confirmResign}`;
    if (actionsKey === this.lastActionsKey) return;
    this.lastActionsKey = actionsKey;

    if (!view.myColor || view.game.isOver) {
      this.actionsRow.hidden = true;
      return;
    }
    this.actionsRow.hidden = false;

    this.tbBtn.disabled = view.game.ply === 0 || Boolean(view.pendingTakeback);
    this.drawBtn.textContent = view.pendingDraw?.from === view.myColor ? 'draw sent' : 'offer draw';
    this.drawBtn.disabled = view.pendingDraw?.from === view.myColor;
    this.resignBtn.textContent = this.confirmResign ? 'confirm resign?' : 'resign';
    this.resignBtn.classList.toggle('danger', this.confirmResign);
  }

  private renderNavButtons(view: RoomStateView): void {
    const active = this.activePly(view);
    const total = view.game.ply;
    this.navFirstBtn.disabled = active <= 0;
    this.navPrevBtn.disabled = active <= 0;
    this.navNextBtn.disabled = active >= total;
    this.navLastBtn.disabled = active >= total;
  }

  private copyInviteLink(): void {
    const url = window.location.href;
    this.copyText(url, 'Invite link copied');
  }

  private copyFen(): void {
    if (!this.latestView) return;
    const fen = this.latestView.game.positionAt(this.activePly(this.latestView)).toFen();
    this.copyText(fen, 'FEN copied');
  }

  private copyPgn(): void {
    if (!this.latestView) return;
    const pgn = this.latestView.game.toPgn({
      whiteName: this.latestView.whiteName,
      blackName: this.latestView.blackName,
      timeControl: formatTimeControlPgn(this.latestView.timeControl),
    });
    this.copyText(pgn, 'PGN copied');
  }

  private copyText(text: string, okMsg: string): void {
    void copyToClipboard(text).then((ok) => {
      this.callbacks.onToast(ok ? okMsg : 'Copy blocked by browser');
    });
  }

  private escapeHtml(s: string): string {
    return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);
  }

  private escapeAttr(s: string): string {
    return this.escapeHtml(s);
  }

  destroy(): void {
    window.removeEventListener('keydown', this.onKeyDownBound);
    clearTimeout(this.confirmResignTimer);
    clearTimeout(this.confirmNewRoomTimer);
    for (const id of this.soundTimers) clearTimeout(id);
    this.soundTimers.clear();
    this.unsubState?.();
    this.unsubClock?.();
    this.unsubEvent?.();
    this.boardView.destroy();
  }
}
