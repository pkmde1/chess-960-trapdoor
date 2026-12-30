import './ui/styles.css';
import { NostrRelayTransport } from './net/nostrTransport';
import { encodeRoomHash, parseRoomHash, type RoomInvite } from './net/protocol';
import { RoomController } from './net/roomController';
import { LobbyView } from './ui/lobbyView';
import { RoomView } from './ui/roomView';

const PIECE_SET_KEY = 'c960td_pieces';
const HOST_FLAG_PREFIX = 'c960td_host_';
const LAST_HOST_ROOM_KEY = 'c960td_last_host_room';

class App {
  private readonly root: HTMLElement;
  private readonly toastStack: HTMLElement;
  private currentView: { destroy(): void } | null = null;
  private activeController: RoomController | null = null;
  private pieceSet: 'neo' | 'cburnett' = 'neo';
  private pendingPlayerName = '';

  constructor(root: HTMLElement) {
    this.root = root;
    this.toastStack = document.createElement('div');
    this.toastStack.className = 'toast-stack';
    this.toastStack.setAttribute('role', 'status');
    this.toastStack.setAttribute('aria-live', 'polite');
    document.body.appendChild(this.toastStack);

    this.pieceSet = this.loadPieceSet();
    this.applyPieceSet();

    window.addEventListener('hashchange', () => this.routeFromHash());
    this.routeFromHash();
  }

  private loadPieceSet(): 'neo' | 'cburnett' {
    try {
      return localStorage.getItem(PIECE_SET_KEY) === 'cburnett' ? 'cburnett' : 'neo';
    } catch {
      return 'neo';
    }
  }

  private applyPieceSet(): void {
    document.body.classList.toggle('pieces-neo', this.pieceSet === 'neo');
    document.body.classList.toggle('pieces-cburnett', this.pieceSet === 'cburnett');
  }

  private pieceSetLabel(): string {
    return this.pieceSet === 'neo' ? 'Neo' : 'CBurnett (Lichess)';
  }

  private togglePieceSet(): string {
    this.pieceSet = this.pieceSet === 'neo' ? 'cburnett' : 'neo';
    try {
      localStorage.setItem(PIECE_SET_KEY, this.pieceSet);
    } catch {
      // Ignore
    }
    this.applyPieceSet();
    return this.pieceSetLabel();
  }

  private markRoomHost(roomId: string): void {
    try {
      sessionStorage.setItem(`${HOST_FLAG_PREFIX}${roomId}`, '1');
      localStorage.setItem(LAST_HOST_ROOM_KEY, roomId);
    } catch {
      // Ignore
    }
  }

  private isSameBrowserOwnRoom(roomId: string): boolean {
    try {
      return localStorage.getItem(LAST_HOST_ROOM_KEY) === roomId;
    } catch {
      return false;
    }
  }

  private isRoomHost(roomId: string): boolean {
    try {
      return sessionStorage.getItem(`${HOST_FLAG_PREFIX}${roomId}`) === '1';
    } catch {
      return false;
    }
  }

  private loadSavedName(): string {
    if (this.pendingPlayerName) return this.pendingPlayerName;
    try {
      return localStorage.getItem('c960td_name') ?? '';
    } catch {
      return '';
    }
  }

  private clearActive(): void {
    this.currentView?.destroy();
    this.currentView = null;
    this.activeController?.destroy();
    this.activeController = null;
    this.root.innerHTML = '';
  }

  private routeFromHash(): void {
    const invite = parseRoomHash(window.location.hash);
    if (invite) {
      const host = this.isRoomHost(invite.roomId);
      // Real remote guests keep their saved display name; only skip when the same browser opens its own room in a 2nd tab
      const name = host || this.pendingPlayerName || !this.isSameBrowserOwnRoom(invite.roomId) ? this.loadSavedName() : '';
      this.mountRoom(invite, host, name);
    } else {
      this.mountLobby();
    }
  }

  private mountLobby(): void {
    this.clearActive();
    const lobby = new LobbyView({
      onCreateRoom: (invite, playerName) => {
        this.pendingPlayerName = playerName;
        this.markRoomHost(invite.roomId);
        const hash = encodeRoomHash(invite);
        if (window.location.hash === hash) {
          this.mountRoom(invite, true, playerName);
        } else {
          window.location.hash = hash;
        }
      },
      onJoinRoom: (invite, playerName) => {
        this.pendingPlayerName = playerName;
        const hash = encodeRoomHash(invite);
        if (window.location.hash === hash) {
          this.mountRoom(invite, this.isRoomHost(invite.roomId), playerName);
        } else {
          window.location.hash = hash;
        }
      },
      onToast: (msg) => this.showToast(msg),
    });
    this.currentView = lobby;
    this.root.appendChild(lobby.element);
  }

  private mountRoom(invite: RoomInvite, isHost: boolean, playerName: string): void {
    this.clearActive();
    this.pendingPlayerName = '';
    const transport = new NostrRelayTransport({ roomIdForKey: invite.roomId });
    const controller = new RoomController({
      invite,
      transport,
      isHost,
      playerName,
      persistLocally: true,
    });
    const view = new RoomView(controller, {
      initialPieceSetLabel: this.pieceSetLabel(),
      onNewRoom: () => {
        window.location.hash = '';
      },
      onToast: (msg, isDrop) => this.showToast(msg, isDrop),
      onTogglePieceSet: () => this.togglePieceSet(),
    });

    this.activeController = controller;
    this.currentView = view;
    this.root.appendChild(view.element);
    controller.start();
  }

  showToast(msg: string, isDrop = false): void {
    const el = document.createElement('div');
    el.className = `toast${isDrop ? ' drop-toast' : ''}`;
    el.textContent = msg;
    this.toastStack.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, isDrop ? 4500 : 2800);
  }
}

const rootEl = document.getElementById('app');
if (rootEl) {
  new App(rootEl);
}
