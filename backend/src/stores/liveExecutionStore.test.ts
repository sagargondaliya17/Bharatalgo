import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isolateTestDataDirectory } from './testDataDirectory';
import { DatabaseSync } from 'node:sqlite';
import { BrokerMutationUncertainError, DhanExecutionApiError, type DhanOrderRequest } from './dhanExecutionAdapter';
import { dispatchConfirmedLiveOrder, dispatchConfirmedLiveOrderGroup, reconcileUnknownLiveOrderIntent } from './liveExecutionCoordinator';
import {
  claimLiveOrderIntent,
  confirmLiveOrderIntent,
  confirmLiveOrderPreviewGroup,
  createLiveOrderPreview,
  createLiveOrderPreviewGroup,
  getLiveOrderIntent,
  getLiveExecutionControl,
  listLiveOrderIntentGroup,
  listLiveOrderEvents,
  setLiveExecutionHalted,
  markLiveOrderUnknown,
  recordLiveBrokerOrderUpdate,
} from './liveExecutionStore';

const order = {
  transactionType: 'BUY', exchangeSegment: 'NSE_FNO', productType: 'INTRADAY', orderType: 'MARKET',
  validity: 'DAY', securityId: '123456', quantity: 50,
} as const;
const idempotencyKey = 'intent_key_123456';
const clearPositions = async () => [{ realizedProfit: 0, unrealizedProfit: 0 }];

function enableLiveDispatch(userId = 'usr_a') {
  setLiveExecutionHalted(userId, false);
}

test('live order routing starts halted per account and records explicit enable and halt events', () => inTempDirectory(() => {
  assert.deepEqual(getLiveExecutionControl('usr_a'), { halted: true, updatedAt: 0 });
  enableLiveDispatch('usr_a');
  assert.equal(getLiveExecutionControl('usr_a').halted, false);
  assert.equal(getLiveExecutionControl('usr_b').halted, true);
  const halted = setLiveExecutionHalted('usr_a', true, 5_000);
  assert.deepEqual(halted, { halted: true, updatedAt: 5_000, eventCode: 'USER_HALTED' });
}));

test('atomic intent claim refuses dispatch unless the account live kill switch is enabled', () => inTempDirectory(() => {
  const item = preview();
  confirm('usr_a', item);
  assert.throws(() => claimLiveOrderIntent('usr_a', item.intent.id), /live order kill switch is active/);
  assert.equal(getLiveOrderIntent('usr_a', item.intent.id)?.status, 'CONFIRMED');
  enableLiveDispatch();
  assert.equal(claimLiveOrderIntent('usr_a', item.intent.id).status, 'DISPATCHING');
}));

async function inTempDirectory<T>(run: (directory: string) => T | Promise<T>): Promise<T> {
  const originalCwd = process.cwd();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'algotrade-live-execution-'));
  const restoreDataDirectory = isolateTestDataDirectory(directory);
  try { process.chdir(directory); return await run(directory); }
  finally { restoreDataDirectory(); process.chdir(originalCwd); fs.rmSync(directory, { recursive: true, force: true }); }
}

function preview(userId = 'usr_a', request: Omit<DhanOrderRequest, 'correlationId'> = order) {
  return createLiveOrderPreview({ userId, strategyId: 'strategy_1', idempotencyKey, request });
}

function confirm(userId: string, item: ReturnType<typeof preview>) {
  return confirmLiveOrderIntent({ userId, intentId: item.intent.id, previewHash: item.previewHash, confirmationText: 'PLACE THIS LIVE ORDER' });
}

test('live order previews are idempotent, account-scoped, and reject key reuse with changed parameters', () => inTempDirectory(() => {
  const first = preview();
  const duplicate = preview();
  assert.equal(first.created, true);
  assert.equal(duplicate.created, false);
  assert.equal(duplicate.intent.id, first.intent.id);
  assert.equal(first.intent.status, 'PREVIEW');
  assert.equal(first.intent.correlationId.length <= 30, true);
  assert.equal(getLiveOrderIntent('usr_b', first.intent.id), null);
  assert.throws(() => preview('usr_a', { ...order, quantity: 25 }), /already bound to a different order preview/);
  assert.equal(listLiveOrderEvents('usr_a', first.intent.id)[0].eventCode, 'PREVIEW_CREATED');
}));

