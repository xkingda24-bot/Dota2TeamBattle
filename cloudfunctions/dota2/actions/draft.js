/**
 * 选人阶段动作。从原 index.js 拆出（纯搬移）。
 */
const { db, _ } = require('../db');
const { ok, fail, getOpenId, shuffle, updateTournamentDoc } = require('../utils');
const { registrationDotaFields } = require('../cards');
const { canManageTournament } = require('../permissions');
const { getTournamentById, requireTournamentManager } = require('../tournaments');
const { mutateTournament } = require('../tournament-transaction');
const { replaceAutoGroupMember } = require('../grouping');
const { replaceBattleCaptain, syncRegistrationProfiles } = require('../registration');
const { syncTournamentRegistrations } = require('../users');
const { orderCaptains, orderTeamsByAverage } = require('../draft-order');
const { swapCaptainRoster, replaceCaptainDraftRoster } = require('../roster-operations');

const DRAFT_ORDER_MODES = ['mmr', 'random', 'balance'];

/* 开始/重置选人共用：校验排序模式并初始化轮次状态。
 * balance（每轮队伍平均分低的先选）初始队长列表按天梯分升序，首轮顺序即索引序（首轮每队仅队长，平均分=队长分）；
 * 之后每轮顺序由 pickPlayer 在跨轮时按实时平均分重算并随 turn 原子写入。 */
function buildDraftState(captainOrder, orderMode) {
  const state = { turn: 0, picks: captainOrder.map(() => []), mode: orderMode === 'balance' ? 'balance' : 'snake' };
  if (orderMode === 'balance') state.roundOrder = captainOrder.map((_, index) => index);
  return state;
}

