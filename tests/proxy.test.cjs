const assert = require('node:assert/strict');
const { test, afterEach } = require('node:test');
const { NextRequest } = require('next/server');
const { requireTs } = require('./support/load-ts.cjs');
const { proxyAuthApiRequest } = requireTs('src/lib/auth-api-proxy.ts');
const originalFetch = global.fetch;
const saved = Object.fromEntries(['AUTH_API_URL','LOGIN_FRONT_URL','TRUST_INGRESS_IP_HEADERS'].map(k=>[k,process.env[k]]));
afterEach(() => {
  global.fetch = originalFetch;
  for (const [key,value] of Object.entries(saved)) value === undefined ? delete process.env[key] : process.env[key] = value;
});
const call = (request, path) => {
  process.env.AUTH_API_URL = 'http://auth.example';
  return proxyAuthApiRequest(request, { params: Promise.resolve({ path: path.split('/').filter(Boolean) }) });
};

test('proxy preserves query, data and status with the shared cookie authoritative', async () => {
  let called;
  global.fetch = async (url,init) => { called={url:String(url),init}; return Response.json({id:'42',value:null},{status:201}); };
  const response=await call(new NextRequest('http://localhost/health?q=a%26b',{headers:{cookie:'accessToken=test-session',Authorization:'Bearer stale-session'}}),'/health');
  assert.equal(response.status,201); assert.deepEqual(await response.json(),{id:'42',value:null});
  assert.equal(new URL(called.url).search,'?q=a%26b'); assert.equal(called.init.headers.get('Authorization'),'Bearer test-session');
  assert.equal(called.init.headers.get('cookie'),null); assert.equal(called.init.redirect,'manual');
});
test('forged IP headers stay stripped unless the ingress is explicitly trusted', async () => {
  delete process.env.TRUST_INGRESS_IP_HEADERS;let headers;
  global.fetch=async(_url,options)=>{headers=options.headers;return Response.json({ok:true});};
  const request=new NextRequest('http://localhost/health',{headers:{'X-Forwarded-For':'198.51.100.20','X-Real-IP':'198.51.100.20'}});
  await call(request,'/health');assert.equal(headers.get('x-forwarded-for'),null);assert.equal(headers.get('x-real-ip'),null);
  process.env.TRUST_INGRESS_IP_HEADERS='true';await call(request,'/health');
  assert.equal(headers.get('x-forwarded-for'),'198.51.100.20');assert.equal(headers.get('x-real-ip'),'198.51.100.20');
});
test('unknown paths and methods are rejected before network', async () => {
  global.fetch=async()=>{throw new Error('must not be called');};
  assert.equal((await call(new NextRequest('http://localhost/unknown'),'/unknown')).status,404);
  const wrong=await call(new NextRequest('http://localhost/health',{method:'DELETE'}),'/health');assert.equal(wrong.status,405);assert.match(wrong.headers.get('Allow'),/GET/);
});
test('ordinary upstream errors cannot overwrite the browser session cookies', async () => {
  global.fetch=async()=>new Response('Not ready: redis',{status:503,headers:{'Set-Cookie':'accessToken=; Max-Age=0; Path=/; HttpOnly'}});
  const result=await call(new NextRequest('http://localhost/ready'),'/ready');
  assert.equal(result.status,503);assert.equal(await result.text(),'Not ready: redis');assert.equal(result.headers.get('Set-Cookie'),null);
});
test('an unavailable API remains a controlled error', async () => {
  global.fetch=async()=>{throw new Error('connection refused');};
  const result=await call(new NextRequest('http://localhost/health'),'/health');assert.equal(result.status,502);assert.equal(result.headers.get('Cache-Control'),'no-store');
});

// The authentication API answers the tokens in a header and a body: a route that opens, renews or ends a session
// must only be reached through the `src/app/api/` handlers, which keep them in HttpOnly cookies.
test('MAIR-1238 the catch-all relays the probes only, never a route that hands out tokens', async () => {
  global.fetch=async()=>{throw new Error('must not be called');};
  const contract=require('../contracts/openapi.json');
  const { relayedPaths }=requireTs('src/lib/relayed-paths.ts');
  assert.deepEqual(Object.keys(relayedPaths).sort(),['/health','/ready']);
  for (const [template,operations] of Object.entries(contract.paths)) {
    if (template in relayedPaths) continue;
    for (const method of Object.keys(operations)) {
      const path=template.replace(/\{[^}]+\}/g,'1');
      const response=await call(new NextRequest('http://localhost'+path,{method:method.toUpperCase(),headers:{'Sec-Fetch-Site':'same-origin','Content-Type':'application/json',cookie:'accessToken=test-session; refreshToken=test-refresh'},...(method==='get'?{}:{body:'{}'})}),path);
      assert.equal(response.status,404,`${method} ${template}`);
    }
  }
});
test('MAIR-1238 the business routes the former BFF relayed are gone', async () => {
  global.fetch=async()=>{throw new Error('must not be called');};
  for (const path of ['/me','/session/me','/check_apis','/auth/login','/auth/refresh','/admin/roles','/user/me/passkeys']) {
    assert.equal((await call(new NextRequest('http://localhost'+path,{headers:{cookie:'accessToken=test-session'}}),path)).status,404,path);
  }
});
