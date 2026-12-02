// The hosted tank on Cloudflare: one Durable Object holds the tank and wakes it with an alarm.
// The page (public/) is served as static assets; /api/* and /mock-pay go to the tank.
// Secrets (set with `wrangler secret put`): ANTHROPIC_API_KEY, STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET
// Settings (vars in wrangler.jsonc): TICK, WILD, MOCK_PAY, PRICE_CENTS, CURRENCY, PAID_WAKES, PUBLIC_URL
import { DurableObject } from 'cloudflare:workers';
import { TankHost, configFrom } from './host.js';
import { fakeBrain, apiBrain } from './brains.js';

export class Tank extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const cfg = configFrom(env);
    this.host = new TankHost({
      cfg,
      think: cfg.brain === 'api' ? apiBrain(env.ANTHROPIC_API_KEY) : fakeBrain(),
      load: () => ctx.storage.get('tank'),
      persist: (tank) => ctx.storage.put('tank', tank),
    });
    ctx.blockConcurrencyWhile(async () => {
      await this.host.init();
      if (!(await ctx.storage.getAlarm())) await ctx.storage.setAlarm(Date.now() + cfg.tick);
      this.host.nextWakeAt = (await ctx.storage.getAlarm()) || this.host.nextWakeAt;
    });
  }

  async alarm() {
    try { await this.host.wake(); }
    finally {
      // fewer wakes while the water is empty
      const next = Date.now() + (this.host.snapshot().fish.length ? this.host.cfg.tick : Math.max(this.host.cfg.tick, 60000));
      this.host.nextWakeAt = next;
      await this.ctx.storage.setAlarm(next);
    }
  }

  async fetch(req) {
    return (await this.host.handle(req)) || new Response('not found', { status: 404 });
  }
}

export default {
  async fetch(req, env) {
    const { pathname } = new URL(req.url);
    if (pathname.startsWith('/api/') || pathname === '/mock-pay') {
      if (pathname === '/api/events') return new Response('not here', { status: 404 });   // the page falls back to polling
      return env.TANK.get(env.TANK.idFromName('main')).fetch(req);
    }
    return env.ASSETS.fetch(req);
  },
};
