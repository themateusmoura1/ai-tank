// Everything a running tank does, shared by the local server (server.js) and the Cloudflare version (worker.js):
// waking the fish, spawning, payments. It speaks standard Request/Response, and keeps state through load/persist.
import { newTank, spawn, step, view, publicState, fishStory, alive, dropFood, RULES } from './core.js';
import { createCheckout, getSession, verifyWebhook } from './pay.js';

// read settings from process.env (Node) or the Worker's env
export function configFrom(env, defaults = {}) {
  const e = { ...defaults, ...Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v !== '')) };
  const brain = e.BRAIN || (e.ANTHROPIC_API_KEY ? 'api' : 'fake');
  let payment = e.STRIPE_SECRET_KEY ? 'stripe' : e.MOCK_PAY === '1' ? 'mock' : e.FREE_SPAWN === '1' ? 'free' : 'closed';
  let closedWhy = payment === 'closed' ? 'no payment method is set up' : '';
  // never take real money for scripted stand-in fish
  if (payment === 'stripe' && brain === 'fake' && e.ALLOW_FAKE_PAID !== '1') { payment = 'closed'; closedWhy = 'Stripe is set up but the fish are stand-ins (no ANTHROPIC_API_KEY)'; }
  return {
    brain, payment, closedWhy,
    tick: Number(e.TICK || 20) * 1000,
    wild: Number(e.WILD || 0),
    priceCents: Number(e.PRICE_CENTS || 500),
    currency: String(e.CURRENCY || 'eur').toLowerCase(),
    paidWakes: Number(e.PAID_WAKES || 1000),
    publicUrl: String(e.PUBLIC_URL || '').replace(/\/+$/, ''),
    stripeKey: e.STRIPE_SECRET_KEY || '',
    webhookSecret: e.STRIPE_WEBHOOK_SECRET || '',
  };
}

export const BUILD = 5;   // bump on each release, to see which code a running tank has
const hex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');
const json = (code, obj) => new Response(JSON.stringify(obj), { status: code, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const cleanId = (s) => String(s || '').replace(/[^a-zA-Z0-9_]/g, '').slice(0, 200);
const withTimeout = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r({ reply: null, cost: 0, timeout: true }), ms))]);

export class TankHost {
  constructor({ cfg, think, load, persist, onUpdate = () => {}, logWake = () => {}, log = console.log }) {
    Object.assign(this, { cfg, think, load, persist, onUpdate, logWake, log });
    this.busy = false;
  }

  async init() {
    this.tank = (await this.load()) || newTank(Date.now());
    if (!this.tank.pellets.length) dropFood(this.tank);
    this.tank.sessions ||= {};   // payment session id -> { id, key } of the fish it bought
    this.tank.mockPaid ||= {};
    this.nextWakeAt = Date.now() + this.cfg.tick;
    if (this.cfg.payment === 'closed') this.log(`spawning is closed: ${this.cfg.closedWhy}`);
    return this;
  }

  save() { return this.persist(this.tank); }

  snapshot() {
    const c = this.cfg;
    return { ...publicState(this.tank), build: BUILD, nextWakeAt: this.nextWakeAt, tick: c.tick, brain: c.brain, payment: c.payment, freeSpawn: c.payment === 'free', price: c.priceCents, currency: c.currency };
  }

  async wake() {
    if (this.busy) return;
    this.busy = true;
    try {
      const t = this.tank;
      while (alive(t).filter((f) => !f.owner).length < this.cfg.wild) spawn(t, { maxWakes: RULES.maxWakes });
      const fish = alive(t);
      if (fish.length) {
        const answers = await Promise.all(fish.map((f) => withTimeout(this.think(view(t, f)).catch((e) => ({ reply: null, cost: 0, error: String(e.message || e) })), 45000)));
        const replies = new Map();
        let spent = 0;
        fish.forEach((f, i) => { const a = answers[i]; replies.set(f.id, a.reply); f.cost = (f.cost || 0) + (a.cost || 0); spent += a.cost || 0; if (a.error) this.log(`${f.id}: ${a.error}`); });
        t.spent = (t.spent || 0) + spent;
        const w = t.wake;
        step(t, replies);
        this.logWake({ w, at: Date.now(), fish: fish.map((f, i) => ({ id: f.id, name: f.name, food: f.food, reply: answers[i].raw ?? answers[i].reply, cost: answers[i].cost, error: answers[i].error, timeout: answers[i].timeout, refused: answers[i].refused })) });
        this.log(`wake ${w}: ${fish.length} fish, ${alive(t).length} alive after, ${t.pellets.length} pellets, spent $${(t.spent || 0).toFixed(4)} in all`);
      }
      this.nextWakeAt = Date.now() + this.cfg.tick;
      await this.save();
      this.onUpdate(this.snapshot());
    } finally { this.busy = false; }
  }

