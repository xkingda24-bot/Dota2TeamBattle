const { createHmac, randomBytes } = require('crypto');
const { request } = require('https');
const { isIP } = require('net');

const DUPLICATE_PAYMENT = 268490004;
const INSUFFICIENT_BALANCE = 268490006;

function coinSettings() {
  const { ELEVEN_CUP_APP_ID: appId = 'wx03bf04850754d520', ELEVEN_CUP_APP_SECRET: appSecret,
    ELEVEN_CUP_OFFER_ID: offerId, ELEVEN_CUP_APP_KEY: appKey } = process.env;
  if (!appId || !appSecret || !offerId || !appKey) return null;
  return { appId, appSecret, offerId, appKey };
}

function clientIp(context) {
  return [context.CLIENTIP, context.CLIENTIPV6, process.env.WX_CLIENTIP, process.env.WX_CLIENTIPV6,
    process.env.TCB_SOURCE_IP].find((ip) => typeof ip === 'string' && isIP(ip)) || '';
}

function hash(key, body) {
  return createHmac('sha256', key).update(body, 'utf8').digest('hex');
}

function paySignature(appKey, path, body) {
  return hash(appKey, path + '&' + body);
}

function buildRecharge({ offerId, appKey, sessionKey }, quantity) {
  const signData = JSON.stringify({
    offerId,
    buyQuantity: quantity,
    env: 0,
    currencyType: 'CNY',
    outTradeNo: 'EC' + randomBytes(15).toString('hex'),
  });
  return {
    signData,
    paySig: paySignature(appKey, 'requestVirtualPayment', signData),
    signature: hash(sessionKey, signData),
    mode: 'short_series_coin',
  };
}

function wxRequest(path, query, body) {
  const url = new URL(path, 'https://api.weixin.qq.com');
  url.search = new URLSearchParams(query).toString();
  const options = body === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
  };
  return new Promise((resolve, reject) => {
    const failed = () => reject(new Error('微信接口暂时不可用'));
    const req = request(url, options, (res) => {
      res.setEncoding('utf8');
      res.on('error', failed);
      res.on('aborted', failed);
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) return failed();
        try {
          resolve(JSON.parse(data));
        } catch (_) {
          failed();
        }
      });
    });
    req.setTimeout(4500, () => req.destroy());
    req.on('error', failed);
    req.end(body);
  });
}

function checkResult(result) {
  if (result && (result.errcode === undefined || Number(result.errcode) === 0)) return;
  const error = new Error('微信支付接口返回错误');
  error.wechatCode = result && Number(result.errcode);
  throw error;
}

function createCoinClient(config, fetch = wxRequest) {
  let token;
  let refreshingToken;

  async function getToken() {
    if (token && token.expiresAt > Date.now()) return token.value;
    if (!refreshingToken) {
      const body = JSON.stringify({ grant_type: 'client_credential', appid: config.appId, secret: config.appSecret });
      refreshingToken = fetch('/cgi-bin/stable_token', {}, body).then((result) => {
        checkResult(result);
        if (!result.access_token || !(result.expires_in > 0)) throw new Error('微信令牌无效');
        token = { value: result.access_token, expiresAt: Date.now() + (result.expires_in - 60) * 1000 };
        return token.value;
      }).finally(() => { refreshingToken = null; });
    }
    return refreshingToken;
  }

  async function payRequest(path, payload, sessionKey) {
    const body = JSON.stringify(payload);
    const send = (accessToken) => fetch(path, {
      access_token: accessToken,
      signature: hash(sessionKey, body),
      pay_sig: paySignature(config.appKey, path, body),
    }, body);
    const accessToken = await getToken();
    let result = await send(accessToken);
    if (result && [40001, 40014, 42001].includes(Number(result.errcode))) {
      if (token && token.value === accessToken) token = null;
      result = await send(await getToken());
    }
    return result;
  }

  return {
    async getSessionKey(code, openid) {
      const result = await fetch('/sns/jscode2session', {
        appid: config.appId, secret: config.appSecret, js_code: code, grant_type: 'authorization_code',
      });
      checkResult(result);
      if (result.openid !== openid || !result.session_key) throw new Error('微信登录身份核验失败');
      return result.session_key;
    },

    async getBalance(openid, sessionKey, ip) {
      if (!ip) throw new Error('无法获取微信当前网络地址');
      const result = await payRequest('/xpay/query_user_balance', { openid, env: 0, user_ip: ip }, sessionKey);
      checkResult(result);
      if (!Number.isSafeInteger(result.balance) || result.balance < 0) throw new Error('微信返回的刀币余额无效');
      return result.balance;
    },

    async spend({ openid, orderId, quantity, remark = '支持十一杯联赛' }, sessionKey) {
      const payload = { openid, env: 0, amount: quantity, order_id: orderId, remark };
      const result = await payRequest('/xpay/currency_pay', payload, sessionKey);
      if (result && Number(result.errcode) === DUPLICATE_PAYMENT) return;
      checkResult(result);
      if (result.order_id !== orderId) throw new Error('微信扣减单号不符');
    },

    // 查询现金充值单（/xpay/query_order）。order_type 7 为苹果 iOS 支付，其余为微信支付等。
    async queryOrder({ openid, outTradeNo }, sessionKey) {
      const result = await payRequest('/xpay/query_order', { openid, env: 0, order_id: outTradeNo }, sessionKey);
      checkResult(result);
      const order = result.order;
      if (!order || order.order_id !== outTradeNo) throw new Error('微信订单查询结果不符');
      return order;
    },
  };
}

module.exports = { INSUFFICIENT_BALANCE, coinSettings, clientIp, buildRecharge, createCoinClient, paySignature };
