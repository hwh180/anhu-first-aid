import { disposeObject, fadeMaterials, paperCard, roundedRectangle } from './shared.js';

export function buildScene({ THREE, group }) {
  const rail = new THREE.Mesh(
    new THREE.ShapeGeometry(roundedRectangle(THREE, 7.1, 0.075, 0.037)),
    new THREE.MeshBasicMaterial({ color: 0xc47a48, transparent: true })
  );
  rail.name = 'problem-rail';
  rail.position.y = -1.01;
  group.add(rail);

  const markers = [];
  const cards = [];
  const markerGeometry = new THREE.CircleGeometry(0.117, 24);
  const markerMaterial = new THREE.MeshBasicMaterial({ color: 0x98562f, transparent: true });
  [0xc47a48, 0x22845f, 0x2c6da8, 0x8a6da8].forEach((accent, index) => {
    const x = (index - 1.5) * 1.72;
    const marker = new THREE.Mesh(markerGeometry, markerMaterial);
    marker.position.set(x, -1.01, 0.12);
    markers.push(marker);

    const card = paperCard(THREE, 1.45, 1.8, 0xfffdf8, 0xe6c9af);
    card.name = `problem-card-${index + 1}`;
    card.position.set(x, 0.33, index === 1 || index === 2 ? 0.18 : -0.06);
    card.rotation.y = (1.5 - index) * 0.1;
    const lineMaterial = new THREE.MeshBasicMaterial({ color: accent, transparent: true });
    [0.85, 0.60, 0.71].forEach((width, line) => {
      const rule = new THREE.Mesh(
        new THREE.ShapeGeometry(roundedRectangle(THREE, width, 0.045, 0.022)), lineMaterial
      );
      rule.position.set(-0.425 + width / 2, 0.34 - 0.25 * line, 0.1);
      card.add(rule);
    });
    cards.push(card);
    group.add(marker, card);
  });

  return {
    root: group,
    cameraPose: { position: [0, 0.38, 9.5], target: [0, 0, 0] },
    enter(timeline, { reducedMotion }) {
      if (reducedMotion) {
        fadeMaterials(timeline, group);
        return;
      }
      timeline.from(rail.scale, { x: 0, duration: 0.53, ease: 'power2.out' }, 0);
      markers.forEach((marker, index) => {
        timeline.from(marker.position, { y: -1.48, duration: 0.35, ease: 'back.out(1.2)' }, 0.23 + index * 0.11);
      });
      cards.forEach((card, index) => {
        timeline.from(card.position, { z: -3.1, duration: 0.64, ease: 'power3.out' }, 0.40 + index * 0.11);
      });
      timeline.addLabel('copyStart', timeline.duration());
    },
    settle() {},
    dispose: () => disposeObject(group)
  };
}
