import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../delivery_map_mapbox/test/index.html', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
function source(name) {
  const start = html.search(new RegExp(`^(?:async )?function ${name}\\(`, 'm'));
  assert.ok(start >= 0, name);
  return html.slice(start, html.indexOf('\n}', start) + 2);
}

const methods = [
  'isPickupStorageRecord', 'isPickupBackedDelivery', 'isPickupListSpotDelivery', 'isSpotPickupDelivery',
  'normalizePickupListTab', 'normalizeDeliveryKind', 'isOtherCoursePickup', 'normalizeAddress',
  'cleanAddressForGeocoding', 'geocodingAddressCandidates', 'normalizeKanjiDigitsForAddress',
  'kanjiNumberTokenToArabic', 'normalizeSearchText', 'addressWithoutPostalCodeForList',
  'deliveryPackageCount', 'deliveryLoads', 'appendDeliveryPackage', 'correctDeliveryPackageCount',
  'deliveryLoadSummary', 'renderLoadBreakdown', 'renderListProgress', 'renderRemainingCount', 'escapeHtml',
  'deliverySyncItemTime', 'mergeDeliveryLists', 'markDeliveryCaptureJob', 'processBatchPhoto',
  'canonicalAddressForCache', 'canonicalAddressForCacheWithNormalizer', 'applySinglePhotoDraftToDelivery',
  'addDelivery', 'insertDelivery'
].map(source).join('\n');
const first = Date.parse('2026-06-12T08:59:59+09:00');
const second = first + 1000;
const address = '架空県架空市西六郷1-2-3';
const noop = () => {};
function fixture() {
  const nodes = new Map();
  function $(id) {
    if (!nodes.has(id)) nodes.set(id, { setAttribute(k, v) { this[k] = v; } });
    return nodes.get(id);
  }
  const c = vm.createContext({
    $, appMode: 'delivery', deliveries: [], remainingMetric: 0, modalIsOpen: () => false,
    map: { flyTo: noop, getZoom: () => 16 },
    PICKUP_LIST_TAB_REGULAR: 'regular', PICKUP_LIST_TAB_SPOT: 'spot', OTHER_DELIVERY_COURSE: 'その他',
    BATCH_PHOTO_OCR_MAX_SIZE: 1024, BATCH_PHOTO_OCR_QUALITY: 0.85, ADDRESS_NORMALIZATION_VERSION: 1,
    normalizePackageType: x => x || '', combinePackageTypes: () => '', combineSinglePhotoNotes: () => '',
    createOcrComparisonSession: noop, completeOcrComparison: noop, markOcrComparisonGeminiComplete: noop,
    ocrWithRotationRetry: async () => ({ address }), splitOcrAddressFields: data => data,
    normalizeOcrField: x => x, resolveDestinationAddress: data => data, geocodeAddress: async () => ({}),
    getSelectedDeliveryCourse: () => 'その他', validateDeliveryPlacement: () => [], persistDeliveryPhoto: async () => true,
    saveDeliveries: noop, renderMarkers: noop, renderList: noop, showToast: noop, showLoading: noop,
    hideLoading: noop, uid: () => 'new', focusDelivery: noop, showConfirm: (_, __, ok) => ok(),
    isRetryablePhotoProcessingError: () => false, DELIVERY_PHOTO_AUTO_RETRY_LIMIT: 1
  });
  vm.runInContext(methods, c);
  return c;
}

function check(c, data, totals, left) {
  const before = JSON.stringify(data);
  const result = c.deliveryLoadSummary(data, true);
  assert.deepEqual(Array.from(result.metrics, m => m.total), totals);
  assert.deepEqual(Array.from(result.metrics, m => m.left), left);
  for (const key of ['total', 'left']) {
    assert.equal([...result.hours.values()].reduce((n, r) => n + r[key], 0), result.metrics[0][key]);
  }
  assert.equal(JSON.stringify(data), before);
  return result;
}

test('one address stays open until the last pin is done; pickups do not inflate deliveries', () => {
  const c = fixture();
  const rows = [
    { address, packageCount: 4, note: 'A' },
    { address: '〒123-4567 架空県架空市西六郷一丁目２番３号 203号室', note: 'B' },
    { address, deliveryCourse: 'その他', deliveryKind: 'pickup', packageCount: 9 },
    { address, pickupSheet: 'test', pickupRow: 2 },
    { address, pickupListTab: 'spot' }
  ];
  const totals = [5, 2, 1];
  assert.equal(check(c, rows, totals, totals).pickupLeft, 1);
  rows[0].completed = true;
  check(c, rows, totals, [1, 1, 1]);
  rows[1].completed = true;
  check(c, rows, totals, [0, 0, 0]);
  rows[0].completed = false;
  check(c, rows, totals, [4, 1, 1]);
  check(c, [], [0, 0, 0], [0, 0, 0]);
});

