const assert = require('assert');
const api = require('./api');
const { getSeasonHomeSummary, clearSeasonHomeSummaryCache } = require('./season-home-summary-cache');

async function main() {
  const originalCall = api.callFunction;
  const originalNow = Date.now;
  let now = Date.parse('2026-12-09T12:00:00+08:00');
  let calls = 0;
  Date.now = () => now;
  api.callFunction = async (name, action) => {
    assert.strictEqual(name, 'seasonPoints');
    assert.strictEqual(action, 'getHomeSummary');
    calls += 1;
    return { currentSeasonId: '2026Q4', me: { points: calls } };
  };
  try {
    clearSeasonHomeSummaryCache();
    const [first, concurrent] = await Promise.all([
      getSeasonHomeSummary(),
      getSeasonHomeSummary(),
    ]);
    assert.strictEqual(calls, 1, 'concurrent homepage reads should share one request');
    assert.strictEqual(first, concurrent);

    await getSeasonHomeSummary();
    assert.strictEqual(calls, 1, 'fresh summary should be reused');

    now += 46000;
    await getSeasonHomeSummary();
    assert.strictEqual(calls, 2, 'expired summary should be refreshed');

    await getSeasonHomeSummary({ force: true });
    assert.strictEqual(calls, 3, 'manual refresh should bypass the summary cache');

    clearSeasonHomeSummaryCache();
    await getSeasonHomeSummary();
    assert.strictEqual(calls, 4, 'settlement invalidation should force the next summary read');
  } finally {
    api.callFunction = originalCall;
    Date.now = originalNow;
    clearSeasonHomeSummaryCache();
  }
  console.log('Season home summary cache tests passed.');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