test('live order confirmation requires the unchanged preview hash, exact confirmation phrase, and an unexpired preview', () => inTempDirectory(() => {
  const item = preview();
  assert.throws(() => confirmLiveOrderIntent({ userId: 'usr_a', intentId: item.intent.id, previewHash: 'wrong', confirmationText: 'PLACE THIS LIVE ORDER' }), /preview changed/);
  assert.throws(() => confirmLiveOrderIntent({ userId: 'usr_a', intentId: item.intent.id, previewHash: item.previewHash, confirmationText: 'CONFIRM' }), /confirmation text/);
  assert.equal(confirm('usr_a', item).status, 'CONFIRMED');

  const expired = createLiveOrderPreview({ userId: 'usr_a', strategyId: 'strategy_2', idempotencyKey: 'intent_key_expired1', request: order }, 1_000);
  assert.throws(() => confirmLiveOrderIntent({ userId: 'usr_a', intentId: expired.intent.id, previewHash: expired.previewHash, confirmationText: 'PLACE THIS LIVE ORDER' }, 121_001), /expired/);
}));

test('multi-leg preview groups are persisted atomically and idempotently', () => inTempDirectory(() => {
  const groupId = `lopg_${'a'.repeat(32)}`;
  const input = { userId: 'usr_a', strategyId: 'strategy_1', groupId, orders: [
    { idempotencyKey: 'group_buy_leg_0001', request: order },
    { idempotencyKey: 'group_sell_leg_0002', request: { ...order, transactionType: 'SELL' as const, securityId: '123457' } },
  ] };
  const created = createLiveOrderPreviewGroup(input, 2_000);
  assert.equal(created.previews.length, 2);
  assert.ok(created.previews.every((preview) => preview.created && preview.intent.groupId === groupId && preview.intent.status === 'PREVIEW'));
  assert.deepEqual(created.previews.map((preview) => preview.intent.groupOrder), [0, 1]);
  assert.deepEqual(listLiveOrderIntentGroup('usr_a', groupId).map((intent) => intent.id), created.previews.map((preview) => preview.intent.id));
  const repeated = createLiveOrderPreviewGroup(input, 3_000);
  assert.ok(repeated.previews.every((preview) => !preview.created));
  assert.deepEqual(repeated.previews.map((preview) => preview.intent.id), created.previews.map((preview) => preview.intent.id));
  assert.throws(() => createLiveOrderPreviewGroup({ ...input, orders: input.orders.slice(0, 1) }), /partially present/);
}));

test('multi-leg confirmation requires every unchanged, unexpired preview and updates the group atomically', () => inTempDirectory(() => {
  const groupId = `lopg_${'b'.repeat(32)}`;
  const batch = createLiveOrderPreviewGroup({ userId: 'usr_a', strategyId: 'strategy_1', groupId, orders: [
    { idempotencyKey: 'confirm_buy_leg_0001', request: order },
    { idempotencyKey: 'confirm_sell_leg_0002', request: { ...order, transactionType: 'SELL' as const, securityId: '123457' } },
  ] }, 5_000);
  const previews = batch.previews.map(({ intent, previewHash }) => ({ intentId: intent.id, previewHash }));
  assert.throws(() => confirmLiveOrderPreviewGroup({ userId: 'usr_a', groupId, confirmationText: 'PLACE THIS LIVE STRATEGY', previews: previews.slice(0, 1) }, 5_100), /complete live strategy preview group/);
  assert.throws(() => confirmLiveOrderPreviewGroup({ userId: 'usr_a', groupId, confirmationText: 'PLACE THIS LIVE STRATEGY', previews: previews.map((item, index) => index ? { ...item, previewHash: 'wrong' } : item) }, 5_100), /preview changed/);
  assert.ok(batch.previews.every(({ intent }) => getLiveOrderIntent('usr_a', intent.id)?.status === 'PREVIEW'));
  assert.throws(() => confirmLiveOrderPreviewGroup({ userId: 'usr_a', groupId, confirmationText: 'CONFIRM', previews }, 5_100), /confirmation text/);
  const confirmed = confirmLiveOrderPreviewGroup({ userId: 'usr_a', groupId, confirmationText: 'PLACE THIS LIVE STRATEGY', previews }, 5_100);
  assert.equal(confirmed.length, 2);
  assert.ok(confirmed.every((intent) => intent.status === 'CONFIRMED'));
  assert.ok(confirmed.every((intent) => listLiveOrderEvents('usr_a', intent.id).at(-1)?.eventCode === 'USER_CONFIRMED_STRATEGY_GROUP'));
}));

