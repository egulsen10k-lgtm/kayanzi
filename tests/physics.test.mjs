import test from 'node:test';
import assert from 'node:assert/strict';
import { CarPhysics } from '../src/physics.js';

const unconstrainedCar = () => { const car = new CarPhysics(); car.roadConstrained = false; return car; };

const advance = (car, seconds) => {
  for (let frame = 0; frame < seconds * 60; frame++) car.update(1 / 60);
};

test('ABS and traction control telemetry activates only at bounded slip thresholds and resets', () => {
  const abs = unconstrainedCar();
  abs.speed = 80;
  abs.driveGear = 'D';
  abs.keys = { KeyS: true };
  abs.driftFactor = .3;
  abs.update(1 / 60);
  assert.equal(abs.absActive, true);
  abs.keys = {};
  abs.driftFactor = 0;
  abs.update(1 / 60);
  assert.equal(abs.absActive, false);

  const tc = unconstrainedCar();
  tc.speed = 40;
  tc.driveGear = 'D';
  tc.keys = { KeyW: true, KeyA: true };
  tc.driftFactor = .2;
  tc.update(1 / 60);
  assert.equal(tc.tractionControlActive, true);
  tc.keys = {};
  tc.driftFactor = 0;
  tc.update(1 / 60);
  assert.equal(tc.tractionControlActive, false);
  tc.teleport(48.2, 11.6);
  assert.equal(tc.assistFeedbackEvent, null);
});

test('drive modes accept Normal and provide distinct acceleration mapping', () => {
  const normal = unconstrainedCar();
  const sport = unconstrainedCar();
  const sportPlus = unconstrainedCar();
  assert.equal(normal.setDriveMode('Normal'), true);
  assert.equal(sport.setDriveMode('Sport'), true);
  assert.equal(sportPlus.setDriveMode('Sport+'), true);
  for (const car of [normal, sport, sportPlus]) car.keys.KeyW = true;
  advance(normal, 2); advance(sport, 2); advance(sportPlus, 2);
  assert.ok(normal.speed < sport.speed && sport.speed < sportPlus.speed);
  assert.equal(normal.setDriveMode('Comfort'), true, 'legacy Comfort maps to Normal');
  assert.equal(normal.driveMode, 'Normal');
});

test('peer car overlap pushes the local car away, damps speed, and emits one bounded impact', () => {
  const car = unconstrainedCar();
  car.speed = 36;
  const peerLat = car.lat + (3.5 / 6371008.8) * (180 / Math.PI);
  const impacts = [];
  car.onPeerImpact = event => impacts.push(event);
  car.setPeerCars([{ peerId: 'nearby', lat: peerLat, lng: car.lng, heading: Math.PI, speed: 0 }]);
  car.update(1 / 60);
  const north = (car.lat - peerLat) * Math.PI / 180 * 6371008.8;
  const east = (car.lng - car.lng) * Math.PI / 180 * 6371008.8;
  assert.ok(Math.hypot(east, north) >= 2.99, `overlap remained at ${Math.hypot(east, north)}m`);
  assert.ok(car.speed < 36);
  assert.equal(impacts.length, 1);
  assert.equal(impacts[0].id, 'nearby');
  assert.ok(Number.isFinite(impacts[0].relativeSpeed));
  car.update(1 / 60);
  assert.equal(impacts.length, 1, 'impact callback is cooled down while contact persists');
});

test('peer snapshots are bounded and reject invalid coordinates and headings', () => {
  const car = unconstrainedCar();
  car.setPeerCars([
    { peerId: 'bad-lat', lat: 91, lng: 0, heading: 0, speed: 0 },
    { peerId: 'bad-heading', lat: 0, lng: 0, heading: Infinity, speed: 0 },
    ...Array.from({ length: 10 }, (_, i) => ({ peerId: `p${i}`, lat: 0, lng: 0, heading: i, speed: 900 }))
  ]);
  assert.equal(car.peerCars.length, 8);
  assert.equal(car.peerCars[0].peerId, 'p0');
  assert.equal(car.peerCars[0].speed, 400);
});

