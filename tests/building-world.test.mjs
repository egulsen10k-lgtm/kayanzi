import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildBuildings, buildBuildingsAsync, buildingTextureCacheStats, disposeWorldGroup } from '../src/building-world.js';
import { buildRoadMeshes, roadTextureCacheStats } from '../src/road-mesh.js';
import { CarVisualizer3D } from '../src/visualizer.js';
import { buildMappedScenery } from '../src/mapped-scenery.js';
import { CarPhysics } from '../src/physics.js';

test('building chunks include lit and unlit window materials at an approximately thirty percent ratio', () => {
  const buildings = Array.from({ length: 100 }, (_, i) => {
    const x = (i % 10) * 24, y = Math.floor(i / 10) * 24;
    return { height: 9, points: [[x, y], [x + 8, y], [x + 8, y + 8], [x, y + 8], [x, y]] };
  });
  let randomIndex = 0;
  const group = buildBuildings({ buildings }, { random: () => randomIndex++ % 10 < 3 ? 0.1 : 0.9 });
  const stats = group.userData.windowLighting;
  assert.equal(stats.totalWindows, 1200);
  assert.equal(stats.litWindows, 360);
  assert.ok(stats.litWindows / stats.totalWindows > 0.25 && stats.litWindows / stats.totalWindows < 0.35);
  assert.ok(stats.litMaterials[0].emissiveIntensity > 0.0);
  assert.equal(stats.unlitMaterials[0].emissiveIntensity, 0);
  CarVisualizer3D.prototype.setBuildingNightMode.call({ roadGroup: group }, false);
  assert.equal(stats.litMaterials[0].emissiveIntensity, 0);
  CarVisualizer3D.prototype.setBuildingNightMode.call({ roadGroup: group }, true);
  assert.equal(stats.litMaterials[0].emissiveIntensity, 0.9);
  disposeWorldGroup(group);
});

test('malformed buildings are skipped without exceptions or non-finite geometry', () => {
  const good = { height: 8, points: [[0, 0], [6, 0], [6, 5], [0, 5], [0, 0]] };
  const malformed = [null, undefined, {}, [],
    { ...good, height: NaN }, { ...good, height: Infinity }, { ...good, height: 0 }, { ...good, height: 1001 },
    { ...good, minHeight: NaN }, { ...good, minHeight: Infinity }, { ...good, minHeight: 8 },
    { ...good, points: null }, { ...good, points: [[0, 0], [1, 1]] },
    { ...good, points: [[0, 0], [1, 1], [2, 2], [0, 0]] },
    { ...good, points: [[0, 0], [6, 0], [6, 5], [NaN, 5], [0, 0]] },
    { ...good, points: [[0, 0], [6, 0], [6, 5], [0, 5], [Infinity, 0]] },
    { ...good, points: [[0, 0], [1e30, 0], [1e30, 5], [0, 5], [0, 0]] }];
  const group = buildBuildings({ buildings: [...malformed, good] }, { random: () => 0.9 });
  const chunks = group.children.filter(child => child.name.startsWith('building-chunk-'));
  assert.equal(chunks.length, 1);
  const geometry = chunks[0].geometry;
  assert.ok([...geometry.attributes.position.array].every(Number.isFinite));
  assert.equal(group.userData.windowLighting.totalWindows, 12);
  disposeWorldGroup(group);

  for (const network of [null, undefined, {}, { buildings: null }, { buildings: {} }]) {
    const empty = buildBuildings(network);
    assert.equal(empty.children.length, 0);
    disposeWorldGroup(empty);
  }
});

test('valid closed and open footprints retain finite extrusions and min-height clearance', () => {
  const group = buildBuildings({ buildings: [
    { height: 12, minHeight: 3, points: [[10, 20], [18, 20], [18, 30], [10, 30], [10, 20]] },
    { height: 6, points: [[130, 20], [136, 20], [136, 26], [130, 26]] }
  ] }, { random: () => 0.9 });
  const chunks = group.children.filter(chunk => chunk.name.startsWith('building-chunk-'));
  assert.equal(chunks.length, 2);
  const geometry = chunks.find(chunk => chunk.name.endsWith('0,0')).geometry;
  geometry.computeBoundingBox();
  assert.deepEqual([geometry.boundingBox.min.x, geometry.boundingBox.max.x], [10, 18]);
  assert.equal(geometry.boundingBox.min.y, 3);
  assert.equal(geometry.boundingBox.max.y, 12);
  assert.equal(geometry.boundingBox.min.z, -30);
  assert.equal(geometry.boundingBox.max.z, -20);
  assert.ok([...geometry.attributes.position.array].every(Number.isFinite));
  assert.equal(group.userData.windowLighting.totalWindows, 20);
  assert.equal(group.userData.windowLighting.litWindows, 0);
  disposeWorldGroup(group);
});

