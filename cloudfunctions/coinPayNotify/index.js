/**
 * 小程序虚拟支付消息推送接收（HTTP 触发器云函数）。
 *
 * 处理三类事件：
 *  - xpay_coin_pay_notify（XML）：代币充值到账，回写 coinRechargeOrders 台账；
 *    WeChatPayInfo 仅微信支付渠道携带，缺失即视为 Apple 支付。
 *  - xpay_refund_notify（XML）：退款完成，台账标记 refunded。
 *  - iOS 退款问询（JSON，WxaVirtualPayIosRefundQueryNotifyEvent）：
 *    Apple 要求 3 秒内应答。业务规则：iOS 充值的刀币无论是否消耗均不支持退款，
 *    故统一建议拦截（result_code = 1），台账仅用于补充凭据，查询失败不影响应答。
 *
 * 部署：配置 HTTP 触发器，地址填入 MP 消息推送配置；环境变量 COIN_NOTIFY_TOKEN
 * 与 MP 推送 Token 保持一致（明文模式）。
 */
const { createHash } = require('crypto');
const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

const RECHARGE_ORDERS = 'coinRechargeOrders';

// MP 消息推送签名：sha1(sort(token, timestamp, nonce))。
function checkSignature(query = {}) {
  const token = process.env.COIN_NOTIFY_TOKEN;
  if (!token) return false;
  const { signature, timestamp, nonce } = query;
  if (!signature || !timestamp || !nonce) return false;
  const digest = createHash('sha1').update([token, timestamp, nonce].sort().join(''), 'utf8').digest('hex');
  return digest === signature;
}

function xmlTag(xml, tag) {
  const match = xml.match(new RegExp('<' + tag + '>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</' + tag + '>'));
  return match ? match[1].trim() : '';
}

function httpResponse(body, contentType = 'text/plain', statusCode = 200) {
  return { statusCode, headers: { 'Content-Type': contentType }, body };
}

const XML_SUCCESS = '<xml><ErrCode>0</ErrCode><ErrMsg><![CDATA[success]]></ErrMsg></xml>';
const XML_FAILURE = '<xml><ErrCode>1</ErrCode><ErrMsg><![CDATA[fail]]></ErrMsg></xml>';

async function findOrder(orderId) {
  if (!orderId) return null;
  try {
    const { data } = await db.collection(RECHARGE_ORDERS).doc(orderId).get();
    return data || null;
  } catch (error) {
    if (String(error.errMsg || error.message).includes('does not exist')) return null;
    throw error;
  }
}

async function onCoinPay(body) {
  const outTradeNo = xmlTag(body, 'OutTradeNo');
  if (!outTradeNo) return;
  // 非微信支付渠道（Apple 支付）不携带 WeChatPayInfo。
  const channel = xmlTag(body, 'TransactionId') || xmlTag(body, 'MchOrderNo') ? 'wechat' : 'apple';
  const paidTime = Number(xmlTag(body, 'PaidTime')) || null;
  if (await findOrder(outTradeNo)) {
    // 重复推送幂等：同值更新，不产生副作用。
    await db.collection(RECHARGE_ORDERS).doc(outTradeNo).update({ data: {
      status: 'paid', channel, paidTime, updatedAt: Date.now(),
    } });
  } else {
    // 台账缺失（如本次改造前的历史订单）：补建记录，保证退款问询与对账有据可查。
    await db.collection(RECHARGE_ORDERS).doc(outTradeNo).set({ data: {
      openid: xmlTag(body, 'OpenId'),
      quantity: Number(xmlTag(body, 'Quantity')) || 0,
      status: 'paid', channel, paidTime, createdAt: Date.now(), updatedAt: Date.now(),
    } });
  }
}

async function onRefund(body) {
  const outTradeNo = xmlTag(body, 'MchOrderId');
  if (!outTradeNo || !(await findOrder(outTradeNo))) return;
  await db.collection(RECHARGE_ORDERS).doc(outTradeNo).update({ data: {
    status: 'refunded',
    refundId: xmlTag(body, 'WxRefundId') || null,
    refundedAt: Number(xmlTag(body, 'RefundSuccTimestamp')) * 1000 || Date.now(),
    updatedAt: Date.now(),
  } });
}

// iOS 退款问询：刀币无论是否消耗均不支持退款，统一建议拦截。
// 只做一次可选的台账查询补充凭据；异常时同样立即应答拦截，确保 3 秒时限内响应。
async function onIosRefundQuery(notify) {
  const orderId = notify.pay_order_id || '';
  const order = await findOrder(orderId).catch(() => null);
  const detail = order ? '订单 ' + orderId + ' 充值 ' + order.quantity + ' 刀币' : '订单 ' + orderId;
  return {
    result_code: 1,
    result_info: '虚拟代币已入账，不支持退款',
    evidence: detail + '：刀币为虚拟代币，支付成功后已由平台实时入账至用户刀币余额，按业务规则 iOS 充值不支持退款',
  };
}

exports.main = async (event = {}) => {
  const query = event.queryStringParameters || event.query || {};
  const method = String(event.httpMethod || 'POST').toUpperCase();
  if (!checkSignature(query)) return httpResponse('invalid signature', 'text/plain', 403);
  if (method === 'GET') return httpResponse(query.echostr || '');

  const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : String(event.body || '');
  const isJson = raw.trimStart().startsWith('{');
  try {
    if (isJson) {
      return httpResponse(JSON.stringify(await onIosRefundQuery(JSON.parse(raw))), 'application/json');
    }
    const eventType = xmlTag(raw, 'Event');
    if (eventType === 'xpay_coin_pay_notify') await onCoinPay(raw);
    else if (eventType === 'xpay_refund_notify') await onRefund(raw);
    // 其余事件（投诉、风控等）暂不处理，统一应答成功避免微信重推。
    return httpResponse(XML_SUCCESS, 'text/xml');
  } catch (error) {
    console.error('coin pay notify error', error);
    if (isJson) {
      // 退款问询任何异常都直接应答拦截，不能因超时交由 Apple 默认策略放行退款。
      return httpResponse(JSON.stringify({
        result_code: 1, result_info: '虚拟代币已入账，不支持退款',
        evidence: '刀币为已入账虚拟代币，按业务规则 iOS 充值不支持退款',
      }), 'application/json');
    }
    // XML 处理失败返回非 0，触发微信重推（最多 15 次）。
    return httpResponse(XML_FAILURE, 'text/xml', 500);
  }
};