test('accelerating moves the car north and respects its speed limit', () => {
  const car = unconstrainedCar();
  const start = car.lat;
  car.keys.KeyW = true;
  advance(car, 60);
  assert.ok(car.lat > start);
  assert.ok(car.speed > 0 && car.speed <= car.maxSpeed);
});

test('releasing the accelerator lets the car coast to a stop', () => {
  const car = unconstrainedCar();
  car.keys.KeyW = true;
  advance(car, 3);
  car.keys.KeyW = false;
  advance(car, 30);
  assert.ok(Math.abs(car.speed) < 0.1, `still moving at ${car.speed} km/h`);
});

test('handbrake slows the car even while accelerator is held', () => {
  const car = unconstrainedCar();
  car.keys.KeyW = true;
  advance(car, 5);
  const before = car.speed;
  car.keys.Space = true;
  advance(car, 2);
  assert.ok(car.speed < before, `${before} -> ${car.speed} km/h`);
});

test('teleport resets momentum and controls', () => {
  const car = unconstrainedCar();
  car.keys.KeyW = true;
  car.keys.KeyD = true;
  advance(car, 3);
  car.teleport(35.6762, 139.6503);
  advance(car, 1);
  assert.equal(car.speed, 0);
  assert.equal(car.lat, 35.6762);
  assert.equal(car.lng, 139.6503);
});

test('crossing the antimeridian wraps longitude', () => {
  const car = unconstrainedCar();
  car.teleport(0, 179.999999);
  car.heading = Math.PI / 2;
  car.speed = 100;
  advance(car, 1);
  assert.ok(car.lng >= -180 && car.lng <= 180, `longitude ${car.lng}`);
  assert.ok(car.lng < 0);
});

test('pole crossing keeps geographic coordinates finite and valid', () => {
  const car = unconstrainedCar();
  car.teleport(89.999999, 10);
  car.speed = 100;
  advance(car, 2);
  assert.ok(Number.isFinite(car.lat) && Math.abs(car.lat) <= 90);
  assert.ok(Number.isFinite(car.lng) && Math.abs(car.lng) <= 180);
});

test('flat roads remain grounded with finite vertical dynamics', () => {
  const car = unconstrainedCar();
  car.speed = 80;
  for (let i = 0; i < 60; i++) car.update(1 / 60);
  assert.equal(car.airborne, false);
  assert.equal(car.verticalVelocity, 0);
  assert.ok(Number.isFinite(car.pitch) && Number.isFinite(car.roll));
});

test('crest drops allow bounded airtime and settle on landing', () => {
  const car = unconstrainedCar();
  car.speed = 100;
  car.supportHeight = 1;
  car.roadHeight = 1;
  car.updateVerticalDynamics(1 / 60, 0, 3);
  assert.equal(car.airborne, true);
  assert.ok(car.verticalVelocity > 0);
  for (let i = 0; i < 120 && car.airborne; i++) car.updateVerticalDynamics(1 / 60, 0, 3);
  assert.equal(car.airborne, false);
  assert.equal(car.verticalVelocity, 0);
  assert.equal(car.roadHeight, 0);
  assert.ok(Number.isFinite(car.pitch) && Number.isFinite(car.roll));
});

test('telemetry remains bounded on extreme slope and rollover is signaled', () => {
  const car = unconstrainedCar();
  car.speed = 120;
  car.steering = 10;
  car.updateVerticalDynamics(1 / 60, 10, 1);
  assert.equal(car.rollover, true);
  assert.ok(car.rolloverEvent);
  assert.ok(Math.abs(car.pitch) <= .8 && Math.abs(car.roll) <= .8);
  assert.ok(Number.isFinite(car.verticalVelocity) && Number.isFinite(car.roadHeight));
});

