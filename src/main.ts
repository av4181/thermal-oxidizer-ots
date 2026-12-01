import './style.css';
import './dv.css';
import './to.css';
import { App } from './ui/app';

const root = document.querySelector<HTMLDivElement>('#app')!;
const app = new App(root);
(window as unknown as { __app: App }).__app = app;

window.addEventListener('pointerdown', () => app.unlockAudio(), { once: true });
