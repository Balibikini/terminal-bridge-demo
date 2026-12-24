import { createBridge } from './src/bridge.js';
import { createFakeTerminal } from './src/fake-terminal.js';
import { createJournal } from './src/journal.js';

const terminal = createFakeTerminal();
const bridge = createBridge({ terminal, journal: createJournal() });
const sale = { receiptId: 'receipt-1042', amountCents: 1250 };
const show = (step, result) => console.log(step.padEnd(52), result.status);

terminal.failNext('start', { afterEffect: true });
const first = await bridge.pay(sale);
show('Cashier presses Pay, the network drops the answer', first);

terminal.tapCard(first.sessionId);
console.log('Guest taps the card anyway');

const [a, b] = await Promise.all([bridge.pay(sale), bridge.pay(sale)]);
show('Cashier presses Pay again', a);
show('...and once more, impatiently', b);

console.log(`\nCharges on the card: ${terminal.charges().length}`);
