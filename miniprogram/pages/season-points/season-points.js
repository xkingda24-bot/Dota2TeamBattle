const api = require('../../utils/api');
const { formatHonors } = require('../../utils/honors');

const SEASONS = [
  { code: '2026Q1', short: 'Q1', label: '2026 Q1', period: '1月 1日 — 3月 31日' },
  { code: '2026Q2', short: 'Q2', label: '2026 Q2', period: '4月 1日 — 6月 30日' },
  { code: '2026Q3', short: 'Q3', label: '2026 Q3', period: '7月 1日 — 9月 30日' },
  { code: '2026Q4', short: 'Q4', label: '2026 Q4', period: '10月 1日 — 12月 31日' },
];

function formatPoints(value) {
  const points = Number(value) || 0;
  return Number.isInteger(points) ? String(points) : points.toFixed(1);
}

// 规则页分值表：分值即展示分（与后端 SCORE_UNITS 一致），负分标红，“—”表示该队数没有这个名次。
function buildScoreTable(title, rows, columns) {
  return {
    title,
    columns: columns || ['2 队', '4 队', '6 队', '8 队', '16 队'],
    rows: rows.map((entry, rowIndex) => ({
      label: entry[0],
      total: entry[0] === '合计',
      cells: entry.slice(1).map((text, cellIndex) => ({
        key: rowIndex + '-' + cellIndex,
        text,
        negative: String(text).charAt(0) === '−',
      })),
    })),
  };
}

// 页码条：页数少时全部列出，页数多时只留首页、末页和当前页附近，中间用「…」占位。
function buildPageItems(page, totalPages) {
  const items = [];
  const pushPage = (value) => items.push({ key: 'p' + value, label: String(value), page: value, active: value === page });
  if (totalPages <= 7) {
    for (let value = 1; value <= totalPages; value += 1) pushPage(value);
    return items;
  }
  const windowStart = Math.max(2, page - 1);
  const windowEnd = Math.min(totalPages - 1, page + 1);
  pushPage(1);
  if (windowStart > 2) items.push({ key: 'gap-start', label: '…', page: 0, active: false });
  for (let value = windowStart; value <= windowEnd; value += 1) pushPage(value);
  if (windowEnd < totalPages - 1) items.push({ key: 'gap-end', label: '…', page: 0, active: false });
  pushPage(totalPages);
  return items;
}

function formatDelta(value) {
  const points = Number(value) || 0;
  if (points > 0) return '+' + formatPoints(points);
  if (points < 0) return '−' + formatPoints(Math.abs(points));
  return '0';
}

function formatDate(timestamp) {
  const date = new Date((Number(timestamp) || 0) + 8 * 60 * 60 * 1000);
  if (!Number.isFinite(date.getTime()) || !Number(timestamp)) return '日期待补充';
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return date.getUTCFullYear() + '-' + month + '-' + day;
}

function seasonStatusText(status) {
  if (status === 'active') return '进行中';
  if (status === 'upcoming') return '未开始';
  return '已结束';
}

