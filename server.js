// The tank on your own computer: npm start, then open http://localhost:8787
// Settings come from .env (see .env.example). Locally the spawn button is free unless you set up payments.
// The hosted version is worker.js; both run the same tank through host.js.
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, existsSync, mkdirSync, appendFileSync, renameSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TankHost, configFrom } from './host.js';
import { makeBrain } from './brain.js';

const here = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);
const DATA = process.env.DATA || join(here, 'data');
const STATE = join(DATA, 'tank.json'), LOG = join(DATA, 'wakes.jsonl');
mkdirSync(DATA, { recursive: true });

const cfg = configFrom(process.env, { FREE_SPAWN: '1' });
if (cfg.stripeKey.startsWith('sk_live_')) console.warn('Stripe is LIVE: real money will be taken.');
if (cfg.payment === 'stripe' && !cfg.webhookSecret) console.warn('No STRIPE_WEBHOOK_SECRET: fish will only arrive when the buyer returns to the page.');

const watchers = new Set();
const host = await new TankHost({
  cfg,
  think: makeBrain(cfg.brain),
  load: () => (existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : null),
  persist: (tank) => { writeFileSync(STATE + '.tmp', JSON.stringify(tank)); renameSync(STATE + '.tmp', STATE); },
  onUpdate: (snap) => { const msg = `event: wake\ndata: ${JSON.stringify(snap)}\n\n`; for (const res of watchers) res.write(msg); },
  logWake: (row) => appendFileSync(LOG, JSON.stringify(row) + '\n'),
}).init();
setInterval(() => { if (Date.now() >= host.nextWakeAt) host.wake(); }, 500);

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname === '/api/events') {   // live updates (the hosted version uses polling instead)
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(`event: wake\ndata: ${JSON.stringify(host.snapshot())}\n\n`);
      watchers.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 20000);
      req.on('close', () => { clearInterval(ping); watchers.delete(res); });
      return;
    }
    let body;
    if (req.method === 'POST') { body = ''; for await (const d of req) { body += d; if (body.length > 1e6) return req.destroy(); } }
    const r = await host.handle(new Request(url, { method: req.method, headers: req.headers, body }));
    if (r) {
      res.writeHead(r.status, Object.fromEntries(r.headers));
      return res.end(Buffer.from(await r.arrayBuffer()));
    }
    const file = join(here, 'public', url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, ''));
    if (!file.startsWith(join(here, 'public')) || !existsSync(file)) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(readFileSync(file));
  } catch (e) {
    console.error(e);
    if (!res.headersSent) { res.writeHead(500); res.end('something went wrong'); }
  }
}).listen(PORT, () => console.log(`tank on http://localhost:${PORT} (brain: ${cfg.brain}, payment: ${cfg.payment}, a wake every ${cfg.tick / 1000}s)`));
