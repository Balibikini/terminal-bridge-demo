import { appendFileSync, existsSync, readFileSync } from 'node:fs';

// Append-only journal: one JSON object per line, the last line for a receipt wins.
// Writes are synchronous on purpose. The bridge must know that a session id is on
// disk before the terminal hears about it, otherwise a crash loses the only handle
// to a payment that may already be charged.
export function createJournal(file = null) {
  const latest = new Map();

  if (file && existsSync(file)) {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const entry = JSON.parse(line);
      latest.set(entry.receiptId, entry);
    }
  }

  return {
    get: (receiptId) => latest.get(receiptId) ?? null,
    append(entry) {
      if (file) appendFileSync(file, JSON.stringify(entry) + '\n');
      latest.set(entry.receiptId, entry);
      return entry;
    },
  };
}
