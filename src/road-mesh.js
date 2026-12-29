import * as THREE from 'three';
import { sidewalkWidth, SIDEWALK_HEIGHT } from './sidewalks.js';
import { buildCrosswalkMesh } from './crosswalks.js';

export const ROAD_SURFACE_HEIGHT = 0.08;
const BASE = -0.035;
const CURB_HEIGHT = SIDEWALK_HEIGHT;

function asphaltTexture() {
  // A small repeatable aggregate texture, mapped in meters rather than per road.
  const size = 128, pixels = new Uint8Array(size * size * 4);
  let seed = 173;
  for (let i = 0; i < pixels.length; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const value = 170 + (seed >>> 24) % 65;
    pixels.set([value, value, value, 255], i);
  }
  return textureFromPixels(pixels, size, THREE.SRGBColorSpace);
}

function asphaltRoughnessTexture() {
  const size = 128, pixels = new Uint8Array(size * size * 4);
  let seed = 0x49a51;
  for (let i = 0; i < pixels.length; i += 4) {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    const value = 190 + ((seed >>> 24) % 55);
    pixels[i] = pixels[i + 1] = pixels[i + 2] = value; pixels[i + 3] = 255;
  }
  return textureFromPixels(pixels, size, THREE.NoColorSpace);
}

function textureFromPixels(pixels, size, colorSpace) {
  let texture;
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = size;
    const context = canvas.getContext('2d');
    if (context) {
      const image = context.createImageData(size, size); image.data.set(pixels); context.putImageData(image, 0, 0);
      texture = new THREE.CanvasTexture(canvas);
    }
  }
  texture ??= new THREE.DataTexture(pixels, size, size, THREE.RGBAFormat);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.colorSpace = colorSpace;
  texture.needsUpdate = true;
  return texture;
}

function quad(out, a, b, c, d) {
  out.push(...a, ...b, ...c, ...a, ...c, ...d);
}

// Bounded miters connect neighboring segments without cracks or long spikes.
function offsets(points, distance) {
  const normals = points.slice(1).map((p, i) => {
    const dx = p[0] - points[i][0], dz = p[1] - points[i][1];
    const length = Math.hypot(dx, dz);
    return [-dz / length, dx / length];
  });
  return points.map((p, i) => {
    const before = normals[Math.max(0, i - 1)];
    const after = normals[Math.min(normals.length - 1, i)];
    let x = before[0] + after[0], z = before[1] + after[1];
    const length = Math.hypot(x, z);
    if (length < 1e-5) { x = after[0]; z = after[1]; }
    else { x /= length; z /= length; }
    const scale = Math.min(distance * 2, distance / Math.max(.5, x * after[0] + z * after[1]));
    return [x * scale, z * scale];
  });
}

function addRoadsideRails(vertices, points, road) {
  // Sidewalks already provide a visible urban road edge; rails cover open roads.
  if (sidewalkWidth(road) || road.width < 4) return;
  const clearance = road.elevations?.some(height => Math.abs(height) > .01) ? 0 : .75;
  const edge = offsets(points, road.width / 2 + clearance);
  const at = (index, side, height) => [
    points[index][0] + edge[index][0] * side,
    points[index][2] + height,
    points[index][1] + edge[index][1] * side
  ];
  for (const side of [-1, 1]) {
    for (let i = 1; i < points.length; i++) {
      if (Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]) < .01) continue;
      const topA = at(i - 1, side, .82), topB = at(i, side, .82);
      const lowA = at(i - 1, side, .4), lowB = at(i, side, .4);
      vertices.push(...topA, ...topB, ...lowA, ...lowB);
      const postA = at(i - 1, side, ROAD_SURFACE_HEIGHT), postB = at(i, side, ROAD_SURFACE_HEIGHT);
      vertices.push(...postA, ...topA, ...postB, ...topB);
    }
  }
}

function cleanFragments(raw, elevations = []) {
  const result = [];
  let points = [];
  const flush = () => { if (points.length > 1) result.push(points); points = []; };
  for (const [index, p] of (raw ?? []).entries()) {
    if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) { flush(); continue; }
    const next = [p[0], -p[1], elevations[index] ?? 0];
    const previous = points.at(-1);
    if (!previous || Math.hypot(next[0] - previous[0], next[1] - previous[1]) > .01) points.push(next);
  }
  flush();
  return result;
}


