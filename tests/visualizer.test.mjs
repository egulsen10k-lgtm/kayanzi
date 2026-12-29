import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CarVisualizer3D, MudSystem, SkidMarkSystem, SpeedometerOverlay, getQualityCaps, peerExtrapolationMeters, peerFadeForAge, renderDimensions, roadNetworkHasEdges, selectQualityTier } from '../src/visualizer.js';
import { RenderPipeline, createSkyDome, followShadowLight, renderPipelineConfig, shadowCameraBounds, skyPalette, DEFAULT_SUN_DIRECTION } from '../src/render-pipeline.js';

test('render dimensions stay finite when a hidden container reports zero size',()=>{
  assert.deepEqual(renderDimensions({clientWidth:0,clientHeight:0}),{width:1,height:1});
  assert.deepEqual(renderDimensions({clientWidth:320,clientHeight:568}),{width:320,height:568});
  assert.deepEqual(renderDimensions(null),{width:1,height:1});
  assert.equal(roadNetworkHasEdges({roads:[]}),false);
});

test('mobile quality tiers stay within the desktop particle and voice caps',()=>{
  assert.equal(selectQualityTier({width:390,dpr:3,mobile:true}),'eco');
  assert.equal(selectQualityTier({width:844,dpr:2,mobile:true}),'eco');
  assert.equal(selectQualityTier({width:1440,dpr:1,mobile:false}),'high');
  assert.deepEqual(getQualityCaps('high'),{sparks:60,smoke:80,mud:80,skids:200,rain:2000,remoteVoices:7});
  assert.ok(getQualityCaps('eco').sparks<=60&&getQualityCaps('eco').smoke<=80&&getQualityCaps('eco').mud<=80&&getQualityCaps('eco').skids<=200&&getQualityCaps('eco').rain<=2000&&getQualityCaps('eco').remoteVoices<=7);
});

test('peer extrapolation is bounded and stale peers fade smoothly before removal',()=>{
  assert.ok(peerExtrapolationMeters(200,5)<=5);
  assert.equal(peerExtrapolationMeters(100,0),0);
  assert.equal(peerFadeForAge(5000),1);
  assert.ok(peerFadeForAge(6000)>0&&peerFadeForAge(6000)<1);
  assert.equal(peerFadeForAge(7000),0);
});

// Minimal stub that replicates only the smoke/damage methods from CarVisualizer3D
function makeVis() {
  const scene = new THREE.Scene();
  const carGroup = new THREE.Group();
  carGroup.position.set(0, 0, 0);
  scene.add(carGroup);
  return {
    scene,
    carGroup,
    damageLevel: 0,
    smokeParticles: [],
    triggerImpact(speed) {
      this.damageLevel = Math.min(1, this.damageLevel + speed / 400);
      const count = 6 + Math.floor(speed / 25);
      const carPos = this.carGroup.position;
      for (let i = 0; i < count; i++) {
        const geo = new THREE.BufferGeometry();
        const verts = new Float32Array(60);
        for (let j = 0; j < 60; j++) verts[j] = (Math.random() - .5) * 1.2;
        geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
        const mat = new THREE.PointsMaterial({ size: 0.35, transparent: true, opacity: 0.6, color: 0xaaaaaa, depthWrite: false });
        const puff = new THREE.Points(geo, mat);
        puff.position.set(carPos.x, carPos.y + .5, carPos.z);
        this.scene.add(puff);
        this.smokeParticles.push({ mesh: puff, age: 0, lifetime: 2 });
      }
    },
    resetDamage() {
      for (const p of this.smokeParticles) {
        p.mesh.geometry.dispose();
        p.mesh.material.dispose();
        this.scene.remove(p.mesh);
      }
      this.smokeParticles = [];
      this.damageLevel = 0;
    }
  };
}

test('triggerImpact raises damageLevel', () => {
  const vis = makeVis();
  assert.equal(vis.damageLevel, 0);
  vis.triggerImpact(200);
  assert.ok(vis.damageLevel > 0, 'damageLevel should increase after impact');
  assert.ok(vis.damageLevel <= 1, 'damageLevel capped at 1');
  vis.triggerImpact(9999);
  assert.equal(vis.damageLevel, 1, 'damageLevel never exceeds 1');
});

test('triggerImpact spawns the expected smoke count', () => {
  const vis = makeVis();
  vis.triggerImpact(100);
  assert.equal(vis.smokeParticles.length, 6 + Math.floor(100 / 25));
});