test('multi-leg confirmation fails closed when legacy records have no persisted leg order', () => inTempDirectory(() => {
  const groupId = `lopg_${'c'.repeat(32)}`;
  const batch = createLiveOrderPreviewGroup({ userId: 'usr_a', strategyId: 'strategy_1', groupId, orders: [
    { idempotencyKey: 'legacy_order_buy_001', request: order },
    { idempotencyKey: 'legacy_order_sell_02', request: { ...order, transactionType: 'SELL' as const, securityId: '123457' } },
  ] });
  const db = new DatabaseSync(path.join(process.cwd(), 'data', 'live_execution.sqlite'));
  db.prepare('UPDATE live_order_intents SET group_order=NULL WHERE group_id=?').run(groupId);
  db.close();
  assert.throws(() => confirmLiveOrderPreviewGroup({ userId: 'usr_a', groupId, confirmationText: 'PLACE THIS LIVE STRATEGY',
    previews: batch.previews.map(({ intent, previewHash }) => ({ intentId: intent.id, previewHash })) }), /no verified leg order/);
}));

test('confirmed strategy legs dispatch in preview order and stop when a leg is not fully filled', async () => inTempDirectory(async () => {
  const groupId = `lopg_${'d'.repeat(32)}`;
  const batch = createLiveOrderPreviewGroup({ userId: 'usr_a', strategyId: 'strategy_1', groupId, orders: [
    { idempotencyKey: 'dispatch_buy_leg_0001', request: order },
    { idempotencyKey: 'dispatch_sell_leg_0002', request: { ...order, transactionType: 'SELL' as const, securityId: '123457' } },
  ] });
  confirmLiveOrderPreviewGroup({ userId: 'usr_a', groupId, confirmationText: 'PLACE THIS LIVE STRATEGY',
    previews: batch.previews.map(({ intent, previewHash }) => ({ intentId: intent.id, previewHash })) });
  enableLiveDispatch();
  const calls: string[] = [];
  const completed = await dispatchConfirmedLiveOrderGroup({ userId: 'usr_a', groupId,
    orderedIntentIds: batch.previews.map(({ intent }) => intent.id), maxDailyLossINR: 25_000, adapter: {
      placeOrder: async (request) => { calls.push(request.securityId); return { orderId: request.securityId === '123456' ? '100001' : '100002', orderStatus: 'TRADED' as const }; },
      getOrderByCorrelationId: async () => ({}),
      getPositions: async () => [{ realizedProfit: 0, unrealizedProfit: 0 }],
    } });
  assert.equal(completed.status, 'COMPLETED', JSON.stringify(completed));
  assert.deepEqual(calls, ['123456', '123457']);
  assert.ok(completed.intents.every((intent) => intent.status === 'TRADED' && intent.filledQuantity === intent.request.quantity));
}));

