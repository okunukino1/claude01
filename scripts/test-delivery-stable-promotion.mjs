import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = new URL('../delivery_map_mapbox/', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8').replaceAll('\r\n','\n');
const base = 'https://fixture.invalid/delivery_map_mapbox/';
// While the stable entry is suspended, exercise its last published active shell.
const active = file => execFileSync('git', ['-c', 'safe.directory=' + process.cwd().replaceAll('\\','/'),
  'show', 'd0b4e4354a7918bf613cd4be7e9edc420673f769:delivery_map_mapbox/' + file], {encoding:'utf8', maxBuffer: 2048000});
const stable = active('index.html');
const trial = read('test/index.html');
const light = read('pickup_light/index.html');
const scripts = html => html.slice(html.lastIndexOf('<script>')+8,html.lastIndexOf('</script>'));
const method = (html, name) => {
  const n = html.search(new RegExp('^(?:async )?function ' + name + '\\(', 'm'));
  assert.ok(n >= 0, name);
  return html.slice(n, html.indexOf('\n}', n)+2);
};

test('active stable has its own identity, API paths and persistent keys', () => {
  new vm.Script(scripts(stable));
  assert.doesNotMatch(stable, /テスト版|badge-test|\.\.\/api\/|_test\.php|rys-mapbox-test-|通常版は一時停止中/);
  assert.match(stable, /const STORAGE_KEY = 'rys-mapbox-deliveries-v1'/);
  assert.match(stable, /const DELIVERY_PHOTO_DB_NAME = 'rys-mapbox-delivery-photos-v1'/);
  assert.match(stable, /const DELIVERY_SYNC_API = 'api\/delivery_sync.php'/);
  assert.match(stable, /const SHARED_GEOCODE_CACHE_API = 'api\/delivery_geocode_cache.php'/);
  for (const f of [stable,trial]) {
    const version = f.match(/const APP_VERSION = '([^']+)'/)[1];
    assert.equal(f.split(version).length, 4);
    for (const [,file] of f.matchAll(/['"`](?:\.\.\/)?api\/([a-z0-9_]+\.php)/g)) {
      assert.ok(existsSync(new URL('api/'+file,root)),file);
    }
  }
  for (const fn of ['deliveryLoadSummary','renderRemainingCount','isOtherCoursePickup','deliveryLoads',
    'renderLoadBreakdown','syncPickupProgressFromSheets','fetchPickupCourseItems']) {
    assert.equal(method(stable,fn),method(trial,fn));
  }
});

for (const prefix of ['', 'test/']) {
  test('worker preserves unrelated caches and responds only to its own shell: '+(prefix || 'stable'),async () => {
    const scope=base+prefix, calls=[], deleted=[], handlers={};
    const origin = new URL(scope).origin;
    const worker=prefix ? read(prefix+'service-worker.js') : active('service-worker.js');
    const self={registration:{scope},location:{origin},addEventListener:(n,h)=>handlers[n]=h,
      clients:{claim:async()=>assert.ok(prefix)}, skipWaiting(){}};
    vm.runInNewContext(worker, {self, URL, Response,
      caches:{delete:async name=>deleted.push(name),open:async name=>({
        match:async()=>undefined,put:async(key,res)=>calls.push([name,key,await res.text()])
      })},fetch:async()=>new Response('fresh')});
    let activation;
    handlers.activate({waitUntil(p){activation=p;}});
    await activation;
    assert.deepEqual(deleted,prefix?[]:['rys-shell-v1']);
    for(const url of [base+'api/pickup_sheet.php',base+'pickup_light/',base+'qr/',base+'game/',
      prefix?base:base+'test/',scope+'?version_check=1','https://foreign.invalid/delivery_map_mapbox/']) {
      handlers.fetch({request:{url,method:'GET'},respondWith(){assert.fail(url);}});
    }
    for(const suffix of ['','index.html']) {
      let response;
      handlers.fetch({request:{url:scope+suffix+'?refresh=1',method:'GET'},respondWith(p){response=p;}});
      assert.equal(await (await response).text(),'fresh');
      assert.deepEqual(calls.pop(),[prefix?'rys-test-shell-v1':'rys-shell-v2','app-shell','fresh']);
    }
  });
}

test('no portal refresh, spot sheet prefetch, or scheduled request remains', () => {
  for(const f of [stable,trial,light]) {
    new vm.Script(scripts(f));
    assert.doesNotMatch(f,/spot_pickups|triggerSpot|fetchPrefetchedSpot|fetchSpotPickups\(|driver\.ecohai/);
  }
  assert.ok(!existsSync(new URL('../.github/workflows/refresh-spot-pickups.yml',root)));
  assert.doesNotMatch(read('../.github/workflows/deploy-delivery-map.yml'), /SPOT_PICKUP_REFRESH_URL/);
});

test('old GET, touch, cache and spot-sheet fallback short circuit before all external calls', () => {
  const run = (file,method,sheet='')=>{
    const source=read('api/'+file+'.php');
    if(file!=='pickup_sheet') assert.doesNotMatch(source,/require|include|curl_|file_put_contents|file_get_contents|https?:/);
    const code='$_SERVER["REQUEST_METHOD"]=$argv[1]; $_GET["sheet"]=$argv[2]; require $argv[3];';
    return JSON.parse(execFileSync('php',['-n','-d','allow_url_fopen=0','-r',code,method,sheet,
      fileURLToPath(new URL('api/'+file+'.php',root))],{encoding:'utf8'}));
  };
  for (const [file,method] of [['spot_pickups_refresh','GET'],['spot_pickups_touch','POST']]) {
    assert.deepEqual(run(file,method),{ok:true,skipped:true,reason:'ecohai_retired'});
  }
  assert.deepEqual(run('spot_pickups','GET').items,[]);
  for (const sheet of ['小舟町店スポット','浜町店 北スポット','浜町店 南スポット']) {
    const result=run('pickup_sheet','GET',sheet);
    assert.equal(result.retired,true);
    assert.deepEqual(result.items,[]);
  }
});

test('old spot pins never start automatic sync; fixed sheets and other-course pickup remain independent',async () => {
  const requests=[];
  const c=vm.createContext({appMode:'pickup',pickupSyncInFlight:false, pickupLastSyncedAt:null,
    PICKUP_SHEETS:['小舟町店'], PICKUP_SPOT_SHEETS_BY_COURSE:{'小舟町店':'小舟町店スポット'},
    OTHER_DELIVERY_COURSE:'その他',URLSearchParams,console,renderList(){},showToast(){},
    retryPendingPickupProgress:async()=>{},applyPickupProgressFromItems:()=>false,
    shouldHideRegularPickupOnWeekend:()=>false,
    fetch:async u=>{requests.push(new URL(u,base).searchParams.get('sheet'));return {ok:true,json:async()=>({items:[{sheet:'小舟町店'},{source:'ecohai-spot'}]})};},
    deliveries:[{pickupSheet:'小舟町店スポット',pickupRow:3,spotPickupId:'1',pickupSource:'ecohai-spot',completed:true},
      {pickupSheet:'小舟町店',pickupRow:4}]});
  vm.runInContext(['isPickupBackedDelivery','isRegularPickupBackedDelivery','isSpotPickupDelivery','isSpotPickupSheet',
    'isSpotPickupItem','fetchPickupSheetItems','syncPickupProgressFromSheets','fetchPickupCourseItems',
    'isOtherCoursePickup','normalizeDeliveryKind','shouldResetStalePickupCompletion'].map(n=>method(stable,n)).join('\n'),c);
  assert.equal(c.isOtherCoursePickup({deliveryCourse:'その他',deliveryKind:'pickup'}),true);
  assert.equal(c.shouldResetStalePickupCompletion(c.deliveries[0],'2027-01-01'),false);
  await c.syncPickupProgressFromSheets();
  assert.deepEqual(requests,['小舟町店']);
  assert.equal((await c.fetchPickupCourseItems('小舟町店')).length,1);
  assert.equal((await c.fetchPickupCourseItems('小舟町店スポット')).length,0);
  assert.equal(c.deliveries.length,2);
  assert.deepEqual(requests,['小舟町店','小舟町店']);
});

test('stable geocode cache retains production configuration and protects manual positions',()=>{
  const source=read('api/delivery_geocode_cache.php');
  assert.match(source,/defined\('GEOCODE_CACHE_DB_TABLE'\)/);
  assert.match(source,/ALTER TABLE .*ADD COLUMN `manual`/);
  assert.match(source,/WHERE `manual` = 0/);
  for(const col of ['address','lat','lng','approx','formatted']) {
    assert.ok(source.includes('`'+col+'` = IF(`manual` = 1, `'+col+'`, VALUES(`'+col+'`))'));
  }
  assert.match(source,/'manual' => !empty\(\$item\['manual'\]\)/);
});