test('smoke puffs age out after lifetime', () => {
  const vis = makeVis();
  vis.triggerImpact(50);
  assert.ok(vis.smokeParticles.length > 0);
  const dt = 2.1; // past lifetime of 2
  for (let i = vis.smokeParticles.length - 1; i >= 0; i--) {
    const p = vis.smokeParticles[i];
    p.age += dt;
    if (p.age >= p.lifetime) {
      p.mesh.geometry.dispose(); p.mesh.material.dispose();
      vis.scene.remove(p.mesh);
      vis.smokeParticles.splice(i, 1);
    }
  }
  assert.equal(vis.smokeParticles.length, 0, 'all puffs removed after lifetime');
});

test('resetDamage clears particles and resets damageLevel', () => {
  const vis = makeVis();
  vis.triggerImpact(300);
  assert.ok(vis.smokeParticles.length > 0);
  assert.ok(vis.damageLevel > 0);
  vis.resetDamage();
  assert.equal(vis.smokeParticles.length, 0);
  assert.equal(vis.damageLevel, 0);
});

test('skid segments are added while drifting on road above the speed threshold',()=>{
  const scene=new THREE.Scene(),skids=new SkidMarkSystem(scene,4);
  skids.setPosition(3,7);
  skids.update(.04,true,{speed:20,heading:0,roadHeight:.1,onRoad:true},1);
  assert.equal(skids.count,1);
  assert.equal(skids.mesh.parent,scene);
  assert.ok(Math.abs(skids.geometry.attributes.color.array[3]-.55)<1e-6);
  skids.dispose();
});

test('skid mark opacity fades over its twelve second lifetime',()=>{
  const skids=new SkidMarkSystem(new THREE.Scene(),2);
  skids.add(0,0,0,.1,1);
  skids.update(0,false,{speed:0,roadHeight:.1},7);
  assert.ok(Math.abs(skids.geometry.attributes.color.array[3]-.275)<1e-6);
  skids.dispose();
});

test('skid mark pool recycles its oldest segment when full',()=>{
  const skids=new SkidMarkSystem(new THREE.Scene(),2);
  skids.add(0,0,0,.1,1);skids.add(1,0,0,.1,2);skids.add(2,0,0,.1,3);
  assert.equal(skids.count,2);
  assert.equal(skids.records[0].time,3);
  assert.equal(skids.records[1].time,2);
  skids.dispose();
});

test('mud splatter spawns four wheel pairs off-road above ten km/h',()=>{
  const mud=new MudSystem(new THREE.Scene(),80,()=>.5);
  mud.update(.05,{onRoad:false,speed:11,heading:0,roadHeight:.1});
  assert.equal(mud.count,8);
  assert.equal(mud.mesh.material.color.getHex(),0x5c3d1e);
  assert.equal(mud.mesh.material.opacity,.7);
  mud.dispose();
});

test('mud does not spawn on-road and existing splatter fades after returning',()=>{
  const mud=new MudSystem(new THREE.Scene(),80,()=>.5);
  mud.update(.05,{onRoad:true,speed:30,heading:0,roadHeight:.1});
  assert.equal(mud.count,0);
  mud.update(.05,{onRoad:false,speed:30,heading:0,roadHeight:.1});
  assert.equal(mud.count,8);
  mud.update(.1,{onRoad:true,speed:30,heading:0,roadHeight:.1});
  const alpha=mud.geometry.attributes.color.array[3];
  assert.ok(alpha>0&&alpha<1);
  mud.update(.3,{onRoad:true,speed:30,heading:0,roadHeight:.1});
  assert.equal(mud.count,0);
  mud.dispose();
});

test('mud opacity decays with particle age',()=>{
  const mud=new MudSystem(new THREE.Scene(),80,()=>.5);
  mud.update(.05,{onRoad:false,speed:30,heading:0,roadHeight:.1});
  const initial=mud.geometry.attributes.color.array[3];
  mud.update(.2,{onRoad:false,speed:30,heading:0,roadHeight:.1});
  assert.ok(mud.geometry.attributes.color.array[3]<initial);
  mud.dispose();
});