// Index swept road widths once. The former endpoint-only, all-roads scan missed
// crossings halfway along long ways and was quadratic in city-sized networks.
function streetOverlap(network) {
  const size = 32, cells = new Map();
  for (const road of network?.roads ?? []) {
    if (!Number.isFinite(road.width) || road.width < 2 || road.width > 40) continue;
    for (const points of cleanFragments(road.points, road.elevations)) for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i], radius = road.width / 2 + .35;
      const segment = { road, a, b, radius };
      for (let x = Math.floor((Math.min(a[0], b[0]) - radius) / size); x <= Math.floor((Math.max(a[0], b[0]) + radius) / size); x++)
        for (let z = Math.floor((Math.min(a[1], b[1]) - radius) / size); z <= Math.floor((Math.max(a[1], b[1]) + radius) / size); z++) {
          const key = x + ',' + z;
          if (!cells.has(key)) cells.set(key, []);
          cells.get(key).push(segment);
        }
    }
  }
  return (road, point, includeSelf = false) => (cells.get(Math.floor(point[0] / size) + ',' + Math.floor(point[2] / size)) ?? []).some(s => {
    if (s.road === road && !includeSelf) return false;
    const dx = s.b[0] - s.a[0], dz = s.b[1] - s.a[1];
    const t = Math.max(0, Math.min(1, ((point[0] - s.a[0]) * dx + (point[2] - s.a[1]) * dz) / (dx * dx + dz * dz)));
    return Math.abs(point[1] - (s.a[2]+(s.b[2]-s.a[2])*t+ROAD_SURFACE_HEIGHT)) < .5 && Math.hypot(point[0] - s.a[0] - t * dx, point[2] - s.a[1] - t * dz) <= s.radius - (includeSelf && s.road === road ? .35 : 0);
  });
}

const interpolate = (a, b, t) => a.map((value, i) => value + (b[i] - value) * t);

// Shared asphalt texture cache to avoid duplicate allocations.
let _asphaltTexture = null;
let _asphaltRoughnessTexture = null;
function getAsphaltTexture() {
  if (_asphaltTexture) return _asphaltTexture;
  _asphaltTexture = asphaltTexture();
  return _asphaltTexture;
}
function getAsphaltRoughnessTexture() {
  if (_asphaltRoughnessTexture) return _asphaltRoughnessTexture;
  _asphaltRoughnessTexture = asphaltRoughnessTexture();
  return _asphaltRoughnessTexture;
}
export function roadTextureCacheStats() {
  return { size: Number(Boolean(_asphaltTexture)) + Number(Boolean(_asphaltRoughnessTexture)),
    asphalt: _asphaltTexture, roughness: _asphaltRoughnessTexture };
}
function resetAsphaltTextureCache() {
  _asphaltTexture?.dispose(); _asphaltTexture = null;
  _asphaltRoughnessTexture?.dispose(); _asphaltRoughnessTexture = null;
}

// Keep runs merged into long quads; sampling only determines their boundaries.
function exposedRuns(a, b, blocked) {
  const count = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[2] - a[2])));
  const runs = [];
  let start = null;
  for (let i = 0; i < count; i++) {
    const visible = ![i / count, (i + .5) / count, (i + 1) / count].some(t => blocked(interpolate(a, b, t)));
    if (visible && start === null) start = i / count;
    if (!visible && start !== null) { runs.push([start, i / count]); start = null; }
  }
  if (start !== null) runs.push([start, 1]);
  return runs;
}

// Only open the actual below-grade road footprint. Deep tunnel roofs retain
// terrain above them; shallow portals and uncovered approaches cut the terrain.
export function depressedRoadOpening(a,b,width,tunnel=false){
  if(!Array.isArray(a)||!Array.isArray(b)||![...a,...b,width].every(Number.isFinite)||a.length!==3||b.length!==3||width<2||width>40)return null;
  let from=0,to=1;const delta=b[2]-a[2];
  const restrict=(height,less)=>{if(Math.abs(delta)<1e-8)return less?a[2]<height:a[2]>height;const t=(height-a[2])/delta;if((delta>0)===less)to=Math.min(to,t);else from=Math.max(from,t);return to>from;};
  if(!restrict(-.1,true)||(tunnel&&!restrict(-4.3,false)))return null;
  from=Math.max(0,from);to=Math.min(1,to);if(to<=from)return null;
  return [a[0]+(b[0]-a[0])*from,a[1]+(b[1]-a[1])*from,a[0]+(b[0]-a[0])*to,a[1]+(b[1]-a[1])*to,width/2+(tunnel ? .22 : .65)];
}

