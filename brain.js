// Brains for running on your own computer: the two from brains.js, plus your local Claude CLI.
import { briefing, parseReply } from './core.js';
import { fakeBrain, apiBrain } from './brains.js';
export { MODEL } from './brains.js';

export function makeBrain(kind = 'fake') {
  if (kind === 'api') return apiBrain(process.env.ANTHROPIC_API_KEY);
  if (kind === 'cli') return cliBrain();
  return fakeBrain();
}

// the local Claude CLI, for trying real fish without an API key (uses your own Claude plan)
function cliBrain() {
  return async (v) => {
    const { spawn } = await import('node:child_process');
    const { writeFileSync, mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const sys = join(mkdtempSync(join(tmpdir(), 'tank-')), 'system.txt');
    writeFileSync(sys, briefing());
    return new Promise((resolve) => {
      const p = spawn(`claude -p --model haiku --system-prompt-file "${sys}" --tools "" --strict-mcp-config --setting-sources "" --no-session-persistence --output-format json`, { shell: true });
      let out = '';
      p.stdout.on('data', (d) => { out += d; });
      p.on('close', () => {
        try { const j = JSON.parse(out); resolve({ reply: parseReply(j.result), cost: j.total_cost_usd || 0, raw: j.result }); }
        catch { resolve({ reply: null, cost: 0 }); }
      });
      p.stdin.end(v.text);
    });
  };
}
