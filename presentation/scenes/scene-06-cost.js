import { disposeObject, fadeMaterials, paperCard, roundedRectangle } from './shared.js';

const PAYMENTS = [
  { color: 0xa9572e, length: 2.55 },
  { color: 0x26735a, length: 1.56 },
  { color: 0xb68129, length: 0.99 }
];

export function buildScene({ THREE, group }) {
  const bill = paperCard(THREE, 2.17, 3.23, 0xfffdf8, 0xdcc2aa);
  bill.name = 'bill-paper';
  bill.position.x = -1.68;
  group.add(bill);

  const header = new THREE.Mesh(
    new THREE.ShapeGeometry(roundedRectangle(THREE, 1.54, 0.3, 0.09)),
    new THREE.MeshBasicMaterial({ color: 0xc47a48, transparent: true })
  );
  header.position.set(0, 1, 0.105);
  bill.add(header);

  const bars = new THREE.Group();
  bars.name = 'payment-bars';
  bars.position.x = 0.26;
  group.add(bars);

  const slotMaterial = new THREE.MeshBasicMaterial({ color: 0xeee0ce, transparent: true });
  const slotGeometry = new THREE.ShapeGeometry(roundedRectangle(THREE, 1.56, 0.25, 0.09));
  const rowGeometry = new THREE.ShapeGeometry(roundedRectangle(THREE, 0.32, 0.25, 0.08));
  const payments = PAYMENTS.map(({ color, length }, index) => {
    const y = 0.46 - index * 0.55;
    const slot = new THREE.Mesh(slotGeometry, slotMaterial);
    slot.position.set(0, y, 0.105);
    bill.add(slot);

    const material = new THREE.MeshBasicMaterial({ color, transparent: true });
    const row = new THREE.Mesh(rowGeometry, material);
    row.name = `bill-row-${index + 1}`;
    row.position.set(bars.position.x + 0.16, y, 0.145);
    group.add(row);

    const shape = roundedRectangle(THREE, length, 0.25, 0.08);
    const geometry = new THREE.ShapeGeometry(shape);
    geometry.translate(length / 2, 0, 0);
    const bar = new THREE.Mesh(geometry, material);
    bar.position.set(0, y, 0.14);
    bars.add(bar);
    return { bar, row, y };
  });

  return {
    root: group,
    cameraPose: { position: [0, 0.19, 8.15], target: [0, 0, 0] },
    enter(timeline, { reducedMotion }) {
      if (reducedMotion) {
        fadeMaterials(timeline, group);
        return;
      }
      timeline.from(bill.rotation, { y: -0.26, duration: 0.48, ease: 'sine.out' }, 0);
      payments.forEach(({ bar, row, y }, index) => {
        const offset = index * 0.09;
        const originX = bill.position.x - 0.55;
        const destination = row.position.clone();
        row.position.set(originX, y, 0.12);
        timeline
          .to(row.position, { z: 0.68 + index * 0.22, duration: 0.31, ease: 'power2.out' }, 0.16 + offset)
          .to(row.position, {
            x: destination.x, z: destination.z, duration: 0.43, ease: 'power2.inOut'
          }, 0.47 + offset)
          .from(bar.scale, { x: 0, duration: 0.38, ease: 'power3.out' }, 0.9 + offset);
      });
    },
    settle(timeline, { reducedMotion }) {
      if (!reducedMotion) timeline.addLabel('copyStart', 1.48);
    },
    dispose: () => disposeObject(group)
  };
}
