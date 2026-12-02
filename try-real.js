// A few wakes with real fish, printed to the terminal: node try-real.js [cli|api] [fish] [wakes]
import { newTank, spawn, step, view, alive, dropFood } from './core.js';
import { makeBrain } from './brain.js';

const kind = process.argv[2] || 'cli', N = Number(process.argv[3] || 3), WAKES = Number(process.argv[4] || 4);
const t = newTank(777);
dropFood(t);
for (let i = 0; i < N; i++) spawn(t);
const think = makeBrain(kind);
let total = 0;
for (let w = 0; w < WAKES && alive(t).length; w++) {
  const fish = alive(t);
  const ans = await Promise.all(fish.map((f) => think(view(t, f))));
  const replies = new Map();
  fish.forEach((f, i) => {
    replies.set(f.id, ans[i].reply);
    total += ans[i].cost || 0;
    console.log(`wake ${w} ${f.id} $${(ans[i].cost || 0).toFixed(4)} ${String(ans[i].raw ?? 'UNREADABLE').replace(/\s+/g, ' ').slice(0, 320)}`);
  });
  step(t, replies);
}
console.log('after:', alive(t).map((f) => `${f.name || f.id} food ${f.food}`).join(', '), `| total $${total.toFixed(4)}`);