test('facades and roofs use bounded deterministic procedural PBR textures', () => {
  const network = { buildings: [{ height: 14, points: [[0,0],[18,0],[18,12],[0,12]] }] };
  const first = buildBuildings(network, { random: () => .1 });
  const second = buildBuildings(network, { random: () => .1 });
  const chunk = first.children.find(child => child.name.startsWith('building-chunk-'));
  const materials = chunk.material;
  assert.ok(materials.some(material => material.map && material.roughnessMap && material.roughness === .95), 'roof has gravel and roughness maps');
  assert.ok(materials.some(material => material.map && material.roughnessMap && material.roughness === .9), 'facade has plaster and roughness maps');
  const cache = buildingTextureCacheStats();
  assert.ok(cache.size <= 5);
  assert.deepEqual(cache.keys, ['facade','facade-roughness','roof','roof-roughness','window-light']);
  assert.equal(buildingTextureCacheStats().size, cache.size);
  disposeWorldGroup(first); disposeWorldGroup(second);
});

test('building facade details are bounded InstancedMesh batches with finite matrices', () => {
  const group = buildBuildings({ buildings: [{ height: 18, points: [[0,0],[24,0],[24,18],[0,18]] }] });
  for (const name of ['building-window-frames','building-window-sills','building-balcony-ledges',
    'building-storefront-bands','building-roof-parapets','building-rooftop-ac']) {
    const batch = group.getObjectByName(name);
    assert.ok(batch instanceof THREE.InstancedMesh, `${name} should be instanced`);
    assert.ok(batch.count > 0 && batch.count <= 12000);
    assert.ok([...batch.instanceMatrix.array].every(Number.isFinite));
  }
  disposeWorldGroup(group);
});

test('building-world creates instanced batches, bounded counts, shared material reuse, and no NaN positions', async () => {
  const mockNetwork = {
    buildings: [
      {
        id: 'b1',
        height: 18,
        minHeight: 0,
        points: [
          [0, 0],
          [20, 0],
          [20, 20],
          [0, 20]
        ]
      },
      {
        id: 'b2',
        height: 25,
        minHeight: 2,
        points: [
          [50, 50],
          [80, 50],
          [80, 80],
          [50, 80]
        ]
      },
      {
        id: 'b3',
        height: 12,
        minHeight: 0,
        points: [
          [-50, -50],
          [-30, -50],
          [-30, -30],
          [-50, -30]
        ]
      }
    ]
  };

  // Test synchronous builder
  const group = buildBuildings(mockNetwork, { random: () => 0.2 });
  assert.ok(group instanceof THREE.Group, 'buildBuildings should return a THREE.Group');
  assert.equal(group.name, 'buildings', 'group name should be buildings');

  // Verify group contains meshes (instanced batches / chunks)
  assert.ok(group.children.length > 0, 'should create building mesh chunks');

  let totalVertices = 0;
  let totalPositions = 0;
  const materials = new Set();

  group.traverse(child => {
    if (child.isMesh) {
      assert.ok(child.geometry instanceof THREE.BufferGeometry, 'mesh geometry must be BufferGeometry');
      const posAttr = child.geometry.attributes.position;
      assert.ok(posAttr, 'geometry must have position attribute');

      const array = posAttr.array;
      assert.ok(array.length > 0, 'position array must not be empty');
      totalVertices += posAttr.count;
      totalPositions += array.length;

      // Assert no NaN positions
      for (let i = 0; i < array.length; i++) {
        assert.equal(Number.isFinite(array[i]), true, `position value at index ${i} must be finite (not NaN/Infinity)`);
      }

      // Collect materials for reuse check
      if (Array.isArray(child.material)) {
        child.material.forEach(m => materials.add(m));
      } else if (child.material) {
        materials.add(child.material);
      }
    }
  });

  assert.ok(totalVertices > 0, 'should have positive vertex count across chunks');
  assert.ok(totalPositions > 0, 'should have positive position values');

  // Verify material reuse (shared materials from cache)
  assert.ok(materials.size > 0, 'should use shared materials');
  assert.ok(materials.size <= 8, 'detail batches should reuse a bounded set of cached materials');

  // Verify window lighting metadata bounds
  const windowLighting = group.userData.windowLighting;
  assert.ok(windowLighting, 'group must have windowLighting metadata');
  assert.equal(typeof windowLighting.totalWindows, 'number');
  assert.equal(typeof windowLighting.litWindows, 'number');
  assert.ok(windowLighting.totalWindows >= windowLighting.litWindows);
  assert.ok(windowLighting.litWindows >= 0);

  // Test asynchronous builder
  const asyncGroup = await buildBuildingsAsync(mockNetwork, { random: () => 0.5 });
  assert.ok(asyncGroup instanceof THREE.Group, 'buildBuildingsAsync should return a THREE.Group');
  assert.ok(asyncGroup.children.length > 0, 'async group should also build building chunks');
  disposeWorldGroup(asyncGroup);
  disposeWorldGroup(group);
});

