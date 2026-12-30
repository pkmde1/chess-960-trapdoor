import type { Color } from 'chessops/types';
import { chess960BackRank, randomChess960Id, STANDARD_960_ID } from '../engine/chess960';
import { TrapDoorPosition } from '../engine/trapdoor';
import {
  DROP_MOVE_MAX,
  DROP_MOVE_MIN,
  encodeRoomHash,
  generateRoomId,
  parseRoomHash,
  type RoomInvite,
  type TimeControl,
} from '../net/protocol';
import { BoardView } from './boardView';
import { copyToClipboard } from './clipboard';

interface TimePreset {
  label: string;
  tc: TimeControl | null;
}

const TIME_PRESETS: readonly TimePreset[] = [
  { label: '3+0', tc: { initialMs: 180_000, incrementMs: 0 } },
  { label: '3+2', tc: { initialMs: 180_000, incrementMs: 2_000 } },
  { label: '5+0', tc: { initialMs: 300_000, incrementMs: 0 } },
  { label: '5+3', tc: { initialMs: 300_000, incrementMs: 3_000 } },
  { label: '10+0', tc: { initialMs: 600_000, incrementMs: 0 } },
  { label: '10+5', tc: { initialMs: 600_000, incrementMs: 5_000 } },
  { label: '15+10', tc: { initialMs: 900_000, incrementMs: 10_000 } },
  { label: 'untimed', tc: null },
];

const CUSTOM_PRESET = TIME_PRESETS.length; // index used for the "custom" toggle

export interface LobbyCallbacks {
  onCreateRoom: (invite: RoomInvite, playerName: string) => void;
  onJoinRoom: (invite: RoomInvite, playerName: string) => void;
  onToast: (msg: string) => void;
}

interface ToggleOption<T> {
  value: T;
  label: string;
}

let rowIdCounter = 0;

export class LobbyView {
  readonly element: HTMLElement;
  private readonly previewBoard: BoardView;
  private readonly caption: HTMLElement;

  private chess960 = true;
  private seedId = randomChess960Id();
  private trapDoor = true;
  private dropMove = 12;
  private selectedPresetIndex = 3; // 5+3, or CUSTOM_PRESET
  private customMinutes = 7;
  private customIncSec = 5;
  private hostSideChoice: Color | 'random' = 'random';
  private playerName = '';

