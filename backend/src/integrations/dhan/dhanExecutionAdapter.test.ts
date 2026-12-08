import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BrokerMutationUncertainError,
  DhanExecutionAdapter,
  DhanExecutionApiError,
  mapStrategyProductToDhan,
  type DhanOrderRequest,
} from './dhanExecutionAdapter';

const credentials = { clientId: '123456789', accessToken: 'opaque-test-access-token-value-long-enough' };
const marketOrder: DhanOrderRequest = {
  correlationId: 'algobot1leg1', transactionType: 'BUY', exchangeSegment: 'NSE_FNO', productType: 'INTRADAY',
  orderType: 'MARKET', validity: 'DAY', securityId: '123456', quantity: 50,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

test('Dhan adapter submits only a resolved, validated order request with server-side auth header', async () => {
  let capturedUrl = '';
  let capturedInit: RequestInit | undefined;
  const adapter = new DhanExecutionAdapter(credentials, async (input, init) => {
    capturedUrl = String(input);
    capturedInit = init;
    return jsonResponse({ orderId: '987654321', orderStatus: 'PENDING' });
  });

  const result = await adapter.placeOrder(marketOrder);
  const payload = JSON.parse(String(capturedInit?.body));
  assert.equal(capturedUrl, 'https://api.dhan.co/v2/orders');
  assert.equal(capturedInit?.method, 'POST');
  assert.equal(new Headers(capturedInit?.headers).get('access-token'), credentials.accessToken);
  assert.equal(payload.dhanClientId, credentials.clientId);
  assert.equal(payload.correlationId, 'algobot1leg1');
  assert.equal(payload.securityId, '123456');
  assert.equal(payload.quantity, '50');
  assert.equal(payload.price, '');
  assert.equal(payload.afterMarketOrder, false);
  assert.deepEqual(result, { orderId: '987654321', orderStatus: 'PENDING', correlationId: 'algobot1leg1' });
});

test('Dhan adapter rejects display symbols, malformed quantities, and non-market orders without prices before network access', async () => {
  let calls = 0;
  const adapter = new DhanExecutionAdapter(credentials, async () => { calls++; return jsonResponse({ orderId: '1', orderStatus: 'PENDING' }); });
  await assert.rejects(adapter.placeOrder({ ...marketOrder, securityId: 'NIFTY-24500-CE' }), /resolved Dhan security ID/);
  await assert.rejects(adapter.placeOrder({ ...marketOrder, quantity: 0 }), /positive integer/);
  await assert.rejects(adapter.placeOrder({ ...marketOrder, orderType: 'LIMIT' }), /positive order price/);
  await assert.rejects(adapter.placeOrder({ ...marketOrder, correlationId: 'x'.repeat(31) }), /correlation ID/);
  assert.equal(calls, 0);
});

test('Dhan adapter enforces a configurable per-order quantity ceiling before network access', async () => {
  let calls = 0;
  const adapter = new DhanExecutionAdapter(credentials, async () => { calls++; return jsonResponse({ orderId: '1', orderStatus: 'PENDING' }); }, 8_000, 100);
  await assert.rejects(adapter.placeOrder({ ...marketOrder, quantity: 101 }), /configured Dhan maximum of 100/);
  assert.equal(calls, 0);
  const result = await adapter.placeOrder({ ...marketOrder, quantity: 100 });
  assert.equal(result.orderStatus, 'PENDING');
  assert.equal(calls, 1);
  assert.throws(() => new DhanExecutionAdapter(credentials, fetch, 8_000, 0), /Configured Dhan maximum/);
});

test('Dhan order mutations are never automatically retried when the broker response is uncertain', async () => {
  let calls = 0;
  const adapter = new DhanExecutionAdapter(credentials, async () => { calls++; throw new Error(`network lost ${credentials.accessToken}`); });
  await assert.rejects(adapter.placeOrder(marketOrder), (error: unknown) => {
    assert.ok(error instanceof BrokerMutationUncertainError);
    assert.equal(error.requestMayHaveReachedBroker, true);
    assert.equal(error.message.includes(credentials.accessToken), false);
    return true;
  });
  assert.equal(calls, 1);
});

test('Dhan adapter supports order lookup by correlation ID to reconcile an uncertain placement', async () => {
  let url = '';
  const adapter = new DhanExecutionAdapter(credentials, async (input) => {
    url = String(input);
    return jsonResponse({ orderId: '12345', correlationId: 'bot leg 1', orderStatus: 'PART_TRADED', filledQty: 25 });
  });
  const order = await adapter.getOrderByCorrelationId('bot leg 1');
  assert.equal(url, 'https://api.dhan.co/v2/orders/external/bot%20leg%201');
  assert.equal(order.orderStatus, 'PART_TRADED');
  assert.equal(order.filledQty, 25);
});

test('Dhan adapter maps HTTP errors safely and treats server errors on mutations as ambiguous', async () => {
  const clientErrorAdapter = new DhanExecutionAdapter(credentials, async () => jsonResponse({ error: credentials.accessToken }, 400));
  await assert.rejects(clientErrorAdapter.placeOrder(marketOrder), (error: unknown) => {
    assert.ok(error instanceof DhanExecutionApiError);
    assert.equal(error.status, 400);
    assert.equal(error.message.includes(credentials.accessToken), false);
    return true;
  });
  const serverErrorAdapter = new DhanExecutionAdapter(credentials, async () => jsonResponse({}, 503));
  await assert.rejects(serverErrorAdapter.cancelOrder('12345'), BrokerMutationUncertainError);
});

test('Dhan adapter uses documented methods for modify and cancel and maps strategy products', async () => {
  const calls: Array<{ url: string; method: string; body?: string }> = [];
  const adapter = new DhanExecutionAdapter(credentials, async (input, init) => {
    calls.push({ url: String(input), method: init?.method || 'GET', ...(init?.body ? { body: String(init.body) } : {}) });
    return init?.method === 'DELETE'
      ? jsonResponse(null, 202)
      : jsonResponse({ orderId: '12345', orderStatus: 'TRANSIT' });
  });
  await adapter.modifyOrder('12345', { orderType: 'LIMIT', validity: 'DAY', quantity: 10, price: 25.5 });
  const cancelled = await adapter.cancelOrder('12345');
  assert.equal(calls[0].method, 'PUT');
  assert.equal(calls[0].url, 'https://api.dhan.co/v2/orders/12345');
  assert.equal(JSON.parse(calls[0].body || '{}').quantity, '10');
  assert.equal(calls[1].method, 'DELETE');
  assert.equal(cancelled.orderStatus, 'UNKNOWN');
  assert.equal(mapStrategyProductToDhan('MIS'), 'INTRADAY');
  assert.equal(mapStrategyProductToDhan('CNC'), 'CNC');
  assert.equal(mapStrategyProductToDhan('NRML'), 'MARGIN');
});

test('Dhan profile response must match the configured client ID and order reads are available for reconciliation', async () => {
  const adapter = new DhanExecutionAdapter(credentials, async (input) => {
    const url = String(input);
    if (url.endsWith('/profile')) return jsonResponse({ dhanClientId: credentials.clientId, tokenValidity: '21/11/2026 23:59' });
    if (url.endsWith('/orders')) return jsonResponse([{ orderId: '1', orderStatus: 'PENDING' }]);
    if (url.endsWith('/trades') || url.includes('/trades/')) return jsonResponse([{ orderId: '1', tradedQty: 10 }]);
    if (url.endsWith('/positions')) return jsonResponse([{ securityId: '123456', netQty: 10 }]);
    return jsonResponse({});
  });
  assert.equal((await adapter.getProfile()).clientId, credentials.clientId);
  assert.equal((await adapter.getOrders()).length, 1);
  assert.equal((await adapter.getTrades()).length, 1);
  assert.equal((await adapter.getTradesForOrder('1')).length, 1);
  assert.equal((await adapter.getPositions()).length, 1);

  const mismatch = new DhanExecutionAdapter(credentials, async () => jsonResponse({ dhanClientId: '999999999' }));
  await assert.rejects(mismatch.getProfile(), /does not match/);
});

test('Dhan static-IP readiness reads the configured whitelist without mutating broker settings', async () => {
  let calledUrl = '';
  let calledMethod = '';
  let calledToken = '';
  const adapter = new DhanExecutionAdapter(credentials, async (input, init) => {
    calledUrl = String(input);
    calledMethod = init?.method || 'GET';
    calledToken = new Headers(init?.headers).get('access-token') || '';
    return jsonResponse({ primaryIP: '203.0.113.7', secondaryIP: '' });
  });

  const result = await adapter.getConfiguredIps();
  assert.equal(calledUrl, 'https://api.dhan.co/v2/ip/getIP');
  assert.equal(calledMethod, 'GET');
  assert.equal(calledToken, credentials.accessToken);
  assert.deepEqual(result, { primaryIP: '203.0.113.7', secondaryIP: '' });
});

test('Dhan fund-limit reads normalize the documented available-balance field and enforce account ownership', async () => {
  let calledUrl = '';
  let calledMethod = '';
  const adapter = new DhanExecutionAdapter(credentials, async (input, init) => {
    calledUrl = String(input);
    calledMethod = init?.method || 'GET';
    return jsonResponse({ data: { dhanClientId: credentials.clientId, availabelBalance: 98440, sodLimit: 113642,
      collateralAmount: 0, utilizedAmount: 15202, withdrawableBalance: 98310 } });
  });
  assert.deepEqual(await adapter.getFundLimits(), {
    availableBalance: 98440, sodLimit: 113642, collateralAmount: 0, utilizedAmount: 15202, withdrawableBalance: 98310,
  });
  assert.equal(calledUrl, 'https://api.dhan.co/v2/fundlimit');
  assert.equal(calledMethod, 'GET');

  const mismatched = new DhanExecutionAdapter(credentials, async () => jsonResponse({
    dhanClientId: '999999999', availabelBalance: 1000,
  }));
  await assert.rejects(mismatched.getFundLimits(), /does not match the configured client ID/);
  const invalid = new DhanExecutionAdapter(credentials, async () => jsonResponse({
    dhanClientId: credentials.clientId, availabelBalance: 'not-a-number',
  }));
  await assert.rejects(invalid.getFundLimits(), /invalid available-balance/);
});

test('Dhan multi-order margin includes existing positions and open orders with the proposed strategy basket', async () => {
  let capturedUrl = '';
  let capturedInit: RequestInit | undefined;
  const adapter = new DhanExecutionAdapter(credentials, async (input, init) => {
    capturedUrl = String(input);
    capturedInit = init;
    return jsonResponse({ data: { total_margin: '87500.00', span_margin: '62000.00', exposure_margin: '25500.00', hedge_benefit: '12000.00', currency: 'INR' } });
  });
  const margin = await adapter.calculateMultiOrderMargin([
    { exchangeSegment: 'NSE_FNO', transactionType: 'BUY', quantity: 65, productType: 'INTRADAY', securityId: '123456', price: 52.5 },
    { exchangeSegment: 'NSE_FNO', transactionType: 'SELL', quantity: 65, productType: 'INTRADAY', securityId: '123457', price: 38.25 },
  ]);
  const payload = JSON.parse(String(capturedInit?.body));
  assert.equal(capturedUrl, 'https://api.dhan.co/v2/margincalculator/multi');
  assert.equal(capturedInit?.method, 'POST');
  assert.equal(new Headers(capturedInit?.headers).get('access-token'), credentials.accessToken);
  assert.equal(payload.dhanClientId, credentials.clientId);
  assert.equal(payload.includePosition, true);
  assert.equal(payload.includeOrders, true);
  assert.equal(payload.scripts.length, 2);
  assert.equal(payload.scripts[0].triggerPrice, 0);
  assert.deepEqual(margin, { totalMargin: 87500, spanMargin: 62000, exposureMargin: 25500, hedgeBenefit: 12000, currency: 'INR' });
});

test('Dhan multi-order margin rejects invalid legs and malformed broker results before they can be treated as ready', async () => {
  let calls = 0;
  const adapter = new DhanExecutionAdapter(credentials, async () => { calls++; return jsonResponse({ total_margin: 'unknown' }); });
  await assert.rejects(adapter.calculateMultiOrderMargin([]), /one to six option legs/);
  await assert.rejects(adapter.calculateMultiOrderMargin([{ exchangeSegment: 'NSE_FNO', transactionType: 'SELL', quantity: 0,
    productType: 'INTRADAY', securityId: '123456', price: 52 }]), /invalid option leg/);
  await assert.rejects(adapter.calculateMultiOrderMargin([{ exchangeSegment: 'NSE_FNO', transactionType: 'SELL', quantity: 65,
    productType: 'INTRADAY', securityId: '123456', price: 52 }]), /invalid multi-order margin result/);
  assert.equal(calls, 1);
});
