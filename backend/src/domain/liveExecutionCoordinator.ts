import {
  DhanExecutionApiError,
  type DhanExecutionAdapter,
  type DhanOrderResponse,
  type DhanOrderStatus,
} from './dhanExecutionAdapter';
import {
  claimLiveOrderIntent,
  getLiveOrderIntent,
  getLiveExecutionControl,
  listLiveOrderIntentGroup,
  markLiveOrderRejected,
  markLiveOrderUnknown,
  recordLiveBrokerOrderUpdate,
  type LiveOrderIntent,
} from './liveExecutionStore';
import { assessLiveDailyLoss } from './liveDailyRisk';

function keepOrMarkUnknown(userId: string, intentId: string): LiveOrderIntent {
  const current = getLiveOrderIntent(userId, intentId);
  if (!current) throw new Error('Live order intent was not found for this account.');
  return current.status === 'DISPATCHING' || current.status === 'UNKNOWN'
    ? markLiveOrderUnknown(userId, intentId)
    : current;
}

export class LiveDailyLossBlockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LiveDailyLossBlockError';
  }
}

function brokerFill(response: Record<string, unknown>): { filledQuantity: number; averageFillPrice?: number } {
  const filled = Number(response.filledQty ?? 0);
  const average = Number(response.averageTradedPrice ?? 0);
  return {
    filledQuantity: Number.isSafeInteger(filled) && filled >= 0 ? filled : 0,
    ...(Number.isFinite(average) && average > 0 ? { averageFillPrice: average } : {}),
  };
}

function applyBrokerResponse(userId: string, intentId: string, response: DhanOrderResponse | Record<string, unknown>): LiveOrderIntent {
  const responseRecord = response as Record<string, unknown>;
  const orderId = typeof responseRecord.orderId === 'string' ? responseRecord.orderId : '';
  const status = typeof responseRecord.orderStatus === 'string' ? responseRecord.orderStatus.toUpperCase() as DhanOrderStatus : 'UNKNOWN';
  if (!orderId || !['TRANSIT', 'PENDING', 'REJECTED', 'CANCELLED', 'PART_TRADED', 'TRADED', 'EXPIRED', 'UNKNOWN'].includes(status)) {
    return keepOrMarkUnknown(userId, intentId);
  }
  const current = getLiveOrderIntent(userId, intentId);
  if (!current) throw new Error('Live order intent was not found for this account.');
  if (status === 'PART_TRADED' && responseRecord.filledQty === undefined) return keepOrMarkUnknown(userId, intentId);
  const fills = brokerFill(responseRecord);
  if (status === 'TRADED' && responseRecord.filledQty === undefined) fills.filledQuantity = current.request.quantity;
  if (status === 'REJECTED') return markLiveOrderRejected(userId, intentId, 'DHAN_ORDER_REJECTED');
  return recordLiveBrokerOrderUpdate({
    userId,
    intentId,
    brokerOrderId: orderId,
    brokerStatus: status,
    filledQuantity: fills.filledQuantity,
    ...(fills.averageFillPrice ? { averageFillPrice: fills.averageFillPrice } : {}),
  });
}

async function reconcileUncertainIntent(userId: string, intent: LiveOrderIntent, adapter: Pick<DhanExecutionAdapter, 'getOrderByCorrelationId'>): Promise<LiveOrderIntent> {
  try {
    const response = await adapter.getOrderByCorrelationId(intent.correlationId);
    return applyBrokerResponse(userId, intent.id, response);
  } catch {
    // No second place-order call is allowed: orderbook visibility can lag the initial request.
    return markLiveOrderUnknown(userId, intent.id);
  }
}

/** Read-only broker lookup for a known uncertain placement; this path never retries placement. */
export async function reconcileUnknownLiveOrderIntent(input: {
  userId: string;
  intentId: string;
  expectedClientId: string;
  adapter: Pick<DhanExecutionAdapter, 'getOrderByCorrelationId'>;
}): Promise<LiveOrderIntent> {
  const intent = getLiveOrderIntent(input.userId, input.intentId);
  if (!intent) throw new Error('Live order intent was not found for this account.');
  if (!['UNKNOWN', 'DISPATCHING', 'PENDING', 'PART_TRADED'].includes(intent.status)) {
    throw new Error('Only an unresolved broker order can be reconciled this way.');
  }
  try {
    const response = await input.adapter.getOrderByCorrelationId(intent.correlationId);
    const returnedQuantity = Number(response.quantity);
    if (String(response.dhanClientId || '') !== input.expectedClientId ||
        String(response.correlationId || '') !== intent.correlationId ||
        (response.securityId !== undefined && String(response.securityId) !== intent.request.securityId) ||
        (response.transactionType !== undefined && String(response.transactionType).toUpperCase() !== intent.request.transactionType) ||
        (response.quantity !== undefined && (!Number.isSafeInteger(returnedQuantity) || returnedQuantity !== intent.request.quantity))) {
      return keepOrMarkUnknown(input.userId, intent.id);
    }
    return applyBrokerResponse(input.userId, intent.id, response);
  } catch {
    // A missing row can be eventual consistency. Preserve the last known state and never resend.
    return keepOrMarkUnknown(input.userId, intent.id);
  }
}

