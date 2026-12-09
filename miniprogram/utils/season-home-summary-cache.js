const api = require('./api');

const CACHE_TTL_MS = 45 * 1000;
let generation = 0;
let cache = null;
let pending = null;

function currentSeasonId() {
  const now = new Date(Date.now() + 8 * 60 * 60 * 1000);
  const quarter = Math.floor(now.getUTCMonth() / 3) + 1;
  return now.getUTCFullYear() + 'Q' + quarter;
}

function getSeasonHomeSummary(options) {
  const force = !!(options && options.force);
  const seasonId = currentSeasonId();
  const now = Date.now();
  if (force) {
    generation += 1;
    cache = null;
    pending = null;
  } else {
    if (cache && cache.seasonId === seasonId && cache.expiresAt > now) return Promise.resolve(cache.value);
    if (pending && pending.seasonId === seasonId) return pending.promise;
  }

  const requestGeneration = generation;
  const request = api.callFunction('seasonPoints', 'getHomeSummary', {}).then((value) => {
    if (requestGeneration === generation) {
      cache = { seasonId, value, expiresAt: Date.now() + CACHE_TTL_MS };
    }
    return value;
  }).finally(() => {
    if (pending && pending.promise === request) pending = null;
  });
  pending = { seasonId, promise: request };
  return request;
}

function clearSeasonHomeSummaryCache() {
  generation += 1;
  cache = null;
  pending = null;
}

module.exports = { getSeasonHomeSummary, clearSeasonHomeSummaryCache };
