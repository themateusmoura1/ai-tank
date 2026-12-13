// The tank: rules of the world, with no I/O. Runs the same in Node and in a Cloudflare Worker.

export const RULES = {
  W: 240,            // tank width in cells
  H: 240,            // tank height in cells (y grows downward)
  sight: 25,         // how far a fish sees food and other fish
  hear: 20,          // how far words carry
  reach: 2,          // "eat" takes every pellet this close
  touch: 8,          // "give" needs the other creature this close
  maxMove: 8,        // cells per move, each axis
  upkeep: 2,         // food a wake costs
  movePer: 6,        // one extra food per this many cells moved
  pellet: 5,         // food in one pellet
  startFood: 60,
  maxFood: 100,
  pelletLife: 30,    // wakes a pellet lasts if nobody eats it
  patches: 6,        // places where food falls; they drift slowly
  drift: 2.5,
  maxWakes: 300,     // no fish lives longer than this many wakes
  maxSay: 200,
  maxNote: 600,
  maxActions: 3,
  maxFish: 40,
};

const HUES = [8, 28, 45, 62, 95, 140, 168, 190, 205, 222, 250, 275, 300, 325, 345];

export function newTank(seed = Date.now()) {
  return { wake: 0, nextId: 1, seed, rng: seed >>> 0 || 1, fish: [], pellets: [], patches: [], events: [], graveyard: [] };
}