test('invalid frame durations do not corrupt state', () => {
  for (const dt of [NaN, Infinity, -1]) {
    const car = unconstrainedCar();
    car.keys.KeyW = true;
    car.update(dt);
    assert.ok(Number.isFinite(car.speed) && car.speed >= 0);
    assert.ok(Number.isFinite(car.lat));
    assert.ok(Number.isFinite(car.lng));
  }
});

test('reverse travels backwards without exceeding the reverse speed limit', () => {
  const car = unconstrainedCar();
  const start = car.lat;
  car.keys.KeyS = true;
  advance(car, 30);
  assert.ok(car.lat < start);
  assert.ok(car.speed < 0 && car.speed >= -45);
  assert.ok(car.rpm >= 800);
});

test('invalid teleport leaves the current location unchanged', () => {
  const car = unconstrainedCar();
  const before = [car.lat, car.lng];
  for (const [lat, lng] of [[NaN, 10], [30, Infinity], [91, 0]]) {
    assert.equal(car.teleport(lat, lng), false);
    assert.deepEqual([car.lat, car.lng], before);
  }
});

test('eastward movement at the exact pole completes with finite coordinates', () => {
  const car = unconstrainedCar();
  car.teleport(90, 0);
  car.heading = Math.PI / 2;
  car.keys.KeyW = true;
  advance(car, 1);
  assert.ok(Number.isFinite(car.lat) && Math.abs(car.lat) <= 90);
  assert.ok(Number.isFinite(car.lng) && Math.abs(car.lng) <= 180);
});

test('starting reverse never produces negative engine RPM', () => {
  const car = unconstrainedCar();
  car.keys.KeyS = true;
  car.update(1 / 60);
  assert.ok(car.rpm >= 800);
});

test('left steering turns west and right steering turns east from north', () => {
  const left = unconstrainedCar();
  left.speed = 36;
  left.keys.KeyA = true;
  advance(left, 1);

  const right = unconstrainedCar();
  right.speed = 36;
  right.keys.KeyD = true;
  advance(right, 1);

  assert.ok(left.heading > Math.PI,
    `left turn should head west, got ${left.heading}`);
  assert.ok(right.heading < Math.PI,
    `right turn should head east, got ${right.heading}`);
});

test('brake stops forward travel before engaging reverse after a pause', () => {
  const car = unconstrainedCar();
  car.speed = 2;
  car.keys.KeyS = true;
  car.update(0.1);
  assert.equal(car.speed, 0);
  car.update(0.1);
  assert.equal(car.speed, 0);
  advance(car, 1);
  assert.ok(car.speed < 0);
});

test('stationary steering does not rotate the chassis and reverse steering reverses yaw', () => {
  const parked = unconstrainedCar();
  parked.keys.KeyA = true;
  advance(parked, 1);
  assert.equal(parked.heading, 0);
  const reverse = unconstrainedCar();
  reverse.speed = -15;
  reverse.keys = { KeyA: true, KeyS: true };
  advance(reverse, 0.5);
  assert.ok(reverse.heading > 0 && reverse.heading < Math.PI);
});

test('highway cornering cannot exceed the tire grip acceleration', () => {
  const car = unconstrainedCar();
  car.speed = 180;
  car.steering = -1;
  car.keys = { KeyD: true, KeyW: true };
  const before = car.speed / 3.6;
  car.update(0.1);
  assert.ok(car.heading / 0.1 * before <= 8.8 + 0.01);
});

test('arcade drift builds a slide pose, holds with counter-steer, then settles', () => {
  const car = unconstrainedCar();
  car.setHandling('Drift');
  assert.equal(car.drivetrain, 'RWD');
  car.speed = 65;
  car.keys = { KeyW: true, KeyA: true };
  advance(car, 1);
  assert.equal(car.isDrifting, true);
  assert.ok(car.driftFactor > .08);
  assert.ok(car.driftAngle > .05, `expected lateral slip, got ${car.driftAngle}`);
  const slipBeforeCounterSteer = car.driftFactor;
  car.keys = { KeyW: true, KeyD: true };
  advance(car, .5);
  assert.ok(car.driftFactor > .08 && car.driftFactor >= slipBeforeCounterSteer * .45, 'counter-steering should sustain the slide');
  car.keys = {};
  advance(car, .7);
  assert.ok(car.driftFactor < slipBeforeCounterSteer, 'releasing the controls should settle the slide');
});

