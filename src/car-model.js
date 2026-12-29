import * as THREE from 'three';
import { createPerson } from './person-model.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

// Original procedural interpretations, not manufacturer CAD or licensed BMW assets.
// All geometry is local: model changes never download or overlay unrelated cars.
const SHARED_CAR_MATERIALS = Object.freeze({
  black: new THREE.MeshStandardMaterial({ color: '#101217', roughness: .32, metalness: .5 }),
  rubber: new THREE.MeshStandardMaterial({ color: '#17191c', roughness: .93 }),
  silver: new THREE.MeshStandardMaterial({ color: '#aeb6c2', metalness: .88, roughness: .26 }),
  glass: new THREE.MeshPhysicalMaterial({ color: '#779aa7', metalness: .2, roughness: .1, clearcoat: 1, transparent: true, opacity: .23, depthWrite: false, side: THREE.DoubleSide }),
  red: new THREE.MeshStandardMaterial({ color: '#820e17', emissive: '#dc2626', emissiveIntensity: .75 }),
  white: new THREE.MeshStandardMaterial({ color: '#e5f4ff', emissive: '#afddff', emissiveIntensity: 1.5 }),
  chrome: new THREE.MeshStandardMaterial({ color: '#ffffff', metalness: .95, roughness: .1 }),
  carbon: new THREE.MeshStandardMaterial({ color: '#1a1a1a', roughness: .5, metalness: .6 }),
  amber: new THREE.MeshStandardMaterial({ color: '#ffb300', metalness: .2, roughness: .3, emissive: '#ffb300', emissiveIntensity: .3 })
});

