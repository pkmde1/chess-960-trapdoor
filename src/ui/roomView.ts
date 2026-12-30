import type { Color, Role, SquareName } from 'chessops/types';
import { makeSquare, opposite } from 'chessops/util';
import {
  outcomeLabel,
  outcomeResultString,
  type MoveRecord,
} from '../engine/game';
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
  private readonly movesScroll: HTMLElement;
  private readonly actionsRow: HTMLElement;
  private readonly navFirstBtn: HTMLButtonElement;
  private readonly navPrevBtn: HTMLButtonElement;
  private readonly navNextBtn: HTMLButtonElement;
  private readonly navLastBtn: HTMLButtonElement;
  private readonly muteRailBtn: HTMLButtonElement;
  private readonly soundPackRailBtn: HTMLButtonElement;
  private readonly pieceRailBtn: HTMLButtonElement;

  private latestView: RoomStateView | null = null;
  private viewPly: number | null = null; // null = follow live ply
  private flipped = false;
  private confirmResign = false;
  private confirmResignTimer?: ReturnType<typeof setTimeout>;
  private gameoverSoundTimer?: ReturnType<typeof setTimeout>;
  private editingNameColor: Color | null = null;
  private lastPlayedPly = 0;
  private lastGameNumber = 1;
  private lastRenderedMovesKey = '';
  private lastBoardKey = '';
  private lastBannersKey = '';
  private lastActionsKey = '';
  private lastPlayerBarsKey = '';
  private unsubState?: () => void;
  private unsubClock?: () => void;
  private unsubEvent?: () => void;
  private onKeyDownBound: (e: KeyboardEvent) => void;

  constructor(
    private readonly controller: RoomController,
    private readonly callbacks: {
      onNewRoom: () => void;
      onToast: (msg: string, isDrop?: boolean) => void;
      onTogglePieceSet: () => string;
    },
  ) {
    this.element = document.createElement('div');
    this.element.className = 'room-shell';

    // Left column: top bar, board + rail, bottom bar
    const boardCol = document.createElement('div');
    boardCol.className = 'board-column';
    this.element.appendChild(boardCol);

    this.topBar = document.createElement('div');
    this.topBar.className = 'player-bar';
    boardCol.appendChild(this.topBar);

    const boardWithRail = document.createElement('div');
    boardWithRail.className = 'board-with-rail';
    boardCol.appendChild(boardWithRail);

    this.boardView = new BoardView({
      dimensionTarget: boardCol,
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

    // Side rail icon buttons (matching Chess.com narrow vertical rail)
    const rail = document.createElement('div');
    rail.className = 'board-rail';

    const flipBtn = this.makeRailBtn(ICONS.flip, 'Flip board (F)', () => {
      this.flipped = !this.flipped;
      if (this.latestView) this.renderAll(this.latestView);
    });
    this.muteRailBtn = this.makeRailBtn(sound.isMuted() ? ICONS.soundOff : ICONS.soundOn, 'Toggle sound', () => {
      const muted = sound.toggleMute();
      this.muteRailBtn.innerHTML = muted ? ICONS.soundOff : ICONS.soundOn;
    });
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
    this.pieceRailBtn = this.makeRailBtn(ICONS.pieces, 'Switch piece style (Neo / CBurnett)', () => {
      const nextSet = this.callbacks.onTogglePieceSet();
      this.callbacks.onToast(`Piece set: ${nextSet}`);
    });
    const copyLinkRailBtn = this.makeRailBtn(ICONS.link, 'Copy invite link', () => this.copyInviteLink());

    rail.append(flipBtn, this.muteRailBtn, this.soundPackRailBtn, this.pieceRailBtn, copyLinkRailBtn);
    boardWithRail.appendChild(rail);

    this.bottomBar = document.createElement('div');
    this.bottomBar.className = 'player-bar';
    boardCol.appendChild(this.bottomBar);

    // Right sidebar
    const sidebar = document.createElement('aside');
    sidebar.className = 'sidebar';
    this.element.appendChild(sidebar);

    const header = document.createElement('div');
    header.className = 'sidebar-header';
    header.innerHTML = `
      <div class="header-top">
        <h2 class="variant-title" translate="no"></h2>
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
    sidebar.appendChild(this.bannerStack);

    this.movesScroll = document.createElement('div');
    this.movesScroll.className = 'moves-scroll';
    sidebar.appendChild(this.movesScroll);

    this.actionsRow = document.createElement('div');
    this.actionsRow.className = 'sidebar-actions';
    sidebar.appendChild(this.actionsRow);

    // Bottom toolbar (FEN, PGN, New Room | |< < > >|)
    const toolbar = document.createElement('div');
    toolbar.className = 'sidebar-toolbar';
    const leftGroup = document.createElement('div');
    leftGroup.className = 'toolbar-group';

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

    const newBtn = document.createElement('button');
    newBtn.type = 'button';
    newBtn.className = 'act';
    newBtn.textContent = 'new room';
    newBtn.addEventListener('click', () => this.callbacks.onNewRoom());

    leftGroup.append(fenBtn, pgnBtn, newBtn);

    const navGroup = document.createElement('div');
    navGroup.className = 'toolbar-group';
    this.navFirstBtn = this.makeNavBtn(ICONS.first, 'First move (Home)', () => this.scrubTo(0));
    this.navPrevBtn = this.makeNavBtn(ICONS.prev, 'Previous move (Left)', () => this.stepScrub(-1));
    this.navNextBtn = this.makeNavBtn(ICONS.next, 'Next move (Right)', () => this.stepScrub(1));
    this.navLastBtn = this.makeNavBtn(ICONS.last, 'Latest move (End)', () => this.scrubTo(null));
    navGroup.append(this.navFirstBtn, this.navPrevBtn, this.navNextBtn, this.navLastBtn);

    toolbar.append(leftGroup, navGroup);
    sidebar.appendChild(toolbar);

    // CMR2-style help line: this screen's keys, lowercase, keys in bold
    const help = document.createElement('p');
    help.className = 'help';
    help.setAttribute('aria-hidden', 'true');
    help.innerHTML = `<b>←</b> <b>→</b> step <i></i> <b>home</b> <b>end</b> first, latest <i></i> <b>f</b> flip`;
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
      } else if (view.game.ply !== this.lastPlayedPly) {
        this.viewPly = null; // Snap to live on new move or takeback
        this.lastPlayedPly = view.game.ply;
      }
      this.latestView = view;
      this.renderAll(view);
    });
    this.unsubClock = this.controller.onClock((tick) => this.renderClockTick(tick));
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

    // Replay piece-fall animation when scrubbing forward across the drop!
    if (delta > 0 && !prevPos.dropped && nextPos.dropped && nextPos.droppedPieces.length > 0) {
      this.boardView.triggerDropAnimation(nextPos.droppedPieces, this.orientationFor(this.latestView));
    }
  }

  private handleRoomEvent(ev: RoomEventNotification): void {
    if (ev.kind === 'drop') {
      sound.play('drop');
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
      if (ev.move.isCheck) sound.play('check');
      else if (ev.move.isPromotion) sound.play('promote');
      else if (ev.move.isCastle) sound.play('castle');
      else if (ev.move.captured) sound.play('capture');
      else sound.play('move');

      // Subtle warning tick when 1 move remains before the drop
      const curPos = this.controller.getStateView().game.current;
      if (curPos.rules.trapDoor && !curPos.dropped && curPos.countdownPlies === 2) {
        sound.play('drop_warning');
      }
      return;
    }

    if (ev.kind === 'gameover') {
      const justDropped = Boolean(
        ev.move &&
          (ev.move.droppedPieces.length > 0 ||
            (this.latestView?.rules.trapDoor &&
              ev.move.color === 'black' &&
              ev.move.fullmove === this.latestView.rules.dropMove)),
      );
      if (justDropped) {
        clearTimeout(this.gameoverSoundTimer);
        this.gameoverSoundTimer = setTimeout(() => sound.play('gameover'), 420);
      } else {
        sound.play('gameover');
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
    this.headerVariantEl.textContent = view.rules.chess960 ? `Chess960 #${view.chess960Id}` : 'Standard chess';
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

    // Remaining moves counter for this player (Trap Door ON)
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

    const clockIconSvg = `<svg aria-hidden="true" class="clock-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`;

    // Clock box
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

    const capImgs = captured
      .map((r) => pieceIconHtml(oppColor, r, 'captured-piece'))
      .join('');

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
    const inPlaceSqs =
      this.viewPly === null && !view.game.isOver && view.myColor === view.game.current.turn
        ? view.game.current.inPlacePromotableSquares().join(',')
        : '';
    const bannersKey = JSON.stringify({
      opp: view.opponentConnected,
      vp: this.viewPly,
      ply: view.game.ply,
      g: view.gameNumber,
      c960: view.rules.chess960,
      seed: view.chess960Id,
      me: view.myColor,
      ip: inPlaceSqs,
      pd: view.pendingDraw,
      pt: view.pendingTakeback,
      pr: view.pendingRematch,
      out: view.game.outcome ?? null,
    });
    if (bannersKey === this.lastBannersKey) return;
    this.lastBannersKey = bannersKey;

    this.bannerStack.innerHTML = '';

    // 1. Waiting for opponent invite link
    if (!view.opponentConnected) {
      const box = document.createElement('div');
      box.className = 'banner invite';
      const url = window.location.href;
      box.innerHTML = `
        <div class="lab">Invite link</div>
        <div class="invite-row">
          <input class="line-input invite-input" type="text" readonly aria-label="Room invite link" value="${this.escapeAttr(url)}" />
          <button type="button" class="ink-btn copy-invite-btn">copy link</button>
        </div>
      `;
      box.querySelector('.copy-invite-btn')!.addEventListener('click', () => this.copyInviteLink());
      const inp = box.querySelector('input')!;
      inp.addEventListener('focus', () => inp.select());
      this.bannerStack.appendChild(box);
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
      this.bannerStack.appendChild(box);
    }

    // 3. In-place promotion availability hint (post-drop stranded pawns — Trap Door amber state)
    if (
      this.viewPly === null &&
      !view.game.isOver &&
      view.myColor === view.game.current.turn &&
      view.game.current.inPlacePromotableSquares().length > 0
    ) {
      const sqs = view.game.current
        .inPlacePromotableSquares()
        .map((s) => makeSquare(s))
        .join(', ');
      const box = document.createElement('div');
      box.className = 'banner td-hint';
      box.textContent = `Stranded pawn on ${sqs}. Click the gold =Q badge to promote in place and move this turn.`;
      this.bannerStack.appendChild(box);
    }

    // 4. Chess960 castling tip while early castling rights remain (plain grey Book line, no box)
    if (
      view.rules.chess960 &&
      view.game.ply < 6 &&
      view.game.current.castles.castlingRights.nonEmpty() &&
      !view.game.isOver
    ) {
      const box = document.createElement('p');
      box.className = 'banner-note';
      box.textContent = 'Chess960 castling: drag your king onto the rook you want to castle with.';
      this.bannerStack.appendChild(box);
    }

    // 5. Pending Draw offer (inverted ink block when incoming; plain grey Book line when outgoing)
    if (view.pendingDraw && !view.game.isOver && view.myColor) {
      if (view.pendingDraw.from === view.myColor) {
        const note = document.createElement('p');
        note.className = 'banner-note';
        note.textContent = 'Draw offer sent. Waiting for opponent…';
        this.bannerStack.appendChild(note);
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
        this.bannerStack.appendChild(box);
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
        this.bannerStack.appendChild(note);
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
        this.bannerStack.appendChild(box);
      }
    }

    // 7. Game Over + Fixed-Position Mutual Rematch Consent (same seed | new seed never swap places)
    if (view.game.outcome) {
      const box = document.createElement('div');
      box.className = 'banner gameover';
      const rawRes = outcomeResultString(view.game.outcome);
      const displayRes = rawRes === '1/2-1/2' ? '½–½' : rawRes.replace('-', '–');
      const labelStr = outcomeLabel(view.game.outcome);

      box.innerHTML = `
        <div class="result-head">
          <span class="result-score">${displayRes}</span>
          <span class="result-reason">${this.escapeHtml(labelStr)}</span>
        </div>
      `;

      if (view.myColor) {
        const pr = view.pendingRematch;
        const rematchWrap = document.createElement('div');
        rematchWrap.className = 'rematch-block';

        if (view.rules.chess960) {
          // Fixed pipe row: "same seed #N | new seed" never reorder across offers or counter-offers
          const seedLabel = `same seed #${view.chess960Id}`;
          const modeRow = document.createElement('div');
          modeRow.className = 'rematch-modes';
          modeRow.innerHTML = `<span class="lab">Rematch</span>`;

          const pipes = document.createElement('div');
          pipes.className = 'tgs pipes';
          pipes.setAttribute('role', 'group');
          pipes.setAttribute('aria-label', 'Rematch seed choice');

          const sameBtn = document.createElement('button');
          sameBtn.type = 'button';
          sameBtn.className = 'tg inv';
          sameBtn.textContent = seedLabel;
          sameBtn.setAttribute('aria-pressed', String(pr?.mode === 'same'));
          sameBtn.disabled = Boolean(pr && pr.from === view.myColor && pr.mode === 'same');
          sameBtn.addEventListener('click', () => {
            if (pr && pr.from !== view.myColor && pr.mode === 'same') {
              this.controller.respondRematch(true);
            } else {
              this.controller.offerRematch('same');
            }
          });

          const newBtn = document.createElement('button');
          newBtn.type = 'button';
          newBtn.className = 'tg inv';
          newBtn.textContent = 'new seed';
          newBtn.setAttribute('aria-pressed', String(pr?.mode === 'new'));
          newBtn.disabled = Boolean(pr && pr.from === view.myColor && pr.mode === 'new');
          newBtn.addEventListener('click', () => {
            if (pr && pr.from !== view.myColor && pr.mode === 'new') {
              this.controller.respondRematch(true);
            } else {
              this.controller.offerRematch('new');
            }
          });

          pipes.append(sameBtn, newBtn);
          modeRow.appendChild(pipes);
          rematchWrap.appendChild(modeRow);

          const statusEl = document.createElement('p');
          statusEl.className = 'rematch-status';
          if (pr && pr.from !== view.myColor) {
            const proposedName = pr.mode === 'same' ? seedLabel : 'new seed';
            statusEl.textContent = `Opponent proposed ${proposedName}. Colors swap; click the other seed above to counter.`;
            rematchWrap.appendChild(statusEl);

            const actRow = document.createElement('div');
            actRow.className = 'rematch-acts';
            const acc = document.createElement('button');
            acc.type = 'button';
            acc.className = 'ink-btn';
            acc.textContent = `accept ${proposedName}`;
            acc.addEventListener('click', () => this.controller.respondRematch(true));

            const dec = document.createElement('button');
            dec.type = 'button';
            dec.className = 'act';
            dec.textContent = 'decline';
            dec.addEventListener('click', () => this.controller.respondRematch(false));
            actRow.append(acc, dec);
            rematchWrap.appendChild(actRow);
          } else if (pr && pr.from === view.myColor) {
            const offeredName = pr.mode === 'same' ? seedLabel : 'new seed';
            statusEl.textContent = `Offered ${offeredName}. Waiting for opponent…`;
            rematchWrap.appendChild(statusEl);
          } else {
            statusEl.textContent = 'Pick a seed above to propose a rematch. Colors swap.';
            rematchWrap.appendChild(statusEl);
          }
        } else {
          // Non-960: single fixed rematch flow
          const statusEl = document.createElement('p');
          statusEl.className = 'rematch-status';
          if (pr && pr.from !== view.myColor) {
            statusEl.textContent = 'Opponent proposed a rematch. Colors swap.';
            rematchWrap.appendChild(statusEl);
            const actRow = document.createElement('div');
            actRow.className = 'rematch-acts';
            const acc = document.createElement('button');
            acc.type = 'button';
            acc.className = 'ink-btn';
            acc.textContent = 'accept rematch';
            acc.addEventListener('click', () => this.controller.respondRematch(true));
            const dec = document.createElement('button');
            dec.type = 'button';
            dec.className = 'act';
            dec.textContent = 'decline';
            dec.addEventListener('click', () => this.controller.respondRematch(false));
            actRow.append(acc, dec);
            rematchWrap.appendChild(actRow);
          } else if (pr && pr.from === view.myColor) {
            statusEl.textContent = 'Rematch offered. Waiting for opponent…';
            rematchWrap.appendChild(statusEl);
          } else {
            const actRow = document.createElement('div');
            actRow.className = 'rematch-acts';
            const offer = document.createElement('button');
            offer.type = 'button';
            offer.className = 'ink-btn';
            offer.textContent = 'offer rematch';
            offer.addEventListener('click', () => this.controller.offerRematch('same'));
            actRow.appendChild(offer);
            rematchWrap.appendChild(actRow);
          }
        }

        box.appendChild(rematchWrap);
      }

      this.bannerStack.appendChild(box);
    }
  }

  private renderMoveList(view: RoomStateView): void {
    const active = this.activePly(view);
    const key = `${view.gameNumber}:${view.game.ply}:${active}:${view.rules.trapDoor ? view.rules.dropMove : 0}`;
    if (key === this.lastRenderedMovesKey) return;
    this.lastRenderedMovesKey = key;

    const moves = view.game.moves;
    this.movesScroll.innerHTML = '';
    if (moves.length === 0) {
      this.movesScroll.innerHTML = `<div class="moves-empty">No moves yet. White moves first.</div>`;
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

      row.appendChild(this.makeMoveButton(w, active === w.ply));
      if (b) {
        row.appendChild(this.makeMoveButton(b, active === b.ply));
      } else {
        row.appendChild(document.createElement('span'));
      }

      // Per-move time bars (matching Chess.com screenshot!)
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

    if (this.viewPly === null) {
      this.movesScroll.scrollTop = this.movesScroll.scrollHeight;
    }
  }

  private makeMoveButton(rec: MoveRecord, isActive: boolean): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `move-cell${isActive ? ' active' : ''}`;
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

    this.actionsRow.innerHTML = '';
    if (!view.myColor || view.game.isOver) {
      this.actionsRow.style.display = 'none';
      return;
    }
    this.actionsRow.style.display = 'flex';

    const tbBtn = document.createElement('button');
    tbBtn.type = 'button';
    tbBtn.className = 'act';
    tbBtn.textContent = 'takeback';
    tbBtn.disabled = view.game.ply === 0 || Boolean(view.pendingTakeback);
    tbBtn.addEventListener('click', () => this.controller.offerTakeback());

    const drawBtn = document.createElement('button');
    drawBtn.type = 'button';
    drawBtn.className = 'act';
    drawBtn.textContent = view.pendingDraw?.from === view.myColor ? 'draw sent' : 'offer draw';
    drawBtn.disabled = view.pendingDraw?.from === view.myColor;
    drawBtn.addEventListener('click', () => this.controller.offerDraw());

    const resignBtn = document.createElement('button');
    resignBtn.type = 'button';
    resignBtn.className = `act${this.confirmResign ? ' danger' : ''}`;
    resignBtn.textContent = this.confirmResign ? 'confirm resign?' : 'resign';
    resignBtn.addEventListener('click', () => {
      if (!this.confirmResign) {
        this.confirmResign = true;
        clearTimeout(this.confirmResignTimer);
        this.confirmResignTimer = setTimeout(() => {
          this.confirmResign = false;
          if (this.latestView) this.renderActions(this.latestView);
        }, 4000);
        this.renderActions(view);
      } else {
        this.confirmResign = false;
        this.controller.resign();
      }
    });

    this.actionsRow.append(tbBtn, drawBtn, resignBtn);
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
    clearTimeout(this.gameoverSoundTimer);
    this.unsubState?.();
    this.unsubClock?.();
    this.unsubEvent?.();
    this.boardView.destroy();
  }
}
