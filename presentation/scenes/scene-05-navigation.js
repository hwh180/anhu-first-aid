import { disposeObject, fadeMaterials, paperCard } from './shared.js';

const LOCATIONS = [
  { name: 'start-node', x: -1.92, y: -0.75 },
  { name: 'hospital-a', x: -0.9, y: 0.84 },
  { name: 'hospital-b', x: 0.52, y: 0.29 },
  { name: 'hospital-c', x: 1.82, y: 0.79 }
];

export function buildScene({ THREE, group }) {
  const paper = paperCard(THREE, 5.55, 3.38, 0xfff5dd, 0xd9bd92);
  paper.name = 'map-paper';
  paper.rotation.set(-0.19, -0.05, -0.06);
  group.add(paper);

  const roadInk = new THREE.MeshBasicMaterial({ color: 0xe9d9b8, transparent: true });
  for (const road of [
    [[-2.54, -0.15], [-1.2, -0.25], [0.3, -0.9], [2.53, -0.53]],
    [[-2.52, 0.61], [-1.56, 0.98], [0.27, 1.13], [2.45, 0.92]],
    [[-1.5, -1.46], [-0.51, -0.42], [0.46, 0.49], [0.89, 1.49]]
  ]) {
    const curve = new THREE.CatmullRomCurve3(road.map(([x, y]) => new THREE.Vector3(x, y, 0.106)));
    paper.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 24, 0.031, 5), roadInk));
  }

  const routeCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-1.92, -0.75, 0.14), new THREE.Vector3(-1.3, -0.57, 0.14),
    new THREE.Vector3(-0.76, -0.03, 0.14), new THREE.Vector3(0.03, -0.27, 0.14),
    new THREE.Vector3(0.87, -0.35, 0.14), new THREE.Vector3(1.58, 0.03, 0.14),
    new THREE.Vector3(1.82, 0.79, 0.14)
  ]);
  const segments = 48;
  const sides = 6;
  const routeGeometry = new THREE.TubeGeometry(routeCurve, segments, 0.043, sides);
  const route = new THREE.Mesh(routeGeometry, new THREE.MeshBasicMaterial({ color: 0xb96b3d, transparent: true }));
  route.name = 'route-line';
  paper.add(route);

  const base = new THREE.CylinderGeometry(0.235, 0.265, 0.28, 24);
  const green = new THREE.MeshBasicMaterial({ color: 0x247254, transparent: true });
  const orange = new THREE.MeshBasicMaterial({ color: 0xc46532, transparent: true });
  const cream = new THREE.MeshBasicMaterial({ color: 0xfffaf0, transparent: true });
  const dot = new THREE.CircleGeometry(0.075, 16);
  const cross = new THREE.PlaneGeometry(0.24, 0.065);
  const nodes = LOCATIONS.map(({ name, x, y }, index) => {
    const node = new THREE.Group();
    node.name = name;
    node.position.set(x, y, 0.11);
    const pin = new THREE.Mesh(base, index === 0 ? orange : green);
    pin.rotation.x = Math.PI / 2;
    pin.position.z = 0.14;
    node.add(pin);
    if (index === 0) {
      const center = new THREE.Mesh(dot, cream);
      center.position.z = 0.29;
      node.add(center);
    } else {
      const horizontal = new THREE.Mesh(cross, cream);
      const vertical = new THREE.Mesh(cross, cream);
      horizontal.position.z = vertical.position.z = 0.29;
      vertical.rotation.z = Math.PI / 2;
      node.add(horizontal, vertical);
    }
    paper.add(node);
    return node;
  });

  return {
    root: group,
    cameraPose: { position: [0, 0.22, 8.2], target: [0, 0, 0] },
    enter(timeline, { reducedMotion }) {
      if (reducedMotion) {
        fadeMaterials(timeline, group);
        return;
      }
      timeline.from(paper.position, { y: -0.35, z: -0.55, duration: 0.6, ease: 'power3.out' }, 0);
      nodes.forEach((node, index) => {
        timeline.from(node.scale, { z: 0.1, duration: 0.4, ease: 'back.out(1.4)' }, 0.22 + index * 0.1);
      });
      const draw = { progress: 0 };
      routeGeometry.setDrawRange(0, 0);
      timeline.to(draw, {
        progress: 1, duration: 0.55, ease: 'power1.inOut',
        onUpdate: () => routeGeometry.setDrawRange(0, Math.floor(draw.progress * segments) * sides * 6)
      }, 0.58);
    },
    settle(timeline, { reducedMotion }) {
      if (!reducedMotion) timeline.addLabel('copyStart', 1.15);
    },
    dispose: () => disposeObject(group)
  };
}
