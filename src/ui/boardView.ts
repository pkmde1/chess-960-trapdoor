import { Chessground } from '@lichess-org/chessground';
import type { Api as ChessgroundApi } from '@lichess-org/chessground/api';
import type { Key } from '@lichess-org/chessground/types';
import type { Color, Piece, Role, Square, SquareName } from 'chessops/types';
import { kingCastlesTo, makeSquare, parseSquare, squareFile, squareRank } from 'chessops/util';
import {
  PROMO_ROLES,
  TrapDoorPosition,
  moveToUci,
  type DroppedPiece,
  type PromoRole,
} from '../engine/trapdoor';

export function pieceIconHtml(color: Color, role: Role, extraClass = '', decorative = false): string {
  const a11y = decorative ? 'aria-hidden="true"' : `role="img" aria-label="${color} ${role}"`;
  return `<span class="cg-wrap piece-icon-box ${extraClass}" ${a11y}><piece class="${role} ${color}"></piece></span>`;
}

export interface BoardRenderState {
  position: TrapDoorPosition;
  orientation: Color;
  interactive: boolean;
  localColor: Color | null;
  lastMove?: [SquareName, SquareName];
  /** Override visual rim state (used in lobby preview). */
  rimModeOverride?: 'none' | 'armed' | 'warn' | 'critical' | 'dropped';
}

export class BoardView {
  readonly element: HTMLElement;
  private readonly bgEl: HTMLElement;
  private readonly mountEl: HTMLElement;
  private readonly tdUnderlay: HTMLElement;
  private readonly tdOverlay: HTMLElement;
  private readonly innerRanksEl: HTMLElement;
  private readonly innerFilesEl: HTMLElement;
  private readonly fallLayer: HTMLElement;
  private readonly inPlaceLayer: HTMLElement;
  private readonly pickerHost: HTMLElement;
  private readonly ground: ChessgroundApi;
  private resizeObserver?: ResizeObserver;

  private state: BoardRenderState | null = null;
  private activeInPlaceSq: Square | null = null;
  private activeInPlaceRole: PromoRole | null = null;
  private fallAnimTimer?: ReturnType<typeof setTimeout>;
  private onMoveCb?: (uci: string) => void;
  private pointerRimHover = false;
  private externalRimHover = false;
  private onKeyDownBound: (e: KeyboardEvent) => void;
  private onPointerMoveBound: (e: PointerEvent) => void;
  private onPointerLeaveBound: () => void;
  private reducedMotionQuery?: MediaQueryList;
  private onReducedMotionChange?: (e: MediaQueryListEvent) => void;

  constructor(options?: { viewOnly?: boolean; onMove?: (uci: string) => void; dimensionTarget?: HTMLElement }) {
    this.onMoveCb = options?.onMove;

    this.element = document.createElement('div');
    this.element.className = 'board-stage';

    // Checkerboard background locked to chessground's exact integer-multiple-of-8 pixel dimensions
    this.bgEl = document.createElement('div');
    this.bgEl.className = 'board-bg';
    this.element.appendChild(this.bgEl);

    // Pre-drop hover rim overlay sits behind .board-mount pieces (transparent until hovered)
    this.tdUnderlay = document.createElement('div');
    this.tdUnderlay.className = 'td-underlay';
    this.tdUnderlay.innerHTML = `
      <div class="td-rim-strip td-strip-top"></div>
      <div class="td-rim-strip td-strip-bottom"></div>
      <div class="td-rim-strip td-strip-left"></div>
      <div class="td-rim-strip td-strip-right"></div>
      <div class="td-safe-frame"></div>
    `;
    this.element.appendChild(this.tdUnderlay);

    this.mountEl = document.createElement('div');
    this.mountEl.className = 'board-mount';
    this.element.appendChild(this.mountEl);

    // Post-drop solid dark void overlay sits above dead rim squares + shows crisp 6x6 b..g / 2..7 coords
    this.tdOverlay = document.createElement('div');
    this.tdOverlay.className = 'td-overlay';
    this.tdOverlay.innerHTML = `
      <div class="td-rim-strip td-strip-top"></div>
      <div class="td-rim-strip td-strip-bottom"></div>
      <div class="td-rim-strip td-strip-left"></div>
      <div class="td-rim-strip td-strip-right"></div>
      <div class="td-safe-frame">
        <div class="td-inner-ranks"></div>
        <div class="td-inner-files"></div>
      </div>
    `;
    this.innerRanksEl = this.tdOverlay.querySelector('.td-inner-ranks')!;
    this.innerFilesEl = this.tdOverlay.querySelector('.td-inner-files')!;
    this.element.appendChild(this.tdOverlay);

    this.fallLayer = document.createElement('div');
    this.fallLayer.className = 'td-fall-layer';
    this.element.appendChild(this.fallLayer);

    this.inPlaceLayer = document.createElement('div');
    this.inPlaceLayer.className = 'td-inplace-layer';
    this.element.appendChild(this.inPlaceLayer);

    this.pickerHost = document.createElement('div');
    this.pickerHost.className = 'picker-host';
    this.element.appendChild(this.pickerHost);

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    this.ground = Chessground(this.mountEl, {
      coordinates: true,
      viewOnly: Boolean(options?.viewOnly),
      addDimensionsCssVarsTo: options?.dimensionTarget ?? this.element,
      animation: { enabled: !prefersReducedMotion, duration: 180 },
      highlight: { lastMove: true, check: true },
      drawable: { enabled: !options?.viewOnly, visible: true },
      premovable: { enabled: false },
      movable: {
        free: false,
        showDests: true,
        rookCastle: true,
        events: {
          after: (orig, dest) => this.handleGroundMove(orig, dest),
        },
      },
    });

    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      this.reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
      this.onReducedMotionChange = (e: MediaQueryListEvent) => {
        this.ground.set({ animation: { enabled: !e.matches, duration: 180 } });
      };
      this.reducedMotionQuery.addEventListener('change', this.onReducedMotionChange);
    }