function buildSeasonView(data, fallbackSeasonId) {
  const seasonData = data && data.season || {};
  const seasonId = String(seasonData.seasonId || fallbackSeasonId || '2026Q4');
  const season = SEASONS.find((item) => item.code === seasonId) || SEASONS[3];
  const me = data && data.me || {};
  const leaderboard = Array.isArray(data && data.leaderboard) ? data.leaderboard : [];
  const records = Array.isArray(data && data.records) ? data.records : null;
  const seasonSummaries = Array.isArray(data && data.seasons) ? data.seasons : [];
  const seasonStatusByCode = new Map(seasonSummaries.map((item) => [item.code, item.status]));
  const boardPage = data && data.leaderboardPage || {};
  const totalPages = Math.max(1, Number(boardPage.totalPages) || 1);
  const page = Math.min(Math.max(Number(boardPage.page) || 1, 1), totalPages);
  const pageSize = Math.max(1, Number(boardPage.pageSize) || 10);
  const totalPlayers = Number(boardPage.totalPlayers) || Number(me.totalPlayers) || 0;
  // 榜单只公布前 N 名（服务端收口，默认 30 人 = 3 页），页脚要说明剩下的玩家不在榜上
  const shownPlayers = Math.min(Number(boardPage.shownPlayers) || totalPlayers, totalPlayers);
  const view = {
    seasons: SEASONS.map((item) => Object.assign({}, item, {
      status: seasonStatusText(seasonStatusByCode.get(item.code)),
    })),
    selectedSeason: seasonId,
    seasonLabel: seasonData.displayName || season.label,
    seasonPeriod: season.period,
    seasonStatus: seasonStatusText(seasonData.status),
    myPoints: formatPoints(me.points),
    myRank: me.rank || null,
    myRankText: me.rank ? '#' + me.rank : '未上榜',
    totalPlayers: Number(me.totalPlayers) || 0,
    completedMatches: Number(me.settledMatches) || 0,
    myNickname: String(me.nickname || '未设置昵称'),
    mmr: me.mmr == null ? '—' : String(me.mmr),
    showMyRankRow: !me.rank || Number(me.rank) > 3,
    // 积分榜每条渲染成玩家名片，服务端按 10 条一页返回
    leaderboard: leaderboard.map((item, index) => ({
      seq: (page - 1) * pageSize + index + 1,
      place: item.rank,
      isMine: !!item.isMine,
      honorsText: formatHonors(item.honors),
      player: Object.assign({}, item.player || { openid: '', nickname: String(item.nickname || '玩家'), mmr: item.mmr }, { isMine: !!item.isMine }),
    })),
    leaderboardPage: {
      page,
      pageSize,
      totalPages,
      canPrev: page > 1,
      canNext: page < totalPages,
      pageText: '第 ' + page + ' / ' + totalPages + ' 页',
      pageItems: buildPageItems(page, totalPages),
      summaryText: shownPlayers < totalPlayers
        ? '共 ' + totalPlayers + ' 位玩家 · 榜单只展示前 ' + shownPlayers + ' 名'
        : '共 ' + totalPlayers + ' 位玩家 · 每页 ' + pageSize + ' 人',
    },
  };
  if (records) {
    view.records = records.map((item) => ({
      date: formatDate(item.date),
      title: String(item.title || '赛事结算'),
      detail: String(item.detail || '赛事结算'),
      delta: formatDelta(item.delta),
      negative: Number(item.delta) < 0,
    }));
  }
  return view;
}