test('strategy group dispatch does not submit later legs while an earlier leg is pending', async () => inTempDirectory(async () => {
  const groupId = `lopg_${'e'.repeat(32)}`;
  const batch = createLiveOrderPreviewGroup({ userId: 'usr_a', strategyId: 'strategy_1', groupId, orders: [
    { idempotencyKey: 'pending_buy_leg_0001', request: order },
    { idempotencyKey: 'pending_sell_leg_0002', request: { ...order, transactionType: 'SELL' as const, securityId: '123457' } },
  ] });
  confirmLiveOrderPreviewGroup({ userId: 'usr_a', groupId, confirmationText: 'PLACE THIS LIVE STRATEGY',
    previews: batch.previews.map(({ intent, previewHash }) => ({ intentId: intent.id, previewHash })) });
  enableLiveDispatch();
  const calls: string[] = [];
  const result = await dispatchConfirmedLiveOrderGroup({ userId: 'usr_a', groupId,
    orderedIntentIds: batch.previews.map(({ intent }) => intent.id), maxDailyLossINR: 25_000, adapter: {
      placeOrder: async (request) => { calls.push(request.securityId); return { orderId: '200001', orderStatus: 'PENDING' as const }; },
      getOrderByCorrelationId: async () => ({}),
      getPositions: async () => [{ realizedProfit: 0, unrealizedProfit: 0 }],
    } });
  assert.equal(result.status, 'INCOMPLETE');
  assert.deepEqual(calls, ['123456']);
  assert.deepEqual(result.remainingIntentIds, [batch.previews[1].intent.id]);
  assert.equal(getLiveOrderIntent('usr_a', batch.previews[1].intent.id)?.status, 'CONFIRMED');
}));

test('strategy group dispatch stops before a new leg when account daily loss is reached', async () => inTempDirectory(async () => {
  const groupId = `lopg_${'b'.repeat(32)}`;
  const batch = createLiveOrderPreviewGroup({ userId: 'usr_a', strategyId: 'strategy_1', groupId, orders: [
    { idempotencyKey: 'risk_buy_leg_00001', request: order },
    { idempotencyKey: 'risk_sell_leg_00002', request: { ...order, transactionType: 'SELL' as const, securityId: '123457' } },
  ] });
  confirmLiveOrderPreviewGroup({ userId: 'usr_a', groupId, confirmationText: 'PLACE THIS LIVE STRATEGY',
    previews: batch.previews.map(({ intent, previewHash }) => ({ intentId: intent.id, previewHash })) });
  enableLiveDispatch();
  let placementCalls = 0;
  const result = await dispatchConfirmedLiveOrderGroup({ userId: 'usr_a', groupId, maxDailyLossINR: 25_000,
    orderedIntentIds: batch.previews.map(({ intent }) => intent.id), adapter: {
      placeOrder: async () => { placementCalls++; return { orderId: '500001', orderStatus: 'TRADED' as const }; },
      getOrderByCorrelationId: async () => ({}),
      getPositions: async () => [{ realizedProfit: -25_000, unrealizedProfit: 0 }],
    } });
  assert.equal(result.status, 'RISK_BLOCKED');
  assert.equal(placementCalls, 0);
  assert.deepEqual(result.remainingIntentIds, batch.previews.map(({ intent }) => intent.id));
  assert.match(result.riskBlockReason || '', /daily-loss limit/);
  assert.ok(batch.previews.every(({ intent }) => getLiveOrderIntent('usr_a', intent.id)?.status === 'CONFIRMED'));
}));

test('strategy group dispatch is blocked by the default active live kill switch', async () => inTempDirectory(async () => {
  const groupId = `lopg_${'9'.repeat(32)}`;
  const batch = createLiveOrderPreviewGroup({ userId: 'usr_a', strategyId: 'strategy_1', groupId, orders: [
    { idempotencyKey: 'halt_buy_leg_000001', request: order },
  ] });
  confirmLiveOrderPreviewGroup({ userId: 'usr_a', groupId, confirmationText: 'PLACE THIS LIVE STRATEGY',
    previews: batch.previews.map(({ intent, previewHash }) => ({ intentId: intent.id, previewHash })) });
  let positionCalls = 0;
  let placementCalls = 0;
  const result = await dispatchConfirmedLiveOrderGroup({ userId: 'usr_a', groupId, maxDailyLossINR: 25_000,
    orderedIntentIds: batch.previews.map(({ intent }) => intent.id), adapter: {
      getPositions: async () => { positionCalls++; return clearPositions(); },
      placeOrder: async () => { placementCalls++; return { orderId: '900001', orderStatus: 'TRADED' as const }; },
      getOrderByCorrelationId: async () => ({}),
    } });
  assert.equal(result.status, 'RISK_BLOCKED');
  assert.match(result.riskBlockReason || '', /kill switch is active/);
  assert.equal(positionCalls, 0);
  assert.equal(placementCalls, 0);
}));

