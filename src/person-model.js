import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

export const PERSON_STYLES = Object.freeze(['casual', 'goth', 'turkish', 'turkish-headscarf', 'turkish-sunroof']);

const STYLE_PALETTES = {
  casual: { shirt:'#d38a43', trousers:'#273343', skin:'#e4b99a', hair:'#e5bd62', shoes:'#f1eae0', eyes:'#427b83', brows:'#826138', lips:'#bb7774', liner:'#705a51', metal:'#d3a65a', trim:'#f5e7d4', scarf:'#252127' },
  goth: { shirt:'#211f2b', trousers:'#191923', skin:'#dcc1b6', hair:'#15151c', shoes:'#15151b', eyes:'#697d88', brows:'#262029', lips:'#723c59', liner:'#18151d', metal:'#aab1bd', trim:'#554b64', scarf:'#252127' },
  turkish: { shirt:'#aa313a', trousers:'#252c3b', skin:'#c99575', hair:'#34221e', shoes:'#e8d4ba', eyes:'#604633', brows:'#3f2822', lips:'#ae5555', liner:'#3b2a29', metal:'#d4af62', trim:'#e5ba83', scarf:'#252127' },
  'turkish-headscarf': { shirt:'#f1efec', trousers:'#31384b', skin:'#efc5a9', hair:'#34221e', shoes:'#e8d4ba', eyes:'#604633', brows:'#4a322a', lips:'#ad6661', liner:'#3b2a29', metal:'#d4af62', trim:'#eee8e0', scarf:'#252127' },
  'turkish-sunroof': { shirt:'#f1efec', trousers:'#31384b', skin:'#efc5a9', hair:'#34221e', shoes:'#e8d4ba', eyes:'#604633', brows:'#4a322a', lips:'#ad6661', liner:'#3b2a29', metal:'#d4af62', trim:'#eee8e0', scarf:'#252127' },
  driver: { shirt:'#d38a43', trousers:'#273343', skin:'#d9af90', hair:'#302824', shoes:'#172027', eyes:'#427b83', brows:'#46352b', lips:'#a8746a', liner:'#604d3f', metal:'#d9af90', trim:'#e5e1d9', scarf:'#252127' },
};