module.exports = {
  /* 开始选人（比赛创建者或最高管理员）：同步最新资料，按所选模式排序队长（天梯分低先选 / 随机 / 每轮平均分低先选），初始化轮次 */
  async startDraft(event) {
    const managed = await requireTournamentManager(event);
    if (managed.error) return fail(managed.error);
    const orderMode = event.orderMode || 'mmr';
    if (DRAFT_ORDER_MODES.indexOf(orderMode) < 0) return fail('选人顺序模式不正确');
    const latestProfiles = await syncTournamentRegistrations(managed.tournament);
    const result = await mutateTournament(db, event.id, (t) => {
      if (t.status !== 'registration') return { error: '当前不在报名阶段' };
      const registrations = syncRegistrationProfiles(t.registrations, latestProfiles.profiles).registrations;
      const captains = registrations.filter((r) => r.role === 'captain');
      const players = registrations.filter((r) => r.role === 'player');
      if (captains.length < t.N) return { error: '队长尚未报满（' + captains.length + '/' + t.N + '）' };
      if (players.length < t.N * t.K) return { error: '队员尚未报满（' + players.length + '/' + t.N * t.K + '）' };
      const captainOrder = orderCaptains(captains, orderMode).map((c) => ({
        openid: c.openid,
        nickname: c.nickname,
        teamName: c.teamName || '',
        teamIcon: c.teamIcon || '',
        mmr: c.mmr || null,
        ...registrationDotaFields(c),
        roles: c.roles || [],
        signature: c.signature || '',
      }));
      return {
        data: {
          registrations,
          status: 'draft',
          captainOrder,
          draft: _.set(buildDraftState(captainOrder, orderMode)),
        },
        result: true,
      };
    });
    return result.error ? fail(result.error) : ok(true);
  },

  /* 队长选人 / 比赛创建者或最高管理员代选 */
  async pickPlayer(event) {
    const openid = getOpenId();
    const t = await getTournamentById(event.id);
    if (!t) return fail('比赛不存在');
    const canManage = await canManageTournament(t, openid);
    if (t.status !== 'draft') return fail('当前不在选人阶段');
    const playerOpenid = event.playerOpenid;
    if (!playerOpenid) return fail('缺少被选队员');
    const players = (t.registrations || []).filter((r) => r.role === 'player');
    const target = players.find((r) => r.openid === playerOpenid);
    if (!target) return fail('该用户不是本次比赛队员');
    const picks = (t.draft.picks || []).slice();
    for (const arr of picks) {
      if (arr.indexOf(playerOpenid) >= 0) return fail('该队员已被选择');
    }
    const turn = t.draft.turn || 0;
    const totalPicks = t.N * t.K;
    if (turn >= totalPicks) return fail('选人已经完成');
    const round = Math.floor(turn / t.N) + 1;
    const inRoundIdx = turn % t.N;
    // 无 mode 字段的存量比赛一律按蛇形，行为与旧版一致
    const draftMode = t.draft.mode === 'balance' ? 'balance' : 'snake';
    let capIdx;
    if (draftMode === 'balance') {
      const roundOrder = t.draft.roundOrder;
      const validRoundOrder = Array.isArray(roundOrder) && roundOrder.length === t.N &&
        new Set(roundOrder).size === t.N &&
        roundOrder.every((idx) => Number.isInteger(idx) && idx >= 0 && idx < t.N);
      // 顺序数据异常时拒绝选人（静默降级蛇形会把人选进错误的队），重置选人可恢复
      if (!validRoundOrder) return fail('选人顺序数据异常，请重置选人');
      capIdx = roundOrder[inRoundIdx];
    } else {
      capIdx = round % 2 === 1 ? inRoundIdx : t.N - 1 - inRoundIdx;
    }
    const currentCaptain = (t.captainOrder || [])[capIdx];
    if (!currentCaptain) return fail('队长信息缺失，请刷新');
    if (openid !== currentCaptain.openid && !canManage) {
      return fail('还没轮到你选人（当前是' + currentCaptain.nickname + '）');
    }
    const nextPicks = picks.slice();
    nextPicks[capIdx] = (nextPicks[capIdx] || []).concat([playerOpenid]);
    const updateData = {
      'draft.turn': turn + 1,
      ['draft.picks.' + capIdx]: nextPicks[capIdx],
      updatedAt: Date.now(),
    };
    // balance 跨轮时按最新各队平均分重排下一轮顺序，与 turn、picks 同一条件更新原子落库
    if (draftMode === 'balance' && (turn + 1) % t.N === 0 && turn + 1 < totalPicks) {
      updateData['draft.roundOrder'] = orderTeamsByAverage(t.captainOrder, nextPicks, t.registrations);
    }
    // 乐观并发：只允许在 turn 仍等于当前值时更新
    const upd = await db
      .collection('tournaments')
      .where({ _id: t._id, 'draft.turn': turn })
      .update({ data: updateData });
    if (!upd.stats || upd.stats.updated !== 1) {
      return fail('选人顺序有冲突，请刷新后再试');
    }
    const done = turn + 1 >= totalPicks;
    return ok({ picked: playerOpenid, teamIndex: capIdx, done });
  },

  /* 重置选人（比赛创建者或最高管理员）：同步最新资料，按所选模式重新排序并清空已选 */
  async resetDraft(event) {
    const managed = await requireTournamentManager(event, false);
    if (managed.error) return fail(managed.error);
    const orderMode = event.orderMode || 'mmr';
    if (DRAFT_ORDER_MODES.indexOf(orderMode) < 0) return fail('选人顺序模式不正确');
    const t = managed.tournament;
    if (t.status !== 'draft') return fail('当前不在选人阶段');
    const latestProfiles = await syncTournamentRegistrations(t);
    const registrations = syncRegistrationProfiles(t.registrations, latestProfiles.profiles).registrations;
    const captains = registrations.filter((r) => r.role === 'captain');
    const captainOrder = orderCaptains(captains, orderMode).map((c) => ({
      openid: c.openid,
      nickname: c.nickname,
      teamName: c.teamName || '',
      teamIcon: c.teamIcon || '',
      mmr: c.mmr || null,
      ...registrationDotaFields(c),
      roles: c.roles || [],
      signature: c.signature || '',
    }));
    await updateTournamentDoc(t._id, {
      data: {
        registrations,
        captainOrder,
        draft: _.set(buildDraftState(captainOrder, orderMode)),
      },
    });
    return ok(true);
  },

  /* 调整胜者组第一轮对阵（比赛创建者或最高管理员） */
  async setSeeding(event) {
    const managed = await requireTournamentManager(event, false);
    if (managed.error) return fail(managed.error);
    const t = managed.tournament;
    if (t.status !== 'draft') return fail('当前不在生成对阵阶段');
    if (t.mode !== 'auto') {
      const totalPicks = t.N * t.K;
      if (!t.draft || (t.draft.turn || 0) < totalPicks) return fail('选人还未完成');
    }
    const seeding = event.seeding;
    if (!Array.isArray(seeding) || seeding.length !== t.N) return fail('对阵落位数据不正确');
    const seen = {};
    for (const v of seeding) {
      if (typeof v !== 'number' || v < 0 || v >= t.N || seen[v]) return fail('对阵落位数据不正确');
      seen[v] = true;
    }
    await updateTournamentDoc(t._id, { data: { seeding } });
    return ok(true);
  },

  /* 随机对阵 */
  async shuffleSeeding(event) {
    const managed = await requireTournamentManager(event, false);
    if (managed.error) return fail(managed.error);
    const t = managed.tournament;
    if (t.status !== 'draft') return fail('当前不在生成对阵阶段');
    const base = [];
    for (let i = 0; i < t.N; i++) base.push(i);
    await updateTournamentDoc(t._id, { data: { seeding: shuffle(base) } });
    return ok(true);
  },

  /* 比赛创建者或管理员在选人或对战阶段交换两队普通队员。 */
  async swapPlayers(event) {
    const managed = await requireTournamentManager(event, false);
    if (managed.error) return fail(managed.error);
    const result = await mutateTournament(db, event.id, (t) => swapCaptainRoster(t, event));
    return result.error ? fail(result.error) : ok(result.result);
  },

  /* 比赛创建者或管理员在选人或对战阶段替换队员。 */
  async replacePlayer(event) {
    const managed = await requireTournamentManager(event, false);
    if (managed.error) return fail(managed.error);
    const t = managed.tournament;
    const teamIndex = Number(event.teamIndex);
    const outOpenid = String(event.outOpenid || '').trim();
    const inOpenid = String(event.inOpenid || '').trim();
    if (!Number.isInteger(teamIndex) || teamIndex < 0 || !outOpenid || !inOpenid || outOpenid === inOpenid) {
      return fail('替换队员参数无效');
    }
    const result = await mutateTournament(db, event.id, (t) => {
      if (t.status !== 'draft' && t.status !== 'battle') return { error: '仅选人/分组或对战阶段可以替换队员' };
      if ((t.matches || []).some((match) => match.status === 'done')) return { error: '已有比赛记录比分，不能再替换队员' };

      const captainDraft = t.status === 'draft' && t.mode !== 'auto';
      if (captainDraft) return replaceCaptainDraftRoster(t, { teamIndex, outOpenid, inOpenid });

      const teams = (t.teams || []).map((team) => Object.assign({}, team, { players: (team.players || []).slice() }));
      if (teamIndex >= teams.length) return { error: '队伍索引无效' };
      const team = teams[teamIndex];
      const captain = team.captain;
      const captainOpenid = typeof captain === 'string' ? captain : captain && captain.openid;
      const memberOpenid = (member) => typeof member === 'string' ? member : member && member.openid;
      const registrations = (t.registrations || []).map((registration) => Object.assign({}, registration));
      const outRegistration = registrations.find((registration) => registration.openid === outOpenid && (
        registration.role === 'player' || (t.status === 'battle' && t.mode !== 'auto' && registration.role === 'captain')
      ));
      const inRegistration = registrations.find((registration) => registration.openid === inOpenid && registration.role === 'waitlist');
      if (!outRegistration) return { error: '换下队员资料已失效' };
      if (!inRegistration) return { error: '换入用户不在替补池' };

      if (t.mode === 'auto') {
        const replaced = replaceAutoGroupMember(team, registrations, outOpenid, inOpenid, {
          openid: inRegistration.openid,
          nickname: inRegistration.nickname,
          mmr: inRegistration.mmr,
          ...registrationDotaFields(inRegistration),
          roles: inRegistration.roles || [],
          signature: inRegistration.signature || '',
          cardStyle: inRegistration.cardStyle,
        });
        if (replaced.error) return { error: replaced.error };
        teams[teamIndex] = replaced.team;
        return {
          data: { teams, registrations: replaced.registrations },
          result: { outOpenid, inOpenid, outNickname: replaced.outNickname, inNickname: replaced.inNickname, captainOpenid: replaced.captainOpenid },
        };
      }

      if (captainOpenid === outOpenid) {
        const replaced = replaceBattleCaptain(team, registrations, outOpenid, inOpenid, {
          openid: inRegistration.openid,
          nickname: inRegistration.nickname,
          mmr: inRegistration.mmr,
          ...registrationDotaFields(inRegistration),
          roles: inRegistration.roles || [],
          signature: inRegistration.signature || '',
          cardStyle: inRegistration.cardStyle,
        });
        if (replaced.error) return { error: replaced.error };
        teams[teamIndex] = replaced.team;
        return {
          data: { teams, registrations: replaced.registrations },
          result: { outOpenid, inOpenid, outNickname: replaced.outNickname, inNickname: replaced.inNickname, captainOpenid: replaced.captainOpenid },
        };
      }
      const outIndex = team.players.findIndex((member) => memberOpenid(member) === outOpenid);
      if (outIndex < 0) return { error: '该队员不在此队伍' };

      const outNickname = outRegistration.nickname;
      team.players.splice(outIndex, 1, {
        openid: inRegistration.openid,
        nickname: inRegistration.nickname,
        mmr: inRegistration.mmr,
        ...registrationDotaFields(inRegistration),
        roles: inRegistration.roles || [],
        signature: inRegistration.signature || '',
        cardStyle: inRegistration.cardStyle,
      });
      outRegistration.role = 'waitlist';
      inRegistration.role = 'player';
      return {
        data: { teams, registrations },
        result: { outOpenid, inOpenid, outNickname, inNickname: inRegistration.nickname },
      };
    });
    return result.error ? fail(result.error) : ok(result.result);
  },
};
