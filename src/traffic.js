import * as THREE from 'three';
import { projectCoordinate } from './road-network.js';
import { footprintOnRoad,localToCoordinate } from './road-safety.js';
import { vehicleContact, integrateTrafficImpact } from './traffic-collision.js';
import { buildTrafficGraph, lanePose, nextTrafficEdge, makeTrafficTurn } from './traffic-routes.js';
import { createTrafficVehicle, disposeTrafficObject, TRAFFIC_TYPES, EMERGENCY_TRAFFIC_TYPES } from './traffic-vehicle.js';
import { TrafficControls } from './traffic-controls.js';
import { RoadSigns } from './road-signs.js';
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
const poseFields=['x','y','heading','roadHeight'];
export class TrafficManager {
  constructor(parent,{camera=null,random=Math.random}={}) {
    this.scene=parent;this.root=new THREE.Group();this.root.name='persistent-road-traffic';parent.add(this.root);
    this.camera=camera;this.random=random;this.cars=[];this.maxCars=8;this.network=null;this.origin=null;
    this.roads=new Map();this.buildings=new Map();this.time=0;this.nextId=0;this.spawnClock=0;
    this.controls=new TrafficControls(this.root);this.frustum=new THREE.Frustum();
    this.signs=new RoadSigns(this.root);this.roadInfo=null;this.infoClock=0;this.remoteContactPoses=new Map();this.remoteContactCooldowns=new Map();
  }
  setDensity(value) {this.maxCars=Math.round(clamp(Number(value)||0,0,2)*8);}
  reset(network,player) {
    if(!network){this.clear();return;}
    if(this.origin&&Math.hypot(...projectCoordinate(network.center.lat,network.center.lng,this.origin))>2000)this.clear();
    const first=!this.origin;if(first)this.origin={...network.center};
    this.network=network;
    const shift=projectCoordinate(network.center.lat,network.center.lng,this.origin);
    this.shift=shift;this.root.position.set(-shift[0],0,shift[1]);
    for(const source of network.roads??[]) {
      const points=source.points.map(p=>[p[0]+shift[0],p[1]+shift[1]]);
      const id=String(source.id??source.highway??'road')+':'+points[0]?.map(v=>Math.round(v)).join(',')+':'+points.at(-1)?.map(v=>Math.round(v)).join(',');
      this.roads.set(id,{...source,points});
    }
    for(const source of network.buildings??[]) {
      const points=source.points.map(p=>[p[0]+shift[0],p[1]+shift[1]]),id=source.id??points.map(p=>p.map(v=>Math.round(v)).join(',')).join(':');
      this.buildings.set(id,{...source,points});
    }
    const p=this.playerPoint(player);
    for(const [id,road] of this.roads)if(road.points.every(q=>Math.hypot(q[0]-p.x,q[1]-p.y)>1400)&&!this.cars.some(c=>c.edge.road===road||c.turn?.next.road===road))this.roads.delete(id);
    for(const [id,building] of this.buildings)if(building.points.every(q=>Math.hypot(q[0]-p.x,q[1]-p.y)>1400))this.buildings.delete(id);
    let radius=500;for(const road of this.roads.values())for(const q of road.points)radius=Math.max(radius,Math.hypot(...q)+30);
    this.world={center:this.origin,radiusMeters:radius,roads:[...this.roads.values()],buildings:[...this.buildings.values()]};
    this.graph=buildTrafficGraph(this.world);this.controls.rebuild(this.graph);this.signs.rebuild(this.graph,p,this.world.roads);
    this.roadInfo=this.signs.nearby(this.graph,p);
    if(first)for(let i=0;i<this.maxCars;i++)if(!this.spawn(p,true))break;
    // Streaming preserves vehicle identities, exact world positions, and routes.
    for(const car of this.cars)if(car.group.parent!==this.root)this.root.add(car.group);
  }
  playerPoint(player) {
    const p=projectCoordinate(player.lat,player.lng,this.origin);
    return {x:p[0],y:p[1],heading:player.heading??0,speed:player.speed??0,roadHeight:player.roadHeight??.08};
  }
  refreshFrustum() {
    if(!this.camera)return;
    this.camera.updateMatrixWorld();this.root.updateWorldMatrix(true,false);
    this.frustum.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(this.camera.projectionMatrix,this.camera.matrixWorldInverse));
  }
  offscreen(p) {
    if(!this.camera)return true;
    const center=this.root.localToWorld(new THREE.Vector3(p.x,p.roadHeight??.08,-p.y));
    return !this.frustum.intersectsSphere(new THREE.Sphere(center,22));
  }
  spawn(player,initial=false) {
    if(!this.graph||this.cars.length>=this.maxCars)return false;
    this.refreshFrustum();const candidates=[];
    for(const edge of this.graph.edges) {
      if(edge.length<16)continue;
      const count=Math.max(1,Math.floor(edge.length/65));
      for(let i=0;i<count;i++) {
        const s=edge.length*(i+.5)/count,pose=lanePose(edge,s),d=distance(pose,player);
        if(d<(initial&&!this.camera?18:180)||d>500||!this.offscreen(pose))continue;
        if(this.cars.some(other=>distance(pose,other)<18))continue;
        if(!footprintOnRoad(this.world,[pose.x,pose.y],pose.heading,pose.roadHeight))continue;
        candidates.push({edge,s,pose,d});
      }
    }
    candidates.sort((a,b)=>a.d-b.d||a.edge.id.localeCompare(b.edge.id));
    let candidate=candidates[0];if(!candidate)return false;
    const id=this.nextId++;
    const emergency=this.random()<.035;
    const requested=emergency?EMERGENCY_TRAFFIC_TYPES[id%EMERGENCY_TRAFFIC_TYPES.length]:TRAFFIC_TYPES[id%TRAFFIC_TYPES.length];
    const type=['firetruck','bus'].includes(requested)&&candidate.edge.road.width<7?'sedan':requested;
    const model=createTrafficVehicle(type,id),materials=new Set();
    candidate=candidates.find(c=>c.edge.road.width>=(model.width>2?7:6)&&this.safe(model,c.pose));
    if(!candidate){disposeTrafficObject(model.group);return false;}
    model.group.traverse(o=>{if(o.material)materials.add(o.material);});
    const car={...model,id,edge:candidate.edge,s:candidate.s,turn:null,...candidate.pose,speed:0,
      cruise:emergency?110:type==='bus'||type==='firetruck'?80:type==='van'?90:120,
      offsetX:0,offsetY:0,yawOffset:0,impactTime:Infinity,vx:0,vy:0,angularVelocity:0,
      laneOffset:0,targetLaneOffset:0,laneChangeTimer:4+this.random()*8,indicatorSide:null,
      emergency,emergencyPhase:this.random()*Math.PI*2,opacity:0,materials:[...materials],alertUntil:0,noticeAt:0,honkEvent:false};
    this.root.add(car.group);this.cars.push(car);this.renderCar(car,0);return true;
  }
  safe(car,pose) {
    const extra=Math.max(0,(car.length-4.5)/2),forward=[Math.sin(pose.heading),Math.cos(pose.heading)];
    return [-extra,extra].every(along=>footprintOnRoad(this.world,[pose.x+forward[0]*along,pose.y+forward[1]*along],pose.heading,pose.roadHeight));
  }
  nextEdge(car,player) {
    if(car.type==='police'&&car.alertUntil>this.time) {
      const candidates=(this.graph.nodes.get(car.edge.to.id)?.out??[]).filter(e=>e.to.id!==car.edge.from.id&&Math.abs(e.ha-car.roadHeight)<.6);
      candidates.sort((a,b)=>Math.hypot(a.end[0]-player.x,a.end[1]-player.y)-Math.hypot(b.end[0]-player.x,b.end[1]-player.y));
      if(candidates.length)return candidates[0];
    }
    return nextTrafficEdge(this.graph,car.edge,car.id+Math.floor(this.time/44));
  }
  targetSpeed(car,player) {
    let target=Math.min(car.cruise,car.edge.limit*.92)/3.6;
    if(car.emergency)target=Math.min(car.cruise/3.6,target+4);
    if(car.turn&&car.edge.tangent[0]*car.turn.next.tangent[0]+car.edge.tangent[1]*car.turn.next.tangent[1]<.95)target=Math.min(target,5);
    const forward=[Math.sin(car.heading),Math.cos(car.heading)],carSpeed=car.speed/3.6;
    for(const other of [player,...this.cars]) {
      if(other===car||Math.abs(other.roadHeight-car.roadHeight)>.7)continue;
      const dx=other.x-car.x,dy=other.y-car.y,along=dx*forward[0]+dy*forward[1],side=Math.abs(dx*forward[1]-dy*forward[0]);
      if(car.emergency&&other===player&&along>0&&along<24) {
        target=Math.min(target,Math.sqrt(Math.max(0,2*4*(along-8))));
      }
      if(along<=0||side>(car.width+(other.width??1.86))/2+.25)continue;
      const otherSpeed=Math.abs(other.speed??0)/3.6;
      const baseGap=other===player?1.5:2.5,headway=other===player?0.8:1.2;
      const targetGap=baseGap+headway*Math.max(0,carSpeed);
      const gap=along-(car.length+(other.length??4.5))/2-targetGap;
      if(other===player&&car.emergency&&gap<4) {
        car.honkEvent=true;
      }
      const closing=Math.max(0,carSpeed-otherSpeed);
      const decel=closing>0?Math.max(2.5,closing*closing/Math.max(.1,gap*2)):3.5;
      target=Math.min(target,otherSpeed+Math.sqrt(Math.max(0,2*decel*Math.max(0,gap))));
    }
    if(!car.turn) {
      const next=this.nextEdge(car,player),remaining=car.edge.length-car.s;
      if(next&&next.tangent[0]*car.edge.tangent[0]+next.tangent[1]*car.edge.tangent[1]<.95)target=Math.min(target,Math.sqrt(25+2*3.5*Math.max(0,remaining)));
      const red=!this.controls.allows(car.edge,this.time),stopBuffer=red?car.length/2+.6+this.controls.stopDistance(car.edge):.3;
      if(!next||red)target=Math.min(target,Math.sqrt(Math.max(0,2*4*(remaining-stopBuffer))));
      if(remaining<12&&next&&car.edge.to.neighbors.size>=3&&this.cars.some(other=>other!==car&&other.turn&&Math.abs(other.roadHeight-car.roadHeight)<.7&&distance(other,{x:car.edge.to.p[0],y:car.edge.to.p[1]})<9))target=Math.min(target,Math.sqrt(Math.max(0,2*4*(remaining-.4))));
    }
    if(car.impactTime<1.5||Math.hypot(car.vx,car.vy)>1)target=0;
    return target;
  }
  advance(car,meters,player) {
    let remaining=meters;
    for(let step=0;step<8&&remaining>0;step++) {
      const length=car.turn?.length??car.edge.length,available=Math.max(0,length-car.s);
      if(!car.turn&&!this.controls.allows(car.edge,this.time)) {
        const stopAt=Math.max(car.s,length-this.controls.stopDistance(car.edge)-car.length/2-.6);
        if(car.s+remaining>=stopAt){car.s=stopAt;car.speed=0;return;}
      }
      if(remaining<available){car.s+=remaining;return;}
      if(!car.turn) {
        const next=this.nextEdge(car,player);
        if(!next||!this.controls.allows(car.edge,this.time)){car.s=Math.max(car.s,length-.3);car.speed=0;return;}
        car.turn=makeTrafficTurn(car.edge,next);car.s=0;
      } else {car.edge=car.turn.next;car.turn=null;car.s=0;}
      remaining-=available;
    }
  }
  updateLaneChange(car,dt,player) {
    if(Math.abs(car.targetLaneOffset-car.laneOffset)>.001) {
      const delta=car.targetLaneOffset-car.laneOffset,step=1.2*dt;
      car.laneOffset=Math.abs(delta)<=step?car.targetLaneOffset:car.laneOffset+Math.sign(delta)*step;
      if(Math.abs(car.targetLaneOffset-car.laneOffset)<=.001)car.indicatorSide=null;
      return;
    }
    car.indicatorSide=null;
    car.laneChangeTimer-=dt;
    if(car.laneChangeTimer>0||car.turn) return;
    const forward=[Math.sin(car.heading),Math.cos(car.heading)];
    const sameLaneLead=this.cars.some(other=>{
      if(other===car||Math.abs(other.roadHeight-car.roadHeight)>.7)return false;
      const dx=other.x-car.x,dy=other.y-car.y;
      const along=dx*forward[0]+dy*forward[1];
      const side=Math.abs(dx*forward[1]-dy*forward[0]);
      return along>0&&along<=18&&side<(car.width+(other.width??1.86))/2&&car.speed>other.speed+1;
    });
    if(!sameLaneLead) {car.laneChangeTimer=4+this.random()*8;return;}
    const base=lanePose(car.edge,car.s),normal=[Math.cos(base.heading),-Math.sin(base.heading)];
    const laneWidth=Math.max(3,Math.min(3.6,car.edge.lane*2));
    const candidates=[car.laneOffset-laneWidth,car.laneOffset+laneWidth];
    for(const target of candidates) {
      if(Math.abs(target-car.laneOffset)<.1)continue;
      if(Math.abs(car.edge.lane+target)>car.edge.road.width/2-car.width/2-.1)continue;
      const targetPose={...base,x:base.x+normal[0]*target,y:base.y+normal[1]*target};
      if(!this.safe(car,targetPose))continue;
      const blocked=[...this.cars,player].some(other=>{
        if(other===car||Math.abs((other.roadHeight??.08)-targetPose.roadHeight)>.7)return false;
        const dx=other.x-targetPose.x,dy=other.y-targetPose.y;
        const along=dx*forward[0]+dy*forward[1],side=Math.abs(dx*forward[1]-dy*forward[0]);
        const laneClearance=(car.width+(other.width??1.86))/2+.35;
        return Math.hypot(along,side)<10&&side<laneClearance;
      });
      if(blocked)continue;
      car.targetLaneOffset=target;
      car.indicatorSide=target<car.laneOffset?'left':'right';
      car.laneChangeTimer=6+this.random()*8;
      return;
    }
    car.laneChangeTimer=4+this.random()*8;
  }
  renderCar(car,dt) {
    car.group.position.set(car.x,car.roadHeight,-car.y);car.group.rotation.y=Math.PI-car.heading;
    const opacity=clamp(car.opacity+(car.retiring?-dt:dt)/1.5,0,1);car.opacity=opacity;
    for(const material of car.materials)if(material.opacity!==opacity){material.transparent=opacity<1;material.opacity=opacity;material.depthWrite=opacity>.9;}
    for(const wheel of car.wheels)wheel.rotation.x+=car.speed/3.6*dt/.32;
    for(const lamp of car.brakeLamps)lamp.emissiveIntensity=car.braking?2:.25;
    car.beacons.forEach((lamp,i)=>{lamp.emissiveIntensity=car.emergency&&Math.floor((this.time+car.emergencyPhase)*6+i)%2===0?3:.15;});
    car.group.userData.indicatorSide=car.indicatorSide;
    car.group.userData.indicatorLamps={left:car.brakeLamps[0],right:car.brakeLamps[1]};
    car.group.userData.indicatorBaseIntensity=car.braking?2:.25;
    car.beacons.forEach((lamp,i)=>{lamp.emissiveIntensity=car.emergency&&Math.floor((this.time+car.emergencyPhase)*6+i)%2===0?3:.15;});
  }
  update(dt,player) {
    if(!this.network)return;
    dt=clamp(Number(dt)||0,0,.1);this.time+=dt;this.spawnClock+=dt;
    const p=this.playerPoint(player);this.controls.update(this.time,p);
    this.infoClock+=dt;
    if(this.infoClock>=.15){this.infoClock=0;this.roadInfo=this.signs.nearby(this.graph,p);}
    if(this.roadInfo){
      const edge=this.roadInfo.signalEdge??this.roadInfo.edge;
      this.roadInfo.signal=this.controls.phase(edge,this.time);
      this.roadInfo.signalDistance=Math.max(0,this.roadInfo.remaining-(edge?this.controls.stopDistance(edge):0));
    }
    if(this.spawnClock>=1.5){this.spawnClock=0;this.spawn(p);}
    this.refreshFrustum();
    let retireBudget=Math.max(0,this.cars.length-this.maxCars-this.cars.filter(car=>car.retiring).length);
    for(const car of this.cars) {
      car.honkEvent=false;
      if(car.retiring&&!this.offscreen(car))car.retiring=false;
      if(!car.retiring&&(retireBudget>0||(!car.turn&&!this.nextEdge(car,p)&&car.edge.length-car.s<1)||distance(car,p)>650)&&distance(car,p)>180&&this.offscreen(car)){car.retiring=true;if(retireBudget>0)retireBudget--;}
      if(car.type==='police'&&distance(car,p)<40&&Math.abs(car.roadHeight-p.roadHeight)<1&&Math.abs(p.speed)>car.edge.limit+10&&this.time>car.noticeAt) {
        car.alertUntil=this.time+8;car.noticeAt=this.time+20;this.controls.tickets++;
        this.controls.message='Police · speeding '+Math.round(Math.abs(p.speed))+' / '+car.edge.limit+' km/h · Ticket '+this.controls.tickets;this.controls.messageUntil=this.time+6;
      }
      const previous={edge:car.edge,turn:car.turn,s:car.s,x:car.x,y:car.y,heading:car.heading,roadHeight:car.roadHeight};
      integrateTrafficImpact(car,dt,distance(car,p));
      this.updateLaneChange(car,dt,p);
      const desired=this.targetSpeed(car,p),speed=car.speed/3.6;
      car.braking=desired<speed-.3;
      const towardPlayer=[Math.sin(car.heading),Math.cos(car.heading)],playerDx=p.x-car.x,playerDy=p.y-car.y;
      const playerAlong=playerDx*towardPlayer[0]+playerDy*towardPlayer[1],playerSide=Math.abs(playerDx*towardPlayer[1]-playerDy*towardPlayer[0]);
      if(car.emergency&&playerAlong>0&&playerAlong<22&&playerSide<3)car.targetLaneOffset=car.laneOffset+(playerSide<.9?3.2:0);
      const playerGap=playerAlong-(car.length+(p.length??4.5))/2-2.5;
      const proximityTarget=Math.sqrt(Math.max(0,7*playerGap));
      if(car.braking&&distance(car,p)<20&&Math.abs(car.roadHeight-p.roadHeight)<.7&&playerAlong>0&&playerSide<(car.width+(p.width??1.86))/2+.25&&speed-proximityTarget>15/3.6)car.honkEvent=true;
      const nextSpeed=speed+clamp(desired-speed,-4.5*dt,2*dt);car.speed=nextSpeed*3.6;
      this.advance(car,(speed+nextSpeed)/2*dt,p);
      const pose=car.turn?car.turn.pose(car.s):lanePose(car.edge,car.s);
      const normal=[Math.cos(pose.heading),-Math.sin(pose.heading)],forward=[Math.sin(pose.heading),Math.cos(pose.heading)];
      pose.x+=normal[0]*car.laneOffset;pose.y+=normal[1]*car.laneOffset;
      const side=clamp(car.offsetX*normal[0]+car.offsetY*normal[1],-.9,.9),along=clamp(car.offsetX*forward[0]+car.offsetY*forward[1],-1.5,1.5);
      car.offsetX=side*normal[0]+along*forward[0];car.offsetY=side*normal[1]+along*forward[1];
      pose.x+=car.offsetX;pose.y+=car.offsetY;pose.heading+=clamp(car.yawOffset,-.12,.12);
      if(this.safe(car,pose))for(const field of poseFields)car[field]=pose[field];
      else {Object.assign(car,previous);car.speed=0;car.vx=0;car.vy=0;}
      this.renderCar(car,dt);
    }
    this.cars=this.cars.filter(car=>{if(car.retiring&&car.opacity<=0){disposeTrafficObject(car.group);return false;}return true;});
  }
  collisionCars() {
    if(!this.origin)return [];
    return this.cars.filter(car=>!car.retiring&&car.opacity>.05&&[car.x,car.y,car.heading,car.speed,car.roadHeight].every(Number.isFinite)).slice(0,16).map(car=>({id:`t${car.id}`,...localToCoordinate([car.x,car.y],this.origin),heading:car.heading,speed:car.speed,roadHeight:car.roadHeight,length:car.length,width:car.width,mass:car.mass}));
  }
  applyPlayerImpact(event) {
    if(!event||typeof event.id!=='string'||!Array.isArray(event.normal)||event.normal.length!==2||!event.normal.every(Number.isFinite)||!Number.isFinite(event.impulse)||event.impulse<=0)return false;
    const car=this.cars.find(car=>`t${car.id}`===event.id);if(!car)return false;
    const length=Math.hypot(...event.normal);if(length<.5||length>1.5)return false;
    const force=Math.min(event.impulse,15000)/(car.mass||1550),nx=event.normal[0]/length,ny=event.normal[1]/length;
    car.vx=(car.vx||0)+nx*force;car.vy=(car.vy||0)+ny*force;
    const scale=Math.min(1,3.5/Math.max(.001,Math.hypot(car.vx,car.vy)));car.vx*=scale;car.vy*=scale;
    car.speed*=.35;car.impactTime=0;car.braking=true;
    return true;
  }
  resolveRemotePlayerContacts(peers,dt=1/60) {
    if(!this.origin||!Array.isArray(peers))return;
    dt=Math.max(0,Math.min(.1,Number.isFinite(dt)?dt:0));
    for(const [key,time]of this.remoteContactCooldowns){if(time<=dt)this.remoteContactCooldowns.delete(key);else this.remoteContactCooldowns.set(key,time-dt);}
    const active=new Set();
    for(const peer of peers.slice(0,8)){
      if(typeof peer?.peerId!=='string'||!peer.peerId||![peer.lat,peer.lng,peer.heading,peer.speed].every(Number.isFinite)||Math.abs(peer.lat)>90||Math.abs(peer.lng)>180)continue;
      const id=peer.peerId.slice(0,64),[x,y]=projectCoordinate(peer.lat,peer.lng,this.origin);
      const pose={x,y,heading:peer.heading,speed:Math.max(-400,Math.min(400,peer.speed)),roadHeight:Number.isFinite(peer.roadHeight)?peer.roadHeight:.08};
      const old=this.remoteContactPoses.get(id),previous=old&&distance(old,pose)<40?old:pose;
      active.add(id);this.remoteContactPoses.set(id,pose);
      const travel=distance(previous,pose),steps=Math.max(1,Math.min(50,Math.ceil(travel/.8)));
      for(const car of this.cars){
        if(car.retiring||car.opacity<.05||Math.abs(car.roadHeight-pose.roadHeight)>1.5||distance(car,pose)>travel+car.length/2+4)continue;
        const key=`${id}:${car.id}`;if(this.remoteContactCooldowns.has(key))continue;
        for(let step=0;step<=steps;step++){
          const t=step/steps,body={...pose,x:previous.x+(x-previous.x)*t,y:previous.y+(y-previous.y)*t};
          const contact=vehicleContact(body,{...car,roadHeight:body.roadHeight});if(!contact)continue;
          const [nx,ny]=contact.normal;
          const relative=(Math.sin(body.heading)*body.speed/3.6-Math.sin(car.heading)*car.speed/3.6)*nx+(Math.cos(body.heading)*body.speed/3.6-Math.cos(car.heading)*car.speed/3.6)*ny;
          if(relative>.25){this.applyPlayerImpact({id:`t${car.id}`,normal:[nx,ny],impulse:1.08*relative/(1/1750+1/(car.mass||1550))});this.remoteContactCooldowns.set(key,.4);}
          break;
        }
      }
    }
    for(const id of this.remoteContactPoses.keys())if(!active.has(id))this.remoteContactPoses.delete(id);
  }
  get status(){return this.controls.messageUntil>this.time?this.controls.message:'';}
  clear() {
    for(const car of this.cars)disposeTrafficObject(car.group);this.cars=[];this.controls.clear();this.signs.clear();this.roadInfo=null;
    this.network=null;this.origin=null;this.graph=null;this.world=null;this.roads.clear();this.buildings.clear();this.remoteContactPoses.clear();this.remoteContactCooldowns.clear();this.root.position.set(0,0,0);
  }
}