// Forward is +Z. Standing people use a ground-level origin; seated people use
// their hip as the origin so the same figure fits different vehicle cabins.
export function createPerson({ color, seated = false, female = true, style = 'casual' } = {}) {
  const person = new THREE.Group();
  person.name = 'person';
  const selectedStyle = female && STYLE_PALETTES[style] && style !== 'driver' ? style : female ? 'casual' : 'driver';
  const wearsHeadscarf = selectedStyle === 'turkish-headscarf' || selectedStyle === 'turkish-sunroof';
  const palette = { ...STYLE_PALETTES[selectedStyle], ...(color ? { shirt: color } : {}) };
  const mat = (key, roughness = .9) => new THREE.MeshStandardMaterial({ color:palette[key], roughness });
  const shirt = mat('shirt'), trousers = mat('trousers', 1), skin = mat('skin');
  const hair = mat('hair', 1), shoes = mat('shoes', .85), eyes = mat('eyes', .6);
  const brows = mat('brows'), lips = mat('lips'), liner = mat('liner');
  const metal = mat('metal', .4), trim = mat('trim'), scarf = mat('scarf', 1);
  const sclera = new THREE.MeshStandardMaterial({ color: '#f6f7f5', roughness: .4 });
  const sole = new THREE.MeshStandardMaterial({ color: '#1a1c20', roughness: .95 });
  const softBox = (x,y,z) => new RoundedBoxGeometry(x,y,z,2,Math.min(.035,x/4,y/4,z/4));
  function part(name, geometry, material, x, y, z, parent = person) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  }
  const hipY = seated ? 0 : .86;
  const torsoY = hipY + (seated ? .25 : .27);
  const torso = part('shirt', new THREE.LatheGeometry([
    new THREE.Vector2(.15, -.24), new THREE.Vector2(.17, -.17),
    new THREE.Vector2(.135, -.04), new THREE.Vector2(.18, .15),
    new THREE.Vector2(.155, .23), new THREE.Vector2(.07, .25)
  ], 12), shirt, 0, torsoY, 0);
  torso.scale.z = .7;
  if (seated) torso.scale.y = .88;
  part('hips', softBox(.34, .18, .24), trousers, 0, hipY, 0);
  part('belt', softBox(.35,.045,.25), trim, 0, hipY+.075, 0);
  part('collar', new THREE.TorusGeometry(.085, .018, 6, 14), trim, 0, hipY + (seated ? .43 : .46), .01).rotation.x = Math.PI / 2;
  part('neck', new THREE.CylinderGeometry(.052, .062, .13, 8), skin, 0, hipY + .49, 0);
  const headY = hipY + (seated ? .61 : .66);
  const head = part('head', new THREE.SphereGeometry(.16, 12, 10), skin, 0, headY, .015);
  head.scale.set(.85, 1.06, .9);
  if (female) {
    const cap=part('blonde-crown', new THREE.SphereGeometry(.172,12,8,0,Math.PI*2,0,Math.PI*.52),hair,0,headY+.025,-.01);
    cap.scale.set(.9,1.05,1);
    const backHair=part('long-blonde-hair',softBox(.28,.38,.12),hair,0,headY-.08,-.125);
    const backHairVol=part('long-blonde-hair-volume',softBox(.32,.30,.11),hair,0,headY-.13,-.155);
    if(selectedStyle==='goth') { backHair.scale.y=1.25; backHairVol.scale.y=1.25; }
    if(selectedStyle.startsWith('turkish')) { backHair.scale.set(1.1,1.14,1); backHairVol.scale.set(1.1,1.14,1); }
    const fringe=part('fringe',softBox(.22,.055,.06),hair,0,headY+.118,.105);
    fringe.rotation.z=selectedStyle==='goth' ? -.19 : .12;
    if (wearsHeadscarf) {cap.scale.setScalar(0);backHair.scale.setScalar(0);backHairVol.scale.setScalar(0);fringe.scale.setScalar(0);}
    for (const side of [-1,1]) {
      const lock=part('face-framing-hair',new THREE.SphereGeometry(1,8,8),hair,side*.135,headY-.06,-.005);
      lock.scale.set(selectedStyle.startsWith('turkish') ? .056 : .043,selectedStyle==='goth' ? .27 : .23,.065);
      lock.rotation.z=side*(selectedStyle.startsWith('turkish') ? .23 : .12);
      const hoop=part('earring',new THREE.TorusGeometry(.024,.005,6,12),metal,side*.148,headY-.09,.055);
      hoop.rotation.y=side*.45;
      if (wearsHeadscarf) {lock.scale.setScalar(0);hoop.scale.setScalar(0);}
    }
    const scarfPart=(name,geometry,x,y,z)=>{
      const mesh=part(name,geometry,scarf,x,y,z);
      if(!wearsHeadscarf)mesh.scale.setScalar(0);
      return mesh;
    };
    const crown=scarfPart('scarf-crown',new THREE.SphereGeometry(.196,16,10,0,Math.PI*2,0,Math.PI*.55),0,headY+.035,-.01);
    if(wearsHeadscarf)crown.scale.set(.96,1.08,1);
    scarfPart('scarf-back',softBox(.37,.48,.14),0,headY-.18,-.14);
    for(const side of [-1,1]) {
      const panel=scarfPart('scarf-side',softBox(.085,.37,.13),side*.16,headY-.125,.055);
      panel.rotation.z=side*.12;
    }
    const drape=scarfPart('scarf-drape',softBox(.39,.18,.13),-.025,headY-.38,.145);
    drape.rotation.z=-.15;
  } else part('hair',softBox(.29,.10,.28),hair,0,headY+.16,-.015);
  const nose = part('nose',new THREE.SphereGeometry(.023,6,6),skin,0,headY-.018,.166);
  nose.scale.set(.78, 1.12, 1.12);
  part('smile',softBox(.058,.012,.014),lips,0,headY-.072,.154);
  for (const side of [-1, 1]) {
    const eyeWhite = part('eye-white',new THREE.SphereGeometry(.022,8,6),sclera,side*.052,headY+.022,.148);
    eyeWhite.scale.set(1.15, .82, .55);
    part('eye',new THREE.SphereGeometry(.014,8,6),eyes,side*.052,headY+.022,.159);
    part('eyeliner',softBox(.053,.009,.014),liner,side*.052,headY+.041,.156);
    part('eyebrow',softBox(.041,.009,.012),brows,side*.052,headY+.061,.15);
  }
  const arms = [], legs = [];
  for (const side of [-1, 1]) {
    const arm = new THREE.Group();
    arm.name = side < 0 ? 'left-arm' : 'right-arm';
    arm.position.set(side * .235, hipY + .43, 0);
    person.add(arm);
    part('sleeve', softBox(.13, .25, .15), shirt, 0, -.10, 0, arm);
    part('forearm', softBox(.10, .24, .11), skin, 0, -.32, 0, arm);
    const hand = part(side < 0 ? 'hand-left' : 'hand-right', new THREE.SphereGeometry(.054, 8, 6), skin, 0, -.47, 0, arm);
    hand.scale.set(.85, 1.1, .95);
    part('cuff', softBox(.125,.033,.145), trim, 0, -.20, 0, arm);
    if (seated) arm.rotation.x = -.9;
    arms.push(arm);
    const leg = new THREE.Group();
    leg.name = side < 0 ? 'left-leg' : 'right-leg';
    leg.position.set(side * .095, hipY, 0);
    person.add(leg);
    if (seated) {
      part('thigh', softBox(.145, .16, .38), trousers, 0, -.025, .17, leg);
      part('shin', softBox(.13, .38, .14), trousers, 0, -.23, .33, leg);
      part('shoe', softBox(.15, .075, .25), shoes, 0, -.425, .39, leg);
      part('shoe-sole', softBox(.155, .022, .26), sole, 0, -.465, .39, leg);
    } else {
      part('leg', softBox(.145, .75, .16), trousers, 0, -.40, 0, leg);
      part('shoe', softBox(.16, .082, .28), shoes, 0, -.805, .055, leg);
      part('shoe-sole', softBox(.166, .024, .29), sole, 0, -.848, .055, leg);
    }
    legs.push(leg);
  }
  person.userData.arms = arms;
  person.userData.legs = legs;
  person.userData.seated = seated;
  person.userData.style = selectedStyle;
  person.userData.palette = Object.freeze(palette);
  const partColors = {};
  person.traverse(object => { if (object.isMesh) partColors[object.name] = `#${object.material.color.getHexString()}`; });
  person.userData.partColors = Object.freeze(partColors);
  person.userData.appearance = female ? selectedStyle==='casual' ? 'adult-blonde-woman' : `adult-${selectedStyle}-woman` : 'adult-driver';
  return person;
}
