const assert = require('node:assert/strict');
const path = require('node:path');
const { afterEach, beforeEach, test } = require('node:test');
const { NextRequest } = require('next/server');
const { requireTs } = require('./support/load-ts.cjs');
const { OpenApiContract } = require('./support/openapi-contract.cjs');
const { POST } = requireTs('src/app/api/auth/refresh/route.ts');

// The Login front renews the shared session for every front, at the authentication API:
// `POST /api/v1/sessions/refresh` answers the access JWT in `Authorization` and the rotated refresh token in the body.
const contract = OpenApiContract.load(path.join(__dirname, '..', 'contracts', 'openapi.json'));
const fronts = { LOGIN_FRONT_URL:'login', DASHBOARD_FRONT_URL:'dashboard', PROJECT_FRONT_URL:'projects', CALENDAR_FRONT_URL:'calendar', MESSAGE_FRONT_URL:'messages', ELEARNING_FRONT_URL:'formation', SETTINGS_FRONT_URL:'settings', ADMINISTRATION_FRONT_URL:'administration' };
const saved = Object.fromEntries([...Object.keys(fronts),'COOKIE_DOMAIN','NODE_ENV','AUTH_API_URL'].map(k=>[k,process.env[k]]));
const realFetch=global.fetch;
let token=0;
beforeEach(()=>{ for(const [k,v] of Object.entries(fronts)) process.env[k]=`https://${v}.dev.mairie360-eip.fr/`;process.env.COOKIE_DOMAIN='.dev.mairie360-eip.fr';process.env.NODE_ENV='production';process.env.AUTH_API_URL='https://auth.example.test';token++; });
afterEach(()=>{ global.fetch=realFetch;for(const [k,v] of Object.entries(saved))v===undefined?delete process.env[k]:process.env[k]=v; });
const request = (origin='https://login.dev.mairie360-eip.fr',headers={})=>new NextRequest('https://login.dev.mairie360-eip.fr/api/auth/refresh',{method:'POST',headers:{Origin:origin,'Sec-Fetch-Site':'same-site','Content-Type':'application/json',Cookie:`refreshToken=disposable-old-${token}`,...headers},body:'{}'});
const renewed=()=>{ const body={refresh_token:`disposable-new-${token}`};assert.deepEqual(contract.validate(contract.schema('RefreshResponseView'),body),[]);return Response.json(body,{headers:{Authorization:`Bearer disposable-access-${token}`}}); };

test('MAIR-1238 all eight configured frontend origins share one concurrent rotation at the authentication API',async()=>{
 let calls=0;global.fetch=async(url,init)=>{calls++;assert.equal(url,'https://auth.example.test/api/v1/sessions/refresh');assert.equal(init.method,'POST');assert.equal(new Headers(init.headers).get('authorization'),null);assert.equal(new Headers(init.headers).get('cookie'),null);assert.deepEqual(JSON.parse(init.body),{refresh_token:`disposable-old-${token}`});assert.deepEqual(contract.validate(contract.schema('RefreshRequestView'),JSON.parse(init.body)),[]);return renewed();};
 const responses=await Promise.all(Object.values(fronts).map(front=>POST(request(`https://${front}.dev.mairie360-eip.fr`))));assert.equal(calls,1);
 for(const r of responses){assert.equal(r.status,200);assert.deepEqual(await r.json(),{message:'Session renouvelée.'});assert.equal(r.cookies.get('accessToken').value,`disposable-access-${token}`);assert.equal(r.cookies.get('accessToken').path,'/');assert.equal(r.cookies.get('refreshToken').value,`disposable-new-${token}`);assert.equal(r.cookies.get('refreshToken').path,'/api');assert.equal(r.cookies.get('refreshToken').maxAge,2592000);assert.equal(r.cookies.get('refreshToken').secure,true);assert.equal(r.cookies.get('refreshToken').domain,'.dev.mairie360-eip.fr');}
});

test('foreign, absent and cross-site origins cannot invoke the shared owner',async()=>{
 let calls=0;global.fetch=async()=>{calls++;return renewed();};
 for(const [origin,headers] of [['https://foreign.example.test',{}],['',{}],['https://login.dev.mairie360-eip.fr',{'Sec-Fetch-Site':'cross-site'}]]){const r=await POST(request(origin,headers));assert.equal(r.status,403);assert.equal(r.headers.get('set-cookie'),null);}assert.equal(calls,0);
});

test('simple form media cannot invoke renewal even from a known origin',async()=>{
 let calls=0;global.fetch=async()=>{calls++;return renewed();};const r=await POST(request(undefined,{'Content-Type':'text/plain'}));assert.equal(r.status,415);assert.equal(calls,0);
});

for(const status of [401,409,429,503]) test(`MAIR-1238 a plain-text ${status} of the refresh does not create a session`,async()=>{
 global.fetch=async()=>new Response('Disposable refusal',{status,headers:{'Content-Type':'text/plain'}});const r=await POST(request());assert.equal(r.status,status);assert.equal(r.headers.get('set-cookie'),null);
});

test('MAIR-1238 a renewal without the Authorization header or without a new refresh token remains a 502',async()=>{
 global.fetch=async()=>Response.json({refresh_token:`disposable-new-${token}`});let r=await POST(request());assert.equal(r.status,502);assert.equal(r.headers.get('set-cookie'),null);
 token++;global.fetch=async()=>Response.json({},{headers:{Authorization:'Bearer disposable-access'}});r=await POST(request());assert.equal(r.status,502);assert.equal(r.headers.get('set-cookie'),null);
 token++;global.fetch=async()=>Response.json({refresh_token:`disposable-old-${token}`},{headers:{Authorization:'Bearer disposable-access'}});r=await POST(request());assert.equal(r.status,502);assert.equal(r.headers.get('set-cookie'),null);
});
