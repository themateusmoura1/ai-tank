// Fish brains that run anywhere (Node or a Cloudflare Worker):
//   fakeBrain: a scripted stand-in, free, for building and testing the tank
//   apiBrain:  Claude Haiku 5.5 through the Anthropic API
import Anthropic from '@anthropic-ai/sdk';
import { briefing, parseReply } from './core.js';

export const MODEL = 'claude-haiku-5-5';
// Claude Haiku 5.5 list prices per token (prompts of 100K tokens or fewer)
const PRICE = { input: 0.10e-6, output: 0.50e-6, cacheRead: 0.01e-6, cacheWrite: 0.125e-6 };

export function fakeBrain() {
  const NAMES = ['Pip', 'Marlo', 'Fennel', 'Ondine', 'Brisk', 'Kelp', 'Nori', 'Sable', 'Wisp', 'Coral', 'Drift', 'Moss'];
  const LINES = ['Food to the north, follow me.', 'Anyone found a patch?', 'I am starving here.', 'Stay away from my pellets.', 'Thank you, friend.', 'The food keeps moving.', 'Who is new?', 'I will share if you guide me.'];
  return async (v) => {
    const actions = [];
    const q = v.food_seen[0];
    if (v.near) actions.push({ do: 'eat' });
    else if (q) actions.push({ do: 'move', dx: Math.max(-8, Math.min(8, q.dx)), dy: Math.max(-8, Math.min(8, q.dy)) }, { do: 'eat' });
    else actions.push({ do: 'move', dx: Math.round((Math.random() - 0.5) * 16), dy: Math.round((Math.random() - 0.3) * 16) });
    if (Math.random() < 0.25) actions.push({ do: 'say', to: 'all', text: LINES[Math.floor(Math.random() * LINES.length)] });
    const poor = v.fish_seen.find((o) => o.state === 'starving' && o.d <= 4);
    if (poor && v.food > 50 && Math.random() < 0.5) actions.push({ do: 'give', to: poor.id, amount: 8 });
    return { reply: { name: v.name || NAMES[Math.floor(Math.random() * NAMES.length)], actions: actions.slice(0, 3), note: `wake ${v.wake}: food ${v.food}` }, cost: 0 };
  };
}

export function apiBrain(apiKey) {
  const client = new Anthropic({ apiKey });
  const system = [{ type: 'text', text: briefing(), cache_control: { type: 'ephemeral' } }];
  return async (v) => {
    const r = await client.messages.create({
      model: MODEL,
      max_tokens: 700,
      thinking: { type: 'disabled' },
      output_config: { effort: 'low' },
      system,
      messages: [{ role: 'user', content: v.text }],
    });
    const u = r.usage || {};
    const cost = (u.input_tokens || 0) * PRICE.input + (u.output_tokens || 0) * PRICE.output + (u.cache_read_input_tokens || 0) * PRICE.cacheRead + (u.cache_creation_input_tokens || 0) * PRICE.cacheWrite;
    if (r.stop_reason === 'refusal') return { reply: null, cost, refused: true };
    const text = r.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    return { reply: parseReply(text), cost, raw: text };
  };
}
