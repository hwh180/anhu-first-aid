import { disposeObject, fadeMaterials, mulberry32, paperCard, roundedRectangle } from './shared.js';

export function buildScene({ THREE, group }) {
  const orbit = new THREE.Group();
  orbit.name = 'summary-orbit';
  orbit.rotation.set(0.05, -0.12, -0.19);
  const ringGeometry = new THREE.TorusGeometry(1, 0.013, 6, 72);
  const ringInk = new THREE.MeshBasicMaterial({ color: 0xc7895d, transparent: true, opacity: 0.66 });
  for (const [x, y, angle] of [[2.72, 1.05, 0.08], [2.48, 1.3, -0.25]]) {
    const ring = new THREE.Mesh(ringGeometry, ringInk);
    ring.scale.set(x, y, 1);
    ring.rotation.z = angle;
    orbit.add(ring);
  }
  group.add(orbit);

  const card = paperCard(THREE, 2.22, 1.51, 0xfffcf5, 0xdab798);
  card.name = 'summary-site-card';
  card.position.z = 0.68;
  group.add(card);

  const crossInk = new THREE.MeshBasicMaterial({ color: 0xb36b40, transparent: true });
  const arm = new THREE.ShapeGeometry(roundedRectangle(THREE, 0.72, 0.22, 0.11));
  const horizontal = new THREE.Mesh(arm, crossInk);
  const vertical = new THREE.Mesh(arm, crossInk);
  horizontal.position.set(0, 0.12, 0.105);
  vertical.position.copy(horizontal.position);
  vertical.rotation.z = Math.PI / 2;
  const rule = new THREE.Mesh(new THREE.ShapeGeometry(roundedRectangle(THREE, 0.96, 0.08, 0.04)), crossInk);
  rule.position.set(0, -0.46, 0.105);
  card.add(horizontal, vertical, rule);

  const random = mulberry32(17);
  const pointCount = 48;
  const positions = new Float32Array(pointCount * 3);
  for (let index = 0; index < pointCount; index++) {
    const angle = (index + random()) / pointCount * Math.PI * 2;
    const radius = 0.91 + random() * 0.2;
    positions[index * 3] = Math.cos(angle) * radius * 3.04;
    positions[index * 3 + 1] = Math.sin(angle) * radius * 1.62;
    positions[index * 3 + 2] = -0.24 + random() * 0.42;
  }
  const pointGeometry = new THREE.BufferGeometry();
  pointGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const particles = new THREE.Points(pointGeometry, new THREE.PointsMaterial({
    color: 0xb77850, size: 0.047, transparent: true, opacity: 0.66
  }));
  particles.name = 'summary-particles';
  group.add(particles);

  return {
    root: group,
    cameraPose: { position: [0, 0.12, 8.05], target: [0, 0, 0] },
    enter(timeline, { reducedMotion }) {
      if (reducedMotion) {
        fadeMaterials(timeline, group);
        return;
      }
      timeline
        .from(orbit.rotation, { z: -0.56, duration: 0.82, ease: 'sine.out' }, 0)
        .from(particles.material, { opacity: 0, duration: 0.55, ease: 'power2.out' }, 0.18)
        .from(card.position, { z: -1.52, duration: 0.68, ease: 'power3.out' }, 0.14);
    },
    settle(timeline, { reducedMotion }) {
      if (!reducedMotion) timeline.addLabel('copyStart', 0.84);
    },
    dispose: () => disposeObject(group)
  };
}