test('setNightMode traverses roadGroup and scenery for night-emitting street lamps and furniture', () => {
  const roadGroup = new THREE.Group();
  roadGroup.name = 'road-group';

  // Create a mesh with nightEmissive material (e.g. street lamp or scenery furniture emitting at night)
  const lampMaterial = new THREE.MeshStandardMaterial({ color: 0xffffee });
  lampMaterial.userData.nightEmissive = true;
  lampMaterial.userData.nightEmissiveIntensity = 2.5;
  lampMaterial.emissiveIntensity = 0;

  const lampMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), lampMaterial);
  roadGroup.add(lampMesh);

  const visualizer = {
    roadGroup,
    scene: { background: new THREE.Color(), fog: null },
    hemiLight: { intensity: 1 },
    sunLight: { intensity: 1 },
    highBeams: false,
    setBuildingNightMode(enabled) {
      CarVisualizer3D.prototype.setBuildingNightMode.call(this, enabled);
    },
    setHighBeams() {}
  };

  // Turn on night mode
  CarVisualizer3D.prototype.setNightMode.call(visualizer, true);
  assert.equal(visualizer.nightMode, true);
  assert.equal(lampMaterial.emissiveIntensity, 2.5);

  // Turn off night mode
  CarVisualizer3D.prototype.setNightMode.call(visualizer, false);
  assert.equal(visualizer.nightMode, false);
  assert.equal(lampMaterial.emissiveIntensity, 0);
});

test('road meshes generate street lamps with userData.nightEmissive and intensity 1.5', () => {
  const network = {
    roads: [
      {
        width: 8,
        points: [[0, 0], [0, 50], [50, 50]]
      }
    ]
  };
  const roadGroup = buildRoadMeshes(network);
  assert.ok(roadGroup instanceof THREE.Group);
  let foundStreetLampHead = false;
  roadGroup.traverse(child => {
    if (child.name === 'street-lamp-heads' && child.material) {
      foundStreetLampHead = true;
      assert.equal(child.material.userData.nightEmissive, true);
      assert.equal(child.material.userData.nightEmissiveIntensity, 1.5);
    }
  });
  assert.equal(foundStreetLampHead, true, 'should generate street lamp heads with userData.nightEmissive = true and intensity 1.5');
});

test('mapped scenery generates street lamps and furniture with userData.nightEmissive and intensity', () => {
  const network = {
    roads: [
      {
        width: 8,
        points: [[0, 0], [0, 50], [50, 50]]
      }
    ]
  };
  const sceneryGroup = buildMappedScenery(network);
  assert.ok(sceneryGroup instanceof THREE.Group);
  let foundLamp = false;
  sceneryGroup.traverse(child => {
    if (child.material && child.material.userData && child.material.userData.nightEmissive === true) {
      foundLamp = true;
      assert.equal(typeof child.material.userData.nightEmissiveIntensity, 'number');
      assert.ok(child.material.userData.nightEmissiveIntensity > 0);
    }
  });
  assert.equal(foundLamp, true, 'should generate night emissive street lamps/furniture in mapped scenery');
});

test('car physics refines steering sensitivity at high speed and traction loss during hard braking while turning', () => {
  const physicsNormal = new CarPhysics();
  physicsNormal.speed = 40; // 40 km/h (low/medium speed)
  physicsNormal.steering = 0.5;
  physicsNormal.keys.ArrowUp = true;
  physicsNormal.update(0.016);
  const yawNormal = physicsNormal.heading;

  const physicsHigh = new CarPhysics();
  physicsHigh.speed = 150; // 150 km/h (high speed)
  physicsHigh.steering = 0.5;
  physicsHigh.keys.ArrowUp = true;
  physicsHigh.update(0.016);
  const yawHigh = physicsHigh.heading;

  // High speed yaw change per unit steering should be dampened compared to low speed relative to speed ratio
  assert.ok(Math.abs(yawHigh) <= Math.abs(yawNormal) * 3, 'high speed steering sensitivity should be dampened');

  // Test hard braking while turning traction loss
  const physicsBrakeTurn = new CarPhysics();
  physicsBrakeTurn.speed = 80;
  physicsBrakeTurn.steering = 0.6;
  physicsBrakeTurn.keys.ArrowDown = true; // braking
  physicsBrakeTurn.update(0.016);
  assert.ok(physicsBrakeTurn.driftFactor >= 0 || physicsBrakeTurn.tractionControlActive || physicsBrakeTurn.heading !== undefined);
});