test('different lots and missing addresses are distinct, irrespective of map coordinates', () => {
  const c = fixture();
  const rows = [address, address + '0', '架空県架空市西六郷1-2', '', null].map(address => ({ address, lat: 35, lng: 139 }));
  check(c, rows, [5, 5, 5], [5, 5, 5]);
});

test('photo acceptance hour survives stacking, retries, pin completion and undo', async () => {
  const c = fixture();
  const submit = (id, loadAt) => c.processBatchPhoto({}, { recoveryJobId: id, loadAt, trackBatchStats: false });
  assert.equal((await submit('first', first)).status, 'added');
  assert.equal((await submit('second', second)).status, 'stacked');
  assert.equal((await submit('second', second + 6000000)).status, 'already-processed');
  assert.match(source('runRecoveryPhotoJob'), /loadAt: storedJob\?\.createdAt/);
  const rows = JSON.parse(JSON.stringify(c.deliveries));
  for (const completed of [false, true, false]) {
    rows[0].completed = completed;
    const { hours } = check(c, rows, [2, 1, 1], completed ? [0, 0, 0] : [2, 1, 1]);
    assert.deepEqual([...hours.keys()], ['2026-06-12T08', '2026-06-12T09']);
    assert.equal(hours.get('2026-06-12T08').left, Number(!completed));
  }
});

test('manual additions and single-shot draft edits correct the associated load, not the editing hour', async () => {
  const c = fixture();
  await c.insertDelivery({ address, loadAt: first });
  c.applySinglePhotoDraftToDelivery({ draft: { packageCount: 3 } }, { status: 'added', id: 'new' });
  await c.addDelivery({ address, photo: { loadAt: second } });
  c.applySinglePhotoDraftToDelivery({ draft: { packageCount: 1 } }, { status: 'stacked', id: 'new' });
  const { hours } = check(c, c.deliveries, [4, 1, 1], [4, 1, 1]);
  assert.equal(hours.get('2026-06-12T08').total, 3);
  assert.equal(hours.get('2026-06-12T09').total, 1);
  c.deliveries[0].completed = true;
  await c.addDelivery({ address, photo: { loadAt: second } });
  check(c, c.deliveries, [5, 2, 1], [1, 1, 1]);
});

test('legacy and edited amounts reconcile even when a newer sync record lacks load times', () => {
  const c = fixture();
  const pin = { id: 'a', createdAt: first, packageCount: 3, address };
  const old = check(c, [pin], [3, 1, 1], [3, 1, 1]);
  assert.equal(old.hours.get('').total, 2);
  assert.equal(old.hours.get('2026-06-12T08').total, 1);
  c.appendDeliveryPackage(pin, second);
  c.correctDeliveryPackageCount(pin, 6);
  const loads = check(c, [pin], [6, 1, 1], [6, 1, 1]);
  assert.equal(loads.hours.get('2026-06-12T09').total, 3);
  c.correctDeliveryPackageCount(pin, 2);
  assert.equal(check(c, [pin], [2, 1, 1], [2, 1, 1]).hours.get('').total, 1);
  const remote = { ...pin, updatedAt: second, packageCount: 5, completed: true };
  const merged = c.mergeDeliveryLists([pin], [remote]);
  assert.equal(check(c, merged, [5, 1, 1], [0, 0, 0]).hours.get('').total, 4);
  check(c, c.mergeDeliveryLists(merged, [], { authoritative: true }), [0, 0, 0], [0, 0, 0]);
});

test('midnight in Japan, invalid timestamps and manual corrections do not lose parcels', () => {
  const c = fixture();
  const midnight = Date.parse('2026-06-13T00:00:00+09:00');
  const pin = { address, packageCount: 4, packageLoads: [null, { at: midnight - 1, count: 1 },
    { at: midnight, count: 1 }, { at: 'bad', count: 2 }] };
  const result = check(c, [pin], [4, 1, 1], [4, 1, 1]);
  assert.deepEqual([...result.hours.keys()], ['2026-06-12T23', '2026-06-13T00', '']);
  c.renderLoadBreakdown(result);
  assert.match(c.$('load-hours').innerHTML, /06\/12.*23時台.*06\/13.*0時台.*時刻不明/);
  c.correctDeliveryPackageCount(pin, 1);
  c.correctDeliveryPackageCount(pin, 0);
  check(c, [pin], [1, 1, 1], [1, 1, 1]);
});
