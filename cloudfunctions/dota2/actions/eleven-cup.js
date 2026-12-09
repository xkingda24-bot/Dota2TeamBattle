const { createHash } = require('crypto');
const { cloud, db, _ } = require('../db');
const { ok, fail, getOpenId } = require('../utils');
const { getUser, getUsersByOpenids, REGISTRATION_PROFILE_FIELDS } = require('../users');
const { decorateRegistrationCard } = require('../cards');
const { resolvePlayerRegistration } = require('../registration');
const { isAdmin } = require('../permissions');
const { checkUserText } = require('../content-security');
const { banNotice, getActiveBlacklistRecord } = require('../blacklist');
const { countRegistrations, runTransactionWithRetry } = require('../tournament-transaction');
const { coinSettings } = require('../eleven-cup-coins');
const { LEAGUE_ID, LEAGUE_KEY, COINS_COLLECTION, DEFAULT_LEAGUE, readLeagueId, findLeague } = require('../eleven-cup-store');

const ROLES = [
  { role: 'player', label: '队员', limitField: 'playerLimit' },
  { role: 'waitlist', label: '替补', limitField: 'waitlistLimit' },
];
const PAGE_SIZE = 20;

function leagueSettings({ name, playerLimit, waitlistLimit }) {
  const trimmedName = typeof name === 'string' ? name.trim() : '';
  if (!trimmedName || trimmedName.length > 140) return { error: '联赛名称需为 1 至 140 个字符' };
  if (!Number.isSafeInteger(playerLimit) || playerLimit < 1) return { error: '队员数须为正整数' };
  if (!Number.isSafeInteger(waitlistLimit) || waitlistLimit < 0) return { error: '替补数须为非负整数' };
  return { settings: { name: trimmedName, playerLimit, waitlistLimit } };
}

function leagueSummary(id, { name, playerLimit, waitlistLimit, registrations }) {
  const { player, waitlist } = countRegistrations(registrations);
  return { id, name, playerLimit, waitlistLimit, playerFilled: player, waitlistFilled: waitlist };
}

async function leagueView(leagueId, league, openid, nickname) {
  const { registrations, registrationOpen, coinPoolCount, prizePoolFen } = league;
  const mine = registrations.find((entry) => entry.openid === openid);
  const profiles = await getUsersByOpenids(registrations.map((entry) => entry.openid), REGISTRATION_PROFILE_FIELDS);
  return {
    ...leagueSummary(leagueId, league),
    registrationOpen: registrationOpen !== false,
    coinPoolCount: Number.isSafeInteger(coinPoolCount) && coinPoolCount >= 0 ? coinPoolCount : 0,
    coinPaymentsConfigured: !!coinSettings(),
    // 已上传的免费报名版仍读取原来的奖金公示字段。
    prizePoolFen: Number.isSafeInteger(prizePoolFen) && prizePoolFen >= 0 ? prizePoolFen : 0,
    hasNickname: !!nickname,
    myRole: mine ? mine.role : '',
    groups: ROLES.map(({ role, label, limitField }) => ({
      role,
      label,
      limit: league[limitField],
      roster: registrations.filter((entry) => entry.role === role).map((entry, index) => {
        const player = decorateRegistrationCard({ openid: entry.openid, nickname: entry.nickname }, profiles[entry.openid]);
        return { position: index + 1, nickname: player.nickname, player };
      }),
    })),
  };
}