  constructor(private readonly callbacks: LobbyCallbacks) {
    this.element = document.createElement('div');
    this.element.className = 'lobby-shell';

    const grid = document.createElement('div');
    grid.className = 'lobby-grid';
    this.element.appendChild(grid);

    // Left: live board preview (Chess.com board)
    const previewWrap = document.createElement('div');
    previewWrap.className = 'lobby-preview-wrap';
    this.previewBoard = new BoardView({ viewOnly: true });
    previewWrap.appendChild(this.previewBoard.element);
    this.caption = document.createElement('p');
    this.caption.className = 'preview-caption';
    previewWrap.appendChild(this.caption);
    grid.appendChild(previewWrap);

    // Right: Every play style settings column
    const panel = document.createElement('div');
    panel.className = 'lobby-panel';
    grid.appendChild(panel);

    panel.innerHTML = `
      <h1 class="lobby-title" translate="no">Chess960<br />Trap Door</h1>
      <p class="lobby-lede">Two players, one link. Fischer Random and Chess.com's shrinking board, each switched on or off before the game.</p>
    `;

    const list = document.createElement('div');
    list.className = 'set-list';
    panel.appendChild(list);

    // Chess960 on | off
    const seedRow = this.makeRow('Seed');
    list.appendChild(
      this.makeToggleRow('Chess960', [
        { value: true, label: 'on' },
        { value: false, label: 'off' },
      ], this.chess960, (v) => {
        this.chess960 = v;
        seedRow.hidden = !v;
        this.updatePreview();
      }),
    );

    // Seed number + random
    const seedInput = this.makeNumberInput(0, 959, this.seedId, 'Chess960 seed (0 to 959)');
    seedInput.addEventListener('input', () => {
      const v = parseInt(seedInput.value, 10);
      if (Number.isInteger(v) && v >= 0 && v <= 959) {
        this.seedId = v;
        this.updatePreview();
      }
    });
    seedInput.addEventListener('change', () => {
      const raw = parseInt(seedInput.value, 10);
      this.seedId = Number.isInteger(raw) ? Math.max(0, Math.min(959, raw)) : this.seedId;
      seedInput.value = String(this.seedId);
      this.updatePreview();
    });
    const rollBtn = this.makeAct('random', () => {
      this.seedId = randomChess960Id();
      seedInput.value = String(this.seedId);
      this.updatePreview();
    });
    const seedCtl = seedRow.querySelector<HTMLElement>('.set-ctl')!;
    seedCtl.append(this.makeHash(), seedInput, rollBtn);
    list.appendChild(seedRow);

    // Trap door on | off
    const dropRow = this.makeRow('Drops after');
    list.appendChild(
      this.makeToggleRow('Trap door', [
        { value: true, label: 'on' },
        { value: false, label: 'off' },
      ], this.trapDoor, (v) => {
        this.trapDoor = v;
        dropRow.hidden = !v;
        this.updatePreview();
      }),
    );

    // Drop move number
    const dropInput = this.makeNumberInput(DROP_MOVE_MIN, DROP_MOVE_MAX, this.dropMove, 'Drop after Black move number');
    dropInput.addEventListener('input', () => {
      const v = parseInt(dropInput.value, 10);
      if (Number.isInteger(v) && v >= DROP_MOVE_MIN && v <= DROP_MOVE_MAX) {
        this.dropMove = v;
        this.updatePreview();
      }
    });
    dropInput.addEventListener('change', () => {
      const raw = parseInt(dropInput.value, 10);
      this.dropMove = Number.isInteger(raw) ? Math.max(DROP_MOVE_MIN, Math.min(DROP_MOVE_MAX, raw)) : this.dropMove;
      dropInput.value = String(this.dropMove);
      this.updatePreview();
    });
    const dropPre = document.createElement('span');
    dropPre.className = 'set-word';
    dropPre.textContent = "black's move";
    const dropNote = document.createElement('span');
    dropNote.className = 'set-note';
    dropNote.textContent = `${DROP_MOVE_MIN} to ${DROP_MOVE_MAX}, Chess.com uses 12`;
    dropRow.querySelector<HTMLElement>('.set-ctl')!.append(dropPre, dropInput, dropNote);
    list.appendChild(dropRow);

    // Clock presets + custom
    const customRow = this.makeRow('Custom');
    customRow.hidden = true;
    const clockOptions: ToggleOption<number>[] = TIME_PRESETS.map((p, i) => ({ value: i, label: p.label }));
    clockOptions.push({ value: CUSTOM_PRESET, label: 'custom' });
    list.appendChild(
      this.makeToggleRow('Clock', clockOptions, this.selectedPresetIndex, (v) => {
        this.selectedPresetIndex = v;
        customRow.hidden = v !== CUSTOM_PRESET;
      }),
    );

    const minInp = this.makeNumberInput(1, 180, this.customMinutes, 'Custom minutes');
    minInp.addEventListener('input', () => {
      const v = parseInt(minInp.value, 10);
      if (Number.isInteger(v) && v >= 1 && v <= 180) this.customMinutes = v;
    });
    minInp.addEventListener('change', () => {
      const raw = parseInt(minInp.value, 10);
      this.customMinutes = Number.isInteger(raw) ? Math.max(1, Math.min(180, raw)) : this.customMinutes;
      minInp.value = String(this.customMinutes);
    });
    const incInp = this.makeNumberInput(0, 120, this.customIncSec, 'Custom increment in seconds');
    incInp.addEventListener('input', () => {
      const v = parseInt(incInp.value, 10);
      if (Number.isInteger(v) && v >= 0 && v <= 120) this.customIncSec = v;
    });
    incInp.addEventListener('change', () => {
      const raw = parseInt(incInp.value, 10);
      this.customIncSec = Number.isInteger(raw) ? Math.max(0, Math.min(120, raw)) : this.customIncSec;
      incInp.value = String(this.customIncSec);
    });
    const minWord = document.createElement('span');
    minWord.className = 'set-word';
    minWord.textContent = 'min +';
    const secWord = document.createElement('span');
    secWord.className = 'set-word';
    secWord.textContent = 'sec';
    customRow.querySelector<HTMLElement>('.set-ctl')!.append(minInp, minWord, incInp, secWord);
    list.appendChild(customRow);

    // Play as
    list.appendChild(
      this.makeToggleRow<Color | 'random'>('Play as', [
        { value: 'white', label: 'white' },
        { value: 'random', label: 'random' },
        { value: 'black', label: 'black' },
      ], this.hostSideChoice, (v) => {
        this.hostSideChoice = v;
        this.updatePreview();
      }),
    );

    // Display name
    const nameRow = this.makeRow('Name');
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.className = 'line-input';
    nameInput.name = 'display-name';
    nameInput.maxLength = 24;
    nameInput.autocomplete = 'off';
    nameInput.spellcheck = false;
    nameInput.setAttribute('aria-label', 'Display name');
    nameInput.placeholder = 'optional, e.g. Alex…';
    nameInput.value = this.loadSavedName();
    this.playerName = nameInput.value;
    nameInput.addEventListener('input', () => {
      this.playerName = nameInput.value.trim();
      this.saveName(this.playerName);
    });
    nameRow.querySelector<HTMLElement>('.set-ctl')!.appendChild(nameInput);
    list.appendChild(nameRow);

    // Create Room: the one inverted ink block on the page
    const createBtn = document.createElement('button');
    createBtn.type = 'button';
    createBtn.className = 'cta';
    createBtn.innerHTML = `<span class="cta-main">Create room</span><span class="cta-sub">and copy the invite link</span>`;
    createBtn.addEventListener('click', () => this.createRoom());
    panel.appendChild(createBtn);

    // Join an existing room
    const joinRow = document.createElement('div');
    joinRow.className = 'join-row';
    const joinInput = document.createElement('input');
    joinInput.type = 'url';
    joinInput.className = 'line-input';
    joinInput.name = 'invite-link';
    joinInput.autocomplete = 'off';
    joinInput.spellcheck = false;
    joinInput.setAttribute('aria-label', 'Room invite link');
    joinInput.placeholder = 'have a link? paste it here…';
    const doJoin = () => {
      const raw = joinInput.value.trim();
      const hashIdx = raw.indexOf('#');
      const parsed = parseRoomHash(hashIdx >= 0 ? raw.slice(hashIdx) : raw);
      if (!parsed) {
        this.callbacks.onToast('Paste a full invite link containing #room=…');
        return;
      }
      this.callbacks.onJoinRoom(parsed, this.playerName);
    };
    const joinBtn = this.makeAct('join', doJoin);
    joinInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') doJoin();
    });
    joinRow.append(joinInput, joinBtn);
    panel.appendChild(joinRow);

    this.updatePreview();
  }

  private createRoom(): void {
    const hostColor: Color =
      this.hostSideChoice === 'random' ? (Math.random() < 0.5 ? 'white' : 'black') : this.hostSideChoice;
    const useCustom = this.selectedPresetIndex === CUSTOM_PRESET;
    const invite: RoomInvite = {
      roomId: generateRoomId(),
      rules: {
        chess960: this.chess960,
        trapDoor: this.trapDoor,
        dropMove: this.dropMove,
      },
      chess960Id: this.chess960 ? this.seedId : STANDARD_960_ID,
      timeControl: useCustom
        ? { initialMs: this.customMinutes * 60_000, incrementMs: this.customIncSec * 1_000 }
        : TIME_PRESETS[this.selectedPresetIndex].tc,
      hostColor,
    };
    const fullUrl = `${window.location.origin}${window.location.pathname}${encodeRoomHash(invite)}`;
    void copyToClipboard(fullUrl).then((ok) => {
      this.callbacks.onToast(ok ? 'Invite link copied' : 'Room created. Copy the invite link from the sidebar.');
    });
    this.callbacks.onCreateRoom(invite, this.playerName);
  }

  /** Credits-style row: small label left, control right, 1px rule under. */
  private makeRow(label: string): HTMLElement {
    const id = `set-lab-${++rowIdCounter}`;
    const row = document.createElement('div');
    row.className = 'set-row';
    row.innerHTML = `<span class="lab" id="${id}">${label}</span><div class="set-ctl" role="group" aria-labelledby="${id}"></div>`;
    return row;
  }

  /** Lowercase word toggles split by pipes; the pressed one carries the slab. */
  private makeToggleRow<T>(
    label: string,
    options: readonly ToggleOption<T>[],
    initial: T,
    onChange: (value: T) => void,
  ): HTMLElement {
    const row = this.makeRow(label);
    const ctl = row.querySelector<HTMLElement>('.set-ctl')!;
    const group = document.createElement('div');
    group.className = 'tgs pipes';
    const buttons: HTMLButtonElement[] = [];
    options.forEach((opt) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tg inv';
      btn.textContent = opt.label;
      btn.setAttribute('aria-pressed', String(opt.value === initial));
      btn.addEventListener('click', () => {
        buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(options[i].value === opt.value)));
        onChange(opt.value);
      });
      buttons.push(btn);
      group.appendChild(btn);
    });
    ctl.appendChild(group);
    return row;
  }

  private makeNumberInput(min: number, max: number, value: number, ariaLabel: string): HTMLInputElement {
    const inp = document.createElement('input');
    inp.type = 'number';
    inp.className = 'line-input num';
    inp.min = String(min);
    inp.max = String(max);
    inp.inputMode = 'numeric';
    inp.autocomplete = 'off';
    inp.name = ariaLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    inp.setAttribute('aria-label', ariaLabel);
    inp.value = String(value);
    return inp;
  }

  private makeAct(label: string, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'act';
    btn.textContent = label;
    btn.addEventListener('click', onClick);
    return btn;
  }

  private makeHash(): HTMLElement {
    const el = document.createElement('span');
    el.className = 'set-word';
    el.setAttribute('aria-hidden', 'true');
    el.textContent = '#';
    return el;
  }

  private updatePreview(): void {
    const effectiveSeed = this.chess960 ? this.seedId : STANDARD_960_ID;
    const pos = TrapDoorPosition.fromStart(
      { chess960: this.chess960, trapDoor: this.trapDoor, dropMove: this.dropMove },
      effectiveSeed,
    );
    const orientation: Color = this.hostSideChoice === 'black' ? 'black' : 'white';
    this.previewBoard.render({
      position: pos,
      orientation,
      interactive: false,
      localColor: null,
      rimModeOverride: this.trapDoor ? 'armed' : 'none',
    });

    const baseText = this.chess960
      ? `Position ${this.seedId}, back rank ${chess960BackRank(this.seedId)}`
      : 'Standard starting position';
    this.caption.textContent = this.trapDoor
      ? `${baseText}. The outer ring drops after Black's move ${this.dropMove}.`
      : `${baseText}.`;
  }

  private loadSavedName(): string {
    try {
      return localStorage.getItem('c960td_name') ?? '';
    } catch {
      return '';
    }
  }

  private saveName(val: string): void {
    try {
      localStorage.setItem('c960td_name', val);
    } catch {
      // Ignore
    }
  }

  destroy(): void {
    this.previewBoard.destroy();
  }
}
