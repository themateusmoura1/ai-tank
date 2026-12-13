// Run the tank fast with stand-in fish to check the food balance: node sim.js [fish] [wakes]
import { newTank, spawn, step, view, alive, dropFood } from './core.js';
import { makeBrain } from './brain.js';

const N = Number(process.argv[2] || 10), WAKES = Number(process.argv[3] || 200);
const t = newTank(12345);
dropFood(t);
for (let i = 0; i < N; i++) spawn(t);
const think = makeBrain('fake');
const rows = [];
for (let w = 0; w < WAKES && alive(t).length; w++) {
  if (w % 25 === 0 && alive(t).length < N) spawn(t);
  const fish = alive(t);
  const replies = new Map();
  for (const f of fish) replies.set(f.id, (await think(view(t, f))).reply);
  step(t, replies);
  if (w % 20 === 0) rows.push(`wake ${t.wake}: ${alive(t).length} alive, avg food ${(alive(t).reduce((s, f) => s + f.food, 0) / Math.max(1, alive(t).length)).toFixed(0)}, ${t.pellets.length} pellets`);
}
console.log(rows.join('\n'));
const causes = {};
for (const g of t.graveyard) causes[g.cause] = (causes[g.cause] || 0) + 1;
console.log('deaths', causes, 'avg life', (t.graveyard.reduce((s, g) => s + g.lived, 0) / Math.max(1, t.graveyard.length)).toFixed(0), 'wakes');