async function updateRegistration(leagueId, openid, nickname, group) {
  const result = await runTransactionWithRetry(db, async (transaction) => {
    const collection = transaction.collection('config');
    const current = await findLeague(transaction, leagueId);
    if (current?.deletedAt) return { error: '联赛已删除' };
    if (!current && leagueId !== LEAGUE_ID) return { error: '联赛不存在' };
    const league = { ...DEFAULT_LEAGUE, ...current };
    const { registrations } = league;
    const mine = registrations.find((entry) => entry.openid === openid);
    if (!group && !mine) return { league };
    if (group && mine && (mine.role === group.role || mine.requestedRole === group.role)) {
      return { league, auto: mine.role !== group.role };
    }
    if (league.registrationOpen === false) return { error: '联赛报名已截止' };

    let auto = false;
    if (group) {
      if (mine) return { error: '你已报名，请先取消原报名' };
      const counts = countRegistrations(registrations);
      let role = group.role;
      if (role === 'player') {
        const placement = resolvePlayerRegistration(counts.player, league.playerLimit, counts.waitlist, league.waitlistLimit);
        if (placement.error) return placement;
        ({ role, auto } = placement);
      } else if (counts.waitlist >= league.waitlistLimit) {
        return { error: '替补名额已满' };
      }
      const entry = { openid, nickname, role };
      if (auto) entry.requestedRole = group.role;
      league.registrations = registrations.concat(entry);
    } else {
      league.registrations = registrations.filter((entry) => entry.openid !== openid);
    }

    const ref = collection.doc(leagueId);
    if (current) {
      await ref.update({ data: { registrations: league.registrations } });
    } else {
      await ref.set({ data: league });
    }
    return { league, auto };
  });
  if (result.error) return fail(result.error);
  const view = await leagueView(leagueId, result.league, openid, nickname);
  return ok({ ...view, auto: !!result.auto });
}

