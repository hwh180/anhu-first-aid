import { SCENE_DATA } from './scene-data.js?v=20261216t';

const noop = () => {};
const FALLBACK_SNAPSHOT = Object.freeze({
  sceneIndex: -1, geometries: 0, textures: 0, programs: 0,
  rafRunning: false, objectNames: Object.freeze([])
});
const FALLBACK_STAGE = Object.freeze({
  mode: 'fallback',
  setScene: noop,
  setReducedMotion: noop,
  setPageVisible: noop,
  resize: noop,
  debugSnapshot: () => FALLBACK_SNAPSHOT,
  destroy: noop
});

const scenes = document.querySelectorAll('[data-scene]');
const canvas = document.querySelector('.presentation-stage');
const controls = document.querySelector('.presentation-controls');
const buttons = Object.fromEntries(
  Array.from(controls.querySelectorAll('[data-action]'), (button) => [button.dataset.action, button])
);
const progress = controls.querySelector('[data-progress-current]');
const lastIndex = SCENE_DATA.length - 1;
const params = new URLSearchParams(location.search);
const forceFallback = params.get('forceFallback') === '1';
const initialScene = Number(params.get('scene') || 0);
const autoplayMs = Number(params.get('autoplayMs') || 0);
const overrideDelay = Number.isFinite(autoplayMs) && autoplayMs > 0 ? autoplayMs : null;
const kiosk = params.get('kiosk') === '1';
const motion = params.get('motion');
const initiallyReduced = motion === 'reduce' ||
  (motion !== 'full' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
const interactive = 'input, textarea, select, button, a';
const keyDirections = new Map([
  ['ArrowRight', 1], ['PageDown', 1], [' ', 1], ['ArrowLeft', -1], ['PageUp', -1]
]);
const events = new AbortController();
const eventOptions = { signal: events.signal };
let stage;
const state = {
  index: Number.isFinite(initialScene)
    ? clampScene(initialScene)
    : Math.max(0, SCENE_DATA.findIndex((scene) => scene.id === params.get('scene'))),
  isTransitioning: false,
  autoplay: false,
  autoplayTimer: null,
  reducedMotion: initiallyReduced,
  pageVisible: !document.hidden
};

function clampScene(index) {
  return Math.max(0, Math.min(lastIndex, Math.trunc(index)));
}

function setActiveScene(index) {
  if (scenes[state.index].contains(document.activeElement)) {
    document.querySelector('.presentation').focus({ preventScroll: true });
  }
  document.documentElement.dataset.activeScene = scenes[index].dataset.scene;
  scenes.forEach((scene, sceneIndex) => {
    const active = sceneIndex === index;
    scene.classList.toggle('is-active', active);
    // The incoming section is still transparent until its entrance settles.
    scene.inert = true;
    if (active) {
      scene.removeAttribute('aria-hidden');
    } else {
      scene.setAttribute('aria-hidden', 'true');
    }
  });
  progress.textContent = index + 1;
  buttons.prev.disabled = index === 0;
  buttons.next.disabled = false;
}

function clearAutoplayTimer() {
  if (state.autoplayTimer !== null) window.clearTimeout(state.autoplayTimer);
  state.autoplayTimer = null;
  scenes[state.index].removeAttribute('data-reading');
}

function canNavigate() {
  return stage && !events.signal.aborted && state.pageVisible && !document.hidden && !state.isTransitioning;
}

function scheduleAutoplay() {
  clearAutoplayTimer();
  if (!state.autoplay || !canNavigate()) return;
  const section = scenes[state.index];
  // Keep one timer across two reading cues and the final hold. Short test
  // overrides advance directly, including the original stop on arrival.
  const delays = overrideDelay ? [overrideDelay] : [3500, 3500, Math.max(2000, SCENE_DATA[state.index].durationMs - 7000)];
  let beat = 0;
  function advance() {
    state.autoplayTimer = null;
    if (!state.autoplay || !canNavigate()) return;
    beat++;
    if (beat < delays.length) {
      section.dataset.reading = beat;
      state.autoplayTimer = window.setTimeout(advance, delays[beat]);
    } else {
      void changeScene(nextSceneIndex(), { source: 'autoplay' });
    }
  }
  state.autoplayTimer = window.setTimeout(advance, delays[0]);
}

function setAutoplay(enabled) {
  if (events.signal.aborted) return;
  state.autoplay = Boolean(enabled);
  buttons.autoplay.setAttribute('aria-pressed', String(state.autoplay));
  scheduleAutoplay();
}

function recoverStage(error) {
  const failed = stage;
  stage = FALLBACK_STAGE;
  setAutoplay(false);
  canvas.hidden = true;
  console.warn(error);
  try { failed?.destroy(); } catch (cleanupError) { console.warn(cleanupError); }
}

async function goTo(index, options) {
  await ready;
  return changeScene(index, options);
}

async function changeScene(index, { source = 'api', immediate = false } = {}) {
  if (!Number.isInteger(index) || !canNavigate()) return;
  const target = clampScene(index);
  if (target === state.index) return;
  clearAutoplayTimer();
  state.isTransitioning = true;
  try {
    setActiveScene(target);
    state.index = target;
    await stage.setScene(target, { immediate, section: scenes[target] });
  } catch (error) {
    recoverStage(error);
  } finally {
    scenes[state.index].inert = false;
    state.isTransitioning = false;
    scheduleAutoplay();
  }
}

function nextSceneIndex() {
  return state.index === lastIndex ? 0 : state.index + 1;
}

const next = (source = 'api') => goTo(nextSceneIndex(), { source });
const prev = (source = 'api') => goTo(state.index - 1, { source });

function navigateOnInput(event, direction) {
  const target = state.index + direction;
  if (event.defaultPrevented || !canNavigate() || target < 0 || target > lastIndex) return;
  event.preventDefault();
  void changeScene(target, { source: event.type });
}

function setReducedMotion(enabled) {
  if (events.signal.aborted) return;
  state.reducedMotion = Boolean(enabled);
  document.documentElement.classList.toggle('is-reduced-motion', state.reducedMotion);
  document.documentElement.toggleAttribute('data-reduce-motion', state.reducedMotion);
  buttons['reduce-motion'].setAttribute('aria-pressed', String(state.reducedMotion));
  try {
    stage?.setReducedMotion(state.reducedMotion);
  } catch (error) {
    recoverStage(error);
  }
}

function setPageVisible(visible) {
  if (events.signal.aborted) return;
  const wasVisible = state.pageVisible;
  state.pageVisible = Boolean(visible);
  stage?.setPageVisible(state.pageVisible);
  if (!state.pageVisible || document.hidden) {
    clearAutoplayTimer();
  } else if (!wasVisible || state.autoplayTimer === null) {
    scheduleAutoplay();
  }
}

function getState() {
  return {
    index: state.index,
    isTransitioning: state.isTransitioning,
    autoplay: state.autoplay,
    reducedMotion: state.reducedMotion,
    rendererMode: stage?.mode ?? 'fallback',
    pageVisible: state.pageVisible
  };
}

function destroy() {
  if (events.signal.aborted) return;
  setAutoplay(false);
  events.abort();
  document.documentElement.removeAttribute('data-stage-pending');
  stage?.destroy();
}

for (const image of document.querySelectorAll('img[data-fallback]')) {
  function showTextCard() {
    const card = document.createElement('p');
    card.className = 'capture-text';
    card.textContent = image.dataset.fallback;
    image.closest('figure')?.querySelector('figcaption a')?.remove();
    image.replaceWith(card);
  }
  if (image.complete && !image.naturalWidth) showTextCard();
  else image.addEventListener('error', showTextCard, { ...eventOptions, once: true });
}

const gameDialog = document.querySelector('[data-game-dialog]');
if (gameDialog && typeof gameDialog.showModal === 'function') {
  document.querySelector('[data-action="game-dev"]')?.addEventListener('click', () => gameDialog.showModal(), eventOptions);
  gameDialog.querySelector('[data-action="close-game-dialog"]')?.addEventListener('click', () => gameDialog.close(), eventOptions);
  gameDialog.addEventListener('click', (event) => {
    if (event.target === gameDialog) gameDialog.close();
  }, eventOptions);
}

buttons.prev.addEventListener('click', () => changeScene(state.index - 1, { source: 'controls' }), eventOptions);
buttons.next.addEventListener('click', () => changeScene(nextSceneIndex(), { source: 'controls' }), eventOptions);
buttons.autoplay.addEventListener('click', () => setAutoplay(!state.autoplay), eventOptions);
buttons['reduce-motion'].addEventListener('click', () => setReducedMotion(!state.reducedMotion), eventOptions);
const fullscreen = buttons.fullscreen;
const enterFullscreenLabel = fullscreen.textContent;
fullscreen.hidden = !document.fullscreenEnabled ||
  typeof document.documentElement.requestFullscreen !== 'function' || typeof document.exitFullscreen !== 'function';
if (!fullscreen.hidden) {
  const updateFullscreen = () => {
    fullscreen.textContent = document.fullscreenElement ? '退出全屏' : enterFullscreenLabel;
  };
  updateFullscreen();
  document.addEventListener('fullscreenchange', updateFullscreen, eventOptions);
  fullscreen.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await document.documentElement.requestFullscreen();
      }
    } catch {
      // The browser may deny fullscreen. Keep the copy tied to its actual state.
    }
  }, eventOptions);
}
document.addEventListener('keydown', (event) => {
  const target = event.target;
  if (target instanceof Element && (target.isContentEditable || target.closest(interactive))) return;
  const direction = keyDirections.get(event.key);
  if (direction) navigateOnInput(event, direction);
}, eventOptions);
document.addEventListener('wheel', (event) => {
  if (event.ctrlKey || event.metaKey || Math.abs(event.deltaY) <= 20) return;
  const viewport = document.scrollingElement;
  if (viewport.scrollHeight > viewport.clientHeight) return;
  for (let node = event.target; node instanceof Element; node = node.parentElement) {
    if (node.scrollHeight > node.clientHeight && ['auto', 'scroll'].includes(getComputedStyle(node).overflowY)) return;
  }
  navigateOnInput(event, Math.sign(event.deltaY));
}, { ...eventOptions, passive: false });
document.addEventListener('visibilitychange', () => setPageVisible(!document.hidden), eventOptions);
window.addEventListener('resize', () => stage?.resize(), eventOptions);
window.addEventListener('pagehide', (event) => {
  if (event.persisted) setPageVisible(false);
  else destroy();
}, eventOptions);
window.addEventListener('pageshow', (event) => {
  if (event.persisted) setPageVisible(!document.hidden);
}, eventOptions);

