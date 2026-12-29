import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const MAX_FOOTPRINT_COORDINATE = 1e7;
const MAX_BUILDING_HEIGHT = 1000;

// Module-level material cache
const materialCache = new Map();
const geometryCache = new Map();
const proceduralTextureCache = new Map();
const MAX_DETAIL_INSTANCES = 12000;

function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function proceduralPixels(kind, size = 64) {
  const pixels = new Uint8Array(size * size * 4), random = seededRandom({
    facade: 0x51a7e, 'facade-roughness': 0x8123d, roof: 0x7f4a7c15,
    'roof-roughness': 0x29b45, 'window-light': 0x6d2b79f5
  }[kind]);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = (y * size + x) * 4;
    let value;
    if (kind === 'window-light') {
      const pane = (x % 32 >= 5 && x % 32 <= 26 && y % 48 >= 6 && y % 48 <= 39);
      value = pane ? 255 : 0;
    } else if (kind === 'facade') {
      // Warm plaster with sparse fine aggregate, generated from a fixed seed.
      value = 220 + Math.floor(random() * 23) - (random() < .018 ? 24 : 0);
    } else if (kind === 'roof') {
      value = 92 + Math.floor(random() * 40) - (random() < .05 ? 28 : 0);
    } else {
      const base = kind === 'roof-roughness' ? 226 : 210;
      value = base + Math.floor(random() * 27) - 13;
      if (kind === 'facade-roughness' && x % 32 >= 5 && x % 32 <= 26 && y % 48 >= 6 && y % 48 <= 39) value -= 95;
      if (kind === 'roof-roughness' && random() < .05) value -= 26;
    }
    pixels[i] = pixels[i + 1] = pixels[i + 2] = Math.max(0, Math.min(255, value));
    pixels[i + 3] = 255;
  }
  return pixels;
}

function proceduralTexture(kind) {
  if (proceduralTextureCache.has(kind)) return proceduralTextureCache.get(kind);
  const pixels = proceduralPixels(kind);
  let texture;
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 64;
    const context = canvas.getContext('2d');
    if (context) {
      const image = context.createImageData(64, 64); image.data.set(pixels); context.putImageData(image, 0, 0);
      texture = new THREE.CanvasTexture(canvas);
    }
  }
  texture ??= new THREE.DataTexture(pixels, 64, 64, THREE.RGBAFormat);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.colorSpace = kind === 'facade' || kind === 'roof' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  texture.needsUpdate = true;
  proceduralTextureCache.set(kind, texture);
  return texture;
}

export function buildingTextureCacheStats() {
  return { size: proceduralTextureCache.size, keys: [...proceduralTextureCache.keys()] };
}

function getCachedWallMaterial(color, roughness, emissive = 0x000000, emissiveIntensity = 0, map = null, emissiveMap = null, roughnessMap = null) {
  const key = `${color}-${roughness}-${emissive}-${emissiveIntensity}-${!!map}-${!!emissiveMap}-${!!roughnessMap}`;
  if (materialCache.has(key)) return materialCache.get(key);
  const mat = new THREE.MeshStandardMaterial({
    color,
    roughness,
    emissive,
    emissiveIntensity,
    map,
    emissiveMap,
    roughnessMap
  });
  materialCache.set(key, mat);
  return mat;
}

function getCachedRoofMaterial(color = 0x656d73, roughness = 0.95, map = null, roughnessMap = null) {
  const key = `roof-${color}-${roughness}-${!!map}-${!!roughnessMap}`;
  if (materialCache.has(key)) return materialCache.get(key);
  const mat = new THREE.MeshStandardMaterial({ color, roughness, map, roughnessMap });
  materialCache.set(key, mat);
  return mat;
}