/** Dispatches only an explicitly confirmed intent; uncertain results are reconciled, never blindly retried. */
export async function dispatchConfirmedLiveOrder(input: {
  userId: string;
  intentId: string;
  adapter: Pick<DhanExecutionAdapter, 'placeOrder' | 'getOrderByCorrelationId' | 'getPositions'>;
  maxDailyLossINR: unknown;
  now?: number;
}): Promise<LiveOrderIntent> {
  const current = getLiveOrderIntent(input.userId, input.intentId);
  if (!current) throw new Error('Live order intent was not found for this account.');
  if (current.status === 'DISPATCHING' || current.status === 'UNKNOWN') {
    return reconcileUncertainIntent(input.userId, current, input.adapter);
  }
  if (current.status !== 'CONFIRMED') return current;
  if (current.expiresAt <= (input.now ?? Date.now())) {
    return claimLiveOrderIntent(input.userId, input.intentId, input.now);
  }
  if (getLiveExecutionControl(input.userId).halted) {
    throw new LiveDailyLossBlockError('The live order kill switch is active for this account.');
  }
  try {
    const positions = await input.adapter.getPositions();
    const loss = assessLiveDailyLoss({ positions, maxDailyLossINR: input.maxDailyLossINR });
    if (!loss.verified || (loss.enabled && loss.limitReached)) {
      throw new LiveDailyLossBlockError(loss.verified
        ? 'The configured account daily-loss limit has been reached.'
        : (loss.reason || 'The account daily-loss limit could not be verified.'));
    }
  } catch (error) {
    if (error instanceof LiveDailyLossBlockError) throw error;
    throw new LiveDailyLossBlockError('Current account positions could not be verified; no order was dispatched.');
  }
  const claimed = claimLiveOrderIntent(input.userId, input.intentId, input.now);
  if (claimed.status !== 'DISPATCHING') return claimed;
  try {
    const response = await input.adapter.placeOrder(claimed.request);
    return applyBrokerResponse(input.userId, claimed.id, response);
  } catch (error) {
    if (error instanceof DhanExecutionApiError && error.status < 500) {
      return markLiveOrderRejected(input.userId, claimed.id, `DHAN_HTTP_${error.status}`);
    }
    return markLiveOrderUnknown(input.userId, claimed.id);
  }
}

/** Dispatch a confirmed multi-leg group in the exact preview order. Stop at the
 * first non-full fill or uncertain state so later legs cannot compound risk. */
export async function dispatchConfirmedLiveOrderGroup(input: {
  userId: string;
  groupId: string;
  orderedIntentIds: string[];
  adapter: Pick<DhanExecutionAdapter, 'placeOrder' | 'getOrderByCorrelationId' | 'getPositions'>;
  maxDailyLossINR: unknown;
  now?: number;
}): Promise<{
  status: 'COMPLETED' | 'INCOMPLETE' | 'RISK_BLOCKED';
  intents: LiveOrderIntent[];
  remainingIntentIds: string[];
  blockedIntentId?: string;
  riskBlockReason?: string;
}> {
  if (!Array.isArray(input.orderedIntentIds) || input.orderedIntentIds.length < 1 || input.orderedIntentIds.length > 6 ||
      new Set(input.orderedIntentIds).size !== input.orderedIntentIds.length) {
    throw new Error('Live order dispatch requires one to six unique preview intents in preview order.');
  }
  const group = listLiveOrderIntentGroup(input.userId, input.groupId);
  if (group.length !== input.orderedIntentIds.length ||
      group.some((intent) => intent.groupId !== input.groupId || intent.strategyId !== group[0]?.strategyId) ||
      group.some((intent, index) => intent.groupOrder !== index || intent.id !== input.orderedIntentIds[index])) {
    throw new Error('The complete live strategy preview group was not found for this account.');
  }
  const intents: LiveOrderIntent[] = [];
  for (let index = 0; index < input.orderedIntentIds.length; index++) {
    const intentId = input.orderedIntentIds[index];
    let result: LiveOrderIntent;
    try {
      result = await dispatchConfirmedLiveOrder({
        userId: input.userId, intentId, adapter: input.adapter, maxDailyLossINR: input.maxDailyLossINR,
        ...(input.now !== undefined ? { now: input.now } : {}),
      });
    } catch (error) {
      if (!(error instanceof LiveDailyLossBlockError)) throw error;
      return {
        status: 'RISK_BLOCKED', intents, blockedIntentId: intentId,
        remainingIntentIds: input.orderedIntentIds.slice(index), riskBlockReason: error.message,
      };
    }
    intents.push(result);
    if (result.status !== 'TRADED' || result.filledQuantity !== result.request.quantity) {
      return {
        status: 'INCOMPLETE', intents, blockedIntentId: intentId,
        remainingIntentIds: input.orderedIntentIds.slice(index + 1),
      };
    }
  }
  return { status: 'COMPLETED', intents, remainingIntentIds: [] };
}