test('read-only reconciliation refreshes pending orders and preserves state when the order book lags', async () => inTempDirectory(async () => {
  const item = preview();
  confirm('usr_a', item);
  enableLiveDispatch();
  await dispatchConfirmedLiveOrder({ userId: 'usr_a', intentId: item.intent.id, maxDailyLossINR: 25_000, adapter: {
    placeOrder: async () => ({ orderId: '300001', orderStatus: 'PENDING' as const }),
    getOrderByCorrelationId: async () => ({}),
    getPositions: clearPositions,
  } });
  let current = getLiveOrderIntent('usr_a', item.intent.id)!;
  assert.equal(current.status, 'PENDING');
  const delayed = await reconcileUnknownLiveOrderIntent({ userId: 'usr_a', intentId: item.intent.id,
    expectedClientId: '1234567890', adapter: { getOrderByCorrelationId: async () => { throw new DhanExecutionApiError('not in order book yet', 404); } } });
  assert.equal(delayed.status, 'PENDING');
  const refreshed = await reconcileUnknownLiveOrderIntent({ userId: 'usr_a', intentId: item.intent.id,
    expectedClientId: '1234567890', adapter: { getOrderByCorrelationId: async (correlationId) => ({
      dhanClientId: '1234567890', correlationId, orderId: '300001', orderStatus: 'TRADED', filledQty: 50,
      averageTradedPrice: 45.5, securityId: '123456', transactionType: 'BUY', quantity: '50',
    }) } });
  assert.equal(refreshed.status, 'TRADED');
  assert.equal(refreshed.filledQuantity, 50);
}));

test('a confirmed group resumes after pending first-leg reconciliation without duplicating its placement', async () => inTempDirectory(async () => {
  const groupId = `lopg_${'f'.repeat(32)}`;
  const batch = createLiveOrderPreviewGroup({ userId: 'usr_a', strategyId: 'strategy_1', groupId, orders: [
    { idempotencyKey: 'resume_buy_leg_0001', request: order },
    { idempotencyKey: 'resume_sell_leg_0002', request: { ...order, transactionType: 'SELL' as const, securityId: '123457' } },
  ] });
  confirmLiveOrderPreviewGroup({ userId: 'usr_a', groupId, confirmationText: 'PLACE THIS LIVE STRATEGY',
    previews: batch.previews.map(({ intent, previewHash }) => ({ intentId: intent.id, previewHash })) });
  enableLiveDispatch();
  const placeCalls: string[] = [];
  let firstAttempt = true;
  const adapter = {
    getPositions: async () => [{ realizedProfit: 0, unrealizedProfit: 0 }],
    placeOrder: async (request: DhanOrderRequest) => {
      placeCalls.push(request.securityId);
      if (firstAttempt) { firstAttempt = false; return { orderId: '400001', orderStatus: 'PENDING' as const }; }
      return { orderId: request.securityId === '123456' ? '400001' : '400002', orderStatus: 'TRADED' as const };
    },
    getOrderByCorrelationId: async (correlationId: string) => {
      const first = getLiveOrderIntent('usr_a', batch.previews[0].intent.id)!;
      assert.equal(correlationId, first.correlationId);
      return { dhanClientId: '1234567890', correlationId, orderId: '400001', orderStatus: 'TRADED', filledQty: 50,
        securityId: '123456', transactionType: 'BUY', quantity: '50' };
    },
  };
  const orderedIntentIds = batch.previews.map(({ intent }) => intent.id);
  const pending = await dispatchConfirmedLiveOrderGroup({ userId: 'usr_a', groupId, orderedIntentIds, adapter, maxDailyLossINR: 25_000 });
  assert.equal(pending.status, 'INCOMPLETE');
  const reconciled = await reconcileUnknownLiveOrderIntent({ userId: 'usr_a', intentId: orderedIntentIds[0],
    expectedClientId: '1234567890', adapter });
  assert.equal(reconciled.status, 'TRADED');
  const resumed = await dispatchConfirmedLiveOrderGroup({ userId: 'usr_a', groupId, orderedIntentIds, adapter, maxDailyLossINR: 25_000 });
  assert.equal(resumed.status, 'COMPLETED');
  assert.deepEqual(placeCalls, ['123456', '123457']);
  assert.deepEqual(resumed.intents.map((intent) => intent.status), ['TRADED', 'TRADED']);
}));

