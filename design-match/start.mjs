// MAIR-1389: `server.start` of the comparison plan (design-match.json). Starts the simulated authentication API on
// 4011 and the production build of the front on 5000, pointed at it: the standalone server of `npm run build`, with
// its static files next to it as in the Dockerfile (`next start` serves the stylesheets of a standalone build as
// text, which the browser refuses). The engine waits for http://127.0.0.1:4011/__design-match/ready, which answers
// once the front answers.
//
//   npm run build && node design-match/start.mjs

import { spawn } from 'node:child_process';
import { get } from 'node:http';
import { cpSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { startMockAuthApi } from './mock-auth-api.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const FRONT = 'http://127.0.0.1:5000';

// A loopback probe of the local build (node:http: the front only listens on 127.0.0.1, no TLS involved).
const frontReady = () =>
  new Promise(resolve => {
    const request = get(`${FRONT}/`, { timeout: 2000 }, response => {
      response.resume();
      resolve(response.statusCode < 500);
    });
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve(false));
  });

const api = await startMockAuthApi({ frontReady, log: line => console.log(`[mock-auth-api] ${line}`) });
console.log(`[mock-auth-api] ${api.url}`);

const standalone = join(root, '.next', 'standalone');
if (!existsSync(join(standalone, 'server.js'))) throw new Error('run `npm run build` first: .next/standalone/server.js is missing');
cpSync(join(root, '.next', 'static'), join(standalone, '.next', 'static'), { recursive: true });
cpSync(join(root, 'public'), join(standalone, 'public'), { recursive: true });

const front = spawn(process.execPath, ['server.js'], {
  cwd: standalone,
  stdio: 'inherit',
  env: {
    ...process.env,
    NODE_ENV: 'production',
    HOSTNAME: '127.0.0.1',
    PORT: '5000',
    AUTH_API_URL: api.url,
    // The browser of the engine reaches the front as 127.0.0.1: the same-origin guards and the cookie domain follow.
    LOGIN_FRONT_URL: FRONT,
    COOKIE_DOMAIN: '127.0.0.1',
    // Reserved destination after a sign-in: the comparison never completes one.
    DASHBOARD_FRONT_URL: 'http://dashboard.invalid/',
    // MAIR-1463: the comparison shows every feature, like the other local and test stacks.
    FEATURE_FLAGS: '*',
    TZ: process.env.TZ ?? 'Europe/Paris',
  },
});

const stop = async code => { front.kill('SIGTERM'); await api.close(); process.exit(code); };
front.on('exit', code => { console.error(`[design-match] the front stopped (${code})`); api.close().then(() => process.exit(code ?? 1)); });
process.on('SIGTERM', () => stop(0));
process.on('SIGINT', () => stop(0));
