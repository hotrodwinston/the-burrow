import { createApp } from './app.ts';
import { applyStoredSettings } from './integrations.ts';
import { applyKeeperPassword } from './seed.ts';
import { installShutdownGuard } from './lib/shutdown.ts';
import { startModules } from './modules/index.ts';
import { requestTimeoutSeconds } from './lib/request-timeout.ts';

const PORT = Number(process.env.BURROW_PORT ?? process.env.PORT ?? 7780);
const TRUST = process.env.BURROW_TRUST_PROXY === '1';

/**
 * Bind the LAN, with no direct port forward (ISC-65).
 *
 * An optional cloudflared tunnel may stand in front; trusted proxy mode carries
 * its public door with Secure cookies (ISC-261), the host gate (ISC-266), and
 * the panel gate (ISC-267).
 */
const HOST = process.env.BURROW_HOST ?? '0.0.0.0';

const { db, fetch } = createApp();

// Settings saved in the UI win over .env, and are applied before any module
// (or route) reads a provider endpoint for the first time.
applyStoredSettings(db);

// A compose stack that cannot open `initial-credentials.txt` arms its own
// default login here. Unset, this is a no-op and the seeded passwords stand.
const keeper = await applyKeeperPassword(db);
if (keeper) console.log(`The default sign-in from BURROW_KEEPER_PASSWORD is armed for ${keeper}.`);

// The one place background lanes come alive. `createApp` stays inert on
// purpose, so tests, drills and scripts never acquire a ticking timer.
startModules(db);
installShutdownGuard(db);

const server = Bun.serve({
  port: PORT,
  hostname: HOST,
  maxRequestBodySize: 32 * 1024 * 1024,
  async fetch(req, srv) {
    const socketIp = srv.requestIP(req)?.address ?? '127.0.0.1';
    const cf = req.headers.get('cf-connecting-ip');
    const ip = TRUST && cf ? cf : socketIp;
    const secure = TRUST && req.headers.get('x-forwarded-proto') === 'https';
    // Bun drops quiet requests after 10 seconds; bounded provider/probe waits need more time.
    const quietFor = requestTimeoutSeconds(req.method, new URL(req.url).pathname);
    if (quietFor !== null) srv.timeout(req, quietFor);
    return fetch(req, ip, secure);
  },
});

console.log(`The Burrow is open at http://${server.hostname}:${server.port}`);