test('live intent schema v1 migrates additively to grouped previews', () => inTempDirectory((directory) => {
  fs.mkdirSync(path.join(directory, 'data'), { recursive: true });
  const db = new DatabaseSync(path.join(directory, 'data', 'live_execution.sqlite'));
  db.exec(`CREATE TABLE live_order_intents (
    intent_id TEXT PRIMARY KEY,user_id TEXT NOT NULL,strategy_id TEXT NOT NULL,idempotency_key TEXT NOT NULL,
    correlation_id TEXT NOT NULL UNIQUE,request_json TEXT NOT NULL,request_hash TEXT NOT NULL,
    status TEXT NOT NULL,broker_order_id TEXT,filled_quantity INTEGER NOT NULL DEFAULT 0,average_fill_price REAL,
    error_code TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,
    UNIQUE(user_id,idempotency_key),UNIQUE(user_id,broker_order_id));
    CREATE TABLE live_order_events(event_id INTEGER PRIMARY KEY AUTOINCREMENT,user_id TEXT NOT NULL,intent_id TEXT NOT NULL,
      status TEXT NOT NULL,filled_quantity INTEGER NOT NULL,average_fill_price REAL,event_code TEXT,created_at INTEGER NOT NULL);
    PRAGMA user_version=1;`);
  const now = Date.now();
  const legacyRequest = { ...order, correlationId: 'alg-legacy-preview' };
  const legacyHash = createHash('sha256').update(JSON.stringify({ strategyId: 'strategy_1',
    request: { ...legacyRequest, correlationId: '' } })).digest('hex');
  db.prepare(`INSERT INTO live_order_intents(intent_id,user_id,strategy_id,idempotency_key,correlation_id,request_json,request_hash,status,
    broker_order_id,filled_quantity,average_fill_price,error_code,created_at,updated_at,expires_at)
    VALUES(?,?,?,?,?,?,?,'PREVIEW',NULL,0,NULL,NULL,?,?,?)`).run(`loi_${'c'.repeat(36)}`, 'usr_a', 'strategy_1', idempotencyKey,
      legacyRequest.correlationId, JSON.stringify(legacyRequest), legacyHash, now, now, now + 120_000);
  db.close();
  const item = preview();
  assert.equal(item.created, false);
  assert.equal(item.intent.id, `loi_${'c'.repeat(36)}`);
  assert.equal(item.intent.status, 'PREVIEW');
  const migrated = new DatabaseSync(path.join(directory, 'data', 'live_execution.sqlite'));
  assert.ok((migrated.prepare('PRAGMA table_info(live_order_intents)').all() as Array<{ name: string }>).some((column) => column.name === 'group_id'));
  assert.ok((migrated.prepare('PRAGMA table_info(live_order_intents)').all() as Array<{ name: string }>).some((column) => column.name === 'group_order'));
  assert.equal(Number((migrated.prepare('PRAGMA user_version').get() as { user_version: number }).user_version), 4);
  migrated.close();
}));