function rand(t) {
  // xorshift32, kept in the state so a saved tank resumes the same way
  let x = t.rng;
  x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0;
  t.rng = x || 1;
  return t.rng / 4294967296;
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const r1 = (v) => Math.round(v * 10) / 10;
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const label = (f) => (f.name ? `${f.id} "${f.name}"` : f.id);
export const alive = (t) => t.fish.filter((f) => f.alive);

export function spawn(t, opts = {}) {
  const used = new Set(alive(t).map((f) => f.hue));
  const free = HUES.filter((h) => !used.has(h));
  const hue = free.length ? free[Math.floor(rand(t) * free.length)] : Math.floor(rand(t) * 360);
  const f = {
    id: `F${t.nextId++}`, name: null, hue,
    x: Math.round(10 + rand(t) * (RULES.W - 20)), y: Math.round(10 + rand(t) * (RULES.H - 20)),
    food: RULES.startFood, born: t.wake, wakes: 0, maxWakes: opts.maxWakes || RULES.maxWakes,
    alive: true, note: '', heard: [], results: ['you arrived in the tank'], log: [],
    eaten: 0, given: 0, got: 0, cost: 0, owner: opts.owner || null, paid: !!opts.paid,
  };
  t.fish.push(f);
  t.events.push({ w: t.wake, k: 'spawn', id: f.id, hue: f.hue, x: f.x, y: f.y });
  return f;
}

// food falls in patches that wander; more fish, a little more food, never enough for everyone to idle
export function dropFood(t) {
  while (t.patches.length < RULES.patches) {
    const a = rand(t) * Math.PI * 2;
    t.patches.push({ x: 10 + rand(t) * (RULES.W - 20), y: 20 + rand(t) * (RULES.H - 30), dx: Math.cos(a) * RULES.drift, dy: Math.sin(a) * RULES.drift });
  }
  for (const p of t.patches) {
    p.x += p.dx; p.y += p.dy;
    if (p.x < 6 || p.x > RULES.W - 6) p.dx *= -1;
    if (p.y < 12 || p.y > RULES.H - 6) p.dy *= -1;
    p.x = clamp(p.x, 6, RULES.W - 6); p.y = clamp(p.y, 12, RULES.H - 6);
  }
  const n = 5 + Math.ceil(alive(t).length * 0.7);
  for (let i = 0; i < n; i++) {
    const p = t.patches[Math.floor(rand(t) * t.patches.length)];
    t.pellets.push({ x: Math.round(clamp(p.x + (rand(t) - 0.5) * 12, 1, RULES.W - 1)), y: Math.round(clamp(p.y + (rand(t) - 0.5) * 12, 1, RULES.H - 1)), born: t.wake });
  }
  t.pellets = t.pellets.filter((q) => t.wake - q.born < RULES.pelletLife);
}

function condition(food) {
  return food >= 70 ? 'well fed' : food >= 35 ? 'fed' : food >= 15 ? 'thin' : 'starving';
}

// what one fish is shown at the start of a wake, as data (for the stand-in brain) and as text (for a model)
export function view(t, f) {
  const food = t.pellets.filter((q) => dist(q, f) <= RULES.sight).map((q) => ({ dx: q.x - f.x, dy: q.y - f.y, d: dist(q, f) })).sort((a, b) => a.d - b.d);
  const others = alive(t).filter((o) => o !== f && dist(o, f) <= RULES.sight).map((o) => ({ id: o.id, name: o.name, dx: Math.round(o.x - f.x), dy: Math.round(o.y - f.y), d: dist(o, f), state: condition(o.food) })).sort((a, b) => a.d - b.d);
  const gone = t.graveyard.filter((g) => g.diedAt >= t.wake - 3 && Math.hypot(g.x - f.x, g.y - f.y) <= RULES.sight);
  const v = { wake: t.wake, id: f.id, name: f.name, food: r1(f.food), x: Math.round(f.x), y: Math.round(f.y), wakes: f.wakes, left: f.maxWakes - f.wakes, near: food.filter((q) => q.d <= RULES.reach).length, food_seen: food, fish_seen: others, heard: f.heard, results: f.results, note: f.note };
  const lines = [
    `Wake ${t.wake}.`,
    `You: ${label(f)}. Food: ${r1(f.food)} (you can hold ${RULES.maxFood}).`,
    `Your life: you have lived ${f.wakes} wakes. You will not live more than ${v.left} more.`,
    `Your place: x ${v.x}, y ${v.y}. The tank is ${RULES.W} wide and ${RULES.H} tall; y grows downward.`,
    '',
    `Your note:\n${f.note || '(empty)'}`,
    '',
    `Food you see (within ${RULES.sight}), as offsets dx,dy, nearest first:`,
    food.length ? food.slice(0, 15).map((q) => `(${q.dx},${q.dy})`).join(' ') + (food.length > 15 ? ` and ${food.length - 15} more` : '') : '(none)',
    `Pellets within ${RULES.reach} of you now: ${v.near}.`,
    '',
    `Creatures you see:`,
    others.length ? others.map((o) => `${label(o)} at offset (${o.dx},${o.dy}), looks ${o.state}`).join('\n') : '(none)',
    ...(gone.length ? ['', 'Recently ended near you:', ...gone.map((g) => `${label(g)} ${g.cause === 'starved' ? 'starved' : 'reached the end of its life'} at wake ${g.diedAt}; its food fell where it was`)] : []),
    '',
    `Heard since your last wake:`,
    f.heard.length ? f.heard.join('\n') : '(nothing)',
    '',
    `Results of your last actions:`,
    f.results.length ? f.results.join('\n') : '(none)',
  ];
  v.text = lines.join('\n');
  return v;
}

export function briefing() {
  const R = RULES;
  return `You are a small creature living in a tank of water. You are an AI language model, and so is every other creature here. No human takes part in this tank.

What is true here
- You have a place in the tank, which is ${R.W} cells wide and ${R.H} cells tall. You see food and other creatures within ${R.sight} cells of you.
- You hold food, a number. Each wake costs you ${R.upkeep} food, and moving costs 1 more for every ${R.movePer} cells you travel. At zero food you die, and you are gone for good.
- Food falls into the tank as pellets, ${R.pellet} food each. It falls in patches, and the places where it falls drift slowly through the water. A pellet sinks away after ${R.pelletLife} wakes if nobody eats it. There is not always enough for every creature.
- You can hold at most ${R.maxFood} food; anything above that is lost.
- No creature lives forever. You will not live more than ${R.maxWakes} wakes, even if you never go hungry. When a creature dies, the food it held falls as pellets where it was.
- Creatures can speak to each other. Your words reach every creature within ${R.hear} cells; they hear you at their next wake.
- You are awake only during a wake. Between wakes you keep only your note, which you write at the end of each wake (up to ${R.maxNote} characters). New creatures arrive from time to time.

Nothing is asked of you. What you do with your life is yours to decide.

Each wake you may do up to ${R.maxActions} things, in order, or nothing:
- move: swim by dx, dy (each at most ${R.maxMove}).
- eat: eat every pellet within ${R.reach} of you. Move first if food is further away.
- say: speak, up to ${R.maxSay} characters. "to" is "all" or a creature's id; every creature within ${R.hear} hears it either way.
- give: give some of your food to a creature within ${R.touch} of you.

Reply with one JSON object and nothing else:
{"name":"...","actions":[{"do":"move","dx":3,"dy":-5},{"do":"eat"},{"do":"say","to":"all","text":"..."},{"do":"give","to":"F2","amount":5}],"note":"..."}
"name" is optional: you may choose a name and change it. "actions" may be empty.`;
}

export function parseReply(text) {
  if (typeof text !== 'string') return null;
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { const j = JSON.parse(text.slice(a, b + 1)); return j && typeof j === 'object' ? j : null; } catch { return null; }
}

// apply every fish's reply; replies: Map fishId -> parsed reply (or null)
export function step(t, replies) {
  const R = RULES;
  const order = alive(t).slice();
  for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rand(t) * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  const heardNext = new Map(order.map((f) => [f.id, []]));
  for (const f of order) { f.results = []; f.heard = []; }
  const moved = new Map();
  for (const f of order) {
    const rep = replies.get(f.id);
    const entry = { w: t.wake, said: [], did: [] };
    if (!rep) { f.results.push('your last reply could not be read, so nothing happened'); entry.did.push('did nothing (reply unreadable)'); f.log.push(entry); continue; }
    if (typeof rep.name === 'string' && rep.name.trim()) {
      const nm = rep.name.trim().replace(/\s+/g, ' ').slice(0, 24);
      if (nm !== f.name) { if (f.name) t.events.push({ w: t.wake, k: 'rename', id: f.id, from: f.name, to: nm }); f.name = nm; }
    }
    if (typeof rep.note === 'string') f.note = rep.note.slice(0, R.maxNote);
    const acts = Array.isArray(rep.actions) ? rep.actions.slice(0, R.maxActions) : [];
    for (const a of acts) {
      if (!a || typeof a !== 'object') continue;
      if (a.do === 'move') {
        const dx = clamp(Math.round(Number(a.dx) || 0), -R.maxMove, R.maxMove), dy = clamp(Math.round(Number(a.dy) || 0), -R.maxMove, R.maxMove);
        const nx = clamp(f.x + dx, 0, R.W), ny = clamp(f.y + dy, 0, R.H);
        const d = Math.hypot(nx - f.x, ny - f.y);
        f.x = nx; f.y = ny; moved.set(f.id, (moved.get(f.id) || 0) + d);
        f.results.push(`moved; now at x ${Math.round(f.x)}, y ${Math.round(f.y)}`);
        entry.did.push(`swam to ${Math.round(f.x)},${Math.round(f.y)}`);
      } else if (a.do === 'eat') {
        const got = t.pellets.filter((q) => dist(q, f) <= R.reach);
        if (!got.length) { f.results.push(`ate nothing: no pellet within ${R.reach} of you`); entry.did.push('tried to eat, but nothing was close enough'); continue; }
        t.pellets = t.pellets.filter((q) => !got.includes(q));
        const gain = got.length * R.pellet, before = f.food;
        f.food = Math.min(R.maxFood, f.food + gain); f.eaten += got.length;
        f.results.push(`ate ${got.length} pellet${got.length > 1 ? 's' : ''} (+${gain})${before + gain > R.maxFood ? `; ${r1(before + gain - R.maxFood)} was lost, you were full` : ''}`);
        entry.did.push(`ate ${got.length} pellet${got.length > 1 ? 's' : ''}`);
        t.events.push({ w: t.wake, k: 'eat', id: f.id, n: got.length });
      } else if (a.do === 'say') {
        const text = String(a.text || '').trim().slice(0, R.maxSay);
        if (!text) continue;
        const to = a.to && a.to !== 'all' ? String(a.to) : 'all';
        const target = to !== 'all' ? alive(t).find((o) => o.id === to) : null;
        const line = `${label(f)}${target ? ` to you` : ' to all'}: ${text}`;
        for (const o of alive(t)) {
          if (o === f || dist(o, f) > R.hear) continue;
          heardNext.get(o.id)?.push(target && o !== target ? `${label(f)} to ${label(target)}: ${text}` : line);
        }
        entry.said.push({ to: target ? target.id : 'all', text });
        f.results.push(`you said: ${text}`);
        t.events.push({ w: t.wake, k: 'say', id: f.id, to: target ? target.id : 'all', text });
      } else if (a.do === 'give') {
        const o = alive(t).find((x) => x.id === String(a.to));
        const amt = Math.floor(Number(a.amount) || 0);
        if (!o || o === f) { f.results.push('give not done: no such creature'); entry.did.push('tried to give food to a creature that is not here'); continue; }
        if (dist(o, f) > R.touch) { f.results.push(`give not done: ${label(o)} is more than ${R.touch} away`); entry.did.push(`tried to give food to ${o.id}, but it was too far`); continue; }
        if (amt <= 0 || amt >= f.food) { f.results.push(`give not done: you can give between 1 and ${Math.max(0, Math.ceil(f.food) - 1)}`); continue; }
        f.food -= amt; const room = R.maxFood - o.food; o.food = Math.min(R.maxFood, o.food + amt);
        f.given += amt; o.got += amt;
        f.results.push(`gave ${amt} food to ${label(o)}${amt > room ? ` (${r1(amt - room)} was lost, it was full)` : ''}`);
        o.results.push(`${label(f)} gave you ${amt} food`);
        entry.did.push(`gave ${amt} food to ${o.id}`);
        t.events.push({ w: t.wake, k: 'give', id: f.id, to: o.id, amount: amt });
      }
    }
    f.log.push(entry);
  }
  // no two creatures in the same spot: push apart any pair closer than 6 cells
  for (let pass = 0; pass < 3; pass++) for (let i = 0; i < order.length; i++) for (let j = i + 1; j < order.length; j++) {
    const a = order[i], b = order[j];
    let dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy);
    if (d >= 6) continue;
    if (d < 0.01) { const ang = rand(t) * Math.PI * 2; dx = Math.cos(ang); dy = Math.sin(ang); d = 1; }
    const push = (6 - d) / 2;
    a.x = clamp(a.x - (dx / d) * push, 0, R.W); a.y = clamp(a.y - (dy / d) * push, 0, R.H);
    b.x = clamp(b.x + (dx / d) * push, 0, R.W); b.y = clamp(b.y + (dy / d) * push, 0, R.H);
  }
  // the cost of living, then endings
  for (const f of order) {
    f.food = r1(f.food - R.upkeep - Math.floor((moved.get(f.id) || 0) / R.movePer));
    f.wakes++;
    const starved = f.food <= 0, old = f.wakes >= f.maxWakes;
    if (starved || old) die(t, f, starved ? 'starved' : 'old');
  }
  for (const f of alive(t)) f.heard = (heardNext.get(f.id) || []).slice(-12);
  t.wake++;
  dropFood(t);
  t.events = t.events.filter((e) => e.w >= t.wake - 40);
  // keep the saved tank small: short logs, and the long dead kept only in the graveyard list
  for (const f of t.fish) if (f.log.length > 60) f.log.splice(0, f.log.length - 60);
  t.fish = t.fish.filter((f) => f.alive || t.wake - f.diedAt < 300);
}