setReducedMotion(state.reducedMotion);
setActiveScene(state.index);
if (kiosk) setAutoplay(true);
const ready = (async () => {
  const root = document.documentElement;
  try {
    try {
      const { createStage } = await import('./stage.js?v=20261216t');
      stage = await createStage({ canvas, reducedMotion: state.reducedMotion, forceFallback, onError: recoverStage });
    } catch {
      window.gsap?.ticker?.sleep();
      stage = FALLBACK_STAGE;
    }
    if (events.signal.aborted) {
      stage.destroy();
      return;
    }
    stage.setReducedMotion(state.reducedMotion);
    stage.setPageVisible(state.pageVisible);
    state.isTransitioning = true;
    const immediate = stage.mode === 'fallback' || !root.hasAttribute('data-stage-pending');
    // Hand the pending CSS state to GSAP in the same turn, before the next paint.
    root.removeAttribute('data-stage-pending');
    await stage.setScene(state.index, { immediate, section: scenes[state.index] });
  } catch (error) {
    recoverStage(error);
  } finally {
    root.removeAttribute('data-stage-pending');
    scenes[state.index].inert = false;
    state.isTransitioning = false;
    scheduleAutoplay();
  }
})();

window.presentationApp = {
  get mode() { return stage?.mode ?? 'fallback'; },
  ready,
  goTo,
  next,
  prev,
  setAutoplay,
  setReducedMotion,
  setPageVisible,
  getState,
  debugStage: () => stage?.debugSnapshot() ?? null,
  destroy
};