test('confirmed live order intents can be claimed once and broker fill updates cannot move backwards', () => inTempDirectory(() => {
  const item = preview();
  confirm('usr_a', item);
  enableLiveDispatch();
  const claimed = claimLiveOrderIntent('usr_a', item.intent.id);
  assert.equal(claimed.status, 'DISPATCHING');
  assert.throws(() => claimLiveOrderIntent('usr_a', item.intent.id), /cannot be dispatched from DISPATCHING/);
  const partial = recordLiveBrokerOrderUpdate({ userId: 'usr_a', intentId: item.intent.id, brokerOrderId: '55555', brokerStatus: 'PART_TRADED', filledQuantity: 25, averageFillPrice: 44.5 });
  assert.equal(partial.status, 'PART_TRADED');
  assert.equal(partial.filledQuantity, 25);
  assert.equal(partial.averageFillPrice, 44.5);
  assert.throws(() => recordLiveBrokerOrderUpdate({ userId: 'usr_a', intentId: item.intent.id, brokerOrderId: '55555', brokerStatus: 'PENDING', filledQuantity: 10 }), /moved backwards/);
  const traded = recordLiveBrokerOrderUpdate({ userId: 'usr_a', intentId: item.intent.id, brokerOrderId: '55555', brokerStatus: 'TRADED', filledQuantity: 50, averageFillPrice: 45 });
  assert.equal(traded.status, 'TRADED');
  assert.equal(traded.filledQuantity, 50);
  assert.throws(() => recordLiveBrokerOrderUpdate({ userId: 'usr_a', intentId: item.intent.id, brokerOrderId: '55555', brokerStatus: 'PENDING', filledQuantity: 50 }), /terminal/);
}));

test('a confirmed preview that expires before dispatch is marked expired without contacting the broker', async () => inTempDirectory(async () => {
  const item = createLiveOrderPreview({ userId: 'usr_a', strategyId: 'strategy_1', idempotencyKey,
    request: order }, 1_000);
  confirmLiveOrderIntent({ userId: 'usr_a', intentId: item.intent.id, previewHash: item.previewHash,
    confirmationText: 'PLACE THIS LIVE ORDER' }, 2_000);
  let placeCalls = 0;
  let positionCalls = 0;
  const expired = await dispatchConfirmedLiveOrder({ userId: 'usr_a', intentId: item.intent.id, maxDailyLossINR: 25_000, now: 121_001, adapter: {
    placeOrder: async () => { placeCalls++; return { orderId: '1', orderStatus: 'PENDING' as const }; },
    getOrderByCorrelationId: async () => ({}),
    getPositions: async () => { positionCalls++; return clearPositions(); },
  } });
  assert.equal(expired.status, 'EXPIRED');
  assert.equal(placeCalls, 0);
  assert.equal(positionCalls, 0);
  assert.equal(listLiveOrderEvents('usr_a', item.intent.id).at(-1)?.eventCode, 'CONFIRMED_PREVIEW_EXPIRED_BEFORE_DISPATCH');
}));

test('uncertain placements are recorded and reconciled by correlation ID without retrying placement', async () => inTempDirectory(async () => {
  const item = preview();
  confirm('usr_a', item);
  enableLiveDispatch();
  let placeCalls = 0;
  let lookupCalls = 0;
  const adapter = {
    placeOrder: async () => { placeCalls++; throw new BrokerMutationUncertainError(); },
    getPositions: clearPositions,
    getOrderByCorrelationId: async (correlationId: string) => {
      lookupCalls++;
      assert.equal(correlationId, item.intent.correlationId);
      if (lookupCalls === 1) throw new DhanExecutionApiError('not found', 404);
      return { orderId: '98765', correlationId, orderStatus: 'PART_TRADED', filledQty: 20, averageTradedPrice: 45.25 };
    },
  };
  const uncertain = await dispatchConfirmedLiveOrder({ userId: 'usr_a', intentId: item.intent.id, adapter, maxDailyLossINR: 25_000 });
  assert.equal(uncertain.status, 'UNKNOWN');
  const stillUnknown = await dispatchConfirmedLiveOrder({ userId: 'usr_a', intentId: item.intent.id, adapter, maxDailyLossINR: 25_000 });
  assert.equal(stillUnknown.status, 'UNKNOWN');
  const reconciled = await dispatchConfirmedLiveOrder({ userId: 'usr_a', intentId: item.intent.id, adapter, maxDailyLossINR: 25_000 });
  assert.equal(reconciled.status, 'PART_TRADED');
  assert.equal(reconciled.filledQuantity, 20);
  assert.equal(reconciled.averageFillPrice, 45.25);
  assert.equal(placeCalls, 1);
}));

