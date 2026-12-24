# terminal-bridge-demo

**One receipt, at most one charge**, even when the network drops at the worst moment.

A small, runnable version of the hardest part of a system I run in production: a bridge between a
point-of-sale app and a card terminal. This is a clean re-implementation of the pattern. It contains no
client code, and the terminal is simulated.

```bash
node demo.js      # the "network died, guest already paid" story
node --test       # 14 tests, no dependencies, Node 20+
```

```
Cashier presses Pay, the network drops the answer    unknown
Guest taps the card anyway
Cashier presses Pay again                            approved
...and once more, impatiently                        approved

Charges on the card: 1
```

## The problem

A card terminal is a remote system with a human in front of it. A request can be lost on the way there,
lost on the way back, or succeed after you gave up on it. The naive "timeout, so retry" charges the guest twice.

## The rule

> When the bridge does not know what happened to a session, it never starts another one.

```mermaid
flowchart TD
    P["Pay pressed"] --> J{"Journal entry<br/>for this receipt?"}
    J -- "none, or ended without a charge" --> N["Write a new session id,<br/>then start the sale"]
    J -- "approved" --> D["Return approved,<br/>no new sale"]
    J -- "pending" --> S{"Ask the terminal"}
    S -- "no answer" --> U["Return unknown,<br/>no new sale"]
    S -- "approved" --> D
    S -- "declined, aborted, not found" --> N
    S -- "still pending" --> T{"Same amount<br/>and under 90 s?"}
    T -- "yes" --> R["Return the same session"]
    T -- "no" --> A["Abort, then ask again"]
    A -- "approved meanwhile" --> D
    A -- "closed without a charge" --> N
    A -- "still open or no answer" --> K["Return the old session,<br/>no new sale"]
```

If the receipt was already paid and the amount has changed since, the answer is
`paid_different_amount`: a person has to decide.

## Design choices

| Choice | Why |
|---|---|
| The bridge generates the session id and writes it to disk **before** calling the terminal | After a crash or a lost response there is still a handle to ask about |
| `unknown` is a real status, separate from `declined` | Treating a timeout as a refusal is how double charges happen |
| Status is checked again **after** the abort | The guest can tap the card between the check and the abort |
| Requests for one receipt are queued; different receipts run in parallel | A double tap cannot race itself |
| Append-only journal | The evening reconciliation can replay what happened |

## Limits

- One process. Several instances would need the lock and the journal in a shared database.
- `not_found` is treated as "never started". A real provider may need a grace period before that is safe.
- No refunds, tips or partial payments.
