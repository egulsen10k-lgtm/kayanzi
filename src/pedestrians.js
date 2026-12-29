import { projectCoordinate } from './road-network.js';
import { localToCoordinate, roadSurfaceAt } from './road-safety.js';
import { SIDEWALK_HEIGHT, sidewalkWidth } from './sidewalks.js';

export const seatCapacity = model => /m4|csl/i.test(model) ? 2 : 5;
function insideBuilding(network, p) {
  return (network.buildings ?? []).some(building => {
    if ((building.minHeight ?? 0) > 2) return false;
    let inside = false;
    const points = building.points;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const a = points[i], b = points[j];
      if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0]) inside = !inside;
    }
    return inside;
  });
}
const CAR_HALF_LENGTH=2.4, CAR_HALF_WIDTH=1.02, PERSON_RADIUS=.28;
const finitePose=pose=>pose&&[pose.x,pose.y,pose.heading,pose.height].every(Number.isFinite);
// The rounded rectangle follows the actual car footprint. Sampling is bounded
// at sub-person spacing and also covers steering during a frame.
export function pedestrianVehicleContact(person,current,previous=current) {
  if(!person||![person.x,person.y,person.height].every(Number.isFinite)||!finitePose(current))return null;
  if(!finitePose(previous))previous=current;
  const dx=current.x-previous.x,dy=current.y-previous.y,distance=Math.hypot(dx,dy);
  const lengthSquared=dx*dx+dy*dy,t=lengthSquared?Math.max(0,Math.min(1,((person.x-previous.x)*dx+(person.y-previous.y)*dy)/lengthSquared)):0;
  if(Math.hypot(person.x-previous.x-dx*t,person.y-previous.y-dy*t)>3.05)return null;
  const turn=Math.atan2(Math.sin(current.heading-previous.heading),Math.cos(current.heading-previous.heading));
  const steps=Math.min(128,Math.max(1,Math.ceil(distance/.25),Math.ceil(Math.abs(turn)/.08)));
  for(let i=0;i<=steps;i++){
    const f=i/steps,height=previous.height+(current.height-previous.height)*f;
    if(Math.abs(person.height-height)>.8)continue;
    const x=previous.x+dx*f,y=previous.y+dy*f,heading=previous.heading+turn*f;
    const fx=Math.sin(heading),fy=Math.cos(heading),rx=fy,ry=-fx;
    const px=person.x-x,py=person.y-y,along=px*fx+py*fy,across=px*rx+py*ry;
    const da=Math.max(0,Math.abs(along)-CAR_HALF_LENGTH),dc=Math.max(0,Math.abs(across)-CAR_HALF_WIDTH);
    if(da*da+dc*dc>PERSON_RADIUS*PERSON_RADIUS)continue;
    const acrossGap=CAR_HALF_WIDTH+PERSON_RADIUS-Math.abs(across),alongGap=CAR_HALF_LENGTH+PERSON_RADIUS-Math.abs(along);
    const side=acrossGap<alongGap;
    const nx=side?rx*(Math.sign(across)||1):fx*(Math.sign(along)||1),ny=side?ry*(Math.sign(across)||1):fy*(Math.sign(along)||1);
    const push=Math.max(0,side?acrossGap:alongGap)+.025;
    return {x:person.x+nx*push,y:person.y+ny*push,heading,height,normalX:nx,normalY:ny};
  }
  return null;
}
function sidewalkSurfaceAt(network, point) {
  let best = null;
  for (const road of network.roads ?? []) {
    for (let i=1;i<road.points.length;i++) {
      const width = sidewalkWidth(road);
      const a=road.points[i-1],b=road.points[i],dx=b[0]-a[0],dy=b[1]-a[1],lengthSquared=dx*dx+dy*dy;
      if(!width || lengthSquared<.01)continue;
      const t=Math.max(0,Math.min(1,((point[0]-a[0])*dx+(point[1]-a[1])*dy)/lengthSquared));
      const lateral=Math.hypot(point[0]-a[0]-t*dx,point[1]-a[1]-t*dy);
      const half=road.width/2;
      if(lateral<half+.12||lateral>half+width-.08)continue;
      const elevation=(road.elevations?.[i-1]??0)+((road.elevations?.[i]??0)-(road.elevations?.[i-1]??0))*t;
      const height=elevation+SIDEWALK_HEIGHT;
      const asphaltOverlap=(network.roads ?? []).some(other => other.points.some((_, index) => {
        if(index===0 || !Number.isFinite(other.width))return false;
        const oa=other.points[index-1],ob=other.points[index],odx=ob[0]-oa[0],ody=ob[1]-oa[1],olen=odx*odx+ody*ody;
        if(olen<.01)return false;
        const ot=Math.max(0,Math.min(1,((point[0]-oa[0])*odx+(point[1]-oa[1])*ody)/olen));
        const lateral=Math.hypot(point[0]-oa[0]-ot*odx,point[1]-oa[1]-ot*ody);
        const otherHeight=(other.elevations?.[index-1]??0)+((other.elevations?.[index]??0)-(other.elevations?.[index-1]??0))*ot+.08;
        return lateral<=other.width/2 && Math.abs(otherHeight-height)<=.65;
      }));
      if(asphaltOverlap)continue;
      if(best===null||Math.abs(height-.22)<Math.abs(best-.22))best=height;
    }
  }
  return best;
}
export class Pedestrians {
  constructor() { this.people = []; this.passengers = 0; this.network = null; this.density = 1; this.message = 'Korna çal: yakındaki yayaları çağır'; this.peerCarPoses=new Map();this.impactEvent=null; }
  get populationCap() { return Math.min(24,Math.round(12*this.density)); }
  setDensity(value) {
    const number=Number(value);
    this.density=Number.isFinite(number)?Math.max(0,Math.min(2,number)):1;
    if(this.network&&this.lastCar)this.reset(this.network,this.lastCar,this.density);
    else while(this.people.length>this.populationCap) {
      let index=-1;for(let i=this.people.length-1;i>=0;i--)if(['idle','walking','scatter'].includes(this.people[i].state)){index=i;break;}
      if(index<0)break;this.people.splice(index,1);
    }
    return this.density;
  }
  clearNetwork() {
    this.network = null;
    this.people = [];
    this.passengers = 0;
    this.lastCarPoint = null;
    this.trunkOpen = 0;
    this.lastCar=null;this.peerCarPoses.clear();this.impactEvent=null;
  }
  reset(network, car, density = this.density) {
    const pursuers=this.network ? this.people.filter(person=>['chasing','trunk-approach','trunk-entering','trunk-rider'].includes(person.state)).map(person=>{
      const coordinate=localToCoordinate([person.x,person.y],this.network.center);
      const [x,y]=projectCoordinate(coordinate.lat,coordinate.lng,network.center);
      return {...person,x,y};
    }) : [];
    this.network = network; this.people = []; this.lastCarPoint = null; this.lastCar=car;this.peerCarPoses.clear();
    const numericDensity=Number(density);this.density=Number.isFinite(numericDensity)?Math.max(0,Math.min(2,numericDensity)):1;
    const p = projectCoordinate(car.lat, car.lng, network.center);
    const candidates = [];
    for (const road of network.roads ?? []) {
      if (!sidewalkWidth(road)) continue;
      for (let i=1;i<road.points.length;i++) {
        const a=road.points[i-1],b=road.points[i],dx=b[0]-a[0],dy=b[1]-a[1],length=Math.hypot(dx,dy);
        if (length<4 || Math.abs(road.elevations?.[i-1] ?? 0)>.5 || Math.abs(road.elevations?.[i] ?? 0)>.5) continue;
        const t=Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/(length*length)));
        for (const shift of [-70,-52,-35,-18,0,18,35,52,70]) for (const side of [-1,1]) {
          const u=t+shift/length;if(u<.02||u>.98)continue;
          const offset=road.width/2+.75;
          const point=[a[0]+dx*u-dy/length*offset*side,a[1]+dy*u+dx/length*offset*side];
          const distance=Math.hypot(point[0]-p[0],point[1]-p[1]);
          if(distance<10||distance>145||insideBuilding(network,point))continue;
          const height=sidewalkSurfaceAt(network,point);if(height===null)continue;
          candidates.push({point,height,distance,heading:Math.atan2(dx,dy)});
        }
      }
    }
    candidates.sort((a,b)=>a.distance-b.distance);
    for (const candidate of candidates) {
      if(this.people.length>=this.populationCap)break;
      if(this.people.some(n=>Math.hypot(n.x-candidate.point[0],n.y-candidate.point[1])<4.5))continue;
      const id=this.people.length;
      this.people.push({id,style:['goth','turkish-headscarf','casual','goth','turkish'][id%5],x:candidate.point[0],y:candidate.point[1],height:candidate.height,heading:candidate.heading,state:'idle',phase:0});
      if(this.people.length>=this.populationCap)break;
    }
    this.people=[...pursuers,...this.people].slice(0,Math.max(this.populationCap,pursuers.length));
  }
  highBeam(car) {
    if (!this.network || !car || !this.people.length) return 0;
    const p = projectCoordinate(car.lat, car.lng, this.network.center);
    const forward = [Math.sin(car.heading), Math.cos(car.heading)]; let count = 0;
    for (const person of this.people) {
      const dx = person.x - p[0], dy = person.y - p[1], distance = Math.hypot(dx, dy);
      if (distance > 42 || dx * forward[0] + dy * forward[1] < 2) continue;
      const side = Math.abs(dx * forward[1] - dy * forward[0]);
      if (side < 9) count++;
    }
    if (count) this.message = count === 1 ? 'Yaya: Farlarını kısar mısın?' : `${count} yaya farlardan rahatsız oldu.`;
    return count;
  }
  horn(car) {
    if (!this.network) return 0;
    const p=projectCoordinate(car.lat,car.lng,this.network.center);
    let count=0;
    for(const person of this.people) {
      if(!['idle','chasing'].includes(person.state)||Math.hypot(person.x-p[0],person.y-p[1])>150)continue;
      person.state='chasing';count++;
    }
    this.message=count ? `${count} kişi geliyor! Binmeleri için yavaşla.` : 'Yakında korna duyacak yaya yok.';
    return count;
  }
  update(car, dt, carSpeed = car.speed, otherCars = []) {
    this.lastCar=car;this.impactEvent=null;
    const capacity=seatCapacity(car.bmwModel);
    if(!car.roadNetwork) {this.people=[];this.network=null;this.passengers=0;this.lastCarPoint=null;this.peerCarPoses.clear();return;}
    const boarded=this.people.filter(person=>person.state==='boarded');
    if(boarded.length) {
      this.passengers=Math.min(boarded.length,capacity-1);
      boarded.slice(this.passengers).forEach(person=>{person.state='idle';});
    } else {
      this.passengers=Math.min(this.passengers,capacity-1);
    }
    const p=projectCoordinate(car.lat,car.lng,car.roadNetwork.center);
    const far=this.network===car.roadNetwork && this.people.length && !this.people.some(n=>n.state==='chasing') && this.people.every(n=>Math.hypot(n.x-p[0],n.y-p[1])>130);
    if(this.network!==car.roadNetwork||far) {
      const attached=this.network ? this.people.filter(n=>n.state==='clinging').map(n=>({person:n,coordinate:localToCoordinate([n.x,n.y],this.network.center)})) : [];
      const carriedPassengers=this.passengers;
      this.reset(car.roadNetwork,car);
      this.passengers=Math.min(carriedPassengers,capacity-1);
      for(const {person,coordinate} of attached) {
        const point=projectCoordinate(coordinate.lat,coordinate.lng,this.network.center);
        person.x=point[0];person.y=point[1];
      }
      this.people=[...attached.map(n=>n.person),...this.people].slice(0,24);
    }
    dt=Number.isFinite(dt)?Math.min(.1,Math.max(0,dt)):0;
    const own={x:p[0],y:p[1],heading:Number.isFinite(car.heading)?car.heading:0,height:Number.isFinite(car.roadHeight)?car.roadHeight:.08,speed:Number.isFinite(carSpeed)?carSpeed:0,peerId:null};
    const frames=[];
    const addFrame=(pose,previous)=>{
      // Teleports and abrupt level changes must not sweep through a district.
      const distance=previous?Math.hypot(pose.x-previous.x,pose.y-previous.y):0;
      const allowed=Math.max(12,Math.abs(pose.speed)/3.6*dt*2+6);
      const before=previous&&Math.abs(pose.height-previous.height)<=1.25&&distance<=allowed?previous:pose;
      frames.push({current:pose,previous:before});
    };
    addFrame(own,this.lastCarPoint?.network===car.roadNetwork?this.lastCarPoint.pose:null);
    this.lastCarPoint={network:car.roadNetwork,point:p,pose:own};
    const seenPeers=new Set();
    for(const peer of (Array.isArray(otherCars)?otherCars:[]).slice(0,8)){
      if(!peer||typeof peer.peerId!=='string'||!peer.peerId||seenPeers.has(peer.peerId)||
        ![peer.lat,peer.lng,peer.heading,peer.speed].every(Number.isFinite)||Math.abs(peer.lat)>90||Math.abs(peer.lng)>180)continue;
      const point=projectCoordinate(peer.lat,peer.lng,car.roadNetwork.center);
      if(Math.hypot(point[0]-p[0],point[1]-p[1])>500)continue;
      const pose={x:point[0],y:point[1],heading:peer.heading,height:Number.isFinite(peer.roadHeight)?peer.roadHeight:.08,speed:Math.max(-500,Math.min(500,peer.speed)),peerId:peer.peerId};
      seenPeers.add(peer.peerId);addFrame(pose,this.peerCarPoses.get(peer.peerId));this.peerCarPoses.set(peer.peerId,pose);
    }
    for(const id of this.peerCarPoses.keys())if(!seenPeers.has(id))this.peerCarPoses.delete(id);
    const steer=car.steering ?? 0;
    const sign=Math.abs(steer)>.25 ? Math.sign(steer) : 0;
    this.wiggleTime=Math.max(0,(this.wiggleTime??0)-dt);
    if(sign && this.lastSteerSign && sign!==this.lastSteerSign)this.wiggleTime=1.3;
    if(sign)this.lastSteerSign=sign;
    for(const person of this.people) {
      if(['idle','walking','scatter','chasing','trunk-approach'].includes(person.state)) {
        let hit=null,source=null;
        for(const frame of frames){
          const speed=Math.abs(frame.current.speed);
          // A summoned pedestrian can still board a slowly moving local car.
          if(speed<=1||(person.state==='chasing'&&!frame.current.peerId&&speed<8))continue;
          hit=pedestrianVehicleContact(person,frame.current,frame.previous);
          if(hit){source=frame.current;break;}
        }
        if(hit){
          const speed=Math.abs(source.speed)/3.6,direction=Math.sign(source.speed)||1;
          person.x=hit.x;person.y=hit.y;person.state='ragdoll';
          person.fall={age:0,vx:Math.sin(hit.heading)*speed*direction+hit.normalX*1.5,
            vy:Math.min(12,1.2+speed*.16),vz:Math.cos(hit.heading)*speed*direction+hit.normalY*1.5};
          person.recoveryPoint=null;
          this.impactEvent??={speed:Math.abs(source.speed),personId:person.id,peerId:source.peerId,timestamp:globalThis.performance?.now?.()??Date.now()};
          this.message=`${Math.round(Math.abs(source.speed))} km/sa çarpışma: yaya savruldu.`;
          continue;
        }
      }
      if(['idle','walking'].includes(person.state) && Math.abs(carSpeed)>25 && Math.hypot(person.x-p[0],person.y-p[1])<=8 && Math.abs(person.height-own.height)<.8) {
        person.state='scatter';
        person.scatterTimer=3;
        person.fleeAngle=(car.heading??0)+Math.PI+(Math.random()*2-1)*(130*Math.PI/180);
      }
      if(person.state==='clinging') {
        const heading=car.heading ?? 0, side=person.gripSlot%2 ? 1 : -1, along=person.gripSlot<2 ? .65 : -.8;
        person.x=p[0]+Math.sin(heading)*along+Math.cos(heading)*side*1.25;
        person.y=p[1]+Math.cos(heading)*along-Math.sin(heading)*side*1.25;
        person.height=(car.roadHeight??.08)+.12;
        person.heading=heading-side*Math.PI/2;
        const speed=Math.abs(car.speed);
        if(speed>=80 && this.wiggleTime>0) {
          person.state='ragdoll';
          person.fall={age:0,vx:Math.sin(heading)*car.speed/3.6+Math.cos(heading)*side*2,
            vy:2.5,vz:Math.cos(heading)*car.speed/3.6-Math.sin(heading)*side*2};
          this.message='80 km/sa üstünde savrulma: tutunanlar düştü!';
        }
        continue;
      }
      if(person.state==='ragdoll') {
        person.fall.age+=dt;
        if(person.fall.age>=4) {
          const point=person.recoveryPoint;
          if(point){person.x=point.x;person.y=point.y;person.height=point.height;}
          person.state='recovering';person.recoveryTime=0;
        }
        continue;
      }
      if(person.state==='recovering') {
        person.recoveryTime+=dt;
        if(person.recoveryTime>=1.2){person.state='idle';person.fall=null;person.recoveryPoint=null;}
        continue;
      }
      if(person.state==='scatter') {
        person.heading=person.fleeAngle??person.heading??0;
        person.x+=Math.sin(person.heading)*2.2*dt;
        person.y+=Math.cos(person.heading)*2.2*dt;
        person.height=roadSurfaceAt(this.network,[person.x,person.y],person.height)??.08;
        person.phase+=dt*10;
        person.scatterTimer=Math.max(0,(person.scatterTimer??0)-dt);
        if(person.scatterTimer<=0)person.state='idle';
        continue;
      }
      if(person.state==='idle') {
        person.heading ??= 0;
        person.x+=Math.sin(person.heading)*1.2*dt;
        person.y+=Math.cos(person.heading)*1.2*dt;
        person.height=roadSurfaceAt(this.network,[person.x,person.y],person.height) ?? .08;
        person.phase+=dt*5;
        continue;
      }
      if(['trunk-approach','trunk-entering','trunk-rider'].includes(person.state)) {
        const heading=car.heading??0,side=person.trunkSlot===0?-.4:.4;
        if(person.state==='trunk-rider')continue;
        const rear=/m5/i.test(car.bmwModel)?2.94:2.85;
        const target=[p[0]-Math.sin(heading)*rear+Math.cos(heading)*side,p[1]-Math.cos(heading)*rear-Math.sin(heading)*side];
        if(person.state==='trunk-approach') {
          const dx=target[0]-person.x,dy=target[1]-person.y,d=Math.hypot(dx,dy),step=Math.min(d,4.3*dt);
          person.x+=dx/Math.max(d,.001)*step;person.y+=dy/Math.max(d,.001)*step;
          person.heading=Math.atan2(dx,dy);person.phase+=dt*11;
          if(d<.35 && Math.abs(car.speed)<3){person.state='trunk-entering';person.trunkTime=0;}
        } else {
          if(Math.abs(car.speed)<3)person.trunkTime+=dt;
          const progress=Math.max(0,Math.min(1,(person.trunkTime-.7)/1.5));
          person.x=target[0]+Math.sin(heading)*progress;
          person.y=target[1]+Math.cos(heading)*progress;
          person.height=(car.roadHeight??.08)+Math.sin(progress*Math.PI)*.55+progress*.25;
          person.heading=heading;person.trunkProgress=progress;
          if(progress>=1){person.state='trunk-rider';this.message='Bagajda 2 kişiye kadar yer var!';}
        }
        continue;
      }
      if(person.state!=='chasing')continue;
      const dx=p[0]-person.x,dy=p[1]-person.y,distance=Math.hypot(dx,dy);
      if(distance<2.3 && Math.abs(car.speed)<8 && Math.abs(person.height-own.height)<.8) {
        if(this.passengers<capacity-1){this.passengers++;person.state='boarded';this.message=`Yolcu bindi · ${this.passengers+1}/${capacity} kişi`;this.boardEvent={lat:person.lat??0,lng:person.lng??0,count:this.passengers+1};}
        else {
          const trunkSlots=new Set(this.people.filter(n=>['trunk-approach','trunk-entering','trunk-rider'].includes(n.state)).map(n=>n.trunkSlot));
          const trunkSlot=[0,1].find(slot=>!trunkSlots.has(slot));
          if(trunkSlot!==undefined){person.state='trunk-approach';person.trunkSlot=trunkSlot;continue;}
          const occupied=new Set(this.people.filter(n=>n.state==='clinging').map(n=>n.gripSlot));
          const active=this.people.filter(n=>['clinging','ragdoll','recovering'].includes(n.state)).length;
          const slot=[0,1,2,3].find(i=>!occupied.has(i));
          if(slot!==undefined && active<4){person.state='clinging';person.gripSlot=slot;this.message='Araba dolu: dışarıdan tutunuyorlar. Hızlanınca düşerler!';}
          else {person.state='idle';this.message='Araba ve tutunma yerleri dolu.';}
        }
        continue;
      }
      const direction=Math.atan2(dx,dy),step=Math.min(4.3*dt,Math.max(0,distance-1.2));
      const next=[person.x+Math.sin(direction)*step,person.y+Math.cos(direction)*step];
      const height=roadSurfaceAt(this.network,next,person.height);
      // Active walkers follow the car directly, regardless of mapped walls,
      // road edges, sidewalk gaps, or nearby NPCs.
      person.x=next[0];person.y=next[1];person.height=height ?? person.height;
      person.heading=direction;person.phase+=dt*11;
    }
    // People walking into a parked body stop at its skin, rather than passing
    // through it. Boarding/chase logic above still runs before this separation.
    for(const person of this.people)if(['idle','walking','scatter','chasing','trunk-approach'].includes(person.state)){
      for(const {current} of frames){
        const contact=pedestrianVehicleContact(person,current);
        if(contact){person.x=contact.x;person.y=contact.y;}
      }
    }
    const opening=this.people.some(person=>person.state==='trunk-entering');
    this.trunkOpen=Math.max(0,Math.min(1,(this.trunkOpen??0)+(opening?1:-1)*dt*2));
  }
}
