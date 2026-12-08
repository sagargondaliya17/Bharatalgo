import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDhanAccountReadModel } from './dhanAccountReadModel';

test('Dhan account projection keeps broker lifecycle and P&L fields but removes credentials and personal client IDs', () => {
  const snapshot = buildDhanAccountReadModel({
    refreshedAt: '2026-11-21T09:00:00.000Z',
    orders: [{
      dhanClientId: '123456789', orderId: '1001', correlationId: 'algo-1', orderStatus: 'PART_TRADED',
      transactionType: 'BUY', exchangeSegment: 'NSE_FNO', productType: 'INTRADAY', orderType: 'MARKET', validity: 'DAY',
      tradingSymbol: 'NIFTY 25000 CE', securityId: '88123', quantity: '50', filledQty: '25', remainingQuantity: 25,
      averageTradedPrice: 104.5, drvExpiryDate: '2026-11-26', drvOptionType: 'CALL', drvStrikePrice: 25000,
      omsErrorDescription: 'private provider details', accessToken: 'must-not-leak',
    }],
    trades: [{
      dhanClientId: '123456789', orderId: '1001', exchangeTradeId: 'trade-1', transactionType: 'BUY',
      tradingSymbol: 'NIFTY 25000 CE', securityId: '88123', tradedQuantity: 25, tradedPrice: 104.5,
      exchangeTime: '2026-11-21 09:00:00',
    }],
    positions: [{
      dhanClientId: '123456789', tradingSymbol: 'NIFTY 25000 CE', securityId: '88123', positionType: 'LONG',
      exchangeSegment: 'NSE_FNO', productType: 'INTRADAY', netQty: 25, buyQty: 25, buyAvg: 104.5,
      sellQty: 0, sellAvg: 0, realizedProfit: 0, unrealizedProfit: -12.5, drvOptionType: 'CALL', drvStrikePrice: 25000,
    }],
  });

  assert.equal(snapshot.orders[0].status, 'PART_TRADED');
  assert.equal(snapshot.orders[0].filledQuantity, 25);
  assert.equal(snapshot.orders[0].averageTradedPrice, 104.5);
  assert.equal(snapshot.trades[0].tradeId, 'trade-1');
  assert.equal(snapshot.positions[0].unrealizedPnl, -12.5);
  assert.equal(snapshot.orders[0].dhanClientId, undefined);
  assert.equal(JSON.stringify(snapshot).includes('accessToken'), false);
  assert.equal(JSON.stringify(snapshot).includes('must-not-leak'), false);
  assert.equal(JSON.stringify(snapshot).includes('private provider details'), false);
});

test('Dhan account projection discards malformed identifiers and rejects non-array responses', () => {
  const snapshot = buildDhanAccountReadModel({
    orders: [{ orderStatus: 'PENDING' }],
    trades: [{ exchangeTradeId: '', orderId: '' }],
    positions: [{ netQty: 1 }],
  });
  assert.deepEqual(snapshot.orders, []);
  assert.deepEqual(snapshot.trades, []);
  assert.deepEqual(snapshot.positions, []);
  assert.deepEqual(snapshot.discardedRows, { orders: 1, trades: 1, positions: 1 });
  assert.throws(() => buildDhanAccountReadModel({ orders: {}, trades: [], positions: [] }), /invalid orders response/);
  assert.throws(() => buildDhanAccountReadModel({ orders: [null], trades: [], positions: [] }), /invalid orders response/);
});

test('Dhan account projection marks bounded responses as truncated', () => {
  const orderRows = Array.from({ length: 502 }, (_, index) => ({ orderId: String(index + 1), orderStatus: 'PENDING' }));
  const snapshot = buildDhanAccountReadModel({ orders: orderRows, trades: [], positions: [] });
  assert.equal(snapshot.orders.length, 500);
  assert.equal(snapshot.truncated.orders, true);
});
