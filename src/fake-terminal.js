// In-memory terminal with failure injection. It counts real charges, which is the
// only number the tests care about.
export function createFakeTerminal() {
  const sessions = new Map();
  const failures = [];
  const hooks = { beforeAbort: null };

  function maybeFail(method) {
    const i = failures.findIndex((f) => f.method === method);
    if (i === -1) return null;
    return failures.splice(i, 1)[0];
  }

  return {
    hooks,
    failNext: (method, { afterEffect = false } = {}) => failures.push({ method, afterEffect }),

    async start(sessionId, amountCents) {
      const failure = maybeFail('start');
      if (failure && !failure.afterEffect) throw new Error('network: request lost');
      sessions.set(sessionId, { amountCents, state: 'pending' });
      if (failure) throw new Error('network: response lost');
    },
    async status(sessionId) {
      if (maybeFail('status')) throw new Error('network: timeout');
      return sessions.get(sessionId)?.state ?? 'not_found';
    },
    async abort(sessionId) {
      hooks.beforeAbort?.(sessionId);
      if (maybeFail('abort')) throw new Error('network: timeout');
      const session = sessions.get(sessionId);
      if (session?.state === 'pending') session.state = 'aborted';
    },

    // What the guest does.
    tapCard(sessionId) {
      const session = sessions.get(sessionId);
      if (session?.state === 'pending') session.state = 'approved';
    },
    decline(sessionId) {
      const session = sessions.get(sessionId);
      if (session?.state === 'pending') session.state = 'declined';
    },

    charges: () => [...sessions.values()].filter((s) => s.state === 'approved'),
    sessionCount: () => sessions.size,
  };
}
