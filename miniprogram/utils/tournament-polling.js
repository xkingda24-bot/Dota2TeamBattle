const api = require('./api');

const POLL_INTERVAL_MS = 45000;
const POLL_JITTER_MS = 15000;
const RETRY_DELAY_MS = 1500;
const RESUME_DETAIL_REFRESH_MS = 2 * 60 * 1000;
const IDLE_DETAIL_REFRESH_MS = 10 * 60 * 1000;

function versionToken(value) {
  if (!value) return '';
  return [
    Number(value.updatedAt || value.createdAt || 0),
    value.status || '',
    value.deletedAt || '',
  ].join(':');
}

function hasVersionChanged(page, value) {
  const token = versionToken(value);
  const changed = token !== page._lastTournamentVersion;
  if (changed) page._lastTournamentVersion = token;
  return changed;
}

function schedule(page, generation, delay) {
  if (!page._pollActive || page._pollGeneration !== generation) return;
  page._timer = setTimeout(() => poll(page, generation), delay);
}

function start(page) {
  stop(page);
  page._pollActive = true;
  schedule(page, page._pollGeneration, POLL_INTERVAL_MS + Math.random() * POLL_JITTER_MS);
}

function stop(page) {
  page._pollActive = false;
  page._pollGeneration = (page._pollGeneration || 0) + 1;
  if (page._timer) clearTimeout(page._timer);
  page._timer = null;
}

// Profiles and admin roles can change without updating the tournament version.
// Revalidate older details on return and use a longer interval while viewing.
function refreshIfChanged(page) {
  if (!page || !page.id || !page.data || !page.data.t) return page && page.load ? page.load() : undefined;
  if (page._lastFullSyncAt && Date.now() - page._lastFullSyncAt >= RESUME_DETAIL_REFRESH_MS) {
    return page.load(true);
  }
  return api.call('tournamentVersion', { id: page.id }).then((version) => {
    const token = versionToken(version);
    if (!token || token !== page._lastTournamentVersion) {
      return typeof page.refreshTournamentSnapshot === 'function'
        ? page.refreshTournamentSnapshot()
        : page.load(true);
    }
    return undefined;
  }).catch(() => page.load(true));
}

function poll(page, generation) {
  page._timer = null;
  if (!page._pollActive || page._pollGeneration !== generation) return;
  if (page._pollInFlight) {
    schedule(page, generation, RETRY_DELAY_MS);
    return;
  }

  page._pollInFlight = true;
  const request = page.id && Date.now() - (page._lastFullSyncAt || 0) < IDLE_DETAIL_REFRESH_MS
    ? api.call('tournamentVersion', { id: page.id }).then((version) => {
        if (!page._pollActive || page._pollGeneration !== generation) return;
        if (versionToken(version) !== page._lastTournamentVersion) {
          return typeof page.refreshTournamentSnapshot === 'function'
            ? page.refreshTournamentSnapshot()
            : page.load(true);
        }
      })
    : page.load(true);

  Promise.resolve(request)
    .then(() => { page._pollFailures = 0; })
    .catch(() => {
      page._pollFailures = (page._pollFailures || 0) + 1;
      if (page._pollFailures >= 3 && page._pollActive && page._pollGeneration === generation) {
        return page.load(true).then(() => { page._pollFailures = 0; });
      }
      return undefined;
    })
    .finally(() => {
      page._pollInFlight = false;
      if (page._pollActive && page._pollGeneration === generation) {
        schedule(page, generation, POLL_INTERVAL_MS + Math.random() * POLL_JITTER_MS);
      }
    });
}

module.exports = { start, stop, refreshIfChanged, versionToken, hasVersionChanged };
