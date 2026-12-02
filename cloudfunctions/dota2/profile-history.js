/**
 * 用户资料历史：曾用名与曾用天梯分。
 * 仅在 saveProfile 更新已有记录时写入（首次设置不产生历史）；
 * 最多保留 10 条，最近弃用的排最前；历史中去重，不影响昵称全局查重规则。
 */

const PROFILE_HISTORY_LIMIT = 10;

function historyTimestamp(now) {
  return Number.isFinite(Number(now)) && Number(now) > 0 ? Number(now) : Date.now();
}

/* 读取时兜底规范化：脏数据返回 []，条目统一为 { nickname, changedAt }。 */
function normalizeNicknameHistory(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry) => entry && typeof entry === 'object' && String(entry.nickname || '').trim())
    .map((entry) => ({
      nickname: String(entry.nickname).trim(),
      changedAt: Number(entry.changedAt) || 0,
    }))
    .slice(0, PROFILE_HISTORY_LIMIT);
}

/* 读取时兜底规范化：脏数据返回 []，条目统一为 { mmr, changedAt }。 */
function normalizeMmrHistory(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry) => entry && typeof entry === 'object' && Number.isFinite(Number(entry.mmr)) && Number(entry.mmr) > 0)
    .map((entry) => ({
      mmr: Number(entry.mmr),
      changedAt: Number(entry.changedAt) || 0,
    }))
    .slice(0, PROFILE_HISTORY_LIMIT);
}

/* 旧昵称非空且与新昵称不同才记录；历史中已存在的昵称不重复记录。 */
function appendNicknameHistory(history, oldNickname, newNickname, now) {
  const previous = normalizeNicknameHistory(history);
  const oldValue = String(oldNickname || '').trim();
  const newValue = String(newNickname || '').trim();
  if (!oldValue || oldValue === newValue) return previous;
  const filtered = previous.filter((entry) => entry.nickname !== oldValue);
  return [{ nickname: oldValue, changedAt: historyTimestamp(now) }]
    .concat(filtered)
    .slice(0, PROFILE_HISTORY_LIMIT);
}

/* 旧天梯分为有效正数且与新分数不同才记录；历史中已存在的分数不重复记录。 */
function appendMmrHistory(history, oldMmr, newMmr, now) {
  const previous = normalizeMmrHistory(history);
  const oldValue = Number(oldMmr);
  const newValue = Number(newMmr);
  if (!Number.isFinite(oldValue) || oldValue <= 0 || oldValue === newValue) return previous;
  const filtered = previous.filter((entry) => entry.mmr !== oldValue);
  return [{ mmr: oldValue, changedAt: historyTimestamp(now) }]
    .concat(filtered)
    .slice(0, PROFILE_HISTORY_LIMIT);
}

module.exports = {
  PROFILE_HISTORY_LIMIT,
  normalizeNicknameHistory,
  normalizeMmrHistory,
  appendNicknameHistory,
  appendMmrHistory,
};
