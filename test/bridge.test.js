import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, test } from 'node:test';

import { createBridge } from '../src/bridge.js';
import { createFakeTerminal } from '../src/fake-terminal.js';
import { createJournal } from '../src/journal.js';

let terminal;
let clock;
let bridge;
const sale = { receiptId: 'r-1', amountCents: 1250 };

function build(journal = createJournal()) {
  return createBridge({ terminal, journal, ttlMs: 90_000, now: () => clock });
}

beforeEach(() => {
  terminal = createFakeTerminal();
  clock = 1_000_000;
  bridge = build();
});

test('normal sale: one session, one charge', async () => {
  const first = await bridge.pay(sale);
  terminal.tapCard(first.sessionId);
  assert.equal((await bridge.pay(sale)).status, 'approved');
  assert.equal(terminal.charges().length, 1);
});

test('double tap opens a single session', async () => {
  const [a, b] = await Promise.all([bridge.pay(sale), bridge.pay(sale)]);
  assert.equal(a.sessionId, b.sessionId);
  assert.equal(terminal.sessionCount(), 1);
});

test('pressing Pay on a paid receipt does not charge again', async () => {
  const first = await bridge.pay(sale);
  terminal.tapCard(first.sessionId);
  await bridge.pay(sale);
  await bridge.pay(sale);
  assert.equal(terminal.sessionCount(), 1);
});

test('start response lost, guest paid: retry finds the payment', async () => {
  terminal.failNext('start', { afterEffect: true });
  const first = await bridge.pay(sale);
  assert.equal(first.status, 'unknown');
  terminal.tapCard(first.sessionId);
  assert.equal((await bridge.pay(sale)).status, 'approved');
  assert.equal(terminal.charges().length, 1);
});

test('start request never arrived: retry opens a new session', async () => {
  terminal.failNext('start');
  const first = await bridge.pay(sale);
  const second = await bridge.pay(sale);
  assert.equal(second.status, 'pending');
  assert.notEqual(second.sessionId, first.sessionId);
});

test('terminal unreachable on retry: report unknown, never a new sale', async () => {
  const first = await bridge.pay(sale);
  clock += 10 * 60_000;
  terminal.failNext('status');
  const second = await bridge.pay(sale);
  assert.deepEqual([second.status, second.sessionId], ['unknown', first.sessionId]);
  assert.equal(terminal.sessionCount(), 1);
});

test('declined card: retry starts a fresh session', async () => {
  const first = await bridge.pay(sale);
  terminal.decline(first.sessionId);
  const second = await bridge.pay(sale);
  assert.equal(second.status, 'pending');
  assert.notEqual(second.sessionId, first.sessionId);
});

test('stale session is aborted before a new one starts', async () => {
  const first = await bridge.pay(sale);
  clock += 90_000;
  const second = await bridge.pay(sale);
  assert.notEqual(second.sessionId, first.sessionId);
  assert.equal(await terminal.status(first.sessionId), 'aborted');
});

test('guest taps in the instant before the abort: payment is kept', async () => {
  const first = await bridge.pay(sale);
  clock += 90_000;
  terminal.hooks.beforeAbort = (id) => terminal.tapCard(id);
  assert.equal((await bridge.pay(sale)).status, 'approved');
  assert.equal(terminal.sessionCount(), 1);
  assert.equal(terminal.charges()[0].amountCents, first.amountCents);
});

test('abort fails and session is still open: no second session', async () => {
  await bridge.pay(sale);
  clock += 90_000;
  terminal.failNext('abort');
  assert.equal((await bridge.pay(sale)).status, 'pending');
  assert.equal(terminal.sessionCount(), 1);
});

test('amount changed before payment: old session replaced', async () => {
  const first = await bridge.pay(sale);
  const second = await bridge.pay({ ...sale, amountCents: 1500 });
  assert.equal(await terminal.status(first.sessionId), 'aborted');
  assert.equal(second.amountCents, 1500);
});

test('amount changed after payment: hand over to a human', async () => {
  const first = await bridge.pay(sale);
  terminal.tapCard(first.sessionId);
  const second = await bridge.pay({ ...sale, amountCents: 1500 });
  assert.equal(second.status, 'paid_different_amount');
  assert.equal(terminal.sessionCount(), 1);
});

test('restart: a new process resumes from the journal file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bridge-'));
  try {
    const file = join(dir, 'journal.jsonl');
    const first = await build(createJournal(file)).pay(sale);
    terminal.tapCard(first.sessionId);
    const afterRestart = await build(createJournal(file)).pay(sale);
    assert.equal(afterRestart.status, 'approved');
    assert.equal(terminal.sessionCount(), 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('amounts are integer cents', async () => {
  for (const amountCents of [0, -5, 12.5, '1250', undefined]) {
    await assert.rejects(bridge.pay({ receiptId: 'r-1', amountCents }), TypeError);
  }
});