module.exports = {
  async listLeagues(event = {}) {
    const openid = getOpenId();
    if (!openid) return fail('无法识别当前用户');
    const { offset = 0 } = event;
    if (!Number.isSafeInteger(offset) || offset < 0) return fail('联赛列表分页无效');
    const [canCreate, result, originalLeague] = await Promise.all([
      isAdmin(openid),
      db.collection('config').where({ key: LEAGUE_KEY, deletedAt: null })
        .field({ _id: true, name: true, playerLimit: true, waitlistLimit: true, registrations: true })
        .orderBy('createdAt', 'desc').orderBy('_id', 'desc').skip(offset).limit(PAGE_SIZE + 1).get(),
      offset === 0 ? findLeague(db, LEAGUE_ID) : null,
    ]);
    const leagues = result.data.slice(0, PAGE_SIZE).map((league) => leagueSummary(league._id, league));
    if (offset === 0 && !originalLeague?.deletedAt) {
      leagues.unshift(leagueSummary(LEAGUE_ID, { ...DEFAULT_LEAGUE, ...originalLeague }));
    }
    return ok({ leagues, canCreate, nextOffset: result.data.length > PAGE_SIZE ? offset + PAGE_SIZE : null });
  },

  async createLeague(event) {
    const openid = getOpenId();
    if (!(await isAdmin(openid))) return fail('只有管理员可以创建联赛');
    const { settings, error } = leagueSettings(event);
    if (error) return fail(error);
    const { requestId } = event;
    if (typeof requestId !== 'string' || !/^[a-z0-9]{8,36}$/.test(requestId)) return fail('创建请求无效');
    const nameCheck = await checkUserText(cloud, openid, 3, settings.name);
    if (!nameCheck.ok) return fail(nameCheck.message);

    const id = 'league_' + createHash('sha256').update(openid + ':' + requestId).digest('hex').slice(0, 24);
    const league = { ...DEFAULT_LEAGUE, key: LEAGUE_KEY, ...settings, createdAt: Date.now() };
    return runTransactionWithRetry(db, async (transaction) => {
      const current = await findLeague(transaction, id);
      if (current) {
        if (current.deletedAt) return fail('此创建请求对应的联赛已删除');
        if (current.name !== settings.name || current.playerLimit !== settings.playerLimit || current.waitlistLimit !== settings.waitlistLimit) {
          return fail('联赛信息已变化，请重新提交');
        }
      } else {
        await transaction.collection('config').doc(id).set({ data: league });
      }
      return ok({ id });
    });
  },

  async updateLeague(event = {}) {
    const openid = getOpenId();
    if (!(await isAdmin(openid))) return fail('只有管理员可以编辑联赛');
    const leagueId = event.leagueId && readLeagueId(event);
    if (!leagueId) return fail('联赛不存在');
    const { settings, error } = leagueSettings(event);
    if (error) return fail(error);
    const nameCheck = await checkUserText(cloud, openid, 3, settings.name);
    if (!nameCheck.ok) return fail(nameCheck.message);

    return runTransactionWithRetry(db, async (transaction) => {
      const current = await findLeague(transaction, leagueId);
      if (leagueId !== LEAGUE_ID && current?.key !== LEAGUE_KEY) return fail('联赛不存在');
      if (current?.deletedAt) return fail('联赛已删除');

      const league = { ...DEFAULT_LEAGUE, ...current, ...settings };
      const summary = leagueSummary(leagueId, league);
      if (summary.playerFilled > settings.playerLimit) return fail(`队员数不能少于已报名的 ${summary.playerFilled} 人`);
      if (summary.waitlistFilled > settings.waitlistLimit) return fail(`替补数不能少于已报名的 ${summary.waitlistFilled} 人`);

      const ref = transaction.collection('config').doc(leagueId);
      if (current) await ref.update({ data: settings });
      else await ref.set({ data: league });
      return ok(summary);
    });
  },

  async deleteLeague(event = {}) {
    const openid = getOpenId();
    if (!(await isAdmin(openid))) return fail('只有管理员可以删除联赛');
    const leagueId = event.leagueId && readLeagueId(event);
    if (!leagueId) return fail('联赛不存在');

    const snapshot = await findLeague(db, leagueId);
    if (leagueId !== LEAGUE_ID && snapshot?.key !== LEAGUE_KEY) return fail('联赛不存在');
    if (snapshot?.deletedAt) return ok({ id: leagueId });

    try {
      const scope = leagueId === LEAGUE_ID ? _.exists(false) : leagueId;
      const { data } = await db.collection(COINS_COLLECTION).where({ leagueId: scope, status: 'pending' }).limit(1).get();
      if (data.length) return fail('仍有待确认的刀币投入，请在投入确认后重试删除');
    } catch (error) {
      if (error.errCode !== -502005) throw error; // 尚未创建刀币集合时没有投入记录。
    }

    return runTransactionWithRetry(db, async (transaction) => {
      const league = await findLeague(transaction, leagueId);
      if (leagueId !== LEAGUE_ID && league?.key !== LEAGUE_KEY) return fail('联赛不存在');
      if (league?.deletedAt) return ok({ id: leagueId });
      // 新投入订单会在同一个事务中更新此字段，避免漏掉查询后发起的投入。
      if (league?.lastCoinOrderId !== snapshot?.lastCoinOrderId) return fail('有新的刀币投入，请重试删除');
      const deletion = { deletedAt: Date.now(), deletedBy: openid, registrationOpen: false };
      const ref = transaction.collection('config').doc(leagueId);
      if (league) await ref.update({ data: deletion });
      else await ref.set({ data: { ...DEFAULT_LEAGUE, ...deletion } });
      return ok({ id: leagueId });
    });
  },

  async getElevenCup(event = {}) {
    const openid = getOpenId();
    if (!openid) return fail('无法识别当前用户');
    const leagueId = readLeagueId(event);
    if (!leagueId) return fail('联赛不存在');
    const [league, user] = await Promise.all([findLeague(db, leagueId), getUser(openid)]);
    if (league?.deletedAt) return fail('联赛已删除');
    if (!league && leagueId !== LEAGUE_ID) return fail('联赛不存在');
    return ok(await leagueView(leagueId, { ...DEFAULT_LEAGUE, ...league }, openid, user && String(user.nickname || '').trim()));
  },

  async registerElevenCup(event) {
    const openid = getOpenId();
    if (!openid) return fail('无法识别当前用户');
    const leagueId = readLeagueId(event);
    if (!leagueId) return fail('联赛不存在');
    const group = ROLES.find((item) => item.role === event.role);
    if (!group) return fail('报名类型无效');

    const [user, ban] = await Promise.all([getUser(openid), getActiveBlacklistRecord(db, openid)]);
    if (ban) return fail(banNotice(ban));
    const nickname = user && String(user.nickname || '').trim();
    if (!nickname) return fail('请先设置昵称');
    return updateRegistration(leagueId, openid, nickname, group);
  },

  async cancelElevenCupRegistration(event = {}) {
    const openid = getOpenId();
    if (!openid) return fail('无法识别当前用户');
    const leagueId = readLeagueId(event);
    if (!leagueId) return fail('联赛不存在');
    const user = await getUser(openid);
    return updateRegistration(leagueId, openid, user && String(user.nickname || '').trim());
  },

};
