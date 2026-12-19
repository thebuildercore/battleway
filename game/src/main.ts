import './style.css';
import { GameEngine } from './game/GameEngine';
import { LocalMatchSimulator } from './game/LocalMatchSimulator';
import { HudOverlay } from './hud';

const container = document.getElementById('game-container');
const hudRoot = document.getElementById('hud-root');

if (!container || !hudRoot) {
  throw new Error('Missing #game-container or #hud-root in index.html');
}

const params = new URLSearchParams(window.location.search);
const roomId = params.get('room') || 'arena-1';

let simulator: LocalMatchSimulator;

const engine = new GameEngine(container, {
  onLaneMove: (targetLane) => {
    simulator.handleLocalLaneMove(targetLane);
  },
  onPlayerAction: (action) => {
    simulator.handleLocalAction(action);
  },
  onPlayerAttack: (attackType) => {
    simulator.handleLocalAttack(attackType);
  },
  onMarketCall: (direction) => {
    simulator.handleLocalMarketCall(direction);
  },
  onPlayerHit: (_targetId, _damage) => {
    // Hook for future Solana / MagicBlock on-chain state dispatch
  },
  onCratePickup: (_crateId) => {
    // Hook for future Solana / MagicBlock on-chain state dispatch
  },
});

let hud: HudOverlay;

simulator = new LocalMatchSimulator(
  engine,
  (snapshot, feedMessage) => {
    hud.render(snapshot, feedMessage);
  },
  roomId
);

hud = new HudOverlay(hudRoot, engine, simulator);
simulator.enterLobby(1);

window.addEventListener('beforeunload', () => {
  simulator.stop();
  engine.destroy();
});