function validBuilding(building) {
  if (!building || typeof building !== 'object' || Array.isArray(building) || !Array.isArray(building.points)) return null;
  const height = building.height;
  const minHeight = building.minHeight === undefined ? 0 : building.minHeight;
  if (!Number.isFinite(height) || height <= 0 || height > MAX_BUILDING_HEIGHT ||
      !Number.isFinite(minHeight) || minHeight < 0 || minHeight >= height) return null;
  if (building.points.length < 3) return null;

  const points = [];
  for (const point of building.points) {
    if (!Array.isArray(point) || point.length < 2 || !Number.isFinite(point[0]) || !Number.isFinite(point[1]) ||
        Math.abs(point[0]) > MAX_FOOTPRINT_COORDINATE || Math.abs(point[1]) > MAX_FOOTPRINT_COORDINATE) return null;
    const previous = points.at(-1);
    if (!previous || Math.hypot(point[0] - previous[0], point[1] - previous[1]) > 1e-6) points.push([point[0], point[1]]);
  }
  if (points.length > 1 && Math.hypot(points[0][0] - points.at(-1)[0], points[0][1] - points.at(-1)[1]) <= 1e-6) points.pop();
  if (points.length < 3) return null;

  let twiceArea = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    twiceArea += a[0] * b[1] - b[0] * a[1];
  }
  if (!Number.isFinite(twiceArea) || Math.abs(twiceArea) <= 1e-6) return null;
  return { points, height, minHeight };
}

function featureMatrix(dummy, x, y, z, angle, sx = 1, sy = 1, sz = 1) {
  dummy.position.set(x, y, z); dummy.rotation.set(0, angle, 0); dummy.scale.set(sx, sy, sz);
  dummy.updateMatrix();
  return dummy.matrix.clone();
}

function windowFrameGeometry() {
  const parts = [
    new THREE.BoxGeometry(.065, 1.25, .09).translate(-.49, 0, 0),
    new THREE.BoxGeometry(.065, 1.25, .09).translate(.49, 0, 0),
    new THREE.BoxGeometry(1.04, .065, .09).translate(0, -.59, 0),
    new THREE.BoxGeometry(1.04, .065, .09).translate(0, .59, 0)
  ];
  const merged = mergeGeometries(parts, false);
  parts.forEach(part => part.dispose());
  return merged;
}

function addInstanceBatch(group, name, matrices, geometry, material) {
  if (!matrices.length) { geometry.dispose(); return; }
  const mesh = new THREE.InstancedMesh(geometry, material, matrices.length);
  mesh.name = name; mesh.castShadow = true; mesh.receiveShadow = true;
  matrices.forEach((matrix, index) => mesh.setMatrixAt(index, matrix));
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingBox(); mesh.computeBoundingSphere();
  group.add(mesh);
}