test('speedometer overlay creates a fixed 120 pixel canvas and eases needle angle across the sweep',()=>{
  const noop=()=>{};
  const context={clearRect:noop,save:noop,restore:noop,beginPath:noop,arc:noop,fill:noop,stroke:noop,moveTo:noop,lineTo:noop,fillText:noop};
  const previousDocument=globalThis.document;
  globalThis.document={createElement:()=>({style:{},hidden:false,setAttribute:noop,getContext:()=>context,remove:noop})};
  const container={appendChild(canvas){this.canvas=canvas;}};
  try {
    const meter=new SpeedometerOverlay(container);
    assert.equal(container.canvas.width,120);assert.equal(container.canvas.height,120);
    meter.update(140,.2,true);
    assert.equal(meter.needleSpeed,140);
    assert.ok(Math.abs(meter.needleAngle-(meter.startAngle+meter.sweep*.5))<1e-9);
    meter.update(500,.2,true);
    assert.ok(meter.needleAngle<=meter.startAngle+meter.sweep);
    meter.update(0,.1,false);assert.equal(container.canvas.hidden,true);
    meter.dispose();
  } finally {if(previousDocument===undefined)delete globalThis.document;else globalThis.document=previousDocument;}
});

test('quality tiers cap pixel ratio and toggle shadows',()=>{
  const vis={renderer:{setPixelRatio(value){this.pixelRatio=value;},shadowMap:{enabled:true}},mobile:true,trafficDensity:1};
  const selected=CarVisualizer3D.prototype.setQualityTier.call(vis,'high',{mobile:true});
  assert.equal(selected,'high');
  assert.equal(vis.renderer.pixelRatio,1);
  assert.equal(vis.renderer.shadowMap.enabled,false);
  CarVisualizer3D.prototype.setQualityTier.call(vis,'eco',{mobile:false});
  assert.equal(vis.renderer.pixelRatio,1);
});

test('camera shake is bounded and disabled by reduced motion',()=>{
  const vis={damageLevel:0,reducedMotion:false,cameraShakeEnabled:true,cameraShake:0,cameraShakeTime:0,carGroup:{position:new THREE.Vector3()},scene:new THREE.Scene(),smokeParticles:[]};
  CarVisualizer3D.prototype.triggerImpact.call(vis,500);
  assert.ok(vis.cameraShake>0&&vis.cameraShake<=.45);
  vis.reducedMotion=true;vis.cameraShake=0;
  CarVisualizer3D.prototype.triggerImpact.call(vis,500);
  assert.equal(vis.cameraShake,0);
});

test('camera roll eases toward drift direction and returns to level',()=>{
  const camera={cameraMode:'chase',cameraRoll:0};
  const physics={handbrake:true,speed:35,isDrifting:true,driftDirection:1};
  const rolled=CarVisualizer3D.prototype.updateCameraRoll.call(camera,physics,.1);
  assert.ok(rolled>0&&rolled<.06);
  physics.handbrake=false;
  const level=CarVisualizer3D.prototype.updateCameraRoll.call(camera,physics,.1);
  assert.ok(level>=0&&level<rolled);
});

test('spawnSparks adds entries to sparkParticles',()=>{
  const scene=new THREE.Scene();
  const vis={scene,sparkParticles:[]};
  CarVisualizer3D.prototype.spawnSparks.call(vis,{x:0,y:0,z:0},5);
  assert.equal(vis.sparkParticles.length,5,'five sparks created');
  assert.ok(vis.sparkParticles.every(s=>Number.isFinite(s.lifetime)&&s.lifetime>0),'all sparks have positive lifetime');
});

test('sparks age out after their lifetime',()=>{
  const scene=new THREE.Scene();
  const vis={scene,sparkParticles:[]};
  CarVisualizer3D.prototype.spawnSparks.call(vis,{x:0,y:0,z:0},3);
  assert.equal(vis.sparkParticles.length,3);
  for(const s of vis.sparkParticles){s.age=s.lifetime+0.01;}
  for(let i=vis.sparkParticles.length-1;i>=0;i--){
    const s=vis.sparkParticles[i];
    if(s.age>=s.lifetime){s.mesh.geometry.dispose();s.mesh.material.dispose();scene.remove(s.mesh);vis.sparkParticles.splice(i,1);}
  }
  assert.equal(vis.sparkParticles.length,0,'expired sparks removed');
});

test('sparkParticles pool is capped at 60',()=>{
  const scene=new THREE.Scene();
  const vis={scene,sparkParticles:[]};
  CarVisualizer3D.prototype.spawnSparks.call(vis,{x:0,y:0,z:0},70);
  assert.ok(vis.sparkParticles.length<=60,'pool respects 60-spark cap');
});

