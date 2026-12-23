import './styles/hud.css';
import { GameEngine } from './core/GameEngine';

const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
if (!canvas) {
  throw new Error('Missing #game-canvas mount element');
}

const engine = new GameEngine(canvas);
engine.start();