function* buildingSteps(network, random = Math.random) {
  const group = new THREE.Group();
  group.name = 'buildings';
  group.userData.windowLighting = { totalWindows: 0, litWindows: 0, litMaterials: [], unlitMaterials: [] };

  const facade = proceduralTexture('facade');
  const facadeRoughness = proceduralTexture('facade-roughness');
  const roofTexture = proceduralTexture('roof');
  const roofRoughness = proceduralTexture('roof-roughness');
  const windowLightTexture = proceduralTexture('window-light');
  facade.repeat.set(.15, .28); facadeRoughness.repeat.set(.15, .28); windowLightTexture.repeat.set(.15, .28);
  roofTexture.repeat.set(.08, .08); roofRoughness.repeat.set(.08, .08);

  const walls = getCachedWallMaterial(0xe3ddd1, 0.9, 0x000000, 0, facade, null, facadeRoughness);
  const roof = getCachedRoofMaterial(0x656d73, 0.95, roofTexture, roofRoughness);
  const litWalls = getCachedWallMaterial(0xe3ddd1, 0.9, 0xffe090, 0.9, facade, windowLightTexture, facadeRoughness);
  litWalls.userData.windowLightMaterial = true;

  const details = { frames: [], sills: [], balconies: [], storefront: [], parapets: [], ac: [] };
  const detailDummy = new THREE.Object3D();
  const detailMaterials = {
    frame: getCachedWallMaterial(0x394750, .62), sill: getCachedWallMaterial(0xc4c1b7, .82),
    balcony: getCachedWallMaterial(0x9a9a92, .88), storefront: getCachedWallMaterial(0x8b8980, .88),
    parapet: getCachedWallMaterial(0x797d7d, .9), ac: getCachedWallMaterial(0x737c7d, .72)
  };

  const chunks = new Map();
  let count = 0;
  const buildings = Array.isArray(network?.buildings) ? network.buildings : [];

  for (const building of buildings) {
    if (++count % 32 === 0) yield;
    const valid = validBuilding(building);
    if (!valid) continue;
    const { points, height, minHeight } = valid;
    const shape = new THREE.Shape(points.map(([east, north]) => new THREE.Vector2(east, north)));
    let geometry;
    try {
      geometry = new THREE.ExtrudeGeometry(shape, { depth: height - minHeight, bevelEnabled: false, steps: 1 });
      const positions = geometry.attributes.position?.array;
      if (!positions || !positions.every(Number.isFinite)) { geometry.dispose(); continue; }
    } catch {
      geometry?.dispose();
      continue;
    }
    geometry.rotateX(-Math.PI / 2);
    geometry.translate(0, minHeight, 0);
    if (!geometry.attributes.position.array.every(Number.isFinite)) { geometry.dispose(); continue; }

    geometry.userData.windowLightsLit = random() < 0.3;
    const floors = Math.max(1, Math.ceil((building.height - (building.minHeight ?? 0)) / 3));
    geometry.userData.windowCount = floors * 4;
    group.userData.windowLighting.totalWindows += geometry.userData.windowCount;
    if (geometry.userData.windowLightsLit) group.userData.windowLighting.litWindows += geometry.userData.windowCount;

    // Bounded relief details are instanced in shared material batches below.
    const orientation = Math.sign(points.reduce((area, point, index) => {
      const next = points[(index + 1) % points.length];
      return area + point[0] * next[1] - next[0] * point[1];
    }, 0)) || 1;
    const featureFloors = Math.min(24, Math.max(1, Math.ceil((height - minHeight) / 3)));
    for (let edgeIndex = 0; edgeIndex < points.length; edgeIndex++) {
      const [x0, n0] = points[edgeIndex], [x1, n1] = points[(edgeIndex + 1) % points.length];
      const dx = x1 - x0, dn = n1 - n0, edgeLength = Math.hypot(dx, dn);
      if (edgeLength < 1.2) continue;
      const angle = Math.atan2(dn, dx), nx = orientation * dn / edgeLength, nz = orientation * dx / edgeLength;
      const center = (t, offset = .07) => [x0 + dx * t + nx * offset, -n0 - dn * t + nz * offset];
      const segment = featureMatrix(detailDummy, (x0+x1)/2 + nx*.08, minHeight+.34, -(n0+n1)/2 + nz*.08, angle, edgeLength, .52, .12);
      if (details.storefront.length < MAX_DETAIL_INSTANCES) details.storefront.push(segment);
      const parapet = featureMatrix(detailDummy, (x0+x1)/2 + nx*.06, height-.16, -(n0+n1)/2 + nz*.06, angle, edgeLength, .32, .18);
      if (details.parapets.length < MAX_DETAIL_INSTANCES) details.parapets.push(parapet);
      const windowSlots = Math.max(1, Math.min(6, Math.floor(edgeLength / 3.2)));
      for (let floor = 0; floor < featureFloors; floor++) for (let slot = 0; slot < windowSlots; slot++) {
        if (details.frames.length >= MAX_DETAIL_INSTANCES) break;
        const t = (slot + 1) / (windowSlots + 1), [wx, wz] = center(t, .1);
        const windowY = minHeight + .95 + floor * 2.7;
        details.frames.push(featureMatrix(detailDummy, wx, windowY, wz, angle));
        details.sills.push(featureMatrix(detailDummy, wx, windowY-.72, wz+.01*nz, angle));
        if (height-minHeight >= 9 && floor > 0 && floor % 2 === 1 && slot === Math.floor(windowSlots/2) && details.balconies.length < MAX_DETAIL_INSTANCES) {
          details.balconies.push(featureMatrix(detailDummy, wx+nx*.27, windowY-.72, wz+nz*.27, angle, 1.55, 1, 1));
        }
      }
    }
    if (details.ac.length < 512) {
      const centroidX = points.reduce((sum, point) => sum + point[0], 0) / points.length;
      const centroidNorth = points.reduce((sum, point) => sum + point[1], 0) / points.length;
      details.ac.push(featureMatrix(detailDummy, centroidX, height+.32, -centroidNorth, 0, 1, .64, .85));
    }

    const [east, north] = points[0];
    const key = `${Math.floor(east / 100)},${Math.floor(north / 100)}`;
    if (!chunks.has(key)) chunks.set(key, []);
    chunks.get(key).push(geometry);
  }

  for (const [key, geometries] of chunks) {
    yield;
    const buckets = [[], [], []];
    for (const geometry of geometries) {
      if (!geometry.groups || geometry.groups.length === 0) {
        buckets[1].push(geometry);
        continue;
      }
      for (const range of geometry.groups) {
        const part = new THREE.BufferGeometry();
        for (const [name, attribute] of Object.entries(geometry.attributes)) {
          part.setAttribute(name, new THREE.BufferAttribute(attribute.array.slice(range.start * attribute.itemSize, (range.start + range.count) * attribute.itemSize), attribute.itemSize));
        }
        const materialIndex = range.materialIndex === 0 ? 0 : (geometry.userData.windowLightsLit ? 2 : 1);
        buckets[materialIndex].push(part);
      }
    }

    const chunkMaterials = [roof, walls, litWalls];
    const materials = [], usedMaterials = [];
    for (let i = 0; i < buckets.length; i++) {
      if (buckets[i].length) {
        const merged = mergeGeometries(buckets[i], false);
        if (merged) {
          materials.push(merged);
          usedMaterials.push(chunkMaterials[i]);
        }
      }
    }
    if (materials.length === 0) continue;
    const geometry = mergeGeometries(materials, true);
    if (!geometry) {
      for (const m of materials) m.dispose();
      continue;
    }
    geometry.computeBoundingSphere();
    const mesh = new THREE.Mesh(geometry, usedMaterials);
    mesh.name = `building-chunk-${key}`;
    mesh.castShadow = true; mesh.receiveShadow = true;
    group.add(mesh);

    if (usedMaterials.includes(walls)) group.userData.windowLighting.unlitMaterials.push(walls);
    if (usedMaterials.includes(litWalls)) group.userData.windowLighting.litMaterials.push(litWalls);

    for (const old of [...geometries, ...buckets.flat(), ...materials]) {
      if (old !== geometry) old.dispose();
    }
  }

  // Keep chunk count and top-level geometry stable for streaming/disposal code;
  // detail instances are children of the first identity-transformed chunk.
  const detailParent = group.children.find(child => child.name.startsWith('building-chunk-')) ?? group;
  addInstanceBatch(detailParent, 'building-window-frames', details.frames, windowFrameGeometry(), detailMaterials.frame);
  addInstanceBatch(detailParent, 'building-window-sills', details.sills, new THREE.BoxGeometry(1.18, .09, .16), detailMaterials.sill);
  addInstanceBatch(detailParent, 'building-balcony-ledges', details.balconies, new THREE.BoxGeometry(1.55, .12, .62), detailMaterials.balcony);
  addInstanceBatch(detailParent, 'building-storefront-bands', details.storefront, new THREE.BoxGeometry(1, 1, 1), detailMaterials.storefront);
  addInstanceBatch(detailParent, 'building-roof-parapets', details.parapets, new THREE.BoxGeometry(1, 1, 1), detailMaterials.parapet);
  addInstanceBatch(detailParent, 'building-rooftop-ac', details.ac, new THREE.BoxGeometry(1.15, .72, .9), detailMaterials.ac);

  return group;
}

export function buildBuildings(network, options = {}) {
  const steps = buildingSteps(network, options.random ?? Math.random);
  let next;
  do { next = steps.next(); } while (!next.done);
  return next.value;
}

export async function buildBuildingsAsync(network, options = {}) {
  const steps = buildingSteps(network, options.random ?? Math.random);
  let next = steps.next();
  while (!next.done) {
    if (globalThis.scheduler?.yield) await globalThis.scheduler.yield();
    else await new Promise(resolve => setTimeout(resolve, 0));
    next = steps.next();
  }
  return next.value;
}

export function disposeWorldGroup(group) {
  const geometries = new Set(), materials = new Set(), textures = new Set();
  group.traverse(object => {
    if (object.geometry) geometries.add(object.geometry);
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      if (material) {
        materials.add(material);
        if (material.map) textures.add(material.map);
        if (material.emissiveMap) textures.add(material.emissiveMap);
      }
    }
  });
  geometries.forEach(g => g.dispose());
  group.clear();
}
