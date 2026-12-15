export function mulberry32(seed) {
  return function next() {
    let value = seed += 0x6D2B79F5;
    value = Math.imul(value ^ value >>> 15, value | 1);
    value ^= value + Math.imul(value ^ value >>> 7, value | 61);
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  };
}

export function withTextureLoadCallback(THREE, onTextureLoad) {
  class TextureLoader extends THREE.TextureLoader {
    load(url, onLoad, onProgress, onError) {
      return super.load(url, (texture) => {
        onLoad?.(texture);
        onTextureLoad();
      }, onProgress, onError);
    }
  }

  // Each scene keeps the standard Three.js API and reports only its own texture loads.
  return Object.create(THREE, { TextureLoader: { value: TextureLoader } });
}

export function disposeObject(root) {
  const resources = new Set();
  root.traverse((object) => {
    if (object.geometry) resources.add(object.geometry);
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    materials.filter(Boolean).forEach((material) => {
      resources.add(material);
      Object.values(material).forEach((value) => {
        if (value?.isTexture) resources.add(value);
      });
    });
  });
  resources.forEach((resource) => resource.dispose?.());
}

export function roundedRectangle(THREE, width, height, radius) {
  const x = width / 2;
  const y = height / 2;
  const shape = new THREE.Shape();
  shape.moveTo(-x + radius, -y);
  shape.lineTo(x - radius, -y);
  shape.quadraticCurveTo(x, -y, x, -y + radius);
  shape.lineTo(x, y - radius);
  shape.quadraticCurveTo(x, y, x - radius, y);
  shape.lineTo(-x + radius, y);
  shape.quadraticCurveTo(-x, y, -x, y - radius);
  shape.lineTo(-x, -y + radius);
  shape.quadraticCurveTo(-x, -y, -x + radius, -y);
  return shape;
}

export function paperCard(THREE, width, height, face, edge) {
  const shape = roundedRectangle(THREE, width, height, 0.13);
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: 0.09, bevelEnabled: false, curveSegments: 6
  });
  const materials = [face, edge].map((color) => new THREE.MeshBasicMaterial({ color, transparent: true }));
  return new THREE.Mesh(geometry, materials);
}

export function fadeMaterials(timeline, root) {
  const materials = new Set();
  root.traverse(({ material }) => {
    for (const item of Array.isArray(material) ? material : [material]) {
      if (item) materials.add(item);
    }
  });
  timeline.from([...materials], { opacity: 0, duration: 0.3, ease: 'power2.out' }, 0);
}
