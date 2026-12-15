import { disposeObject, fadeMaterials, mulberry32 } from './shared.js';

const PAPER_URL = new URL('../assets/textures/paper-watercolor.png', import.meta.url).href;

export function buildScene({ THREE, group, mobile }) {
  const count = 900;
  const random = mulberry32(1031);
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const palette = [0x98562f, 0xc47a48, 0xd99a6c, 0xefd6c2].map((color) => new THREE.Color(color));
  for (let i = 0; i < count; i++) {
    const angle = random() * 2 * Math.PI;
    const radius = 0.92 + (random() - 0.5) * 0.29 + Math.sin(angle * 2) * 0.08;
    const index = i * 3;
    positions[index] = Math.cos(angle) * radius * 3;
    positions[index + 1] = Math.sin(angle) * radius * 1.8 + positions[index] * 0.14;
    positions[index + 2] = (random() - 0.5) * 0.75 + 0.42;
    palette[Math.floor(random() * palette.length)].toArray(colors, index);
  }
  const points = new THREE.BufferGeometry();
  points.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  points.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  function setParticleBudget({ mobile }) {
    points.setDrawRange(0, mobile ? 280 : count);
  }
  setParticleBudget({ mobile });
  const particles = new THREE.Points(points, new THREE.PointsMaterial({
    vertexColors: true, size: 0.038, opacity: 0.85, transparent: true, depthWrite: false
  }));
  particles.name = 'brand-particles';

  const rings = new THREE.Group();
  rings.name = 'brand-rings';
  rings.rotation.z = 0.14;
  [1, 0.84].forEach((size, index) => {
    const ellipse = new THREE.EllipseCurve(0, 0, 2.83 * size, 1.6 * size);
    const geometry = new THREE.BufferGeometry().setFromPoints(ellipse.getPoints(100));
    const line = new THREE.LineLoop(geometry, new THREE.LineBasicMaterial({
      color: 0xc47a48, opacity: 0.40 - index * 0.16, transparent: true, depthWrite: false
    }));
    rings.add(line);
  });

  const paperLayers = new THREE.Group();
  paperLayers.name = 'paper-layers';
  paperLayers.position.z = -0.4;
  const texture = new THREE.TextureLoader().load(PAPER_URL);
  texture.colorSpace = THREE.SRGBColorSpace;
  const paper = new THREE.PlaneGeometry(3.7, 2.45);
  [
    { x: 0.55, y: 0.32, z: -0.50, angle: 0.19, opacity: 0.52 },
    { x: -0.57, y: -0.16, z: -0.24, angle: -0.12, opacity: 0.65 },
    { x: 0.08, y: 0.07, z: 0, angle: 0.05, opacity: 0.81 }
  ].forEach(({ x, y, z, angle, opacity }) => {
    const plane = new THREE.Mesh(paper, new THREE.MeshBasicMaterial({
      map: texture, opacity, transparent: true, depthWrite: false
    }));
    plane.position.set(x, y, z);
    plane.rotation.z = angle;
    paperLayers.add(plane);
  });
  group.add(paperLayers, rings, particles);

  return {
    root: group,
    cameraPose: { position: [0, 0.2, 8.5], target: [0, 0, 0] },
    resize: setParticleBudget,
    enter(timeline, { reducedMotion }) {
      if (reducedMotion) {
        fadeMaterials(timeline, group);
        return;
      }
      timeline
        .from(particles.material, { opacity: 0, duration: 0.8, ease: 'power2.out' }, 0.15)
        .from(rings.rotation, { y: -0.8, duration: 1.2, ease: 'expo.out' }, 0.2)
        .from(paperLayers.position, { z: -4, duration: 1.1, ease: 'power3.out' }, 0.35);
    },
    settle() {},
    dispose: () => disposeObject(group)
  };
}
