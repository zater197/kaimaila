/* 服务端第三方登录适配器的本地安全回归测试。 */
'use strict';

const assert = require('assert');

process.env.KM_WECHAT_APP_ID = 'wx-test-app';
process.env.KM_WECHAT_APP_SECRET = 'wx-test-secret';
process.env.KM_WECHAT_REDIRECT_URI = 'kaimaila://oauth/callback';
process.env.KM_QQ_APP_ID = 'qq-test-app';
process.env.KM_QQ_APP_SECRET = 'qq-test-secret';
process.env.KM_QQ_REDIRECT_URI = 'kaimaila://oauth/callback';

const Provider = require('./provider_adapter');

function response(body, ok = true) {
  return { ok, text: async () => body };
}

async function main() {
  const challenge = Provider.begin({ provider: 'wechat', client: 'android', now: 1000 });
  assert.equal(challenge.provider, 'wechat_openid');
  assert.ok(challenge.authorizationUrl.includes('appid=wx-test-app'));
  assert.ok(challenge.authorizationUrl.includes('state='));
  assert.equal(Provider._pending.size, 1);
  assert.ok(!JSON.stringify([...Provider._pending.values()]).includes('wx-test-secret'));

  const verified = await Provider.complete({
    provider: 'wechat_openid', state: challenge.state, code: 'wechat-code', now: 1200,
    fetchImpl: async url => {
      assert.ok(url.includes('secret=wx-test-secret'));
      assert.ok(url.includes('code=wechat-code'));
      return response(JSON.stringify({ access_token: 'never-returned', unionid: 'wx-union-1' }));
    },
  });
  assert.deepEqual(verified, { provider: 'wechat_openid', subject: 'wx-union-1' });
  await assert.rejects(
    Provider.complete({ provider: 'wechat', state: challenge.state, code: 'replay', now: 1300,
      fetchImpl: async () => response('{}') }),
    e => e && e.code === 'oauth_state_invalid',
  );

  const qq = Provider.begin({ provider: 'qq', now: 2000 });
  let calls = 0;
  const qqVerified = await Provider.complete({
    provider: 'qq_unionid', state: qq.state, code: 'qq-code', now: 2100,
    fetchImpl: async url => {
      calls += 1;
      if (calls === 1) {
        assert.ok(url.includes('client_secret=qq-test-secret'));
        return response('access_token=qq-access&expires_in=777');
      }
      assert.ok(url.includes('access_token=qq-access'));
      return response('callback( {"openid":"qq-open-1"} );');
    },
  });
  assert.deepEqual(qqVerified, { provider: 'qq_unionid', subject: 'qq-open-1' });

  delete process.env.KM_QQ_APP_ID;
  await assert.rejects(
    Promise.resolve().then(() => Provider.begin({ provider: 'qq' })),
    e => e && e.code === 'provider_not_configured',
  );
  console.log('Provider adapter tests: 7/7 passed');
}

main().catch(error => {
  console.error(error && error.stack || error);
  process.exitCode = 1;
});