  // a paid session gets exactly one fish, however many times we hear about it (webhook, return page, reloads)
  async fishForSession(sessionId) {
    const t = this.tank;
    if (t.sessions[sessionId]) return t.sessions[sessionId];
    const key = hex(12);
    const f = spawn(t, { owner: key, paid: true, maxWakes: this.cfg.paidWakes });
    t.sessions[sessionId] = { id: f.id, key };
    await this.save();
    this.onUpdate(this.snapshot());
    this.log(`paid fish ${f.id} for session ${sessionId.slice(0, 18)}...`);
    return t.sessions[sessionId];
  }

  priceLabel() { return new Intl.NumberFormat('en', { style: 'currency', currency: this.cfg.currency.toUpperCase() }).format(this.cfg.priceCents / 100); }

  // returns a Response for the tank's own routes, or null for anything else (static files, live stream)
  async handle(req) {
    const url = new URL(req.url);
    const p = url.pathname, c = this.cfg, t = this.tank;
    if (p === '/api/state') return json(200, this.snapshot());
    if (p.startsWith('/api/fish/')) {
      const s = fishStory(t, decodeURIComponent(p.slice(10)));
      return s ? json(200, s) : json(404, { error: 'no such fish' });
    }
    if (p === '/api/spawn' && req.method === 'POST') {
      if (c.payment !== 'free') return json(402, { error: 'spawning needs a payment' });
      if (alive(t).length >= RULES.maxFish) return json(409, { error: 'the tank is full' });
      const key = hex(12);
      const f = spawn(t, { owner: key, paid: false });
      await this.save();
      this.onUpdate(this.snapshot());
      return json(200, { id: f.id, key });
    }
    if (p === '/api/checkout' && req.method === 'POST') {
      if (c.payment === 'free') return json(400, { error: 'spawning is free here' });
      if (c.payment === 'closed') return json(503, { error: 'new creatures are not on sale yet' });
      if (alive(t).length >= RULES.maxFish) return json(409, { error: 'the tank is full right now' });
      if (c.payment === 'mock') return json(200, { url: `/mock-pay?session=mock_${hex(10)}` });
      try {
        const s = await createCheckout(c.stripeKey, { origin: c.publicUrl || url.origin, cents: c.priceCents, currency: c.currency });
        return json(200, { url: s.url });
      } catch (e) { this.log('checkout: ' + e.message); return json(502, { error: 'could not start the payment' }); }
    }
    if (p === '/api/claim') {
      const sid = cleanId(url.searchParams.get('session'));
      if (!sid) return json(400, { error: 'no session' });
      if (t.sessions[sid]) return json(200, t.sessions[sid]);
      if (c.payment === 'mock') return t.mockPaid[sid] ? json(200, await this.fishForSession(sid)) : json(402, { error: 'not paid' });
      if (c.payment !== 'stripe') return json(400, { error: 'no payments here' });
      try {
        const s = await getSession(c.stripeKey, sid);
        return s.payment_status === 'paid' ? json(200, await this.fishForSession(sid)) : json(402, { error: 'not paid yet' });
      } catch { return json(404, { error: 'no such payment' }); }
    }
    if (p === '/api/stripe-webhook' && req.method === 'POST') {
      const raw = await req.text();
      if (!(await verifyWebhook(raw, req.headers.get('stripe-signature'), c.webhookSecret))) return json(400, { error: 'bad signature' });
      const ev = JSON.parse(raw);
      const s = ev.data?.object;
      if ((ev.type === 'checkout.session.completed' || ev.type === 'checkout.session.async_payment_succeeded') && s?.payment_status === 'paid') await this.fishForSession(s.id);
      return json(200, { received: true });
    }
    if (p === '/mock-pay' && c.payment === 'mock') {
      return new Response(mockPage(cleanId(url.searchParams.get('session')), this.priceLabel()), { headers: { 'content-type': 'text/html; charset=utf-8' } });
    }
    if (p === '/api/mock-pay' && req.method === 'POST' && c.payment === 'mock') {
      const sid = cleanId(new URLSearchParams(await req.text()).get('session'));
      if (!sid.startsWith('mock_')) return json(400, { error: 'bad session' });
      t.mockPaid[sid] = Date.now();
      for (const [k, v] of Object.entries(t.mockPaid)) if (Date.now() - v > 864e5) delete t.mockPaid[k];
      await this.save();
      return new Response(null, { status: 303, headers: { location: `/?paid=${sid}` } });
    }
    return null;
  }
}

function mockPage(sid, price) {
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Test payment</title>
<body style="font:16px system-ui,sans-serif;background:#031a24;color:#e8f6f4;display:grid;place-items:center;min-height:100vh;margin:0;padding:16px">
<form method="post" action="/api/mock-pay" style="max-width:340px;width:100%;text-align:center">
<h2 style="font-weight:600">Test payment</h2><p style="color:#9cc2c2">This stands in for Stripe while testing. No money moves.</p>
<p style="font-size:30px;margin:18px 0">${price}</p>
<input type="hidden" name="session" value="${sid}">
<button style="font:inherit;font-weight:600;padding:14px 24px;border:0;border-radius:12px;background:#8ff0dc;color:#04252d;width:100%">Pay (test)</button>
<p><a href="/?cancelled=1" style="color:#9cc2c2">Cancel</a></p></form>`;
}
