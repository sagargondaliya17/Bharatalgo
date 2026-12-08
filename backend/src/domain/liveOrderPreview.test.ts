import test from 'node:test';
import assert from 'node:assert/strict';
import { indicativeOptionExecutionPrice } from './liveOrderPreview';

test('live option preview estimates buys at ask and sells at bid', () => {
  assert.equal(indicativeOptionExecutionPrice({ action: 'BUY', bid: 99.5, ask: 100 }), 100);
  assert.equal(indicativeOptionExecutionPrice({ action: 'SELL', bid: 99.5, ask: 100 }), 99.5);
});

test('live option preview refuses missing, zero, or crossed two-sided quotes', () => {
  for (const quote of [
    { bid: 0, ask: 100 }, { bid: 99, ask: 0 }, { bid: Number.NaN, ask: 100 }, { bid: 101, ask: 100 },
  ]) assert.throws(() => indicativeOptionExecutionPrice({ action: 'BUY', ...quote }), /two-sided option quote/);
});
