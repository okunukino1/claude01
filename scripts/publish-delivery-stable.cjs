'use strict';
// Manual promotion of the pinned Web release only. Never run a directory mirror.
const fs = require('fs'), path = require('path'), crypto = require('crypto'), { spawnSync } = require('child_process');
const dir = '/tmp/delivery-promotion', app = 'delivery_map_mapbox/';
const targets = [
  "api/spot_pickups_refresh.php",
  "api/spot_pickups_touch.php",
  "api/spot_pickups.php",
  "api/pickup_sheet.php",
  "pickup_light/index.html",
  "test/manual.html",
  "test/index.html",
  "test/service-worker.js",
  "api/delivery_geocode_cache.php",
  "api/extract_address_support.php",
  "api/extract_address_vision_support.php",
  "api/extract_address_hybrid_support.php",
  "api/extract_address_vision.php",
  "api/extract_address_hybrid.php",
  "api/extract_address.php",
  "api/route_restrictions_lib.php",
  "api/route_segment.php",
  "api/route_flow.php",
  "api/google_maps_config.php",
  "api/google_guidance.php",
  "data/package_types_master.csv",
  "api/package_types.php",
  "manual.html",
  "index.html",
  "service-worker.js"
];
const additions = new Set([
  "api/extract_address_support.php",
  "api/extract_address_vision_support.php",
  "api/extract_address_hybrid_support.php",
  "api/extract_address_vision.php",
  "api/extract_address_hybrid.php",
  "api/route_restrictions_lib.php",
  "api/route_flow.php",
  "api/google_maps_config.php",
  "api/google_guidance.php",
  "data/package_types_master.csv",
  "api/package_types.php"
]);
const protectedFiles = ['manifest.webmanifest','test/manifest.webmanifest'];
const id = process.env.GITHUB_RUN_ID;
const normalized = b => b.toString('utf8').replaceAll('\r\n','\n');
const digest = b => crypto.createHash('sha256').update(normalized(b)).digest('hex');
const exact = b => crypto.createHash('sha256').update(b).digest('hex');
const nameOf = f => f.replaceAll('/','_');
const folder = f => f.slice(0,f.lastIndexOf('/')+1);
const isWeb = f => /\.(html|js|webmanifest)$/.test(f);
const root = String(process.env.FTP_REMOTE_DIR || '').replace(/^\.\//, '').replace(/^\/+|\/+$/g, '');
const before = new Map(), candidates = new Map(), temps = new Set(), pending = [];
const result = {candidate: process.env.CANDIDATE_SHA, prepared:false, published:false, realApiCalls:0,
  cleanupComplete:true, backups:{}, installed:{}, rollback:[], filesPublished:[]};
const temporary = (f,mode) => folder(f)+'rys-promote-'+id+'-'+mode+'-'+nameOf(f);
const quote = value => '"' + String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"';
function ftp(relative, options = []) {
  const config = ['silent', 'show-error', 'fail', 'ssl-reqd', 'connect-timeout = 20', 'max-time = 60', 'retry = 0',
    'url = ' + quote(`ftp://${process.env.FTP_SERVER}/${root}/${relative}`),
    'user = ' + quote(process.env.FTP_USERNAME + ':' + process.env.FTP_PASSWORD)];
  for (const [key, value] of options) config.push(value === true ? key : key + ' = ' + quote(value));
  const call = spawnSync('curl', ['-q', '--config', '-'], { input: config.join('\n') + '\n', encoding: 'utf8', timeout: 70000, maxBuffer: 2 * 1024 * 1024 });
  if (call.error || call.status !== 0) {
    throw Error(`FTPS operation failed (${call.status})`);
  }
  return call.stdout;
}
async function http(relative, label) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch('https://rys-services.com/delivery_map_mapbox/' + relative + '?promotion=' + id + '-' + label,
        { redirect: 'error', headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(30000) });
      if (!response.ok) throw Error(label + ' HTTP ' + response.status);
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      const code = error.cause?.code || error.code || error.name;
      const transient = ['UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_SOCKET', 'ETIMEDOUT', 'ECONNRESET', 'TimeoutError'].includes(code);
      if (attempt === 0 && transient) {
        result.readRetries = (result.readRetries || 0) + 1;
        await new Promise(resolve => setTimeout(resolve, 1000));
        continue;
      }
      throw Error(`HTTP read ${label} (${relative || '/'}) failed: ${error.message} [${code}]`);
    }
  }
}
function equal(actual, wanted, label) { if (digest(actual) !== digest(wanted)) throw Error(label + ' hash mismatch'); }
function promote(from, to, wanted, outputName) {
  const output = path.join(dir, outputName);
  ftp(to, [['quote', 'RNFR ' + root + '/' + from], ['quote', 'RNTO ' + root + '/' + to], ['output', output]]);
  if (!fs.readFileSync(output).equals(wanted)) throw Error(to + ' renamed bytes mismatch');
}
async function settled(relative, wanted, previous, label) {
  for (const delay of [0, 2000, 5000, 10000]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    const actual = await http(relative, label + '-' + delay);
    if (digest(actual) === digest(wanted)) return actual;
    if (digest(actual) !== digest(previous)) throw Error(label + ' unexpected third-party file');
  }
  throw Error(label + ' stayed stale');
}

