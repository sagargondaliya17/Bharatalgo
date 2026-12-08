type RawRecord = Record<string, unknown>;

const MAX_ROWS = 500;
const ORDER_STATUSES = new Set(['TRANSIT', 'PENDING', 'REJECTED', 'CANCELLED', 'PART_TRADED', 'TRADED', 'EXPIRED']);

export interface DhanAccountReadModel {
  refreshedAt: string;
  orders: Array<Record<string, string | number | null>>;
  trades: Array<Record<string, string | number | null>>;
  positions: Array<Record<string, string | number | null>>;
  truncated: { orders: boolean; trades: boolean; positions: boolean };
  discardedRows: { orders: number; trades: number; positions: number };
}

function rows(value: unknown, name: string): RawRecord[] {
  if (!Array.isArray(value) || value.some((row) => !row || typeof row !== 'object' || Array.isArray(row))) {
    throw new Error(`Dhan returned an invalid ${name} response.`);
  }
  return value as RawRecord[];
}

function textField(row: RawRecord, field: string, maxLength = 120): string | null {
  const value = row[field];
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const normalized = String(value).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, maxLength);
  return normalized || null;
}

function numberField(row: RawRecord, field: string): number | null {
  const value = row[field];
  if (value === null || value === undefined || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function enumField(row: RawRecord, field: string, allowed?: Set<string>): string | null {
  const value = textField(row, field, 40)?.toUpperCase();
  if (!value) return null;
  return !allowed || allowed.has(value) ? value : null;
}

function optionDetails(row: RawRecord): Record<string, string | number | null> {
  return {
    expiryDate: textField(row, 'drvExpiryDate', 10),
    optionType: enumField(row, 'drvOptionType') === 'CALL' || enumField(row, 'drvOptionType') === 'PUT' ? enumField(row, 'drvOptionType') : null,
    strikePrice: numberField(row, 'drvStrikePrice'),
  };
}

function mapOrders(value: unknown): { data: DhanAccountReadModel['orders']; truncated: boolean; discarded: number } {
  const source = rows(value, 'orders');
  const data = source.slice(0, MAX_ROWS).flatMap((row) => {
    const orderId = textField(row, 'orderId', 40);
    if (!orderId) return [];
    const rawStatus = enumField(row, 'orderStatus');
    return [{
      orderId,
      correlationId: textField(row, 'correlationId', 30),
      status: rawStatus && ORDER_STATUSES.has(rawStatus) ? rawStatus : 'UNKNOWN',
      side: enumField(row, 'transactionType', new Set(['BUY', 'SELL'])),
      exchangeSegment: enumField(row, 'exchangeSegment'),
      productType: enumField(row, 'productType'),
      orderType: enumField(row, 'orderType'),
      validity: enumField(row, 'validity', new Set(['DAY', 'IOC'])),
      tradingSymbol: textField(row, 'tradingSymbol', 80),
      securityId: textField(row, 'securityId', 24),
      quantity: numberField(row, 'quantity'),
      filledQuantity: numberField(row, 'filledQty'),
      remainingQuantity: numberField(row, 'remainingQuantity'),
      price: numberField(row, 'price'),
      averageTradedPrice: numberField(row, 'averageTradedPrice'),
      triggerPrice: numberField(row, 'triggerPrice'),
      createdAt: textField(row, 'createTime', 40),
      updatedAt: textField(row, 'updateTime', 40),
      exchangeTime: textField(row, 'exchangeTime', 40),
      rejectionCode: textField(row, 'omsErrorCode', 40),
      ...optionDetails(row),
    }];
  });
  return { data, truncated: source.length > MAX_ROWS, discarded: source.slice(0, MAX_ROWS).filter((row) => !textField(row, 'orderId', 40)).length };
}

function mapTrades(value: unknown): { data: DhanAccountReadModel['trades']; truncated: boolean; discarded: number } {
  const source = rows(value, 'trades');
  const data = source.slice(0, MAX_ROWS).flatMap((row) => {
    const tradeId = textField(row, 'exchangeTradeId', 48);
    const orderId = textField(row, 'orderId', 40);
    if (!tradeId && !orderId) return [];
    return [{
      tradeId,
      orderId,
      exchangeOrderId: textField(row, 'exchangeOrderId', 48),
      side: enumField(row, 'transactionType', new Set(['BUY', 'SELL'])),
      exchangeSegment: enumField(row, 'exchangeSegment'),
      productType: enumField(row, 'productType'),
      orderType: enumField(row, 'orderType'),
      tradingSymbol: textField(row, 'tradingSymbol', 80),
      securityId: textField(row, 'securityId', 24),
      quantity: numberField(row, 'tradedQuantity'),
      price: numberField(row, 'tradedPrice'),
      createdAt: textField(row, 'createTime', 40),
      updatedAt: textField(row, 'updateTime', 40),
      exchangeTime: textField(row, 'exchangeTime', 40),
      ...optionDetails(row),
    }];
  });
  return { data, truncated: source.length > MAX_ROWS, discarded: source.slice(0, MAX_ROWS).filter((row) => !textField(row, 'exchangeTradeId', 48) && !textField(row, 'orderId', 40)).length };
}

function mapPositions(value: unknown): { data: DhanAccountReadModel['positions']; truncated: boolean; discarded: number } {
  const source = rows(value, 'positions');
  const data = source.slice(0, MAX_ROWS).flatMap((row) => {
    const securityId = textField(row, 'securityId', 24);
    const tradingSymbol = textField(row, 'tradingSymbol', 80);
    if (!securityId && !tradingSymbol) return [];
    return [{
      tradingSymbol,
      securityId,
      positionType: enumField(row, 'positionType', new Set(['LONG', 'SHORT', 'CLOSED'])),
      exchangeSegment: enumField(row, 'exchangeSegment'),
      productType: enumField(row, 'productType'),
      netQuantity: numberField(row, 'netQty'),
      buyQuantity: numberField(row, 'buyQty'),
      buyAverage: numberField(row, 'buyAvg'),
      sellQuantity: numberField(row, 'sellQty'),
      sellAverage: numberField(row, 'sellAvg'),
      realizedPnl: numberField(row, 'realizedProfit'),
      unrealizedPnl: numberField(row, 'unrealizedProfit'),
      ...optionDetails(row),
    }];
  });
  return { data, truncated: source.length > MAX_ROWS, discarded: source.slice(0, MAX_ROWS).filter((row) => !textField(row, 'securityId', 24) && !textField(row, 'tradingSymbol', 80)).length };
}

/** Projects Dhan account responses to bounded, non-secret fields for the owning user's UI. */
export function buildDhanAccountReadModel(input: {
  orders: unknown;
  trades: unknown;
  positions: unknown;
  refreshedAt?: string;
}): DhanAccountReadModel {
  const orders = mapOrders(input.orders);
  const trades = mapTrades(input.trades);
  const positions = mapPositions(input.positions);
  return {
    refreshedAt: input.refreshedAt || new Date().toISOString(),
    orders: orders.data,
    trades: trades.data,
    positions: positions.data,
    truncated: { orders: orders.truncated, trades: trades.truncated, positions: positions.truncated },
    discardedRows: { orders: orders.discarded, trades: trades.discarded, positions: positions.discarded },
  };
}

