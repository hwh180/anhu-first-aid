import { disposeObject, fadeMaterials, paperCard, roundedRectangle } from './shared.js';

// Site brand, success, info and warning tokens from assets/theme.css.
const MODULES = [
  { id: 'home', accent: 0xc47a48, tint: 0xf8ebdf, paths: [
    [[-0.36, 0.01], [0, 0.33], [0.36, 0.01]],
    [[-0.23, 0.03], [-0.23, -0.27], [0.23, -0.27], [0.23, 0.03]]
  ] },
  { id: 'knowledge', accent: 0x22845f, tint: 0xe9f6ef, paths: [
    [[0, 0.27], [0, -0.26]], [[-0.26, 0], [0.26, 0]]
  ] },
  { id: 'navigation', accent: 0x2c6da8, tint: 0xedf4fb, paths: [
    [[0, -0.34], [-0.19, -0.08], [-0.23, 0.06], [-0.17, 0.22], [0, 0.29],
      [0.17, 0.22], [0.23, 0.06], [0.19, -0.08], [0, -0.34]],
    [[0, 0.07], [0, 0.12]]
  ] },
  { id: 'cost', accent: 0xd98b26, tint: 0xfdf4e5, paths: [
    [[-0.22, -0.30], [-0.22, 0.30], [0.22, 0.30], [0.22, -0.30], [-0.22, -0.30]],
    [[-0.11, 0.13], [0.11, 0.13]], [[-0.11, -0.02], [0.11, -0.02]], [[-0.11, -0.17], [0.04, -0.17]]
  ] }
];

export function buildScene({ THREE, group }) {
  const tiles = MODULES.map(({ id, accent, tint, paths }, index) => {
    const offset = index - 1.5;
    const card = paperCard(THREE, 1.24, 1.78, 0xfffdf8, 0xe6c9af);
    card.name = `module-card-${id}`;
    card.position.set(offset * 1.45, 0.25 - 0.14 * offset ** 2, -0.22 * offset ** 2);
    card.rotation.y = -0.14 * offset;
    card.rotation.z = -0.09 * offset;

    const badge = new THREE.Mesh(
      new THREE.ShapeGeometry(roundedRectangle(THREE, 0.92, 0.91, 0.16)),
      new THREE.MeshBasicMaterial({ color: tint, transparent: true })
    );
    badge.position.set(0, 0.24, 0.1);
    const ink = new THREE.MeshBasicMaterial({ color: accent, transparent: true });
    const rule = new THREE.Mesh(new THREE.ShapeGeometry(roundedRectangle(THREE, 0.49, 0.055, 0.027)), ink);
    rule.position.set(0, -0.45, 0.11);
    card.add(badge, rule);

    paths.forEach((points) => {
      const path = new THREE.CurvePath();
      const vertices = points.map(([x, y]) => new THREE.Vector3(x, y + 0.24, 0.12));
      for (let i = 1; i < vertices.length; i++) {
        path.add(new THREE.LineCurve3(vertices[i - 1], vertices[i]));
      }
      card.add(new THREE.Mesh(new THREE.TubeGeometry(path, 32, 0.021, 6), ink));
    });
    group.add(card);
    return card;
  });

  return {
    root: group,
    cameraPose: { position: [0, 0.5, 8.65], target: [0, 0, 0] },
    enter(timeline, { reducedMotion }) {
      if (reducedMotion) {
        fadeMaterials(timeline, group);
        return;
      }
      tiles.forEach((card, index) => {
        const position = 0.08 + index * 0.10;
        timeline
          .from(card.position, { y: card.position.y - 0.38, duration: 0.56, ease: 'power3.out' }, position)
          .from(card.scale, { x: 0.82, y: 0.82, duration: 0.5, ease: 'power2.out' }, position);
      });
    },
    settle(timeline, { reducedMotion }) {
      if (!reducedMotion) {
        timeline.from(group.rotation, { y: THREE.MathUtils.degToRad(6), duration: 0.57, ease: 'sine.out' }, 0.58);
      }
    },
    dispose: () => disposeObject(group)
  };
}
