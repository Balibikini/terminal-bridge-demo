import { randomUUID } from 'node:crypto';

// Terminal contract (all methods may throw on a network error):
//   start(sessionId, amountCents)  begins a sale
//   status(sessionId)              'pending' | 'approved' | 'declined' | 'aborted' | 'not_found'
//   abort(sessionId)               asks the terminal to cancel
//
// Rule that shapes everything below: when the bridge does not know what happened to
// a session, it never starts another one. A cashier who waits is a nuisance.
// A guest who is charged twice is an incident.

const FINISHED_WITHOUT_CHARGE = new Set(['declined', 'aborted', 'not_found']);

export function createBridge({ terminal, journal, ttlMs = 90_000, now = Date.now, newId = randomUUID }) {
  const queues = new Map();

  // Requests for the same receipt run strictly one after another, so a double tap
  // finds the journal entry left by the first tap.
  function pay({ receiptId, amountCents }) {
    if (!receiptId) return Promise.reject(new TypeError('receiptId is required'));
    if (!Number.isInteger(amountCents) || amountCents <= 0) {
      return Promise.reject(new TypeError('amountCents must be a positive integer'));
    }
    const previous = queues.get(receiptId) ?? Promise.resolve();
    const current = previous.catch(() => {}).then(() => handle(receiptId, amountCents));
    queues.set(receiptId, current);
    const cleanUp = () => {
      if (queues.get(receiptId) === current) queues.delete(receiptId);
    };
    current.then(cleanUp, cleanUp);
    return current;
  }

  async function handle(receiptId, amountCents) {
    const last = journal.get(receiptId);
    if (!last || FINISHED_WITHOUT_CHARGE.has(last.state)) return startSale(receiptId, amountCents);
    if (last.state === 'approved') return paid(last, amountCents);

    const state = await readStatus(last.sessionId);
    if (state === 'unknown') return answer(last, 'unknown');
    if (state === 'approved') return paid(record(last, 'approved'), amountCents);
    if (FINISHED_WITHOUT_CHARGE.has(state)) {
      record(last, state);
      return startSale(receiptId, amountCents);
    }

    const sameAmount = last.amountCents === amountCents;
    const fresh = now() - last.startedAt < ttlMs;
    if (sameAmount && fresh) return answer(last, 'pending');

    return replaceSession(last, amountCents);
  }

  // The guest can tap the card between our status check and the abort, so the abort
  // proves nothing. Only a second status check does.
  async function replaceSession(last, amountCents) {
    try {
      await terminal.abort(last.sessionId);
    } catch {
      // The status check below decides.
    }
    const state = await readStatus(last.sessionId);
    if (state === 'approved') return paid(record(last, 'approved'), amountCents);
    if (FINISHED_WITHOUT_CHARGE.has(state)) {
      record(last, state);
      return startSale(last.receiptId, amountCents);
    }
    return answer(last, state);
  }

  async function startSale(receiptId, amountCents) {
    const entry = journal.append({
      receiptId,
      amountCents,
      sessionId: newId(),
      startedAt: now(),
      state: 'pending',
    });
    try {
      await terminal.start(entry.sessionId, amountCents);
      return answer(entry, 'pending');
    } catch {
      // A timeout is not a refusal: the terminal may have received the request.
      return answer(entry, 'unknown');
    }
  }

  async function readStatus(sessionId) {
    try {
      return await terminal.status(sessionId);
    } catch {
      return 'unknown';
    }
  }

  function record(entry, state) {
    return journal.append({ ...entry, state });
  }

  function paid(entry, requestedCents) {
    // The order changed after the guest paid. No code should guess here.
    if (entry.amountCents !== requestedCents) return answer(entry, 'paid_different_amount');
    return answer(entry, 'approved');
  }

  function answer(entry, status) {
    return { status, sessionId: entry.sessionId, amountCents: entry.amountCents };
  }

  return { pay };
}