function list(sub) {
  const names = ftp(sub,[['list-only',true]]).split(/\r?\n/).map(n=>n.split('/').pop()).filter(Boolean);
  if (!names.length) throw Error('Empty directory listing: '+sub);
  return new Set(names);
}
const exists = f => list(folder(f)).has(f.slice(folder(f).length));
function readFtp(f) {
  // Never persist an unverified server file into artifacts.
  const output = path.join(dir,'current');
  try {
    ftp(f,[['output',output]]);
    return fs.readFileSync(output);
  } finally { fs.rmSync(output,{force:true}); }
}
function assertUnchanged(f) {
  if (additions.has(f)) {
    if (exists(f)) throw Error('Unexpected existing file: '+f);
  } else if (!readFtp(f).equals(before.get(f))) throw Error('Source changed before promotion: '+f);
}
function remove(f) {
  ftp('index.html',[['quote','DELE '+root+'/'+f], ['output','/dev/null']]);
}
function uploadStaged(f,mode,source,bytes) {
  const temp = temporary(f,mode);
  temps.add(temp);
  ftp(temp,[['upload-file',source]]);
  if (!readFtp(temp).equals(bytes)) throw Error('Staged bytes mismatch: '+f);
  return temp;
}
async function prepare() {
  const dirs = new Map();
  for (const f of targets) {
    const sub = folder(f);
    if (!dirs.has(sub)) dirs.set(sub, list(sub));
    const names = dirs.get(sub);
    for (const mode of ['stage','rollback']) {
      if (names.has(temporary(f,mode).slice(sub.length))) throw Error('Existing temporary file: '+f);
    }
    const bytes = fs.readFileSync(app+f);
    if (!bytes.length) throw Error('Empty candidate: '+f);
    candidates.set(f,bytes);
    const backup = path.join(dir,'backup-'+nameOf(f));
    if (additions.has(f)) {
      if (names.has(f.slice(sub.length))) throw Error('New path already exists: '+f);
      result.backups[f] = null;
    } else {
      const expected = fs.readFileSync(path.join(dir,'expected-'+nameOf(f)));
      const actual = readFtp(f);
      equal(actual,expected,'FTPS baseline '+f);
      if (process.env.PREPARE_ONLY==='true') fs.writeFileSync(backup,actual);
      else if (!fs.readFileSync(backup).equals(actual)) throw Error('Backup changed: '+f);
      before.set(f,actual);
      result.backups[f] = exact(actual);
      if (isWeb(f)) equal(await http(f,'before'),expected,'HTTP baseline '+f);
    }
  }
  for (const f of protectedFiles) equal(await http(f,'before'),fs.readFileSync(app+f),f);
  for (const relative of ['', 'test/', 'pickup_light/']) equal(await http(relative,'before'),before.get(relative+'index.html'),relative);
  result.prepared=true;
}
async function install(f, rollbackAllowed = true) {
  const bytes=candidates.get(f);
  const temp=uploadStaged(f,'stage',app+f,bytes);
  if (isWeb(f)) equal(await http(temp,'stage'),bytes,'HTTP staged '+f);
  assertUnchanged(f);
  if (rollbackAllowed) pending.push(f);
  promote(temp,f,bytes,'installed-'+nameOf(f));
  if (isWeb(f)) await settled(f,bytes,before.get(f),'published-'+nameOf(f));
  result.installed[f]=exact(bytes);
  result.filesPublished.push(f);
  console.log('Verified '+f);
}
async function restore() {
  const failures=[];
  for (const f of pending.reverse()) {
    try {
      if (!exists(f)) {
        if (additions.has(f)) continue;
        throw Error('Missing prior file');
      }
      const actual=readFtp(f);
      if (before.has(f) && actual.equals(before.get(f))) continue;
      if (!actual.equals(candidates.get(f))) throw Error('Refuse third-party overwrite');
      if (additions.has(f)) {
        if (!readFtp(f).equals(actual)) throw Error('Changed addition');
        remove(f);
        if (exists(f)) throw Error('Removal failed');
      } else {
        const orig=before.get(f);
        const temp=uploadStaged(f,'rollback',path.join(dir,'backup-'+nameOf(f)),orig);
        if (!readFtp(f).equals(actual)) throw Error('Changed before rollback');
        promote(temp,f,orig,'restored-'+nameOf(f));
        if (isWeb(f)) await settled(f,orig,actual,'restored-'+nameOf(f));
      }
      result.rollback.push(f);
    } catch(e) { failures.push(f+': '+e.message); }
  }
  result.rollbackErrors=failures;
}
async function run() {
  if (!/^\d+$/.test(id) || process.env.FTP_SERVER !== 'www1106.onamae.ne.jp' || root!=='rys-services.com/delivery_map_mapbox') throw Error('Invalid destination');
  if (!process.env.FTP_USERNAME || !process.env.FTP_PASSWORD || /[\r\n\0]/.test(process.env.FTP_USERNAME+process.env.FTP_PASSWORD)) throw Error('Invalid credentials');
  if (!process.env.CANDIDATE_SHA || process.env.CANDIDATE_SHA!==process.env.APPROVED_CANDIDATE) throw Error('Unapproved source');
  await prepare();
  if (process.env.PREPARE_ONLY==='true') return;
  // Once the provider is retired, a later rollback must never resume its checks.
  for (const f of targets.slice(0,4)) {
    await install(f,false);
  }
  result.ecohaiRetired=true;
  for (const f of targets.slice(4)) await install(f);
  for (const f of targets) {
    if (!readFtp(f).equals(candidates.get(f))) throw Error('Final FTPS mismatch: '+f);
    if (isWeb(f)) equal(await http(f,'final'),candidates.get(f),f);
  }
  for (const f of protectedFiles) equal(await http(f,'final'),fs.readFileSync(app+f),f);
  for (const relative of ['', 'test/', 'pickup_light/']) equal(await http(relative,'final'),candidates.get(relative+'index.html'),relative);
  result.published=true;
  result.publishedAt=new Date().toISOString();
}
async function main() {
  try { await run(); }
  catch(e) {
    result.error=e.message;
    process.exitCode=1;
    if (pending.length) await restore();
  } finally {
    try {
      for (const sub of new Set([...temps].map(folder))) {
        const names=list(sub);
        const inSub=[...temps].filter(f=>folder(f)===sub);
        for (const temp of inSub) if (names.has(temp.slice(sub.length))) remove(temp);
        const final=list(sub);
        if (inSub.some(t=>final.has(t.slice(sub.length)))) throw Error('Staging file remains');
      }
    } catch(e) { result.cleanupComplete=false;result.cleanupError=e.message;process.exitCode=1; }
    fs.writeFileSync(path.join(dir,'result.json'),JSON.stringify(result,null,2));
    console.log(JSON.stringify(result));
  }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