test('manual reconciliation accepts only the matching Dhan account and correlation ID', async () => inTempDirectory(async () => {
  const item = preview();
  confirm('usr_a', item);
  enableLiveDispatch();
  await dispatchConfirmedLiveOrder({ userId: 'usr_a', intentId: item.intent.id, maxDailyLossINR: 25_000, adapter: {
    placeOrder: async () => { throw new BrokerMutationUncertainError(); },
    getOrderByCorrelationId: async () => { throw new DhanExecutionApiError('temporarily unavailable', 503); },
    getPositions: clearPositions,
  } });
  const adapter = { getOrderByCorrelationId: async (correlationId: string) => ({
    dhanClientId: '1234567890', correlationId, orderId: '98766', orderStatus: 'TRADED', filledQty: 50, averageTradedPrice: 45,
    securityId: '123456', transactionType: 'BUY', quantity: '50',
  }) };
  const wrongAccount = await reconcileUnknownLiveOrderIntent({ userId: 'usr_a', intentId: item.intent.id,
    expectedClientId: '0000000000', adapter });
  assert.equal(wrongAccount.status, 'UNKNOWN');
  const wrongContract = await reconcileUnknownLiveOrderIntent({ userId: 'usr_a', intentId: item.intent.id,
    expectedClientId: '1234567890', adapter: { getOrderByCorrelationId: async (correlationId) => ({
      dhanClientId: '1234567890', correlationId, orderId: '98767', orderStatus: 'TRADED', filledQty: 50,
      securityId: '999999', transactionType: 'BUY', quantity: '50',
    }) } });
  assert.equal(wrongContract.status, 'UNKNOWN');
  const reconciled = await reconcileUnknownLiveOrderIntent({ userId: 'usr_a', intentId: item.intent.id,
    expectedClientId: '1234567890', adapter });
  assert.equal(reconciled.status, 'TRADED');
  assert.equal(reconciled.filledQuantity, 50);
}));

test('known broker rejection is persisted without exposing raw broker text', async () => inTempDirectory(async () => {
  const item = preview();
  confirm('usr_a', item);
  enableLiveDispatch();
  const adapter = {
    placeOrder: async () => { throw new DhanExecutionApiError('private provider text', 400); },
    getOrderByCorrelationId: async () => { throw new Error('must not query after a known rejection'); },
    getPositions: clearPositions,
  };
  const rejected = await dispatchConfirmedLiveOrder({ userId: 'usr_a', intentId: item.intent.id, adapter, maxDailyLossINR: 25_000 });
  assert.equal(rejected.status, 'REJECTED');
  assert.equal(rejected.errorCode, 'DHAN_HTTP_400');
  assert.equal(JSON.stringify(rejected).includes('private provider text'), false);
}));

test('a broker status update that proves a full fill can record quantity without an average fill price', async () => inTempDirectory(async () => {
  const item = preview();
  confirm('usr_a', item);
  enableLiveDispatch();
  const adapter = {
    placeOrder: async () => ({ orderId: '54321', orderStatus: 'TRADED' as const }),
    getOrderByCorrelationId: async () => ({}),
    getPositions: clearPositions,
  };
  const filled = await dispatchConfirmedLiveOrder({ userId: 'usr_a', intentId: item.intent.id, adapter, maxDailyLossINR: 25_000 });
  assert.equal(filled.status, 'TRADED');
  assert.equal(filled.filledQuantity, 50);
  assert.equal(filled.averageFillPrice, undefined);
}));
