import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import test from 'node:test';
const code=fs.readFileSync(new URL('./publish-delivery-stable.cjs',import.meta.url),'utf8');
const all=["api/spot_pickups_refresh.php","api/spot_pickups_touch.php","api/spot_pickups.php","api/pickup_sheet.php","pickup_light/index.html","test/manual.html","test/index.html","test/service-worker.js","api/delivery_geocode_cache.php","api/extract_address_support.php","api/extract_address_vision_support.php","api/extract_address_hybrid_support.php","api/extract_address_vision.php","api/extract_address_hybrid.php","api/extract_address.php","api/route_restrictions_lib.php","api/route_segment.php","api/route_flow.php","api/google_maps_config.php","api/google_guidance.php","data/package_types_master.csv","api/package_types.php","manual.html","index.html","service-worker.js"];
const added=["api/extract_address_support.php","api/extract_address_vision_support.php","api/extract_address_hybrid_support.php","api/extract_address_vision.php","api/extract_address_hybrid.php","api/route_restrictions_lib.php","api/route_flow.php","api/google_maps_config.php","api/google_guidance.php","data/package_types_master.csv","api/package_types.php"];
const retained=all.slice(0,4), changed=all.slice(4);
const manifest=['manifest.webmanifest','test/manifest.webmanifest'];
async function simulate(mode){
 const dir='/tmp/delivery-promotion/',app='delivery_map_mapbox/';
 const files=new Map(),original=new Map(),ops=[],requests=[];
 for(const f of [...all,...manifest]){
  const current=Buffer.from('v129-'+f),prior=(manifest.includes(f)||retained.includes(f))?current:Buffer.from('prior-'+f);
  files.set(app+f,current);
  if(!added.includes(f)){
   original.set(f,prior);files.set(dir+'expected-'+f.replaceAll('/','_'),prior);
  }
 }
 const remote=new Map(original);
 remote.set('data/chuo_nihonbashi_boundaries.geojson',Buffer.from('unrelated'));
 if(mode==='retired')remote.set(all[0],Buffer.from('other'));
 if(mode==='leftover')remote.set('api/rys-promote-52838666569-stage-file.php',Buffer.from('other'));
 if(mode==='conflict')remote.set(added[0],Buffer.from('foreign'));
 if(mode==='baseline')remote.set('index.html',Buffer.from('foreign'));
 const fakeFs={
  readFileSync(p){assert.ok(files.has(p),p);return files.get(p)},
  writeFileSync(p,data){files.set(p,Buffer.from(data))},
  rmSync(p){files.delete(p)}
 };
 const process={env:{GITHUB_RUN_ID:'947',CANDIDATE_SHA:'x',APPROVED_CANDIDATE:'x',FTP_SERVER:'www1106.onamae.ne.jp',FTP_USERNAME:'fixture',FTP_PASSWORD:'test-only!',FTP_REMOTE_DIR:mode==='root'?'other':'rys-services.com/delivery_map_mapbox/'},exitCode:0};
 const root='rys-services.com/delivery_map_mapbox/';
 let failed=false,readFailed=false;
 const httpReads=[],delays=[];

 function spawnSync(cmd,args,{input}){
  assert.equal(cmd,'curl');assert.equal(input.includes('ssl-reqd'),true);
  const config=new Map();
  for (const line of input.trim().split('\n')){
   const m=/^(.*?) = (.*)$/.exec(line);const k=m?m[1]:line,v=m?JSON.parse(m[2]):true;config.set(k,[...(config.get(k)||[]),v]);
  }
  const file=new URL(config.get('url')[0]).pathname.slice(root.length+1);
  assert.deepEqual(config.get('retry'),[0]);
  if(mode==='ftpRead'&&!readFailed&&process.env.PREPARE_ONLY==='false'&&file===all[0]){
   readFailed=true;return {status:56};
  }
  if(config.has('list-only'))return {status:0,stdout:[...remote.keys()].filter(f=>f.startsWith(file)&&!f.slice(file.length).includes('/')).map(f=>f.slice(file.length)).join('\n')+'\n'};
  if(config.has('upload-file')){
   remote.set(file,files.get(config.get('upload-file')[0]));ops.push('upload '+file);
   if(mode==='ftpWrite'&&file.endsWith('stage-manual.html'))return {status:55};
   if(mode==='staging'&&file.endsWith('stage-index.html')) remote.set(file,Buffer.from('bad'));
   if(mode==='concurrent'&&file.endsWith('stage-index.html'))remote.set('index.html',Buffer.from('foreign'));
   return {status:0};
  }
  if(config.has('quote')){
   const [from,to]=config.get('quote');
   assert.ok(from.slice(5).startsWith(root));
   const f=from.slice(5+root.length);
   if(to){
    assert.equal(to,'RNTO '+root+file);assert.ok(remote.has(f),f);
    remote.set(file,remote.get(f));remote.delete(f);ops.push('rename '+file);
    if(!failed&&file==='service-worker.js'&&['rename','other'].includes(mode)){
     failed=true;
     if(mode==='other')remote.set(file,Buffer.from('foreign'));
     return {status:28};
    }
   }else{assert.equal(from,'DELE '+root+f);remote.delete(f);ops.push('remove '+f);}
  }
  if(!remote.has(file))return {status:78};
  const out=config.get('output')[0];if(out!=='/dev/null')files.set(out,remote.get(file));
  return {status:0};
 }
 const fetch=async (url,options)=>{
  assert.equal(options.headers.Connection,'close');
  assert.equal(options.method,'GET');
  let f=new URL(url).pathname.slice(('/'+app).length);
  assert.ok(!f.endsWith('.php'),'No PHP requests');
  if(!f||f.endsWith('/'))f+='index.html';
  requests.push(f);
  if(f.endsWith('stage-manual.html')){
   httpReads.push(url);
   if(mode==='permanent'||mode==='epipe'&&httpReads.length<4)throw Object.assign(Error('fetch failed'),{cause:{code:'EPIPE'}});
   if(mode==='nested'&&httpReads.length===1)return {status:200,arrayBuffer:async()=>{throw Object.assign(Error('terminated'),{cause:{cause:{code:'EPIPE'}}})}};
   if(mode==='truncated'&&httpReads.length===1)return {status:200,arrayBuffer:async()=>{throw Object.assign(Error('terminated'),{cause:{code:'UND_ERR_RES_CONTENT_LENGTH_MISMATCH'}})}};
   if(mode==='gateway'&&httpReads.length===1)return {status:503};
   if(mode==='mismatch')return {status:200,arrayBuffer:async()=>Buffer.from('unexpected')};
  }
  if(mode==='rollback'&&f==='service-worker.js'&&remote.get(f)===files.get(app+f))throw Object.assign(Error('fetch failed'),{cause:{code:'EPIPE'}});
  if(mode==='http403'&&f.endsWith('stage-index.html'))return {ok:false,status:403};
  assert.ok(remote.has(f),f);
  return {ok:true,status:200,arrayBuffer:async()=>remote.get(f)};
 };
 const require=name=>({fs:fakeFs,path:path.posix,crypto,child_process:{spawnSync}})[name];
 const run=async prep=>{
  process.env.PREPARE_ONLY=String(prep);
  return new Promise((resolve,reject)=>{
   const log=line=>{if(line.startsWith('{')){assert.ok(!line.includes('test-only!'));resolve(JSON.parse(line));}};
   vm.runInNewContext(code,{require,console:{log,error:reject},Buffer,process,fetch,AbortSignal,Atomics:{wait:()=>{}},setTimeout:(fn,ms)=>{delays.push(ms);fn()}});
  });
 };
 const pre=await run(true);
 assert.equal(ops.length,0);
 if(!['root','conflict','baseline','retired','leftover'].includes(mode))assert.ok(pre.prepared, JSON.stringify(pre));
 if(!pre.prepared||mode==='before')return {result:pre,ops,remote};
 const result=await run(false);
 assert.ok(result.cleanupComplete,JSON.stringify(result));
 assert.equal([...remote.keys()].some(f=>f.includes('rys-promote-')),false);
 assert.deepEqual(Object.keys(result.preserved),retained);
 assert.ok(ops.every(op=>!retained.some(f=>op.endsWith(f)||op.endsWith(f.replaceAll('/','_')))));
 if(['success','epipe','nested','truncated','gateway','ftpRead'].includes(mode)){
  assert.equal(result.published,true,JSON.stringify(result));
  assert.deepEqual(result.filesPublished,changed);
  assert.equal(ops.filter(o=>o.startsWith('upload ')).length,21);
  assert.equal(ops.filter(o=>o.startsWith('rename ')).length,21);
  assert.equal(ops.findIndex(o=>o.startsWith('rename ')),21);
  if(mode==='epipe'){
   assert.equal(result.readRetries,3);assert.deepEqual(delays,[1000,2000,4000]);assert.equal(new Set(httpReads).size,4);
  }
  if(['nested','truncated','gateway'].includes(mode))assert.equal(result.readRetries,1);
  if(mode==='ftpRead')assert.equal(result.ftpReadRetries,1);
  for(const f of all)assert.equal(remote.get(f),files.get(app+f));
 }else{
  assert.equal(result.published,false);
  if(['permanent','mismatch','ftpWrite','http403','staging'].includes(mode)){
   assert.equal(ops.some(o=>o.startsWith('rename ')),false);
   assert.equal(result.rollback.length,0);
  }
  if(mode==='ftpWrite')assert.equal(ops.filter(o=>o.startsWith('upload ')&&o.endsWith('stage-manual.html')).length,1);
  if(mode==='http403')assert.equal(requests.filter(f=>f.endsWith('stage-index.html')).length,1);
  if(mode==='mismatch')assert.equal(httpReads.length,1);
  if(mode==='permanent'){assert.equal(httpReads.length,4);assert.match(result.error,/EPIPE/);}
  if(mode==='rollback'){assert.equal(result.rollback.length,21);assert.deepEqual(result.rollbackErrors,[]);}
  assert.equal(process.exitCode,1);
  for(const f of all.slice(0,4))assert.equal(remote.get(f),files.get(app+f));
  for(const f of all.slice(4)){
   if(mode==='other'&&f==='service-worker.js'||mode==='concurrent'&&f==='index.html')assert.equal(remote.get(f).toString(),'foreign');
   else assert.deepEqual(remote.get(f),original.get(f),f+': '+JSON.stringify(result.rollbackErrors));
  }
 }
 return {result,ops,remote};
}
for(const mode of ['root','conflict','baseline','retired','leftover','before','epipe','nested','truncated','permanent','gateway','mismatch','ftpRead','ftpWrite','rollback','success','http403','staging','concurrent','rename','other']){
 test(mode,async()=>{
  const {result,ops}=await simulate(mode);
  if(['root','conflict','baseline','retired','leftover','before'].includes(mode)){
   assert.equal(ops.length,0);assert.equal(result.prepared,mode==='before');
  }
  if(mode==='other')assert.match(result.rollbackErrors[0],/third-party/);
 });
}
