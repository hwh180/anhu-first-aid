import { withTextureLoadCallback } from './scenes/shared.js';

const REST_POSE = { position: [0, 0.2, 8.5], target: [0, 0, 0] };
const COPY_EASES = ['power2.out', 'power3.out', 'sine.out'];
const emptySnapshot = Object.freeze({
  sceneIndex: -1, geometries: 0, textures: 0, programs: 0,
  cachedScenes: 0, pixelRatio: 0, rafRunning: false, objectNames: Object.freeze([])
});

export async function createStage({ canvas, reducedMotion = false, forceFallback = false, onError }) {
  const gsap = window.gsap;
  // The stage advances paused timelines itself. GSAP's global ticker can sleep.
  gsap?.ticker?.sleep();
  const mobileViewport = window.matchMedia('(max-width: 767px)');
  const shallowViewport = window.matchMedia('(max-width: 900px)');
  let THREE, builders, renderer, scene, camera, lookAt;

  if (!forceFallback && typeof gsap?.timeline === 'function') {
    try {
      [THREE, { SCENE_BUILDERS: builders }] = await Promise.all([
        import('./vendor/three.module.js'), import('./scenes/index.js?v=20261215i')
      ]);
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
      scene = new THREE.Scene();
      scene.add(new THREE.AmbientLight(0xffffff, 1));
      const keyLight = new THREE.DirectionalLight(0xffe2c4, 2);
      keyLight.position.set(4, 6, 8);
      scene.add(keyLight);
      camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
      lookAt = new THREE.Vector3();
      snapCamera(REST_POSE);
    } catch {
      renderer?.dispose();
      renderer = null;
    }
  }

  const sceneCache = new Map();
  let sceneIndex = -1;
  let activeScene;
  let transition;
  let elapsed = 0;
  let previousTime = null;
  let frame = null;
  let needsDraw = false;
  let needsResize = false;
  let pageVisible = !document.hidden;
  let destroyed = false;

  // Three restores its resources first. The idle stage still needs a fresh frame.
  if (renderer) canvas.addEventListener('webglcontextrestored', resize);

  function snapCamera(pose) {
    camera.position.set(...pose.position);
    lookAt.set(...pose.target);
    camera.lookAt(lookAt);
  }

  function snapCurrentCamera() {
    if (!renderer) return;
    // Keep the scene framing identical in full and reduced motion.
    // Reduced motion should skip the camera tween, not change the final camera pose.
    snapCamera(activeScene?.cameraPose ?? REST_POSE);
  }

  function resize() {
    if (destroyed || !renderer || canvas.hidden) return;
    needsResize = true;
    requestDraw();
  }

  function applySize() {
    needsResize = false;
    const mobile = mobileViewport.matches;
    activeScene.resize?.({ mobile });
    activeScene.root.scale.z = shallowViewport.matches ? 0.5 : 1;
    const width = Math.max(canvas.clientWidth, 1);
    const height = Math.max(canvas.clientHeight, 1);
    const pixelRatio = Math.min(window.devicePixelRatio || 1, mobile ? 1.25 : 1.75);
    renderer.setDrawingBufferSize(width, height, pixelRatio);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }

  function canRun() {
    return pageVisible && !document.hidden && !destroyed;
  }

  function renderFrame(now) {
    frame = null;
    try {
      draw(now);
    } catch (error) {
      // A dirty redraw may fail even when no setScene promise is pending.
      destroy();
      onError?.(error);
    }
  }

  function draw(now) {
    if (!canRun()) {
      previousTime = null;
      return;
    }
    const shouldDraw = needsDraw || Boolean(transition);
    needsDraw = false;
    if (needsResize && activeScene) applySize();
    if (transition) {
      if (previousTime !== null) elapsed += (now - previousTime) / 1000;
      previousTime = now;
      const { timeline } = transition;
      timeline.time(Math.min(elapsed, timeline.duration()));
      if (elapsed >= timeline.duration()) finishTransition();
      else gsap.ticker.sleep();
    }
    if (shouldDraw && activeScene) renderer.render(scene, camera);
    updateFrame();
  }

  function updateFrame() {
    if (canRun() && (transition || needsDraw)) {
      if (frame === null) frame = window.requestAnimationFrame(renderFrame);
    } else {
      if (frame !== null) window.cancelAnimationFrame(frame);
      frame = null;
      previousTime = null;
    }
  }

  function requestDraw() {
    if (!activeScene || destroyed) return;
    needsDraw = true;
    updateFrame();
  }

  function setPageVisible(visible) {
    const resumed = visible && !pageVisible;
    pageVisible = visible;
    if (resumed && activeScene) resize();
    else updateFrame();
  }

  function finishTransition({ finish = false } = {}) {
    if (!transition) return;
    const { timeline, copy, resolve } = transition;
    if (finish) timeline.progress(1);
    timeline.kill();
    snapCurrentCamera();
    // Drop only the styles the entrances own and let the static CSS take over.
    gsap.set(copy, { clearProps: 'opacity,transform' });
    gsap.ticker.sleep();
    transition = null;
    resolve();
  }

  async function setScene(index, { immediate = false, section } = {}) {
    if (destroyed) return;
    finishTransition({ finish: true });
    if (activeScene) scene.remove(activeScene.root);
    sceneIndex = index;

    if (renderer) {
      const build = builders[index];
      activeScene = sceneCache.get(index);
      if (build) {
        if (!activeScene) {
          const sceneThree = withTextureLoadCallback(THREE, () => {
            if (sceneIndex === index) requestDraw();
          });
          activeScene = build({ THREE: sceneThree, group: new THREE.Group(), mobile: mobileViewport.matches });
          sceneCache.set(index, activeScene);
        }
        scene.add(activeScene.root);
        section?.querySelector('.scene-art')?.append(canvas);
      }
      canvas.hidden = !activeScene;
      resize();
    }

    const pose = activeScene?.cameraPose ?? REST_POSE;
    const copy = [...(section?.querySelectorAll('[data-enter]') ?? [])];
    if (immediate || !canRun() || (!activeScene && !copy.length) || typeof gsap?.timeline !== 'function') {
      snapCurrentCamera();
      updateFrame();
      return;
    }

    const timeline = gsap.timeline({ paused: true });
    // Own the timeline before any from() tween can hide copy or throw.
    transition = { timeline, copy };
    const options = { reducedMotion };
    if (renderer && reducedMotion) snapCamera(pose);
    if (activeScene && !reducedMotion) {
      const [x, y, z] = pose.position;
      const [tx, ty, tz] = pose.target;
      if (camera.position.distanceToSquared(new THREE.Vector3(x, y, z)) < 0.01) camera.position.z += 0.55;
      timeline
        .to(camera.position, { x, y, z, duration: 0.68, ease: 'power2.inOut', onUpdate: () => camera.lookAt(lookAt) }, 0)
        .to(lookAt, { x: tx, y: ty, z: tz, duration: 0.68, ease: 'power2.inOut', onUpdate: () => camera.lookAt(lookAt) }, 0);
    }
    activeScene?.enter(timeline, options);
    activeScene?.settle(timeline, options);
    const copyStart = reducedMotion ? 0 : (timeline.labels.copyStart ?? 0.12);
    copy.forEach((element, index) => {
      const effect = reducedMotion ? {} : { y: [8, 16, 12][index % COPY_EASES.length] };
      timeline.from(element, {
        opacity: 0, ...effect, duration: reducedMotion ? 0.28 : 0.5,
        ease: COPY_EASES[index % COPY_EASES.length]
      }, copyStart + index * (reducedMotion ? 0.018 : 0.065));
    });
    gsap.ticker.sleep();

    return new Promise((resolve) => {
      transition.resolve = resolve;
      elapsed = 0;
      previousTime = null;
      updateFrame();
    });
  }

  function release(dispose) {
    try { dispose(); } catch (error) { console.warn(error); }
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    canvas.removeEventListener('webglcontextrestored', resize);
    setPageVisible(false);
    canvas.hidden = true;
    if (transition) {
      const { timeline, copy, resolve } = transition;
      transition = null;
      // Cleanup must work even if GSAP itself failed.
      for (const node of copy) {
        node.style.removeProperty('opacity');
        node.style.removeProperty('transform');
      }
      resolve?.();
      release(() => timeline.kill());
      release(() => gsap.ticker.sleep());
    }
    if (activeScene) scene.remove(activeScene.root);
    activeScene = null;
    for (const cachedScene of sceneCache.values()) release(() => cachedScene.dispose());
    sceneCache.clear();
    release(() => renderer?.dispose());
  }

  return {
    mode: renderer ? 'webgl' : 'fallback',
    setScene,
    setReducedMotion(enabled) {
      const next = Boolean(enabled);
      if (destroyed || next === reducedMotion) return;
      reducedMotion = next;
      if (next && transition) finishTransition({ finish: true });
      else if (!transition) snapCurrentCamera();
      if (activeScene) requestDraw();
      else updateFrame();
    },
    setPageVisible,
    resize,
    debugSnapshot() {
      if (!renderer) return { ...emptySnapshot, rafRunning: frame !== null, isTransitioning: Boolean(transition) };
      const objectNames = [];
      let particleCount = 0;
      activeScene?.root.traverse((object) => {
        if (object.name) objectNames.push(object.name);
        if (object.isPoints) {
          const { drawRange } = object.geometry;
          const available = object.geometry.getAttribute('position').count - drawRange.start;
          particleCount += Math.max(0, Math.min(available, drawRange.count));
        }
      });
      return {
        sceneIndex,
        geometries: renderer.info.memory.geometries,
        textures: renderer.info.memory.textures,
        programs: renderer.info.programs.length,
        cachedScenes: sceneCache.size,
        pixelRatio: renderer.getPixelRatio(),
        rafRunning: frame !== null,
        objectNames,
        particleCount,
        cameraPosition: camera.position.toArray(),
        isTransitioning: Boolean(transition)
      };
    },
    destroy
  };
}