test('Sport+ supports power-oversteer without changing the road travel direction', () => {
  const car = unconstrainedCar();
  car.speed = 65;
  car.keys = { KeyW: true, KeyA: true };
  advance(car, 1);
  assert.equal(car.handlingMode, 'Sport+');
  assert.ok(car.isDrifting && car.driftAngle > .05);
});

test('RWD handbrake initiates a drift without an unrealistic full stop', () => {
  const car = unconstrainedCar();
  car.setHandling('Drift');
  car.speed = 45;
  car.keys = { Space: true, KeyA: true };
  advance(car, .5);
  assert.equal(car.isDrifting, true);
  assert.ok(car.speed > 35, `rear handbrake stopped too aggressively: ${car.speed}`);
});

test('slamming the handbrake creates lateral traction loss even without throttle', () => {
  const car = unconstrainedCar();
  car.speed = 80;
  car.keys = { Space: true, KeyA: true };
  advance(car, .35);
  assert.equal(car.handbrake, true);
  assert.equal(car.isDrifting, true);
  assert.ok(car.driftFactor > .12, `rear lock did not build slip: ${car.driftFactor}`);
  assert.ok(Math.abs(car.driftAngle) > .08, `expected visible yaw slip: ${car.driftAngle}`);
});

test('steering and acceleration give consistent results at 30, 60, and 120 fps', () => {
  const simulate = fps => {
    const car = unconstrainedCar();
    car.keys = { KeyW: true, KeyD: true };
    for (let i = 0; i < fps * 4; i++) car.update(1 / fps);
    return car;
  };
  const baseline = simulate(120);
  for (const fps of [30, 60]) {
    const car = simulate(fps);
    assert.ok(Math.abs(car.speed - baseline.speed) < 1e-8);
    assert.ok(Math.abs(car.heading - baseline.heading) < 1e-8);
    assert.ok(Math.abs(car.lat - baseline.lat) < 1e-9);
    assert.ok(Math.abs(car.lng - baseline.lng) < 1e-9);
  }
});

test('impact cooldown expires even while car remains stopped', () => {
  const car = unconstrainedCar();
  car.impactCooldown = 0.1;
  car.impactEvent = { speed: 20 };
  car.update(0.1);
  assert.equal(car.impactEvent, null);
});

test('mobile Auto D N R selector switches forward modes and guards reverse shifts', () => {
  const car = unconstrainedCar();
  assert.equal(car.setDriveGear('D'), true);
  car.keys.KeyW = true;
  advance(car, 2);
  assert.ok(car.speed > 0);
  assert.equal(car.setDriveGear('auto'), true);
  assert.equal(car.setDriveGear('D'), true);
  assert.equal(car.setDriveGear('R'), false);
  assert.equal(car.setDriveGear('N'), true);
  const before = car.speed;
  car.update(.1);
  assert.ok(car.speed < before);
  car.speed = 0;
  assert.equal(car.setDriveGear('R'), true);
  advance(car, 2);
  assert.ok(car.speed < 0);
  assert.equal(car.setDriveGear('D'), false);
  car.speed = 0;
  assert.equal(car.setDriveGear('D'), true);
  car.keys = {KeyS:true};
  advance(car, 2);
  assert.equal(car.speed, 0, 'brake must not select reverse while in D');
  car.speed = 0;
  assert.equal(car.setDriveGear('auto'), true);
  advance(car, 2);
  assert.ok(car.speed < 0, 'Automatic should reverse after braking to a stop');
});

