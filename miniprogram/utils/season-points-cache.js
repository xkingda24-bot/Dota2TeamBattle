const api = require('./api');

const CACHE_TTL_MS = 60 * 1000;
const MAX_BATCH_SIZE = 100;
const cache = new Map();
const pending = new Map();
let queuedOpenids = new Set();
let flushScheduled = false;
let cacheSeasonId = '';
let cacheGeneration = 0;

function currentSeasonId() {
  const now = new Date(Date.now() + 8 * 60 * 60 * 1000);
  const quarter = Math.floor(now.getUTCMonth() / 3) + 1;
  return now.getUTCFullYear() + 'Q' + quarter;
}

function cacheKey(seasonId, openid) {
  return seasonId + ':' + openid;
}

function flushQueue() {
  flushScheduled = false;
  const generation = cacheGeneration;
  const seasonId = currentSeasonId();
  if (cacheSeasonId !== seasonId) {
    cache.clear();
    cacheSeasonId = seasonId;
  }
  const openids = Array.from(queuedOpenids);
  queuedOpenids = new Set();
  if (!openids.length) return;

  const batches = [];
  for (let offset = 0; offset < openids.length; offset += MAX_BATCH_SIZE) {
    batches.push(openids.slice(offset, offset + MAX_BATCH_SIZE));
  }
  batches.forEach((batch) => {
    api.callFunction('seasonPoints', 'getCardPoints', { openids: batch })
      .then((result) => {
        if (!result || !result.enabled || result.seasonId !== currentSeasonId() || !Array.isArray(result.points)) {
          batch.forEach((openid) => settle(openid, null, seasonId, generation));
          return;
        }
        batch.forEach((openid, index) => settle(openid, {
          points: result.points[index],
          matches: Array.isArray(result.matches) ? result.matches[index] : 0,
          honors: Array.isArray(result.honors) ? result.honors[index] : null,
        }, seasonId, generation));
      })
      .catch(() => batch.forEach((openid) => settle(openid, null, seasonId, generation)));
  });
}

function settle(openid, stats, seasonId, generation) {
  if (generation !== cacheGeneration) return;
  const key = cacheKey(seasonId, openid);
  pending.delete(key);
  const cached = stats === null
    ? null
    : {
      points: Number.isFinite(Number(stats.points)) ? Number(stats.points) : null,
      matches: Number.isFinite(Number(stats.matches)) ? Number(stats.matches) : 0,
      // 冠 / 亚 / 季：云函数按积分流水统计，缺失时归零，名片据此决定显不显示
      honors: {
        champions: Number(stats.honors && stats.honors.champions) || 0,
        runnersUp: Number(stats.honors && stats.honors.runnersUp) || 0,
        thirds: Number(stats.honors && stats.honors.thirds) || 0,
      },
    };
  cache.set(key, { stats: cached, expiresAt: Date.now() + CACHE_TTL_MS });
  const resolve = pendingResolvers.get(key);
  if (resolve) {
    pendingResolvers.delete(key);
    resolve(cached);
  }
}

const pendingResolvers = new Map();

/** 返回 { points, matches, honors } 或 null（未启用/读取失败）。 */
function getSeasonCardStats(openidValue) {
  const openid = String(openidValue || '').trim();
  if (!openid) return Promise.resolve(null);
  const seasonId = currentSeasonId();
  if (cacheSeasonId !== seasonId) {
    cache.clear();
    cacheSeasonId = seasonId;
  }
  const key = cacheKey(seasonId, openid);
  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.stats);
  if (cached) cache.delete(key);
  if (pending.has(key)) return pending.get(key);

  const promise = new Promise((resolve) => pendingResolvers.set(key, resolve));
  pending.set(key, promise);
  queuedOpenids.add(openid);
  if (!flushScheduled) {
    flushScheduled = true;
    setTimeout(flushQueue, 0);
  }
  return promise;
}

function getSeasonPoints(openidValue) {
  return getSeasonCardStats(openidValue).then((stats) => (stats ? stats.points : null));
}

function clearSeasonPointsCache() {
  cacheGeneration += 1;
  cache.clear();
  queuedOpenids.clear();
  pending.clear();
  pendingResolvers.forEach((resolve) => resolve(null));
  pendingResolvers.clear();
  cacheSeasonId = currentSeasonId();
}

module.exports = { getSeasonCardStats, getSeasonPoints, clearSeasonPointsCache };