Page({
  data: {
    seasons: SEASONS,
    selectedSeason: '2026Q4',
    seasonLabel: '2026 Q4',
    seasonPeriod: '10月 1日 — 12月 31日',
    seasonStatus: '进行中',
    myPoints: '0',
    myRank: null,
    myRankText: '未上榜',
    totalPlayers: 0,
    completedMatches: 0,
    myNickname: '未设置昵称',
    mmr: '—',
    showMyRankRow: true,
    leaderboard: [],
    leaderboardPage: { page: 1, pageSize: 10, totalPages: 1, canPrev: false, canNext: false, pageText: '第 1 / 1 页', pageItems: [], summaryText: '' },
    records: [],
    recordsLoading: false,
    recordsError: '',
    activeTab: 'leaderboard',
    loading: true,
    hasLoaded: false,
    loadError: '',
    scoreRules: [
      buildScoreTable('单败 / 双败（含历史赛事）', [
        ['冠军', '+30', '+60', '+90', '+120', '+200'],
        ['亚军', '+20', '+35', '+50', '+70', '+120'],
        ['季军与第 4 名', '—', '+15', '+30', '+45', '+75'],
        ['其余队伍', '—', '无', '+15', '+15', '+20'],
        ['合计', '+50', '+125', '+230', '+340', '+710'],
      ]),
      buildScoreTable('单败排位赛', [
        ['冠军', '+30', '+60', '+90', '+120', '+200'],
        ['亚军', '+20', '+35', '+55', '+75', '+125'],
        ['季军', '—', '+25', '+40', '+55', '+90'],
        ['第 4 名', '—', '+15', '+30', '+40', '+65'],
        ['第 5 名', '—', '—', '+20', '+25', '+45'],
        ['第 6 名', '—', '—', '+15', '+15', '+30'],
        ['第 9 名', '—', '—', '—', '—', '+20'],
        ['第 10 名', '—', '—', '—', '—', '+10'],
        ['合计', '+50', '+135', '+250', '+370', '+750'],
      ]),
      buildScoreTable('CBF交叉突围赛（仅 8 队）', [
        ['冠军', '+130'],
        ['亚军', '+85'],
        ['季军', '+60'],
        ['第 4 名', '+45'],
        ['第 5-8 名（并列）', '+20'],
        ['合计', '+400'],
      ], ['8 队']),
    ],
  },

  // 转发给好友：榜单本身可公开浏览，固定入口不带参数
  onShareAppMessage() {
    return {
      title: '刀塔集结 · ' + (this.data.seasonLabel || '赛季积分') + ' 积分榜',
      path: '/pages/season-points/season-points',
    };
  },

  onShow() {
    const seasonId = this._seasonInitialized ? this.data.selectedSeason : '';
    this._seasonInitialized = true;
    this.loadSeasonPage(seasonId);
    if (this.data.activeTab === 'records') this.loadSeasonRecords(this.data.selectedSeason);
  },

  loadSeasonPage(seasonId, page) {
    const requestId = (this._seasonRequestId || 0) + 1;
    this._seasonRequestId = requestId;
    this.setData({ loading: true, loadError: '' });
    return api.callFunction('seasonPoints', 'getSeasonPage', {
      seasonId,
      page: Math.max(1, Number(page) || 1),
      includeRecords: false,
    })
      .then((result) => {
        if (requestId !== this._seasonRequestId) return;
        this.setData(Object.assign({ loading: false, hasLoaded: true, loadError: '' }, buildSeasonView(result, seasonId)));
      })
      .catch((error) => {
        if (requestId !== this._seasonRequestId) return;
        this.setData({ loading: false, hasLoaded: false, loadError: error.message || '赛季积分暂时无法加载' });
      });
  },

  retryLoad() {
    this.loadSeasonPage(this.data.selectedSeason, this.data.leaderboardPage.page);
  },

  loadSeasonRecords(seasonIdValue, force) {
    const seasonId = String(seasonIdValue || this.data.selectedSeason || '');
    if (!seasonId) return Promise.resolve();
    const fresh = this._recordsLoadedSeason === seasonId &&
      Date.now() - (this._recordsLoadedAt || 0) < 45 * 1000;
    if (!force && fresh) return Promise.resolve();
    const requestId = (this._recordsRequestId || 0) + 1;
    this._recordsRequestId = requestId;
    this.setData({ recordsLoading: true, recordsError: '' });
    return api.callFunction('seasonPoints', 'getSeasonRecords', { seasonId })
      .then((result) => {
        if (requestId !== this._recordsRequestId || seasonId !== this.data.selectedSeason) return;
        this._recordsLoadedSeason = seasonId;
        this._recordsLoadedAt = Date.now();
        this.setData({ records: result.records || [], recordsLoading: false, recordsError: '' });
      })
      .catch((error) => {
        if (requestId !== this._recordsRequestId) return;
        this.setData({ recordsLoading: false, recordsError: error.message || '流水暂时无法加载' });
      });
  },

  retrySeasonRecords() {
    return this.loadSeasonRecords(this.data.selectedSeason, true);
  },

  onLeaderboardPage(event) {
    const direction = Number(event.currentTarget.dataset.dir) || 0;
    const board = this.data.leaderboardPage || {};
    const target = (Number(board.page) || 1) + direction;
    if (!direction || target < 1 || target > (Number(board.totalPages) || 1)) return;
    this.loadSeasonPage(this.data.selectedSeason, target);
  },

  // 直接点页码跳页：与上一页 / 下一页 共用同一套加载和请求去重
  onLeaderboardPageTap(event) {
    const target = Number(event.currentTarget.dataset.page) || 0;
    const board = this.data.leaderboardPage || {};
    if (!target || target < 1 || target > (Number(board.totalPages) || 1)) return;
    if (target === (Number(board.page) || 1)) return;
    this.loadSeasonPage(this.data.selectedSeason, target);
  },

  onSelectSeason(event) {
    const code = String(event.currentTarget.dataset.season || '');
    if (!SEASONS.some((item) => item.code === code) || code === this.data.selectedSeason) return;
    this._recordsLoadedSeason = '';
    this._recordsLoadedAt = 0;
    this.setData({ selectedSeason: code, activeTab: 'leaderboard', leaderboard: [], records: [], recordsLoading: false, recordsError: '' });
    this.loadSeasonPage(code);
  },

  onSelectTab(event) {
    const tab = String(event.currentTarget.dataset.tab || 'leaderboard');
    if (['leaderboard', 'records', 'rules'].indexOf(tab) < 0) return;
    this.setData({ activeTab: tab });
    if (tab === 'records') this.loadSeasonRecords(this.data.selectedSeason);
  },

  /* 点榜单名片 → 该玩家生涯档案（名片是榜单的主要可交互元素） */
  onTapPlayer(event) {
    const openid = String((event.currentTarget.dataset && event.currentTarget.dataset.openid) || '');
    if (!openid) return;
    wx.navigateTo({ url: '/pages/player/player?openid=' + encodeURIComponent(openid) });
  },
});