export function createCarModel(rawModelType = 'm3', colorHex = '#1c3fa8') {
  const label = String(rawModelType || 'm3').toLowerCase();
  const modelType = /i4|ev|m50/.test(label) ? 'i4' : /m4|csl/.test(label) ? 'm4' : /m5|\bcs\b/.test(label) ? 'm5' : 'm3';
  const group = new THREE.Group();
  group.name = `bmw-${modelType}`;
  group.userData.modelSource = 'original-procedural';

  // --- Procedural Fallback Body (always present) ---
  const profiles = {
    m3: { length: 4.79, width: 1.90, height: 1.43, wheelbase: 2.86, roofRear: -.72, roofFront: .52 },
    m4: { length: 4.79, width: 1.89, height: 1.36, wheelbase: 2.86, roofRear: -.82, roofFront: .37 },
    m5: { length: 4.98, width: 1.90, height: 1.47, wheelbase: 2.98, roofRear: -.82, roofFront: .57 },
    i4: { length: 4.78, width: 1.85, height: 1.44, wheelbase: 2.86, roofRear: -1.0, roofFront: .42 }
  };
  const p = profiles[modelType], half = p.length / 2;

  // GTA-6 Level Ultra-Realistic Materials
  const paint = new THREE.MeshPhysicalMaterial({
    color: colorHex,
    metalness: .85,
    roughness: .14,
    clearcoat: 1.0,
    clearcoatRoughness: .05,
    reflectivity: 0.9,
    envMapIntensity: 1.5
  });
  const carbon = SHARED_CAR_MATERIALS.carbon;
  const black = SHARED_CAR_MATERIALS.black;
  const rubber = SHARED_CAR_MATERIALS.rubber;
  const silver = SHARED_CAR_MATERIALS.silver;
  const darkChrome = SHARED_CAR_MATERIALS.chrome;
  const glass = SHARED_CAR_MATERIALS.glass;
  const red = SHARED_CAR_MATERIALS.red;
  const white = SHARED_CAR_MATERIALS.white;
  const caliper = new THREE.MeshStandardMaterial({ color: modelType === 'm5' ? '#e5b84c' : modelType === 'm4' ? '#cc2222' : '#2261bc', metalness: .7, roughness: .3 });
  const leather = new THREE.MeshStandardMaterial({ color: modelType === 'm4' ? '#8b0000' : '#1e222b', roughness: .6, metalness: .1 });
  const screenMat = new THREE.MeshBasicMaterial({ color: '#00d2ff' });

  const wheels = [], exhaustFlames = [];
  const bodyMaterials = [paint];

  function mesh(geometry, material, name, x = 0, y = 0, z = 0, parent = group) {
    const part = new THREE.Mesh(geometry, material);
    part.name = name; part.position.set(x, y, z); part.castShadow = true; part.receiveShadow = true;
    parent.add(part); return part;
  }
  function box(name, w, h, d, material, x, y, z, radius = .02, parent = group) {
    return mesh(new RoundedBoxGeometry(w, h, d, 2, Math.min(radius, w / 3, h / 3, d / 3)), material, name, x, y, z, parent);
  }
  // Lofted body rings form sloped hood, flared shoulders and a tapered nose/tail.
  function loft(name, rings, material) {
    const vertices = [], indices = [];
    for (const [z, width, low, high] of rings) {
      vertices.push(-width, low, z, width, low, z, width, high, z, -width, high, z);
    }
    for (let r = 0; r < rings.length - 1; r++) for (let j = 0; j < 4; j++) {
      if(name==='sculpted-body' && r<2 && j===2)continue;
      const a = r * 4 + j, b = r * 4 + (j + 1) % 4, c = b + 4, d = a + 4;
      indices.push(a, b, c, a, c, d);
    }
    indices.push(0, 2, 1, 0, 3, 2);
    const last = (rings.length - 1) * 4;
    indices.push(last, last + 1, last + 2, last, last + 2, last + 3);
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3)); geo.setIndex(indices); geo.computeVertexNormals();
    return mesh(geo, material, name);
  }
  loft('sculpted-body', [
    [-half, p.width * .43, .32, .70], [-half + .24, p.width * .49, .30, .83],
    [-1.35, p.width * .5, .31, .91], [-.5, p.width * .48, .31, .9],
    [.85, p.width * .48, .31, .88], [1.45, p.width * .5, .32, .82], [half, p.width * .44, .36, .69]
  ], paint);

  // GTA-6 Level Carbon Fiber Roof / Accent Package (Standard on M4 CSL / M3 Competition)
  box('carbon-roof-center', 1.25, 0.02, p.roofFront - p.roofRear, carbon, 0, p.height + 0.01, (p.roofRear + p.roofFront) / 2, 0.01);

  // Tapered cabin: narrower roof and inclined front/rear glass instead of a box.
  const cabin = new THREE.BufferGeometry();
  cabin.setAttribute('position', new THREE.Float32BufferAttribute([
    -.83,.83,-1.5, .83,.83,-1.5, .83,.83,1.04, -.83,.83,1.04,
    -.67,p.height,p.roofRear, .67,p.height,p.roofRear, .67,p.height,p.roofFront, -.67,p.height,p.roofFront
  ], 3));
  cabin.setIndex([0,1,5,0,5,4, 1,2,6,1,6,5, 2,3,7,2,7,6, 3,0,4,3,4,7]);
  for (let i = 0; i < cabin.index.count; i += 3) {
    const b = cabin.index.array[i + 1]; cabin.index.array[i + 1] = cabin.index.array[i + 2]; cabin.index.array[i + 2] = b;
  }
  cabin.computeVertexNormals();
  mesh(cabin, glass, 'glazed-cabin');

  // Sunroof frame & details
  const roofLength = p.roofFront - p.roofRear + .1;
  const roofCenter = (p.roofRear + p.roofFront) / 2;
  const roofWidth = 1.39;
  const openingWidth = .82;
  const openingLength = Math.min(.69, roofLength - .32);
  const roofMaterial = modelType === 'm4' ? carbon : paint;
  const sideRailWidth = (roofWidth - openingWidth) / 2;
  const endRailLength = (roofLength - openingLength) / 2;
  const roofY = p.height + .015;
  for (const side of [-1, 1]) {
    box('sunroof-side-rail', sideRailWidth, .055, roofLength, roofMaterial,
      side * (openingWidth + sideRailWidth) / 2, roofY, roofCenter);
    box('sunroof-rubber-seal', .022, .016, openingLength, black,
      side * (openingWidth / 2 + .008), roofY + .024, roofCenter);
  }
  for (const end of [-1, 1]) {
    box('sunroof-end-rail', openingWidth, .055, endRailLength, roofMaterial,
      0, roofY, roofCenter + end * (openingLength + endRailLength) / 2);
    box('sunroof-rubber-seal', openingWidth, .016, .022, black,
      0, roofY + .024, roofCenter + end * (openingLength / 2 + .008));
  }
  box('sunroof-retracted-glass', openingWidth - .07, .012, endRailLength - .05,
    glass, 0, roofY + .032, roofCenter - (openingLength + endRailLength) / 2);

  function strut(name, from, to, radius, material) {
    const a = new THREE.Vector3(...from), b = new THREE.Vector3(...to), delta = b.clone().sub(a);
    const part = mesh(new THREE.CylinderGeometry(radius, radius, delta.length(), 12), material, name);
    part.position.copy(a.add(b).multiplyScalar(.5)); part.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0), delta.normalize());
  }
  for (const side of [-1, 1]) {
    strut('A-pillar', [side*.84,.84,1.04], [side*.68,p.height,p.roofFront], .037, paint);
    strut('C-pillar', [side*.84,.84,-1.5], [side*.68,p.height,p.roofRear], .065, paint);
    strut('B-pillar', [side*.84,.86,-.23], [side*.68,p.height,-.23], .033, black);
    box('side-skirt', .09, .13, 2.1, carbon, side*p.width*.5, .30, 0, 0.01);
    box('mirror-stalk', .2, .045, .06, darkChrome, side*.91, .98, .65);
    box('mirror', .21, .115, .25, carbon, side*1.02, 1.01, .64, .05);
    for (const z of modelType === 'm4' ? [.05] : [.28,-.83]) box('door-handle', .025,.035,.15, darkChrome, side*p.width*.485,.83,z);

    // GTA-6 Precision Wheel Arches & Fender Flares
    for (const z of [-p.wheelbase/2,p.wheelbase/2]) {
      const arch = mesh(new THREE.TorusGeometry(.415,.032,12,32,Math.PI), paint,'wheel-arch',side*(p.width*.5+.015),.37,z);
      arch.rotation.y = Math.PI / 2;
    }
    box('front-intake', .38,.20,.06,carbon,side*.64,.42,half-.02, 0.01);
    box('headlamp-housing', .52,.14,.08,black,side*.65,.68,half-.01);

    // Laser / Matrix LED Headlamp Element Accents
    for(const offset of [-.14,.08]) {
      const lamp=box('LED-running-light',.14,.025,.08,white,side*.65+offset,.68,half+.025);
      lamp.rotation.z = side*.13;
    }

    box('tail-light', .68,.085,.06,red,side*.58,.73,-half-.01);
    box('tail-light-lower', .04,.12,.055,red,side*.87,.69,-half-.02);
    box('tail-lamp-bar', .42,.035,.025,red,side*.18,.735,-half-.045);
  }

  // Large M-Performance Kidney Grilles with Double Slats & LiDAR sensor integration
  const wideKidney = modelType === 'm5' || modelType === 'm4';
  for (const side of [-1, 1]) {
    box('kidney-surround', wideKidney?.42:.31, wideKidney?.27:.46,.07, darkChrome, side*(wideKidney?.23:.18), wideKidney?.61:.53, half+.01, .06);
    box('kidney-grille', wideKidney?.36:.25, wideKidney?.22:.40,.08, carbon, side*(wideKidney?.23:.18), wideKidney?.61:.53, half+.03, .04);
    for(let i=-1; i<=1; i++) {
      box('grille-slat-1', .012, wideKidney?.19:.36, .02, darkChrome, side*(wideKidney?.23:.18)+i*.055-.015, wideKidney?.61:.53, half+.075);
      box('grille-slat-2', .012, wideKidney?.19:.36, .02, darkChrome, side*(wideKidney?.23:.18)+i*.055+.015, wideKidney?.61:.53, half+.075);
    }
  }

  box('front-splitter', p.width*.94, .05, .22, carbon, 0, .28, half-.01, 0.01);
  box('rear-diffuser', 1.52, .19, .14, carbon, 0, .30, -half, 0.01);

  const trunkLid = new THREE.Group(); trunkLid.name='trunk-lid';
  trunkLid.position.set(0,.88,-1.36); group.add(trunkLid);
  const trunkDepth = half-1.42;
  box('trunk-panel', 1.65,.07,trunkDepth,paint,0,0,-trunkDepth/2,.02,trunkLid);
  box('rear-lip', 1.58,.05,.18,carbon,0,.035,-trunkDepth+.12,.02,trunkLid);
  box('trunk-interior', 1.55,.05,trunkDepth,black,0,.43,-1.36-trunkDepth/2);
  group.userData.trunkRear = half+.45;

  for(const z of [half+.065,-half-.065]) {
    const badge = mesh(new THREE.CircleGeometry(.058,32),silver,'roundel',0,.77,z);
    if(z<0) badge.rotation.y = Math.PI;
    for(let i=0; i<4; i++) {
      const sector = new THREE.Mesh(new THREE.CircleGeometry(.045,12,i*Math.PI/2,Math.PI/2), i%2?white:caliper);
      sector.position.z = .002; badge.add(sector);
    }
  }

  // --- GTA-6 Level Ultra-Detailed Wheels & Carbon Ceramic Brakes ---
  const radius = .355, wheelWidth = .24;
  for (const side of [-1,1]) for(const front of [true,false]) {
    const pivot = new THREE.Group(); pivot.position.set(side*(p.width/2-.06),radius,(front?1:-1)*p.wheelbase/2); group.add(pivot);
    const spin = new THREE.Group(); pivot.add(spin);

    // Michelin Pilot Sport Cup 2 3D Tread Tire
    const tire = mesh(new THREE.TorusGeometry(radius-.065,.065,16,48),rubber,'wheel-tyre',0,0,0,spin); tire.rotation.y = Math.PI/2; tire.scale.z = wheelWidth/.13;

    const face = side*(wheelWidth/2+.004);
    const rim = mesh(new THREE.TorusGeometry(.255,.02,12,48),silver,'wheel-rim',face,0,0,spin); rim.rotation.y = Math.PI/2;

    // Drilled Carbon-Ceramic Brake Disc
    const disc = mesh(new THREE.CylinderGeometry(.22,.22,.02,48), darkChrome,'brake-disc',side*.07,0,0,pivot); disc.rotation.z = Math.PI/2;

    // Massive 6-Piston M Performance Caliper with Logo Stripe
    box('brake-caliper', .07, .19, .11, caliper, side*.09, .05, -.17, .02, pivot);
    box('caliper-stripe', .075, .03, .04, white, side*.092, .08, -.17, .005, pivot);

    const hub = mesh(new THREE.CylinderGeometry(.065,.065,.035,24), darkChrome,'hub',face,0,0,spin); hub.rotation.z = Math.PI/2;

    // Multi-Spoke Y-Spoke Forged Alloy Wheels (GTA-6 Style Concave Design)
    for(let i=0; i<7; i++) for(const split of [-1,1]) {
      const angle = i * Math.PI * 2 / 7 + split * .06;
      const spoke = box('forged-spoke', .022, .22, .018, silver, face, Math.cos(angle)*.16, Math.sin(angle)*.16, .005, spin);
      spoke.rotation.x = angle;
    }
    wheels.push({steeringPivot: pivot, spinGroup: spin, radius, isFront: front});
  }

  // Quad Titanium Exhaust Tips with Inner Blue Burning Effect
  if(modelType !== 'i4') for(const side of [-1,1]) for(const offset of [-.075, .075]) {
    const x = side*.61 + offset;
    const pipe = mesh(new THREE.CylinderGeometry(.052, .052, .18, 24, true), darkChrome, 'exhaust-pipe', x, .27, -half-.03); pipe.rotation.x = Math.PI/2;
    const innerRing = mesh(new THREE.CylinderGeometry(.046, .046, .19, 24, true), caliper, 'exhaust-inner', x, .27, -half-.03); innerRing.rotation.x = Math.PI/2;

    const flame = mesh(new THREE.ConeGeometry(.04, .28, 12), new THREE.MeshBasicMaterial({color: '#ff742b', transparent: true, opacity: .85}), 'exhaust-flame', x, .27, -half-.20);
    flame.rotation.x = -Math.PI/2; flame.visible = false; exhaustFlames.push(flame);
  }

  // --- Interior Cockpit & Dashboard Detail ---
  const occupants = new THREE.Group(); occupants.name = 'occupants'; group.add(occupants);
  const seats = [[.39, .25], [-.39, .25], [-.43, -.67], [0, -.67], [.43, -.67]];
  const clothing = ['#2c323b', '#415a77', '#5c3a21', '#3b5c36', '#4a3b5c'];

  seats.forEach(([x, z], index) => {
    const person = createPerson({ color: clothing[index], seated: true, female: index !== 0 });
    person.name = index === 0 ? 'driver' : `passenger-${index - 1}`;
    person.position.set(x, .55, z);
    person.visible = index === 0;
    occupants.add(person);
    box('bucket-seat-back', .38, .42, .14, carbon, x, .76, z - .16, 0.03);
    box('bucket-seat-base', .38, .12, .42, leather, x, .54, z, 0.02);
  });

  // Curved Dual Widescreen Display & Alcantara Steering Wheel with M1/M2 Red Paddles
  const steeringWheel = mesh(new THREE.TorusGeometry(.14, .022, 12, 32), carbon, 'steering-wheel', .39, .92, .67);
  steeringWheel.rotation.x = -.35;
  box('steering-center', .07, .07, .03, black, .39, .92, .67);
  box('paddle-shift-l', .015, .06, .02, red, .23, .92, .65);
  box('paddle-shift-r', .015, .06, .02, red, .55, .92, .65);

  // Curved Infotainment & Dashboard Screen
  box('dashboard-screen', .55, .12, .02, screenMat, .25, 1.02, .48, 0.01);
  box('dashboard-trim', 1.6, .08, .25, carbon, 0, .85, .52, 0.02);

  // Additional Hood Line / Power Dome Sculpting
  const hoodLineGeo = new THREE.PlaneGeometry(1.45, 0.015);
  const hoodLineMat = new THREE.MeshStandardMaterial({color: 0x050505, roughness: 0.3, metalness: 0.8});
  mesh(hoodLineGeo, hoodLineMat, 'hood-line-1', -.22, .66, half * 0.62);
  mesh(hoodLineGeo, hoodLineMat, 'hood-line-2', .22, .66, half * 0.62);

  // Side vents
  for (const side of [-1, 1]) {
    box(`side-vent-${side}`, 0.38, 0.03, 0.06, carbon, side*.85, .66, half - .12, 0.01);
    for(let i=-1; i<=1; i+=0.5) {
      box(`vent-slat-${side}-${i}`, 0.025, 0.025, 0.065, darkChrome, side*.85 + (i*0.08), .665, half - .12);
    }
  }

  // Fog lamps
  if (modelType !== 'i4') {
    const fogLampGeo = new THREE.CircleGeometry(0.04, 24);
    const fogLampMat = new THREE.MeshStandardMaterial({color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 1.2});
    for (const side of [-1, 1]) {
      mesh(fogLampGeo, fogLampMat, `fog-lamp-${side}`, side*.62, .37, half - .05);
    }
  }

  // Aero wipers
  const wiperArm = box('wiper-arm', 0.025, 0.025, 0.68, black, .42, 1.05, .45);
  wiperArm.rotation.z = 0.2; wiperArm.rotation.y = -0.1;

  // M5 / M4 GT High Downforce Carbon Rear Wing
  if (modelType === 'm5' || modelType === 'm4') {
    box('wing-support-l', 0.08, 0.28, 0.12, carbon, .65, 1.15, -half + .38, 0.02);
    box('wing-support-r', 0.08, 0.28, 0.12, carbon, -.65, 1.15, -half + .38, 0.02);
    box('rear-wing', 1.68, 0.045, 0.24, carbon, 0, 1.34, -half + .38, 0.02);
    box('wing-plate-l', 0.04, 0.32, 0.28, carbon, 0.85, 1.24, -half + .38, 0.01);
    box('wing-plate-r', 0.04, 0.32, 0.28, carbon, -0.85, 1.24, -half + .38, 0.01);
  }

  const sunroofRider = new THREE.Group();
  sunroofRider.name = 'sunroof-rider';
  sunroofRider.visible = false;
  sunroofRider.position.set(-.14, p.height - .13, roofCenter);
  const riderPerson = createPerson({ seated: true, female: true, style: 'turkish-sunroof' });
  riderPerson.name = 'sunroof-rider-person';
  sunroofRider.add(riderPerson);
  group.add(sunroofRider);

  return {group, wheels, bodyMaterials, exhaustFlames};
}
