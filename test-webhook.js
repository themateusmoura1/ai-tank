// Checks the Stripe webhook route of a running local tank: node test-webhook.js [url] [secret]
// The server must run with the same STRIPE_WEBHOOK_SECRET.
import { signForTest } from './pay.js';

const base = process.argv[2] || 'http://localhost:8787', secret = process.argv[3] || 'whsec_localtest';
const sid = 'cs_test_' + Math.random().toString(36).slice(2);
const body = JSON.stringify({ id: 'evt_test', type: 'checkout.session.completed', data: { object: { id: sid, payment_status: 'paid' } } });
const post = (sig, b = body) => fetch(base + '/api/stripe-webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': sig }, body: b });
const fishCount = async () => (await (await fetch(base + '/api/state')).json()).fish.length;
const check = (name, ok) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`); if (!ok) process.exitCode = 1; };

const before = await fishCount();
check('a bad signature is refused', (await post('t=1,v1=deadbeef')).status === 400);
check('a signature made with the wrong secret is refused', (await post(await signForTest(body, 'whsec_wrong'))).status === 400);
check('an old signature (10 minutes) is refused', (await post(await signForTest(body, secret, Math.floor(Date.now() / 1000) - 600))).status === 400);
check('a tampered body is refused', (await post(await signForTest(body, secret), body.replace('paid', 'unpaid'))).status === 400);
check('nothing was spawned by the bad requests', (await fishCount()) === before);
check('a correctly signed payment is accepted', (await post(await signForTest(body, secret))).status === 200);
check('it spawned one fish', (await fishCount()) === before + 1);
check('the same payment sent again is accepted', (await post(await signForTest(body, secret))).status === 200);
check('but spawns no second fish', (await fishCount()) === before + 1);
const claim = await (await fetch(base + '/api/claim?session=' + sid)).json();
check('the buyer returning to the page gets that same fish', typeof claim.id === 'string' && claim.id.startsWith('F'));
check('still only one fish for that payment', (await fishCount()) === before + 1);
