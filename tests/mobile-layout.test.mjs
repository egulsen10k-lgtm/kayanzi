import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
const script=html.match(/<script>\s*([\s\S]*?)<\/script>/)?.[1];
function fullscreenHarness(supported=true){
  const buttonEvents=new Map(),documentEvents=new Map(),attributes=new Map();let requested=null,exited=0;
  const button={textContent:'',title:'',hidden:false,addEventListener:(name,handler)=>buttonEvents.set(name,handler),setAttribute:(name,value)=>attributes.set(name,value)};
  const root=supported?{requestFullscreen(options){requested={target:root,options};return Promise.resolve();}}:{};
  const document={documentElement:root,fullscreenElement:null,getElementById:id=>id==='fullscreen-toggle'?button:null,querySelectorAll:()=>[],addEventListener:(name,handler)=>documentEvents.set(name,handler),exitFullscreen(){exited++;return Promise.resolve();}};
  vm.runInNewContext(script,{document});
  return {button,buttonEvents,documentEvents,attributes,root,document,get requested(){return requested;},get exited(){return exited;}};
}
test('fullscreen includes the entire app and portalled menus, and reports its state',()=>{
  const h=fullscreenHarness();assert.equal(h.button.hidden,false);assert.equal(h.attributes.get('aria-pressed'),'false');
  h.buttonEvents.get('click')();assert.equal(h.requested.target,h.root);assert.equal(h.requested.options.navigationUI,'hide');
  h.document.fullscreenElement=h.root;h.documentEvents.get('fullscreenchange')();assert.equal(h.attributes.get('aria-label'),'Exit fullscreen');assert.equal(h.attributes.get('aria-pressed'),'true');
  h.buttonEvents.get('click')();assert.equal(h.exited,1);
  h.document.fullscreenElement=null;h.documentEvents.get('fullscreenchange')();assert.equal(h.attributes.get('aria-pressed'),'false');
});
test('unavailable fullscreen is not presented as an actionable control',()=>{assert.equal(fullscreenHarness(false).button.hidden,true);});