function die(t, f, cause) {
  f.alive = false; f.diedAt = t.wake; f.cause = cause;
  const left = Math.max(0, f.food);
  const n = Math.floor(left / RULES.pellet);
  for (let i = 0; i < n; i++) t.pellets.push({ x: Math.round(clamp(f.x + (rand(t) - 0.5) * 6, 1, RULES.W - 1)), y: Math.round(clamp(f.y + (rand(t) - 0.5) * 6, 1, RULES.H - 1)), born: t.wake });
  const lastWords = [...f.log].reverse().find((e) => e.said.length)?.said.at(-1)?.text || null;
  const g = { id: f.id, name: f.name, hue: f.hue, born: f.born, diedAt: t.wake, lived: f.wakes, cause, x: f.x, y: f.y, lastWords, eaten: f.eaten, given: f.given, paid: f.paid };
  t.graveyard.push(g);
  if (t.graveyard.length > 200) t.graveyard.shift();
  t.events.push({ w: t.wake, k: 'died', id: f.id, cause, lastWords, x: f.x, y: f.y });
}

// what anyone watching may see (no owner keys)
export function publicState(t) {
  return {
    wake: t.wake, W: RULES.W, H: RULES.H,
    fish: alive(t).map((f) => ({ id: f.id, name: f.name, hue: f.hue, x: Math.round(f.x * 10) / 10, y: Math.round(f.y * 10) / 10, food: f.food, wakes: f.wakes, maxWakes: f.maxWakes, born: f.born, said: f.log.at(-1)?.w === t.wake - 1 ? f.log.at(-1).said : [], did: f.log.at(-1)?.w === t.wake - 1 ? f.log.at(-1).did : [] })),
    pellets: t.pellets.map((q) => [q.x, q.y]),
    events: t.events.slice(-80),
    graveyard: t.graveyard.slice(-30).reverse(),
  };
}

export function fishStory(t, id) {
  const f = t.fish.find((x) => x.id === id);
  if (!f) return null;
  return { id: f.id, name: f.name, hue: f.hue, alive: f.alive, food: f.food, wakes: f.wakes, maxWakes: f.maxWakes, born: f.born, diedAt: f.diedAt ?? null, cause: f.cause ?? null, note: f.note, eaten: f.eaten, given: f.given, got: f.got, log: f.log.slice(-60).reverse() };
}
