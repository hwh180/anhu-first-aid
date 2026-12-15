import { disposeObject, fadeMaterials, paperCard, roundedRectangle } from './shared.js';

export function buildScene({ THREE, group }) {
  const card = paperCard(THREE, 4.75, 2.95, 0xfffdf8, 0xdcbc9e);
  card.name = 'knowledge-card';
  const mint = new THREE.MeshBasicMaterial({ color: 0xe3f1e8, transparent: true });
  const green = new THREE.MeshBasicMaterial({ color: 0x247254, transparent: true });
  const ruleInk = new THREE.MeshBasicMaterial({ color: 0xb1ccba, transparent: true });

  const badge = new THREE.Mesh(new THREE.ShapeGeometry(roundedRectangle(THREE, 1.48, 1.83, 0.19)), mint);
  badge.position.set(-1.28, 0, 0.1);
  const crossArm = new THREE.ShapeGeometry(roundedRectangle(THREE, 0.84, 0.23, 0.11));
  const horizontal = new THREE.Mesh(crossArm, green);
  horizontal.position.z = 0.01;
  const vertical = new THREE.Mesh(crossArm, green);
  vertical.position.z = 0.01;
  vertical.rotation.z = Math.PI / 2;
  badge.add(horizontal, vertical);
  card.add(badge);

  const circle = new THREE.CircleGeometry(0.16, 24);
  const markers = [1.17, 0.96, 1.08].map((width, index) => {
    const marker = new THREE.Group();
    marker.name = `knowledge-step-${index + 1}`;
    marker.position.set(-0.02, 0.59 - index * 0.59, 0.11);
    const rule = new THREE.Mesh(new THREE.ShapeGeometry(roundedRectangle(THREE, width, 0.1, 0.05)), ruleInk);
    rule.position.x = 0.36 + width / 2;
    marker.add(new THREE.Mesh(circle, green), rule);
    card.add(marker);
    return marker;
  });
  group.add(card);

  return {
    root: group,
    cameraPose: { position: [0, 0, 7.9], target: [0, 0, 0] },
    enter(timeline, { reducedMotion }) {
      if (reducedMotion) {
        fadeMaterials(timeline, group);
        return;
      }
      timeline.from(card.position, { x: -0.45, z: -0.65, duration: 0.55, ease: 'power3.out' }, 0);
      markers.forEach((marker, index) => {
        timeline.from(marker.scale, { x: 0.5, y: 0.5, duration: 0.4, ease: 'power2.out' }, 0.18 + index * 0.1);
      });
    },
    settle(timeline, { reducedMotion }) {
      if (reducedMotion) return;
      timeline.from(card.rotation, { y: THREE.MathUtils.degToRad(35), duration: 0.8, ease: 'sine.inOut' }, 0);
      timeline.addLabel('copyStart', 0.82);
    },
    dispose: () => disposeObject(group)
  };
}