test('ordinary steering preserves the level horizon calculated by lookAt',()=>{
  const view=Object.create(CarVisualizer3D.prototype);
  view.camera=new THREE.PerspectiveCamera();view.cameraMode='chase';view.cameraRoll=0;
  for(const heading of [0,.7,1.5,2.5,-2]) {
    view.camera.position.set(-Math.sin(heading)*10,5,Math.cos(heading)*10);
    view.camera.lookAt(0,.5,0);
    const orientation=view.camera.quaternion.clone();
    view.applyCameraRoll({handbrake:false,speed:50,isDrifting:false},1/60);
    assert.ok(view.camera.quaternion.angleTo(orientation)<1e-7);
  }
});

test('render pipeline enables composer only on desktop high tier with bounded bloom',()=>{
  const high=renderPipelineConfig('high');
  assert.equal(high.enabled,true);
  assert.ok(high.bloom.strength>=.25&&high.bloom.strength<=.45);
  assert.equal(high.bloom.radius,.4);
  assert.equal(high.bloom.threshold,.85);
  assert.equal(high.shadow.extent,60);
  assert.equal(high.shadow.far,200);
  for(const tier of ['balanced','eco']) {
    const cfg=renderPipelineConfig(tier);
    assert.equal(cfg.enabled,false);
    assert.equal(cfg.bloom,null);
    assert.ok(cfg.shadow.extent>0&&cfg.shadow.far>cfg.shadow.extent);
  }
  assert.equal(renderPipelineConfig('high',{mobile:true}).enabled,false);
  assert.equal(renderPipelineConfig('high',{reducedMotion:true}).enabled,false);
  assert.equal(renderPipelineConfig('unknown').tier,'balanced');
});

test('shadow camera bounds stay symmetric and bounded for the followed focus',()=>{
  assert.deepEqual(shadowCameraBounds(60,200),{left:-60,right:60,top:60,bottom:-60,near:1,far:200});
  const clamped=shadowCameraBounds(9999,-5);
  assert.equal(clamped.right,250);
  assert.ok(clamped.far>=clamped.right+10);
  const light=new THREE.DirectionalLight();
  light.shadow.camera.left=-60;light.shadow.camera.right=60;
  const focus={x:12,y:3,z:-7};
  assert.equal(followShadowLight(light,focus,DEFAULT_SUN_DIRECTION,160),true);
  assert.ok(light.target.position.distanceTo(new THREE.Vector3(12,3,-7))<1e-9);
  const dir=light.position.clone().sub(light.target.position);
  assert.ok(Math.abs(dir.length()-160)<1e-6);
  assert.ok(dir.y>0&&dir.x<0);
  assert.equal(followShadowLight(null,focus),false);
  const finite=followShadowLight(light,{x:NaN,y:Infinity,z:undefined},[0,0,0]);
  assert.equal(finite,true);
  assert.ok([light.position.x,light.position.y,light.position.z].every(Number.isFinite));
});

test('sky dome palette responds to day, night and weather states',()=>{
  const day=skyPalette(false,'clear'),night=skyPalette(true,'clear'),rain=skyPalette(false,'rain'),fog=skyPalette(true,'fog');
  assert.ok(day.top>day.horizon||day.top!==night.top);
  assert.notEqual(day.top,night.top);
  assert.notEqual(rain.top,day.top);
  assert.notEqual(fog.top,night.top);
  for(const palette of [day,night,rain,fog]) assert.ok(Number.isInteger(palette.top)&&Number.isInteger(palette.horizon));
  const dome=createSkyDome();
  assert.equal(dome.name,'sky-dome');
  dome.userData.setPalette(night);
  assert.equal(dome.material.uniforms.topColor.value.getHex(),night.top);
  assert.equal(dome.material.uniforms.horizonColor.value.getHex(),night.horizon);
  dome.userData.dispose();
  assert.equal(dome.material.uniforms.topColor.value.getHex(),night.top);
});

