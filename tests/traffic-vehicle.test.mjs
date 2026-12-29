import test from 'node:test';
import assert from 'node:assert/strict';
import { createTrafficVehicle } from '../src/traffic-vehicle.js';

function materials(group) {
  const result=[];
  group.traverse(object=>{ if(object.isMesh) result.push(object.material); });
  return result;
}

test('traffic models reuse materials and expose detailed wheel/glass contracts',()=>{
  const sedan=createTrafficVehicle('sedan',0);
  const police=createTrafficVehicle('police',1);
  const all=[...materials(sedan.group),...materials(police.group)];
  assert.ok(new Set(all.map(material=>material.uuid)).size < 16);
  for(const vehicle of [sedan,police]) {
    for(const wheel of vehicle.wheels) {
      assert.ok(wheel.getObjectByName('wheel-tyre'));
      assert.ok(wheel.getObjectByName('wheel-rim'));
    }
    const cabin=vehicle.group.children.find(mesh=>mesh.isMesh && mesh.material?.transparent);
    assert.ok(cabin);
    assert.equal(cabin.material.transparent,true);
  }
  assert.ok(police.beacons.length>0);
  assert.ok(police.beacons.every(material=>!materials(police.group).slice(0,1).includes(material)));
});
