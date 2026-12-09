const assert = require('assert');
const api = require('./api');
const { start, stop, refreshIfChanged, versionToken, hasVersionChanged } = require('./tournament-polling');

assert.strictEqual(
  versionToken({ updatedAt: 123, status: 'battle', deletedAt: null }),
  '123:battle:'
);
assert.strictEqual(
  versionToken({ createdAt: 123, status: 'battle' }),
  '123:battle:'
);
assert.notStrictEqual(
  versionToken({ updatedAt: 123, status: 'registration' }),
  versionToken({ updatedAt: 123, status: 'draft' })
);
assert.notStrictEqual(
  versionToken({ updatedAt: 123, status: 'battle' }),
  versionToken({ updatedAt: 123, status: 'battle', deletedAt: 456 })
);
assert.strictEqual(versionToken(null), '');

const deletedPage = {
  _lastTournamentVersion: versionToken({ updatedAt: 123, status: 'battle' }),
};
const deletedVersion = { updatedAt: 124, status: 'battle', deletedAt: 456 };
assert.strictEqual(hasVersionChanged(deletedPage, deletedVersion), true);
assert.strictEqual(deletedPage._lastTournamentVersion, versionToken(deletedVersion));
assert.strictEqual(hasVersionChanged(deletedPage, deletedVersion), false);

async function testRefreshIfChanged() {
  const originalCall = api.call;
  let calls = 0;
  let loads = 0;
  api.call = async () => {
    calls += 1;
    return { updatedAt: 123, status: 'battle' };
  };
  try {
    const page = {
      id: 't1',
      data: { t: { id: 't1' } },
      _lastTournamentVersion: versionToken({ updatedAt: 123, status: 'battle' }),
      load() { loads += 1; return Promise.resolve(); },
    };
    await refreshIfChanged(page);
    assert.strictEqual(calls, 1);
    assert.strictEqual(loads, 0);

    page._lastTournamentVersion = versionToken({ updatedAt: 122, status: 'battle' });
    await refreshIfChanged(page);
    assert.strictEqual(loads, 1);

    let snapshots = 0;
    page.refreshTournamentSnapshot = () => { snapshots += 1; return Promise.resolve(); };
    page._lastTournamentVersion = versionToken({ updatedAt: 122, status: 'battle' });
    await refreshIfChanged(page);
    assert.strictEqual(snapshots, 1);
    assert.strictEqual(loads, 1);

    api.call = async () => { throw new Error('temporary network error'); };
    await refreshIfChanged(page);
    assert.strictEqual(loads, 2);

    page._lastFullSyncAt = Date.now() - 120000;
    api.call = () => assert.fail('Should load stale details directly on return');
    await refreshIfChanged(page);
    assert.strictEqual(loads, 3);
  } finally {
    api.call = originalCall;
  }
}

async function testIdlePolling() {
  const originals = { call: api.call, now: Date.now, setTimeout, clearTimeout };
  let now = 1000000;
  let version = { updatedAt: now, status: 'battle' };
  let versionsRead = 0;
  let detailReads = 0;
  let failRefresh = false;
  let timer;
  const page = {
    id: 't1',
    _lastTournamentVersion: versionToken(version),
    _lastFullSyncAt: now,
    async load() {
      detailReads += 1;
      // Page loaders handle errors locally and keep the previous data.
      if (failRefresh) return;
      this._lastTournamentVersion = versionToken(version);
      this._lastFullSyncAt = now;
    },
  };
  Date.now = () => now;
  global.setTimeout = (callback, delay) => {
    assert(delay >= 45000 && delay < 60000);
    timer = callback;
    return callback;
  };
  global.clearTimeout = () => { timer = null; };
  api.call = async (action, data) => {
    assert.strictEqual(action, 'tournamentVersion');
    assert.strictEqual(data.id, page.id);
    versionsRead += 1;
    return version;
  };
  const tick = async (elapsed) => {
    now += elapsed;
    timer();
    await new Promise((resolve) => setImmediate(resolve));
  };
  try {
    start(page);
    for (let i = 0; i < 11; i += 1) await tick(50000);
    assert.strictEqual(versionsRead, 11);
    assert.strictEqual(detailReads, 0);

    await tick(50000);
    assert.strictEqual(detailReads, 1);
    assert.strictEqual(versionsRead, 11);

    version = { updatedAt: now + 1, status: 'finished' };
    failRefresh = true;
    await tick(50000);
    assert.notStrictEqual(page._lastTournamentVersion, versionToken(version));
    failRefresh = false;
    await tick(50000);
    assert.strictEqual(detailReads, 3);
    assert.strictEqual(page._lastTournamentVersion, versionToken(version));
    stop(page);
    assert.strictEqual(timer, null);
  } finally {
    Date.now = originals.now;
    global.setTimeout = originals.setTimeout;
    global.clearTimeout = originals.clearTimeout;
    api.call = originals.call;
  }
}

testRefreshIfChanged().then(testIdlePolling).then(() => {
  console.log('Tournament polling version token tests passed.');
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
