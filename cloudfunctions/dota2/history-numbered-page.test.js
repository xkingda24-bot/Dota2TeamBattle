const assert = require('assert');

const operations = [];
const fixtures = Array.from({ length: 65 }, (_, index) => ({
  _id: 'tournament-' + (index + 1),
  name: '赛事 ' + (index + 1),
  status: 'finished',
  createdAt: 1000000 - index,
  archivedAt: 1000000 - index,
  createdBy: 'owner',
  registrationCounts: { total: 0 },
  registeredOpenids: [],
}));

const command = {
  gte: (value) => ({ operator: 'gte', operands: [value] }),
  lt: (value) => ({ operator: 'lt', operands: [value] }),
  gt: (value) => ({ operator: 'gt', operands: [value] }),
  or: (operands) => ({ operator: 'or', operands }),
  in: (values) => ({ operator: 'in', operands: [values] }),
};

const db = {
  command,
  RegExp: (options) => options,
  collection(name) {
    const query = {
      name,
      offset: 0,
      limit: 100,
      whereCondition: null,
      where(condition) { this.whereCondition = condition; return this; },
      field() { return this; },
      orderBy() { return this; },
      skip(value) { this.offset = value; return this; },
      limit(value) { this.limit = value; return this; },
      async count() {
        operations.push({ name, type: 'count', where: this.whereCondition });
        return { total: fixtures.length };
      },
      async get() {
        if (name === 'config') return { data: [{ key: 'admins', superAdmin: 'admin', admins: [] }] };
        if (name === 'seasonSettlements') return { data: [] };
        operations.push({ name, type: 'get', skip: this.offset, limit: this.limit, where: this.whereCondition });
        return { data: fixtures.slice(this.offset, this.offset + this.limit).map((item) => Object.assign({}, item)) };
      },
    };
    return query;
  },
};

const dbPath = require.resolve('./db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { db, _: command, cloud: {} } };
const { queryHistoryPage } = require('./tournaments');

(async () => {
  const first = await queryHistoryPage({ page: 1, limit: 10, includeTotal: true });
  assert.strictEqual(first.total, 65);
  assert.strictEqual(first.totalPages, 7);
  assert.strictEqual(first.items.length, 10);
  assert.strictEqual(first.items[0].id, 'tournament-1');
  assert.strictEqual(first.hasMore, true);

  const tournamentOps = operations.filter((item) => item.name === 'tournaments');
  assert.deepStrictEqual(tournamentOps.map((item) => item.type).sort(), ['count', 'get']);
  const firstGet = tournamentOps.find((item) => item.type === 'get');
  const firstCount = tournamentOps.find((item) => item.type === 'count');
  assert.strictEqual(firstGet.skip, 0);
  assert.strictEqual(firstGet.limit, 10);
  assert.strictEqual(firstGet.where.deletedAt, null, '列表必须排除软删除');
  assert.strictEqual(firstCount.where.deletedAt, null, '总数必须使用相同软删除条件');

  const sixth = await queryHistoryPage({ page: 6, limit: 10, includeTotal: false });
  assert.strictEqual(sixth.items.length, 10);
  assert.strictEqual(sixth.items[0].id, 'tournament-51');
  assert.strictEqual(sixth.total, null, '后续翻页不重复统计总数');
  assert.strictEqual(sixth.totalPages, null);
  const afterSixth = operations.filter((item) => item.name === 'tournaments');
  assert.strictEqual(afterSixth.filter((item) => item.type === 'count').length, 1, '跳页不能增加 count');
  assert.strictEqual(afterSixth[afterSixth.length - 1].skip, 50);
  assert.strictEqual(afterSixth[afterSixth.length - 1].limit, 10);

  // 旧客户端不传 page，仍走游标批次，不应被强制改成 skip 或增加 count。
  const legacy = await queryHistoryPage({ limit: 10, cursorCreatedAt: 0, cursorId: '' });
  assert.strictEqual(legacy.items.length, 10, JSON.stringify({ legacy, operations: operations.slice(-4) }));
  const afterLegacy = operations.filter((item) => item.name === 'tournaments');
  assert.strictEqual(afterLegacy.filter((item) => item.type === 'count').length, 1, '旧游标路径不能增加 count');
  assert.strictEqual(afterLegacy[afterLegacy.length - 1].limit, 30, '旧游标路径应保留原批次大小');
  assert.strictEqual(afterLegacy[afterLegacy.length - 1].skip, 0);

  console.log('History numbered backend query tests passed for one-time count, matching filters, direct skip jumps, and legacy cursor compatibility.');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