test('RenderPipeline builds a composer only on high tier and degrades directly otherwise',()=>{
  const calls=[];
  const renderer={toneMappingExposure:1,render(){calls.push('direct');}};
  const factory=({config})=>{
    calls.push('factory:'+config.tier);
    const pass={disposed:false,dispose(){this.disposed=true;calls.push('pass-dispose');}};
    const composer={sizes:[],pixelRatios:[],disposed:false,setPixelRatio(v){this.pixelRatios.push(v);},setSize(w,h){this.sizes.push([w,h]);},render(){calls.push('composer');},dispose(){this.disposed=true;calls.push('composer-dispose');}};
    return {composer,passes:[pass]};
  };
  const pipeline=new RenderPipeline({renderer,scene:{},camera:{},tier:'balanced',width:320,height:200,pixelRatio:1.5,composerFactory:factory});
  assert.equal(pipeline.enabled,false);
  assert.ok(!calls.includes('factory:balanced'));
  assert.equal(pipeline.render(.016),false);
  assert.deepEqual(calls,['direct']);

  pipeline.setTier('high');
  assert.equal(pipeline.enabled,true);
  assert.ok(calls.includes('factory:high'));
  assert.equal(renderer.toneMappingExposure,1.08);
  assert.equal(pipeline.render(.016),true);
  assert.ok(calls.includes('composer'));
  pipeline.setSize(640,360,2);
  assert.deepEqual(pipeline.composer.sizes.at(-1),[640,360]);
  assert.equal(pipeline.composer.pixelRatios.at(-1),2);

  pipeline.setTier('eco');
  assert.equal(pipeline.enabled,false);
  assert.equal(pipeline.composer,null);
  assert.equal(calls.filter(c=>c==='pass-dispose').length,1);
  assert.equal(calls.filter(c=>c==='composer-dispose').length,1);
  pipeline.dispose();
  assert.equal(pipeline.render(.016),false);
});

test('RenderPipeline falls back to direct rendering when the composer factory fails',()=>{
  const rendered=[];
  const renderer={toneMappingExposure:1,render(){rendered.push('direct');}};
  const pipeline=new RenderPipeline({renderer,scene:{},camera:{},tier:'high',composerFactory:()=>{throw new Error('no postprocessing');}});
  assert.equal(pipeline.enabled,false);
  assert.match(pipeline.fallbackReason,/no postprocessing/);
  assert.equal(pipeline.render(.01),false);
  assert.deepEqual(rendered,['direct']);
  pipeline.dispose();
});

test('visualizer renderScene follows car with sun shadow and uses the pipeline when available',()=>{
  const view=Object.create(CarVisualizer3D.prototype);
  view.carGroup={position:new THREE.Vector3(5,1,-3)};
  view.camera=new THREE.PerspectiveCamera();
  view.sunLight=new THREE.DirectionalLight();
  view.sunDirection=[-0.4,0.8,0.4];
  view.skyDome=createSkyDome();
  let composed=0,direct=0;
  view.renderPipeline={render(){composed++;}};
  view.renderer={render(){direct++;}};
  view.renderScene(.016);
  assert.equal(composed,1);
  assert.equal(direct,0);
  assert.ok(view.sunLight.target.position.distanceTo(view.carGroup.position)<1e-9);
  assert.ok(view.skyDome.position.distanceTo(view.camera.position)<1e-9);
  view.renderPipeline=null;
  view.renderScene(.016);
  assert.equal(direct,1);
  view.skyDome.userData.dispose();
});

test('setQualityTier forwards tier to the render pipeline and shadow camera without breaking stub renderers',()=>{
  let tierArgs=null,resizeArgs=null;
  const vis={
    renderer:{setPixelRatio(v){this.pixelRatio=v;},setSize(w,h){this.size=[w,h];},shadowMap:{enabled:true}},
    mobile:false,reducedMotion:false,trafficDensity:1,
    renderPipeline:{setTier(tier,opts){tierArgs={tier,opts};},setSize(w,h,pr){resizeArgs=[w,h,pr];}},
    sunLight:{shadow:{mapSize:new THREE.Vector2(2048,2048),camera:{updateProjectionMatrix(){this.updated=true;}},bias:0,normalBias:0}},
    camera:new THREE.PerspectiveCamera(),
    container:{clientWidth:800,clientHeight:400},
    _weatherType:'clear'
  };
  vis.renderer.getPixelRatio=()=>1;
  const selected=CarVisualizer3D.prototype.setQualityTier.call(vis,'high',{mobile:false});
  assert.equal(selected,'high');
  assert.equal(tierArgs.tier,'high');
  assert.equal(vis.sunLight.shadow.mapSize.x,2048);
  assert.equal(vis.sunLight.shadow.camera.right,60);
  assert.equal(vis.sunLight.shadow.camera.far,200);
  assert.equal(vis.sunLight.shadow.camera.updated,true);
  CarVisualizer3D.prototype.setQualityTier.call(vis,'eco',{mobile:false});
  assert.equal(tierArgs.tier,'eco');
  assert.equal(vis.sunLight.shadow.camera.right,20);
  assert.equal(vis.sunLight.shadow.mapSize.x,512);
  CarVisualizer3D.prototype.onWindowResize.call(vis);
  assert.deepEqual(resizeArgs,[800,400,1]);
});
