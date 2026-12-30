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

const CUSTOM_PRESET = TIME_PRESETS.length;
const INT_RE = /^\d+$/;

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

function parseStrictInt(raw: string): number | null {
  const s = raw.trim();
  if (!INT_RE.test(s)) return null;
  const v = Number(s);
  return Number.isSafeInteger(v) ? v : null;
}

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
    this.element = document.createElement('main');
    this.element.className = 'lobby-shell';
    this.element.id = 'main';
    this.element.tabIndex = -1;

    const skip = document.createElement('a');
    skip.className = 'skip';
    skip.href = '#lobby-setup';
    skip.textContent = 'Skip to room setup';
    this.element.appendChild(skip);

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

    const colophon = document.createElement('p');
    colophon.className = 'lobby-colophon';
    colophon.innerHTML = `<a href="https://github.com/pkmde1/chess-960-trapdoor" target="_blank" rel="noopener noreferrer">source &amp; licences</a>`;
    previewWrap.appendChild(colophon);
    grid.appendChild(previewWrap);

    // Right: Every play style settings column
    const panel = document.createElement('div');
    panel.className = 'lobby-panel';
    panel.id = 'lobby-setup';
    panel.tabIndex = -1;
    grid.appendChild(panel);

    panel.innerHTML = `
      <h1 class="lobby-title" translate="no">Chess960<br />Trap Door</h1>
    `;

    const list = document.createElement('div');
    list.className = 'set-list';
    panel.appendChild(list);

    // Chess960 on | off
    const seedInputId = `seed-input-${++rowIdCounter}`;
    const seedRow = this.makeInputRow('Seed', seedInputId);
    list.appendChild(
      this.makeToggleRow(
        'Chess960',
        [
          { value: true, label: 'on' },
          { value: false, label: 'off' },
        ],
        this.chess960,
        (v) => {
          this.chess960 = v;
          seedRow.hidden = !v;
          this.updatePreview();
        },
      ),
    );

    // Seed number + random
    const seedInput = this.makeNumberInput(0, 959, this.seedId, 'Chess960 seed (0 to 959)', seedInputId);
    seedInput.addEventListener('input', () => {
      const v = parseStrictInt(seedInput.value);
      if (v !== null && v >= 0 && v <= 959) {
        this.seedId = v;
        this.updatePreview();
      }
    });
    seedInput.addEventListener('change', () => {
      const raw = parseStrictInt(seedInput.value);
      this.seedId = raw !== null ? Math.max(0, Math.min(959, raw)) : this.seedId;
      seedInput.value = String(this.seedId);
      this.updatePreview();
    });
    const rollBtn = this.makeAct('random', () => {
      this.seedId = randomChess960Id();
      seedInput.value = String(this.seedId);
      this.updatePreview();
    });
    seedRow.querySelector<HTMLElement>('.set-ctl')!.append(this.makeHash(), seedInput, rollBtn);
    list.appendChild(seedRow);

    // Trap door on | off
    const dropInputId = `drop-input-${++rowIdCounter}`;
    const dropRow = this.makeInputRow('Drops after', dropInputId);
    list.appendChild(
      this.makeToggleRow(
        'Trap door',
        [
          { value: true, label: 'on' },
          { value: false, label: 'off' },
        ],
        this.trapDoor,
        (v) => {
          this.trapDoor = v;
          dropRow.hidden = !v;
          this.updatePreview();
        },
      ),
    );

    // Drop move number
    const dropInput = this.makeNumberInput(
      DROP_MOVE_MIN,
      DROP_MOVE_MAX,
      this.dropMove,
      'Drop after Black move number',
      dropInputId,
    );
    dropInput.addEventListener('input', () => {
      const v = parseStrictInt(dropInput.value);
      if (v !== null && v >= DROP_MOVE_MIN && v <= DROP_MOVE_MAX) {
        this.dropMove = v;
        this.updatePreview();
      }
    });
    dropInput.addEventListener('change', () => {
      const raw = parseStrictInt(dropInput.value);
      this.dropMove = raw !== null ? Math.max(DROP_MOVE_MIN, Math.min(DROP_MOVE_MAX, raw)) : this.dropMove;
      dropInput.value = String(this.dropMove);
      this.updatePreview();
    });
    const dropPre = document.createElement('span');
    dropPre.className = 'set-word';
    dropPre.textContent = "black's move";
    const dropNote = document.createElement('span');
    dropNote.className = 'set-note';
    dropNote.textContent = `${DROP_MOVE_MIN} to ${DROP_MOVE_MAX}, default 12`;
    dropRow.querySelector<HTMLElement>('.set-ctl')!.append(dropPre, dropInput, dropNote);
    list.appendChild(dropRow);

    // Clock presets + custom
    const customRow = this.makeGroupRow('Custom');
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
      const v = parseStrictInt(minInp.value);
      if (v !== null && v >= 1 && v <= 180) this.customMinutes = v;
    });
    minInp.addEventListener('change', () => {
      const raw = parseStrictInt(minInp.value);
      this.customMinutes = raw !== null ? Math.max(1, Math.min(180, raw)) : this.customMinutes;
      minInp.value = String(this.customMinutes);
    });
    const incInp = this.makeNumberInput(0, 120, this.customIncSec, 'Custom increment in seconds');
    incInp.addEventListener('input', () => {
      const v = parseStrictInt(incInp.value);
      if (v !== null && v >= 0 && v <= 120) this.customIncSec = v;
    });
    incInp.addEventListener('change', () => {
      const raw = parseStrictInt(incInp.value);
      this.customIncSec = raw !== null ? Math.max(0, Math.min(120, raw)) : this.customIncSec;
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
      this.makeToggleRow<Color | 'random'>(
        'Play as',
        [
          { value: 'white', label: 'white' },
          { value: 'random', label: 'random' },
          { value: 'black', label: 'black' },
        ],
        this.hostSideChoice,
        (v) => {
          this.hostSideChoice = v;
          this.updatePreview();
        },
      ),
    );

    // Display name
    const nameInputId = `name-input-${++rowIdCounter}`;
    const nameRow = this.makeInputRow('Name', nameInputId);
    const nameInput = document.createElement('input');
    nameInput.id = nameInputId;
    nameInput.type = 'text';
    nameInput.className = 'line-input';
    nameInput.name = 'display-name';
    nameInput.maxLength = 24;
    nameInput.autocomplete = 'off';
    nameInput.spellcheck = false;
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
        joinInput.focus();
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

  /** Credits-style row for a control group. */
  private makeGroupRow(label: string): HTMLElement {
    const id = `set-lab-${++rowIdCounter}`;
    const row = document.createElement('div');
    row.className = 'set-row';
    row.innerHTML = `<span class="lab" id="${id}">${label}</span><div class="set-ctl" role="group" aria-labelledby="${id}"></div>`;
    return row;
  }

  /** Credits-style row wired with a clickable <label for> for a single input. */
  private makeInputRow(label: string, inputId: string): HTMLElement {
    const row = document.createElement('div');
    row.className = 'set-row';
    row.innerHTML = `<label class="lab" for="${inputId}">${label}</label><div class="set-ctl"></div>`;
    return row;
  }

  /** Lowercase word toggles split by pipes; the pressed one carries the slab. */
  private makeToggleRow<T>(
    label: string,
    options: readonly ToggleOption<T>[],
    initial: T,
    onChange: (value: T) => void,
  ): HTMLElement {
    const row = this.makeGroupRow(label);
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

  private makeNumberInput(
    min: number,
    max: number,
    value: number,
    ariaLabel: string,
    id?: string,
  ): HTMLInputElement {
    const inp = document.createElement('input');
    if (id) inp.id = id;
    inp.type = 'number';
    inp.step = '1';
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