    // Redraw once attached/laid out and on any resize so ---cg-width/height stay synced
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this.ground.redrawAll();
      });
      this.resizeObserver.observe(this.element);
    }
    requestAnimationFrame(() => this.ground.redrawAll());

    this.onPointerMoveBound = (e: PointerEvent) => {
      const boardRect = this.bgEl.getBoundingClientRect();
      if (boardRect.width <= 0 || boardRect.height <= 0) return;
      const x = e.clientX - boardRect.left;
      const y = e.clientY - boardRect.top;
      if (x < 0 || y < 0 || x >= boardRect.width || y >= boardRect.height) {
        this.setPointerRimHover(false);
        return;
      }
      const col = Math.floor((x / boardRect.width) * 8);
      const row = Math.floor((y / boardRect.height) * 8);
      const onRim = col === 0 || col === 7 || row === 0 || row === 7;
      this.setPointerRimHover(onRim);
    };
    this.onPointerLeaveBound = () => this.setPointerRimHover(false);
    this.element.addEventListener('pointermove', this.onPointerMoveBound);
    this.element.addEventListener('pointerleave', this.onPointerLeaveBound);

    this.onKeyDownBound = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && (this.activeInPlaceSq !== null || this.pickerHost.childElementCount > 0)) {
        this.cancelPendingPromotion();
      }
    };
    window.addEventListener('keydown', this.onKeyDownBound);
  }

  setExternalRimHover(active: boolean): void {
    if (this.externalRimHover === active) return;
    this.externalRimHover = active;
    this.syncRimHoverClass();
  }

  private setPointerRimHover(active: boolean): void {
    if (this.pointerRimHover === active) return;
    this.pointerRimHover = active;
    this.syncRimHoverClass();
  }

  private syncRimHoverClass(): void {
    const showHover = (this.pointerRimHover || this.externalRimHover) && this.tdUnderlay.classList.contains('td-armed');
    this.tdUnderlay.classList.toggle('td-rim-hover', showHover);
  }

  destroy(): void {
    clearTimeout(this.fallAnimTimer);
    this.resizeObserver?.disconnect();
    if (this.reducedMotionQuery && this.onReducedMotionChange) {
      this.reducedMotionQuery.removeEventListener('change', this.onReducedMotionChange);
    }
    this.element.removeEventListener('pointermove', this.onPointerMoveBound);
    this.element.removeEventListener('pointerleave', this.onPointerLeaveBound);
    window.removeEventListener('keydown', this.onKeyDownBound);
    this.ground.destroy();
  }

  render(next: BoardRenderState): void {
    this.state = next;
    this.activeInPlaceSq = null;
    this.activeInPlaceRole = null;
    this.pickerHost.innerHTML = '';

    const pos = next.position;
    const canMove = next.interactive && !pos.outcome && next.localColor === pos.turn;
    const dests = canMove ? (pos.chessgroundDests() as Map<Key, Key[]>) : new Map<Key, Key[]>();

    this.ground.set({
      fen: pos.toFen(),
      orientation: next.orientation,
      turnColor: pos.turn,
      lastMove: next.lastMove as Key[] | undefined,
      check: pos.inCheck() ? pos.turn : false,
      movable: {
        free: false,
        color: canMove ? pos.turn : undefined,
        dests,
        rookCastle: true,
      },
    });

    this.updateRimOverlay(next);
    this.renderInPlaceButtons(next, canMove);
  }

  private updateRimOverlay(next: BoardRenderState): void {
    const pos = next.position;
    let mode = next.rimModeOverride;
    if (!mode) {
      if (!pos.rules.trapDoor) {
        mode = 'none';
      } else if (pos.dropped) {
        mode = 'dropped';
      } else {
        const rem = pos.remainingMoves;
        const minRem = rem ? Math.min(rem.white, rem.black) : 99;
        if (minRem <= 1) mode = 'critical';
        else if (minRem <= 3) mode = 'warn';
        else mode = 'armed';
      }
    }

    this.tdUnderlay.className = 'td-underlay';
    this.tdOverlay.className = 'td-overlay';
    if (mode === 'armed' || mode === 'warn' || mode === 'critical') {
      this.tdUnderlay.classList.add('td-armed');
      this.syncRimHoverClass();
    } else if (mode === 'dropped') {
      this.tdOverlay.classList.add('td-dropped');
      const ranks = next.orientation === 'white' ? ['7', '6', '5', '4', '3', '2'] : ['2', '3', '4', '5', '6', '7'];
      const files = next.orientation === 'white' ? ['b', 'c', 'd', 'e', 'f', 'g'] : ['g', 'f', 'e', 'd', 'c', 'b'];
      this.innerRanksEl.innerHTML = ranks.map((r) => `<span>${r}</span>`).join('');
      this.innerFilesEl.innerHTML = files.map((f) => `<span>${f}</span>`).join('');
    }
  }

  private squareToPercent(sq: Square, orientation: Color): { left: number; top: number } {
    const file = squareFile(sq);
    const rank = squareRank(sq);
    const col = orientation === 'white' ? file : 7 - file;
    const row = orientation === 'white' ? 7 - rank : rank;
    return { left: col * 12.5, top: row * 12.5 };
  }

  /** Animate pieces falling off the rim into the dark abyss. */
  triggerDropAnimation(pieces: readonly DroppedPiece[], orientation: Color): void {
    if (pieces.length === 0) return;
    clearTimeout(this.fallAnimTimer);
    this.fallLayer.innerHTML = '';
    for (const item of pieces) {
      const el = document.createElement('div');
      el.className = 'td-falling-piece';
      const pos = this.squareToPercent(item.square, orientation);
      el.style.left = `${pos.left}%`;
      el.style.top = `${pos.top}%`;
      el.innerHTML = pieceIconHtml(item.piece.color, item.piece.role, '', true);
      this.fallLayer.appendChild(el);
    }
    this.fallAnimTimer = setTimeout(() => {
      this.fallLayer.innerHTML = '';
    }, 760);
  }

  /** Render glowing clickable promotion badges on pawns stranded on rank 7 (White) or rank 2 (Black) post-drop. */
  private renderInPlaceButtons(next: BoardRenderState, canMove: boolean): void {
    this.inPlaceLayer.innerHTML = '';
    if (!canMove) return;
    const squares = next.position.inPlacePromotableSquares();
    for (const sq of squares) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const sqLabel = makeSquare(sq);
      btn.className = 'td-inplace-btn';
      btn.title = `Promote pawn on ${sqLabel} in place and move it`;
      btn.setAttribute('aria-label', `Promote stranded pawn on ${sqLabel} in place`);
      const coords = this.squareToPercent(sq, next.orientation);
      btn.style.left = `${coords.left}%`;
      btn.style.top = `${coords.top}%`;
      btn.innerHTML = `<span class="td-inplace-badge">=Q</span>`;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.openInPlacePicker(sq);
      });
      btn.addEventListener('contextmenu', (e) => e.preventDefault());
      this.inPlaceLayer.appendChild(btn);
    }
  }

  private openInPlacePicker(sq: Square): void {
    if (!this.state) return;
    const options = this.state.position.inPlacePromotionOptions(sq);
    const roles = PROMO_ROLES.filter((r) => options.has(r));
    if (roles.length === 0) return;

    this.showPromotionPicker(sq, this.state.position.turn, roles, (role) => {
      this.enterInPlaceMoveStep(sq, role, options.get(role) ?? []);
    });
  }

  private enterInPlaceMoveStep(sq: Square, role: PromoRole, targets: Square[]): void {
    if (!this.state) return;
    this.activeInPlaceSq = sq;
    this.activeInPlaceRole = role;
    this.inPlaceLayer.innerHTML = '';
    this.pickerHost.innerHTML = '';

    const sqName = makeSquare(sq) as Key;
    const destKeys = targets.map((t) => makeSquare(t) as Key);
    const destMap = new Map<Key, Key[]>([[sqName, destKeys]]);

    // Visually preview promoted piece on the square and restrict moves strictly to it
    const diff = new Map<Key, Piece | undefined>([[sqName, { color: this.state.position.turn, role }]]);
    this.ground.setPieces(diff);
    this.ground.set({
      movable: {
        free: false,
        color: this.state.position.turn,
        dests: destMap,
      },
    });
    this.ground.selectSquare(sqName, true);

    const bar = document.createElement('div');
    bar.className = 'promo-cancel-bar';
    bar.innerHTML = `<span>Move promoted ${role} from <strong>${sqName}</strong></span>`;
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'act';
    cancelBtn.textContent = 'cancel (esc)';
    cancelBtn.addEventListener('click', () => this.cancelPendingPromotion());
    bar.appendChild(cancelBtn);
    this.pickerHost.appendChild(bar);
  }

  private cancelPendingPromotion(): void {
    if (!this.state) return;
    this.render(this.state);
  }

  private handleGroundMove(orig: Key, dest: Key): void {
    if (!this.state || !this.onMoveCb) return;
    const pos = this.state.position;
    const from = parseSquare(orig);
    const to = parseSquare(dest);
    if (from === undefined || to === undefined) {
      this.render(this.state);
      return;
    }

    // Active step 2 of an in-place promotion turn
    if (this.activeInPlaceSq !== null && this.activeInPlaceRole !== null) {
      const sq = this.activeInPlaceSq;
      const role = this.activeInPlaceRole;
      if (from === sq) {
        const uci = moveToUci({ from, to, inPlacePromotion: role }, pos.rules.chess960);
        this.activeInPlaceSq = null;
        this.activeInPlaceRole = null;
        this.pickerHost.innerHTML = '';
        this.onMoveCb(uci);
        return;
      }
      this.render(this.state);
      return;
    }

    // Find matching legal moves
    const matches = pos.legalMoves().filter((m) => {
      if (m.inPlacePromotion) return false;
      if (m.from === from && m.to === to) return true;
      if (m.castlingSide && m.from === from && !pos.rules.chess960) {
        return to === kingCastlesTo(pos.turn, m.castlingSide);
      }
      return false;
    });

    if (matches.length === 0) {
      this.render(this.state);
      return;
    }

    // Normal pawn promotion picker
    const promos = matches.filter((m) => m.promotion !== undefined);
    if (promos.length > 0) {
      const roles = PROMO_ROLES.filter((r) => promos.some((m) => m.promotion === r));
      this.showPromotionPicker(to, pos.turn, roles, (role) => {
        const chosen = promos.find((m) => m.promotion === role);
        this.pickerHost.innerHTML = '';
        if (chosen && this.onMoveCb) {
          this.onMoveCb(moveToUci(chosen, pos.rules.chess960));
        }
      });
      return;
    }

    this.onMoveCb(moveToUci(matches[0], pos.rules.chess960));
  }

  private showPromotionPicker(
    anchorSq: Square,
    color: Color,
    roles: readonly PromoRole[],
    onSelect: (role: PromoRole) => void,
  ): void {
    if (!this.state) return;
    this.pickerHost.innerHTML = '';

    const backdrop = document.createElement('div');
    backdrop.className = 'promo-backdrop';
    backdrop.addEventListener('click', () => this.cancelPendingPromotion());
    this.pickerHost.appendChild(backdrop);

    const picker = document.createElement('div');
    const coords = this.squareToPercent(anchorSq, this.state.orientation);
    const fromBottom = coords.top > 50;
    picker.className = `promo-picker${fromBottom ? ' from-bottom' : ''}`;
    picker.setAttribute('role', 'dialog');
    picker.setAttribute('aria-modal', 'true');
    picker.setAttribute('aria-label', 'Choose promotion piece');
    picker.style.left = `${coords.left}%`;
    if (!fromBottom) {
      picker.style.top = `${coords.top}%`;
    } else {
      picker.style.bottom = `${100 - coords.top - 12.5}%`;
    }

    let firstBtn: HTMLButtonElement | null = null;
    for (const role of roles) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'promo-choice';
      btn.title = `Promote to ${role}`;
      btn.setAttribute('aria-label', `Promote to ${role}`);
      btn.innerHTML = pieceIconHtml(color, role, '', true);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        onSelect(role);
      });
      if (!firstBtn) firstBtn = btn;
      picker.appendChild(btn);
    }

    this.pickerHost.appendChild(picker);
    firstBtn?.focus();
  }
}