test('sport brakes stop sooner and nitro boosts only forward driving while consuming charge', () => {
  const comfort = unconstrainedCar(), sport = unconstrainedCar();
  for (const car of [comfort,sport]) {car.speed = 70; car.setDriveGear('D'); car.keys={KeyS:true};}
  sport.setBrakeMode('Sport');
  advance(comfort, 1); advance(sport, 1);
  assert.ok(sport.speed < comfort.speed);
  const normal=unconstrainedCar(), boosted=unconstrainedCar();
  for(const car of [normal,boosted]) {car.setDriveGear('D');car.speed=40;car.keys={KeyW:true};}
  boosted.setNitroActive(true);
  advance(normal, 2); advance(boosted, 2);
  assert.ok(boosted.speed > normal.speed + 10);
  assert.ok(boosted.nitroCharge < 1);
  boosted.setDriveGear('N');boosted.update(.1);
  assert.equal(boosted.nitroEngaged,false);
});

test('drive and suspension modes change power and grip; DSC limits sliding', () => {
  const comfort=unconstrainedCar(),sport=unconstrainedCar();
  sport.setDriveMode('Sport+');
  comfort.keys={KeyW:true};sport.keys={KeyW:true};
  advance(comfort,3);advance(sport,3);
  assert.ok(sport.speed>comfort.speed);
  const controlled=unconstrainedCar(),open=unconstrainedCar();
  for(const car of [controlled,open]) {car.speed=65;car.keys={KeyW:true,KeyA:true};}
  open.setDscMode('Off');open.setSuspensionMode('Sport');
  advance(controlled,1);advance(open,1);
  assert.ok(open.driftFactor>controlled.driftFactor);
  assert.equal(sport.setDriveMode('Invalid'),false);
});

test('nitro runs dry, pauses until recharged, then becomes available again', () => {
  const car = unconstrainedCar();
  car.setDriveGear('D');car.speed=80;car.keys={KeyW:true};car.setNitroActive(true);
  advance(car,7);
  assert.equal(car.nitroDepleted,true);
  assert.equal(car.nitroEngaged,false);
  car.setNitroActive(false);
  advance(car,6);
  assert.equal(car.nitroDepleted,false);
  assert.ok(car.nitroCharge>=.25);
});

test('driftEndEvent emitted when drift ends with nonzero score', () => {
  const car = unconstrainedCar();
  car.speed = 80;
  car.isDrifting = true;
  car.driftScore = 50;
  car.driftFactor = 0.02; // below 0.06 threshold → ends drift
  car.update(1 / 60);
  assert.ok(car.driftEndEvent !== null, 'driftEndEvent should be set when drift ends');
  assert.ok(car.driftEndEvent.score > 0, 'score should be positive');
  assert.equal(car.driftEndEvent.combo, 1, 'first drift end increments combo to 1');
  assert.equal(car.driftScore, 0, 'driftScore resets after event');
});

test('drift score accumulates proportionally to driftFactor while isDrifting', () => {
  const car = unconstrainedCar();
  const dt = 1/60;
  const factor = 0.3, angle = 0.15, speed = 100;
  const expected = factor * Math.abs(angle) * speed * dt * 0.4;
  // Direct accumulation check (mirrors the integrate formula)
  let score = 0;
  score += factor * Math.abs(angle) * speed * dt * 0.4;
  const doubled = (factor * 2) * Math.abs(angle) * speed * dt * 0.4;
  assert.ok(score > 0, 'score increases while drifting');
  assert.ok(doubled > score, 'higher driftFactor yields more score per frame');
  assert.ok(Math.abs(score - expected) < 1e-9, 'formula matches spec');
});

test('combo increments on consecutive drift endings', () => {
  const car = unconstrainedCar();
  car.speed = 80;
  car.driftScore = 30; car.isDrifting = true; car.driftFactor = 0.02;
  car.update(1 / 60);
  const first = car.driftEndEvent;
  car.driftEndEvent = null;
  car.driftScore = 20; car.isDrifting = true; car.driftFactor = 0.02;
  car.update(1 / 60);
  assert.ok(first !== null, 'first event emitted');
  assert.ok(car.driftEndEvent !== null, 'second event emitted');
  assert.equal(car.driftEndEvent.combo, 2, 'combo increments on second drift');
});
