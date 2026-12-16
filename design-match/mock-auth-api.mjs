// MAIR-1389: simulated authentication API of the version comparison (mairie360/CICD actions/design-match). The
// Login front has no BFF: its server calls the authentication API, which this server stands for, under the scenario
// the engine asks for before each frame. No dependency: node and contracts/openapi.json only.
//
//   POST /__design-match/scenario {"scenario": "<name>"}   serve that scenario until the next one
//   GET  /__design-match/ready                             200 once the front answers (plan server.ready)

import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { createSampler, matchTemplate } from './contract-sample.mjs';
import { scenarios } from './dataset.mjs';

const contract = JSON.parse(readFileSync(fileURLToPath(new URL('../contracts/openapi.json', import.meta.url)), 'utf8'));
const sampler = createSampler(contract);

/** The answer of `method path` under `scenario`: { status, body?, text? }. */
export function answerFor(scenarioName, method, pathname) {
  const scenario = scenarios[scenarioName];
  if (!scenario) return { status: 400, text: `Unknown scenario ${scenarioName}` };
  const template = matchTemplate(contract, method, pathname);
  if (!template) return { status: 404, text: 'Not found' };
  const key = `${method.toUpperCase()} ${template}`;
  const listed = scenario.answers?.[key] ?? scenarios.default.answers[key];
  if (listed) return listed;
  const body = sampler.answer(method, template);
  if (body !== undefined) return { status: 200, body };
  // The probes answer plain text; a write without a JSON body answers nothing.
  return method.toUpperCase() === 'GET' ? { status: 200, text: 'OK' } : { status: 204 };
}

function send(response, { status, body, text }) {
  if (body !== undefined) {
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    response.end(JSON.stringify(body));
  } else if (text !== undefined) {
    response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
    response.end(text);
  } else {
    response.writeHead(status);
    response.end();
  }
}

/** Starts the simulated authentication API; `frontReady()` tells whether the front answers. */
export function startMockAuthApi({ port = 4011, host = '127.0.0.1', frontReady = async () => true, log = () => {} } = {}) {
  let current = 'default';
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://mock.invalid');
    let raw = '';
    request.on('data', chunk => { raw += chunk; });
    request.on('end', () => {
      if (url.pathname === '/__design-match/scenario' && request.method === 'POST') {
        const name = (() => { try { return JSON.parse(raw).scenario; } catch { return undefined; } })();
        if (!scenarios[name]) { send(response, { status: 400, text: `unknown scenario ${name}` }); return; }
        current = name;
        log(`scenario ${name}`);
        send(response, { status: 204 });
        return;
      }
      if (url.pathname === '/__design-match/ready') {
        frontReady().then(ok => send(response, { status: ok ? 200 : 503, body: { ready: ok } }), () => send(response, { status: 503, body: { ready: false } }));
        return;
      }
      send(response, answerFor(current, request.method, url.pathname));
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve({ url: `http://${host}:${server.address().port}`, close: () => new Promise(done => { server.closeAllConnections?.(); server.close(done); }) }));
  });
}