/** Local X=east, Z=south. All children are disposable Meshes, never nested groups. */
export function buildRoadMeshes(network) {
  const group = new THREE.Group();
  group.name = 'road-surfaces';
  group.userData.groundOpenings=[];
  const asphalt = [], markings = [], edgeMarkings = [], shoulders = [], curbs = [], structures = [], retainingWalls = [], rails = [], streetLamps = [];
  const overlaps = streetOverlap(network);
  const crosswalks=buildCrosswalkMesh(network),crossings=crosswalks?.userData.crossings??[];
  const crossingAt=point=>crossings.some(c=>{
    const dx=point[0]-c.x,dy=-point[2]-c.y;
    return Math.abs(point[1]-c.height)<.1&&Math.abs(dx*c.tangent[0]+dy*c.tangent[1])<=c.depth/2+.2&&Math.abs(dx*c.normal[0]+dy*c.normal[1])<=c.width/2;
  });

  // Street lamp instancing setup
  let totalLampSegments = 0;
  for (const road of network?.roads ?? []) {
    if (!Number.isFinite(road.width) || road.width < 2 || road.width > 40) continue;
    for (const points of cleanFragments(road.points, road.elevations)) {
      for (let i = 1; i < points.length; i++) {
        const ax = points[i - 1][0], az = points[i - 1][1];
        const bx = points[i][0], bz = points[i][1];
        const segLen = Math.hypot(bx - ax, bz - az);
        if (segLen >= 15) {
          totalLampSegments += Math.floor((segLen - 10) / 25) + 1;
        }
      }
    }
  }

  let lampPolesMesh = null;
  let lampHeadsMesh = null;
  let lampPolesMatrices = [];
  let lampHeadsMatrices = [];

  for (const road of network?.roads ?? []) {
    if (!Number.isFinite(road.width) || road.width < 2 || road.width > 40) continue;
    for (const points of cleanFragments(road.points, road.elevations)) {
      const inner = offsets(points, road.width / 2);
      const pavement = sidewalkWidth(road);
      const outer = offsets(points, road.width / 2 + (pavement || .22));
      const shoulder = offsets(points, road.width / 2 + .65);
      const at = (i, offset, sign, y) => [points[i][0] + offset[i][0] * sign, y + points[i][2], points[i][1] + offset[i][1] * sign];
      // Curbs are appropriate for urban streets, not motorways or dirt tracks.
      const hasCurbs = pavement > 0;
      addRoadsideRails(rails, points, road, overlaps, crossingAt);

      // Generate street lamps along road edges
      const edge = offsets(points, road.width / 2 + 1.5);
      let travelledLamp = 0;
      for (let i = 1; i < points.length; i++) {
        const ax = points[i - 1][0], az = points[i - 1][1], ay = points[i - 1][2];
        const bx = points[i][0], bz = points[i][1], by = points[i][2];
        const segLen = Math.hypot(bx - ax, bz - az);
        if (segLen < 1e-2) continue;
        const dx = (bx - ax) / segLen, dz = (bz - az) / segLen;
        const perpX = -dz, perpZ = dx;

        for (let d = 10; d < segLen; d += 25) {
          const t = d / segLen;
          const x = ax + dx * d, z = az + dz * d;
          const roadY = ay + (by - ay) * t;
          const side = (Math.floor(travelledLamp + d) % 50 < 25) ? 1 : -1;
          const lx = x + perpX * side * (road.width / 2 + 1.5);
          const lz = z + perpZ * side * (road.width / 2 + 1.5);

          const poleMatrix = new THREE.Matrix4();
          poleMatrix.makeTranslation(lx, roadY + 1.9, lz);
          lampPolesMatrices.push(poleMatrix);

          const headMatrix = new THREE.Matrix4();
          headMatrix.makeTranslation(lx, roadY + 3.8, lz);
          lampHeadsMatrices.push(headMatrix);
        }
        travelledLamp += segLen;
      }
      // Shared mitered cross-sections connect vertices and junctions without
      // filling every OSM shape point with a circular asphalt island.
      // The swept side curbs already cover corners. Cap only true road ends.
      if (hasCurbs) for (const [x,z,height] of [points[0], points.at(-1)]) {
        const radius=road.width/2, outerRadius=radius+pavement;
        for(let k=0;k<64;k++) {
          const a=k*Math.PI/32,b=(k+1)*Math.PI/32;
          const point=(angle,r,y=CURB_HEIGHT)=>[x+Math.cos(angle)*r,height+y,z+Math.sin(angle)*r];
          // Only the outside of a bend/end is exposed; do not cover the street.
          if ([a,(a+b)/2,b].some(angle=>overlaps(road,point(angle,radius+.00001),true))) continue;
          quad(curbs,point(a,radius),point(b,radius),point(b,outerRadius),point(a,outerRadius));
          quad(curbs,point(a,outerRadius,BASE),point(b,outerRadius,BASE),point(b,outerRadius),point(a,outerRadius));
        }
      }
      let travelled = 0;
      for (let i = 0; i < points.length - 1; i++) {
        const j = i + 1;
        const opening=depressedRoadOpening(points[i],points[j],road.width,road.tunnel);
        if(opening&&group.userData.groundOpenings.length<4096)group.userData.groundOpenings.push(opening);
        quad(asphalt, at(i, inner, 1, ROAD_SURFACE_HEIGHT), at(j, inner, 1, ROAD_SURFACE_HEIGHT), at(j, inner, -1, ROAD_SURFACE_HEIGHT), at(i, inner, -1, ROAD_SURFACE_HEIGHT));
        for (const side of [-1, 1]) {
          quad(asphalt, at(i, inner, side, BASE), at(j, inner, side, BASE), at(j, inner, side, ROAD_SURFACE_HEIGHT), at(i, inner, side, ROAD_SURFACE_HEIGHT));
          quad(shoulders, at(i, inner, side, .005), at(j, inner, side, .005), at(j, shoulder, side, .005), at(i, shoulder, side, .005));
          if (hasCurbs) {
            const a = at(i, inner, side, CURB_HEIGHT), b = at(j, inner, side, CURB_HEIGHT);
            for (const [from, to] of exposedRuns(a, b, point => overlaps(road, point))) {
              const section = (edge, y, t) => interpolate(at(i, edge, side, y), at(j, edge, side, y), t);
              quad(curbs, section(inner, CURB_HEIGHT, from), section(inner, CURB_HEIGHT, to), section(outer, CURB_HEIGHT, to), section(outer, CURB_HEIGHT, from));
              for (const edge of [inner, outer]) {
                quad(curbs, section(edge, BASE, from), section(edge, BASE, to), section(edge, CURB_HEIGHT, to), section(edge, CURB_HEIGHT, from));
              }
            }
          }
        }
        const [ax, az] = points[i], [bx, bz] = points[j];
        const length = Math.hypot(bx - ax, bz - az);
        // Keep the dash phase continuous across OSM geometry vertices.
        if (road.width >= 5 && road.highway !== 'track' && road.highway !== 'living_street') {
          const nx = -(bz - az) / length * .065, nz = (bx - ax) / length * .065;
          for (let start = Math.floor(travelled / 8) * 8; start < travelled + length; start += 8) {
            const from = Math.max(0, start - travelled), to = Math.min(length, start + 3 - travelled);
            if (to <= from) continue;
            const p = (d, sign) => [ax + (bx - ax) * d / length + sign * nx, ROAD_SURFACE_HEIGHT + .004 + points[i][2] + (points[j][2]-points[i][2])*d/length, az + (bz - az) * d / length + sign * nz];
            // No lane dashes painted across another street's junction.
            if (![from, (from + to) / 2, to].some(d => overlaps(road, p(d, 0))||crossingAt(p(d,0))))
              quad(markings, p(from, 1), p(to, 1), p(to, -1), p(from, -1));
          }
        }
        if (road.width >= 7 && road.highway !== 'track' && road.highway !== 'living_street') {
          // Solid edge guides sharpen multilane streets; stop them cleanly at
          // junctions and crosswalks instead of painting through intersections.
          const nx = -(bz - az) / length, nz = (bx - ax) / length;
          for (const side of [-1, 1]) {
            const offset = road.width / 2 - .34;
            const centerAt = t => [ax+(bx-ax)*t/length+nx*offset*side,
              ROAD_SURFACE_HEIGHT+.006+points[i][2]+(points[j][2]-points[i][2])*t/length,
              az+(bz-az)*t/length+nz*offset*side];
            const edgeAt = (t, across) => [ax+(bx-ax)*t/length+nx*(offset+across)*side,
              ROAD_SURFACE_HEIGHT+.006+points[i][2]+(points[j][2]-points[i][2])*t/length,
              az+(bz-az)*t/length+nz*(offset+across)*side];
            for (const [from, to] of exposedRuns(centerAt(0), centerAt(length), point => overlaps(road, point) || crossingAt(point))) {
              if (to - from < .35) continue;
              quad(edgeMarkings, edgeAt(from, -.045), edgeAt(to, -.045), edgeAt(to, .045), edgeAt(from, .045));
            }
          }
        }
        if(!road.tunnel&&!road.bridge&&Math.min(points[i][2],points[j][2])<-.1){
          // Open-cut approach walls meet the fixed terrain, hiding adjacent
          // below-ground roads without lifting the satellite texture with the car.
          for(const side of [-1,1])quad(retainingWalls,at(i,shoulder,side,BASE),at(j,shoulder,side,BASE),at(j,shoulder,side,Math.max(.15-points[j][2],1.1)),at(i,shoulder,side,Math.max(.15-points[i][2],1.1)));
        }
        if (road.bridge || road.tunnel) {
          // Continuous structural walls sit outside the driveable deck; tunnels
          // retain a 4m internal clearance. Portals stay open at each endpoint.
          const wallTop = road.tunnel ? 4.2 : 1.1;
          for (const side of [-1,1]) {
            quad(structures, at(i,outer,side,BASE), at(j,outer,side,BASE), at(j,outer,side,wallTop), at(i,outer,side,wallTop));
          }
          if (road.tunnel) quad(structures, at(i,outer,1,4.2), at(j,outer,1,4.2), at(j,outer,-1,4.2), at(i,outer,-1,4.2));
          else {
            quad(structures, at(i,outer,1,-.45), at(j,outer,1,-.45), at(j,outer,-1,-.45), at(i,outer,-1,-.45));
          }
        }
        travelled += length;
      }
      for (const i of [0, points.length - 1]) {
        quad(asphalt, at(i, inner, -1, BASE), at(i, inner, 1, BASE), at(i, inner, 1, ROAD_SURFACE_HEIGHT), at(i, inner, -1, ROAD_SURFACE_HEIGHT));
      }
    }
  }
  for (const [name, vertices, color] of [
    ['asphalt', asphalt, 0x34383d], ['markings', markings, 0xf0eee4],
    ['road-edge-markings', edgeMarkings, 0xf0eee4],
    ['structures', structures, 0x8c9296], ['retaining-walls', retainingWalls, 0x8c9296], ['shoulders', shoulders, 0x78786e], ['curbs', curbs, 0xb7b4ab],
    ['roadside-rails', rails, 0x737b80]
  ]) {
    if (!vertices.length) continue;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    const material = name === 'roadside-rails'
      ? new THREE.LineBasicMaterial({ color, transparent: true, opacity: .9 })
      : new THREE.MeshStandardMaterial({ color, roughness: .95, side: THREE.DoubleSide });
    if (name === 'asphalt') {
      const uv = [];
      for (let i = 0; i < vertices.length; i += 3) uv.push(vertices[i] / 3, vertices[i + 2] / 3);
      geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      material.map = getAsphaltTexture();
      material.roughnessMap = getAsphaltRoughnessTexture();
      material.roughness = .97;
    }
    const mesh = name === 'roadside-rails'
      ? new THREE.LineSegments(geometry, material)
      : new THREE.Mesh(geometry, material);
    mesh.name = name;
    mesh.receiveShadow = name !== 'roadside-rails';
    mesh.castShadow = ['curbs','structures','retaining-walls','asphalt','roadside-rails'].includes(name);
    group.add(mesh);
  }
  if(crosswalks)group.add(crosswalks);

  // Add InstancedMesh for street lamp poles and lamp heads
  if (lampPolesMatrices.length > 0) {
    const poleGeom = new THREE.CylinderGeometry(0.06, 0.09, 3.8, 12);
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x22262b, roughness: 0.4, metalness: 0.8 });
    const polesMesh = new THREE.InstancedMesh(poleGeom, poleMat, lampPolesMatrices.length);
    polesMesh.name = 'street-lamp-poles';
    polesMesh.castShadow = true;
    polesMesh.receiveShadow = true;
    for (let i = 0; i < lampPolesMatrices.length; i++) {
      polesMesh.setMatrixAt(i, lampPolesMatrices[i]);
    }
    polesMesh.instanceMatrix.needsUpdate = true;
    group.add(polesMesh);

    const headGeom = new THREE.SphereGeometry(0.22, 12, 12);
    const headMat = new THREE.MeshStandardMaterial({ color: 0xffffee, roughness: 0.2 });
    headMat.userData.nightEmissive = true;
    headMat.userData.nightEmissiveIntensity = 1.5;
    headMat.emissive.set(0xffffee);
    headMat.emissiveIntensity = 0;

    const headsMesh = new THREE.InstancedMesh(headGeom, headMat, lampHeadsMatrices.length);
    headsMesh.name = 'street-lamp-heads';
    headsMesh.castShadow = true;
    for (let i = 0; i < lampHeadsMatrices.length; i++) {
      headsMesh.setMatrixAt(i, lampHeadsMatrices[i]);
    }
    headsMesh.instanceMatrix.needsUpdate = true;
    group.add(headsMesh);
  }

  return group;
}
