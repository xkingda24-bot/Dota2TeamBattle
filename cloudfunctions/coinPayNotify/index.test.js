/**
 * coinPayNotify 单测：签名校验 / 到账回写（双端渠道）/ 退款标记 / iOS 退款问询统一拦截。
 * 运行：node index.test.js（无需安装依赖，wx-server-sdk 以内存实现替代）。
 */
const assert = require('assert');
const { createHash } = require('crypto');
const Module = require('module');

const clone = (data) => JSON.parse(JSON.stringify(data));
const store = { coinRechargeOrders: {} };

const db = {
  collection(name) {
    assert.strictEqual(name, 'coinRechargeOrders');
    const source = store[name];
    return {
      doc(id) {
        return {
          async get() {
            if (!source[id]) throw new Error(`document.get:fail document with _id ${id} does not exist`);
            return { data: clone(source[id]) };
          },
          async set({ data }) { source[id] = clone({ _id: id, ...data }); },
          async update({ data }) { source[id] = clone({ ...source[id], ...data }); },
        };
      },
    };
  },
};
const cloud = { init() {}, database: () => db, DYNAMIC_CURRENT_ENV: 'test-env' };

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'wx-server-sdk') return cloud;
  return originalLoad.call(this, request, parent, isMain);
};
const { main } = require('./index');
Module._load = originalLoad;

const TOKEN = 'test-notify-token';
process.env.COIN_NOTIFY_TOKEN = TOKEN;

function signedQuery(extra = {}) {
  const timestamp = '1700000000';
  const nonce = 'nonce-1';
  const signature = createHash('sha1').update([TOKEN, timestamp, nonce].sort().join(''), 'utf8').digest('hex');
  return { signature, timestamp, nonce, ...extra };
}

function coinPayXml(outTradeNo, { wechat = true } = {}) {
  const payInfo = wechat
    ? '<WeChatPayInfo><MchOrderNo><![CDATA[mch-1]]></MchOrderNo><TransactionId><![CDATA[txn-1]]></TransactionId><PaidTime>1700000001</PaidTime></WeChatPayInfo>'
    : '';
  return `<xml><ToUserName><![CDATA[gh_test]]></ToUserName><MsgType><![CDATA[event]]></MsgType>`
    + `<Event><![CDATA[xpay_coin_pay_notify]]></Event><OpenId><![CDATA[supporter]]></OpenId>`
    + `<OutTradeNo><![CDATA[${outTradeNo}]]></OutTradeNo><Env>0</Env>${payInfo}`
    + `<CoinInfo><Quantity>5</Quantity><OrigPrice>500</OrigPrice><ActualPrice>500</ActualPrice></CoinInfo></xml>`;
}

async function verifySignature() {
  const ok = await main({ httpMethod: 'GET', queryStringParameters: signedQuery({ echostr: 'echo-123' }) });
  assert.strictEqual(ok.statusCode, 200);
  assert.strictEqual(ok.body, 'echo-123');
  const bad = await main({ httpMethod: 'GET', queryStringParameters: { ...signedQuery(), signature: 'bad' } });
  assert.strictEqual(bad.statusCode, 403);
}

async function verifyCoinPay() {
  // 既有台账：微信支付渠道回写 paid/wechat。
  store.coinRechargeOrders['ECwechat'] = { _id: 'ECwechat', openid: 'supporter', quantity: 5, status: 'created', channel: null };
  await main({ httpMethod: 'POST', queryStringParameters: signedQuery(), body: coinPayXml('ECwechat') });
  assert.strictEqual(store.coinRechargeOrders['ECwechat'].status, 'paid');
  assert.strictEqual(store.coinRechargeOrders['ECwechat'].channel, 'wechat');
  assert.strictEqual(store.coinRechargeOrders['ECwechat'].paidTime, 1700000001);

  // 台账缺失的历史订单：Apple 支付（无 WeChatPayInfo）补建 paid/apple。
  await main({ httpMethod: 'POST', queryStringParameters: signedQuery(), body: coinPayXml('ECapple', { wechat: false }) });
  assert.strictEqual(store.coinRechargeOrders['ECapple'].status, 'paid');
  assert.strictEqual(store.coinRechargeOrders['ECapple'].channel, 'apple');
  assert.strictEqual(store.coinRechargeOrders['ECapple'].quantity, 5);
  assert.strictEqual(store.coinRechargeOrders['ECapple'].openid, 'supporter');

  // 重复推送幂等：再次推送不产生异常，状态不变。
  const repeat = await main({ httpMethod: 'POST', queryStringParameters: signedQuery(), body: coinPayXml('ECapple', { wechat: false }) });
  assert.strictEqual(repeat.statusCode, 200);
  assert(repeat.body.includes('<ErrCode>0</ErrCode>'));
}

async function verifyRefund() {
  const xml = '<xml><Event><![CDATA[xpay_refund_notify]]></Event><MchOrderId><![CDATA[ECwechat]]></MchOrderId>'
    + '<WxRefundId><![CDATA[refund-1]]></WxRefundId><RefundSuccTimestamp>1700000100</RefundSuccTimestamp></xml>';
  await main({ httpMethod: 'POST', queryStringParameters: signedQuery(), body: xml });
  assert.strictEqual(store.coinRechargeOrders['ECwechat'].status, 'refunded');
  assert.strictEqual(store.coinRechargeOrders['ECwechat'].refundId, 'refund-1');
}

async function verifyIosRefundQuery() {
  // 有台账：无论是否消耗，统一拦截。
  const withOrder = await main({
    httpMethod: 'POST', queryStringParameters: signedQuery(),
    body: JSON.stringify({ pay_order_id: 'ECapple', refund_request_reason: '误购' }),
  });
  const parsed = JSON.parse(withOrder.body);
  assert.strictEqual(parsed.result_code, 1);
  assert(parsed.evidence.includes('5 刀币'));

  // 无台账：同样拦截，且正常应答不超时。
  const withoutOrder = await main({
    httpMethod: 'POST', queryStringParameters: signedQuery(),
    body: JSON.stringify({ pay_order_id: 'ECmissing' }),
  });
  assert.strictEqual(JSON.parse(withoutOrder.body).result_code, 1);
}

async function run() {
  await verifySignature();
  await verifyCoinPay();
  await verifyRefund();
  await verifyIosRefundQuery();
  console.log('coinPayNotify tests passed');
}

run().catch((error) => { console.error(error); process.exit(1); });
