import './style.css';
import { GameEngine } from './game/GameEngine';
import { LocalMatchSimulator } from './game/LocalMatchSimulator';
import { OnChainMatchController } from './game/OnChainMatchController';
import { HudOverlay, type GameMode } from './hud';

const container = document.getElementById('game-container');
const hudRoot = document.getElementById('hud-root');

if (!container || !hudRoot) {
  throw new Error('Missing #game-container or #hud-root in index.html');
}

const params = new URLSearchParams(window.location.search);
const roomId = params.get('room') || 'arena-1';
const initialLobbyId = params.get('lobby');
const initialMode: GameMode =
  params.get('mode') === 'devnet' || initialLobbyId !== null ? 'DEVNET' : 'LOCAL';

let mode: GameMode = initialMode;
let lastDevnetLobbyId: string | null = initialLobbyId;
let syncedDevnetLobbyId: string | null | undefined = undefined;
let simulator: LocalMatchSimulator;
let onChain: OnChainMatchController;
let hud: HudOverlay;

function syncDevnetLobbyUrl(lobbyId: string | null): void {
  lastDevnetLobbyId = lobbyId;
  if (mode !== 'DEVNET' || syncedDevnetLobbyId === lobbyId) return;
  syncedDevnetLobbyId = lobbyId;
  const url = new URL(window.location.href);
  url.searchParams.set('mode', 'devnet');
  if (lobbyId) {
    url.searchParams.set('lobby', lobbyId);
  } else {
    url.searchParams.delete('lobby');
  }
  const next = url.toString();
  if (next !== window.location.href) {
    window.history.replaceState({}, '', next);
  }
}

const engine = new GameEngine(container, {
  onLaneMove: (targetLane) => {
    if (mode === 'LOCAL') {
      simulator.handleLocalLaneMove(targetLane);
    } else {
      onChain.handleLocalLaneMove(targetLane);
    }
  },
  onPlayerAction: (action) => {
    if (mode === 'LOCAL') {
      simulator.handleLocalAction(action);
    } else {
      onChain.handleLocalAction(action);
    }
  },
  onPlayerAttack: (attackType) => {
    if (mode === 'LOCAL') {
      simulator.handleLocalAttack(attackType);
    } else {
      onChain.handleLocalAttack(attackType);
    }
  },
  onMarketCall: (direction) => {
    if (mode === 'LOCAL') {
      simulator.handleLocalMarketCall(direction);
    } else {
      const state = onChain.getViewState();
      if (state.game?.status === 'Live' && state.game.phase === 'Committing') {
        void onChain.predict(direction);
      }
    }
  },
  onPlayerHit: (_targetId, _damage) => {
    // Local-only combat feedback; on-chain HP is driven by SOL/USD window settlement.
  },
  onCratePickup: (_crateId) => {
    // Local-only crate pickup.
  },
});

let lastLocalHudTime = 0;
let lastLocalPhase = '';

simulator = new LocalMatchSimulator(
  engine,
  (snapshot, feedMessage) => {
    if (mode !== 'LOCAL') return;
    const now = performance.now();
    if (feedMessage || snapshot.phase !== lastLocalPhase || now - lastLocalHudTime >= 110) {
      lastLocalHudTime = now;
      lastLocalPhase = snapshot.phase;
      hud.renderLocal(snapshot, feedMessage);
    }
  },
  roomId
);

onChain = new OnChainMatchController(engine, (snapshot, viewState, feedMessage) => {
  if (mode === 'DEVNET') {
    syncDevnetLobbyUrl(viewState.selectedLobbyId);
    hud.renderOnChain(snapshot, viewState, feedMessage);
  }
});

function setMode(nextMode: GameMode): void {
  if (mode === nextMode) return;
  mode = nextMode;
  const url = new URL(window.location.href);
  if (nextMode === 'DEVNET') {
    simulator.stop();
    url.searchParams.set('mode', 'devnet');
    if (lastDevnetLobbyId) {
      url.searchParams.set('lobby', lastDevnetLobbyId);
    } else {
      url.searchParams.delete('lobby');
    }
    window.history.replaceState({}, '', url.toString());
    syncedDevnetLobbyId = lastDevnetLobbyId;
    onChain.start(lastDevnetLobbyId);
  } else {
    lastDevnetLobbyId = onChain.getViewState().selectedLobbyId;
    onChain.stop();
    url.searchParams.delete('mode');
    url.searchParams.delete('lobby');
    window.history.replaceState({}, '', url.toString());
    syncedDevnetLobbyId = undefined;
    simulator.enterLobby(1);
  }
}

hud = new HudOverlay(hudRoot, engine, simulator, onChain, setMode);

if (initialMode === 'DEVNET') {
  onChain.start(initialLobbyId);
} else {
  simulator.enterLobby(1);
}

window.addEventListener('beforeunload', () => {
  simulator.stop();
  onChain.stop();
  engine.destroy();
});
