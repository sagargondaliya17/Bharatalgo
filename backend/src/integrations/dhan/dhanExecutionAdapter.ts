export type DhanExchangeSegment = 'NSE_EQ' | 'NSE_FNO' | 'BSE_EQ' | 'BSE_FNO' | 'MCX_COMM';
export type DhanProductType = 'CNC' | 'INTRADAY' | 'MARGIN' | 'MTF';
export type DhanOrderType = 'MARKET' | 'LIMIT' | 'STOP_LOSS' | 'STOP_LOSS_MARKET';
export type DhanOrderValidity = 'DAY' | 'IOC';
export type DhanTransactionType = 'BUY' | 'SELL';
export type DhanOrderStatus = 'TRANSIT' | 'PENDING' | 'REJECTED' | 'CANCELLED' | 'PART_TRADED' | 'TRADED' | 'EXPIRED' | 'UNKNOWN';

export interface DhanExecutionCredentials {
  clientId: string;
  accessToken: string;
}

export interface DhanOrderRequest {
  correlationId: string;
  transactionType: DhanTransactionType;
  exchangeSegment: DhanExchangeSegment;
  productType: DhanProductType;
  orderType: DhanOrderType;
  validity: DhanOrderValidity;
  securityId: string;
  quantity: number;
  price?: number;
  triggerPrice?: number;
  disclosedQuantity?: number;
}

export interface DhanOrderResponse {
  orderId: string;
  orderStatus: DhanOrderStatus;
  correlationId?: string;
}

export interface DhanFundLimits {
  availableBalance: number;
  sodLimit: number | null;
  collateralAmount: number | null;
  utilizedAmount: number | null;
  withdrawableBalance: number | null;
}

export interface DhanMarginScript {
  exchangeSegment: DhanExchangeSegment;
  transactionType: DhanTransactionType;
  quantity: number;
  productType: DhanProductType;
  securityId: string;
  price: number;
  triggerPrice?: number;
}

export interface DhanMultiOrderMargin {
  totalMargin: number;
  spanMargin: number | null;
  exposureMargin: number | null;
  hedgeBenefit: number | null;
  currency: string;
}

export class DhanExecutionApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'DhanExecutionApiError';
  }
}

/** A mutation may have reached the broker. Reconcile by correlation ID before attempting it again. */
export class BrokerMutationUncertainError extends Error {
  readonly requestMayHaveReachedBroker = true;

  constructor() {
    super('The broker response could not be confirmed. Check the order book by correlation ID before retrying.');
    this.name = 'BrokerMutationUncertainError';
  }
}

const DHAN_API_BASE = 'https://api.dhan.co/v2';
const VALID_EXCHANGES = new Set<DhanExchangeSegment>(['NSE_EQ', 'NSE_FNO', 'BSE_EQ', 'BSE_FNO', 'MCX_COMM']);
const VALID_PRODUCTS = new Set<DhanProductType>(['CNC', 'INTRADAY', 'MARGIN', 'MTF']);
const VALID_ORDER_TYPES = new Set<DhanOrderType>(['MARKET', 'LIMIT', 'STOP_LOSS', 'STOP_LOSS_MARKET']);
const VALID_STATUSES = new Set<DhanOrderStatus>(['TRANSIT', 'PENDING', 'REJECTED', 'CANCELLED', 'PART_TRADED', 'TRADED', 'EXPIRED']);

function assertCredentials(credentials: DhanExecutionCredentials): void {
  if (!/^\d{5,15}$/.test(credentials.clientId) || typeof credentials.accessToken !== 'string' || credentials.accessToken.trim().length < 20) {
    throw new Error('Valid server-side Dhan client credentials are required.');
  }
}

export function validateDhanOrderRequest(input: DhanOrderRequest, maxOrderQuantity = 1_000_000): void {
  if (!input || !/^[A-Za-z0-9 _-]{1,30}$/.test(input.correlationId)) throw new Error('Order correlation ID must be 1–30 letters, numbers, spaces, underscores, or hyphens.');
  if (input.transactionType !== 'BUY' && input.transactionType !== 'SELL') throw new Error('Invalid order side.');
  if (!VALID_EXCHANGES.has(input.exchangeSegment)) throw new Error('Unsupported Dhan exchange segment.');
  if (!VALID_PRODUCTS.has(input.productType)) throw new Error('Unsupported Dhan product type.');
  if (!VALID_ORDER_TYPES.has(input.orderType)) throw new Error('Unsupported Dhan order type.');
  if (input.validity !== 'DAY' && input.validity !== 'IOC') throw new Error('Unsupported Dhan order validity.');
  if (!/^\d{1,20}$/.test(input.securityId)) throw new Error('A resolved Dhan security ID is required; display symbols are not accepted.');
  if (!Number.isSafeInteger(input.quantity) || input.quantity <= 0 || input.quantity > 1_000_000) throw new Error('Order quantity must be a positive integer within the configured safety ceiling.');
  if (!Number.isSafeInteger(maxOrderQuantity) || maxOrderQuantity < 1 || maxOrderQuantity > 1_000_000) {
    throw new Error('Configured Dhan maximum order quantity must be a whole number from 1 to 1,000,000.');
  }
  if (input.quantity > maxOrderQuantity) throw new Error(`Order quantity ${input.quantity} exceeds the configured Dhan maximum of ${maxOrderQuantity}.`);
  if (input.disclosedQuantity !== undefined && (!Number.isSafeInteger(input.disclosedQuantity) || input.disclosedQuantity < 0 || input.disclosedQuantity > input.quantity)) {
    throw new Error('Disclosed quantity must be between zero and the order quantity.');
  }
  if (input.orderType === 'MARKET') {
    if (input.price !== undefined && input.price !== 0) throw new Error('Market orders cannot include a limit price.');
    if (input.triggerPrice !== undefined && input.triggerPrice !== 0) throw new Error('Market orders cannot include a trigger price.');
  } else if (!Number.isFinite(input.price) || (input.price || 0) <= 0) {
    throw new Error('A positive order price is required for non-market orders.');
  }
  if ((input.orderType === 'STOP_LOSS' || input.orderType === 'STOP_LOSS_MARKET') && (!Number.isFinite(input.triggerPrice) || (input.triggerPrice || 0) <= 0)) {
    throw new Error('A positive trigger price is required for stop orders.');
  }
}

function orderStatus(value: unknown): DhanOrderStatus {
  const normalized = typeof value === 'string' ? value.toUpperCase() : '';
  return VALID_STATUSES.has(normalized as DhanOrderStatus) ? normalized as DhanOrderStatus : 'UNKNOWN';
}

function normalizedOrder(value: unknown): DhanOrderResponse {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BrokerMutationUncertainError();
  const row = value as Record<string, unknown>;
  if (typeof row.orderId !== 'string' || !row.orderId.trim()) throw new BrokerMutationUncertainError();
  return {
    orderId: row.orderId,
    orderStatus: orderStatus(row.orderStatus),
    ...(typeof row.correlationId === 'string' ? { correlationId: row.correlationId } : {}),
  };
}

export class DhanExecutionAdapter {
  readonly maxOrderQuantity: number;

  constructor(
    private readonly credentials: DhanExecutionCredentials,
    private readonly fetcher: typeof fetch = fetch,
    private readonly timeoutMs = 8_000,
    maxOrderQuantity = Number(process.env.DHAN_MAX_ORDER_QUANTITY || 1_000_000),
  ) {
    assertCredentials(credentials);
    if (!Number.isSafeInteger(maxOrderQuantity) || maxOrderQuantity < 1 || maxOrderQuantity > 1_000_000) {
      throw new Error('Configured Dhan maximum order quantity must be a whole number from 1 to 1,000,000.');
    }
    this.maxOrderQuantity = maxOrderQuantity;
  }

  private async request<T>(path: string, init: RequestInit = {}, mutation = false): Promise<T> {
    let response: Response;
    try {
      response = await this.fetcher(`${DHAN_API_BASE}${path}`, {
        ...init,
        signal: init.signal || AbortSignal.timeout(this.timeoutMs),
        headers: {
          Accept: 'application/json',
          ...(init.body ? { 'Content-Type': 'application/json' } : {}),
          'access-token': this.credentials.accessToken,
          ...init.headers,
        },
      });
    } catch {
      if (mutation) throw new BrokerMutationUncertainError();
      throw new Error('Dhan could not be reached. Check the connection and token status.');
    }

    const text = await response.text().catch(() => '');
    let body: unknown = null;
    if (text) {
      try { body = JSON.parse(text); }
      catch {
        if (mutation && response.ok) throw new BrokerMutationUncertainError();
      }
    }
    if (!response.ok) {
      if (mutation && response.status >= 500) throw new BrokerMutationUncertainError();
      throw new DhanExecutionApiError(`Dhan API rejected the request (HTTP ${response.status}).`, response.status);
    }
    return body as T;
  }

  async getProfile(): Promise<{ clientId: string; tokenValidity?: string; activeSegment?: string }> {
    const profile = await this.request<Record<string, unknown>>('/profile');
    if (!profile || String(profile.dhanClientId || '') !== this.credentials.clientId) {
      throw new DhanExecutionApiError('The Dhan profile does not match the configured client ID.', 502);
    }
    return {
      clientId: this.credentials.clientId,
      ...(typeof profile.tokenValidity === 'string' ? { tokenValidity: profile.tokenValidity } : {}),
      ...(typeof profile.activeSegment === 'string' ? { activeSegment: profile.activeSegment } : {}),
    };
  }

  async getConfiguredIps(): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>('/ip/getIP');
  }

  async getFundLimits(): Promise<DhanFundLimits> {
    const response = await this.request<Record<string, unknown>>('/fundlimit');
    const body = response?.data && typeof response.data === 'object' && !Array.isArray(response.data)
      ? response.data as Record<string, unknown> : response;
    if (String(body?.dhanClientId || '') !== this.credentials.clientId) {
      throw new DhanExecutionApiError('The Dhan fund-limit account does not match the configured client ID.', 502);
    }
    const availableBalance = Number(body?.availabelBalance ?? body?.availableBalance);
    if (!Number.isFinite(availableBalance) || availableBalance < 0) {
      throw new DhanExecutionApiError('Dhan returned an invalid available-balance value.', 502);
    }
    const optionalAmount = (key: string): number | null => {
      const value = body?.[key];
      if (value === undefined || value === null || value === '') return null;
      const amount = Number(value);
      return Number.isFinite(amount) && amount >= 0 ? amount : null;
    };
    return {
      availableBalance,
      sodLimit: optionalAmount('sodLimit'),
      collateralAmount: optionalAmount('collateralAmount'),
      utilizedAmount: optionalAmount('utilizedAmount'),
      withdrawableBalance: optionalAmount('withdrawableBalance'),
    };
  }

  async calculateMultiOrderMargin(scripts: DhanMarginScript[]): Promise<DhanMultiOrderMargin> {
    if (!Array.isArray(scripts) || scripts.length < 1 || scripts.length > 6) {
      throw new Error('Dhan strategy margin requires one to six option legs.');
    }
    for (const script of scripts) {
      if (!VALID_EXCHANGES.has(script.exchangeSegment) || !VALID_PRODUCTS.has(script.productType) ||
          (script.transactionType !== 'BUY' && script.transactionType !== 'SELL') ||
          !/^\d{1,20}$/.test(script.securityId) || !Number.isSafeInteger(script.quantity) || script.quantity <= 0 ||
          !Number.isFinite(script.price) || script.price <= 0 ||
          (script.triggerPrice !== undefined && (!Number.isFinite(script.triggerPrice) || script.triggerPrice < 0))) {
        throw new Error('Dhan strategy margin input contains an invalid option leg.');
      }
    }
    const response = await this.request<Record<string, unknown>>('/margincalculator/multi', {
      method: 'POST',
      body: JSON.stringify({
        // Ask Dhan to include the account's current exposure and working orders
        // alongside this proposed basket; otherwise this is not an account-level
        // margin estimate and can understate the capital needed.
        includePosition: true,
        includeOrders: true,
        dhanClientId: this.credentials.clientId,
        scripts: scripts.map((script) => ({ ...script, triggerPrice: script.triggerPrice ?? 0 })),
      }),
    });
    const body = response?.data && typeof response.data === 'object' && !Array.isArray(response.data)
      ? response.data as Record<string, unknown> : response;
    const totalMargin = Number(body?.total_margin ?? body?.totalMargin);
    if (!Number.isFinite(totalMargin) || totalMargin < 0) {
      throw new DhanExecutionApiError('Dhan returned an invalid multi-order margin result.', 502);
    }
    const optionalAmount = (...keys: string[]): number | null => {
      for (const key of keys) {
        const value = body?.[key];
        if (value === undefined || value === null || value === '') continue;
        const amount = Number(value);
        return Number.isFinite(amount) && amount >= 0 ? amount : null;
      }
      return null;
    };
    return {
      totalMargin,
      spanMargin: optionalAmount('span_margin', 'spanMargin'),
      exposureMargin: optionalAmount('exposure_margin', 'exposureMargin'),
      hedgeBenefit: optionalAmount('hedge_benefit', 'hedgeBenefit'),
      currency: typeof body?.currency === 'string' && /^[A-Z]{3}$/.test(body.currency) ? body.currency : 'INR',
    };
  }

  async placeOrder(input: DhanOrderRequest): Promise<DhanOrderResponse> {
    validateDhanOrderRequest(input, this.maxOrderQuantity);
    const payload = {
      dhanClientId: this.credentials.clientId,
      correlationId: input.correlationId,
      transactionType: input.transactionType,
      exchangeSegment: input.exchangeSegment,
      productType: input.productType,
      orderType: input.orderType,
      validity: input.validity,
      securityId: input.securityId,
      quantity: String(input.quantity),
      disclosedQuantity: input.disclosedQuantity ? String(input.disclosedQuantity) : '',
      price: input.orderType === 'MARKET' ? '' : String(input.price),
      triggerPrice: input.triggerPrice ? String(input.triggerPrice) : '',
      afterMarketOrder: false,
      amoTime: '',
      boProfitValue: '',
      boStopLossValue: '',
    };
    const response = await this.request<unknown>('/orders', { method: 'POST', body: JSON.stringify(payload) }, true);
    const normalized = normalizedOrder(response);
    return { ...normalized, correlationId: input.correlationId };
  }

  async modifyOrder(orderId: string, input: {
    orderType: DhanOrderType;
    validity: DhanOrderValidity;
    quantity?: number;
    price?: number;
    triggerPrice?: number;
    disclosedQuantity?: number;
  }): Promise<DhanOrderResponse> {
    if (!/^\d{1,32}$/.test(orderId)) throw new Error('A valid Dhan order ID is required.');
    if (!VALID_ORDER_TYPES.has(input.orderType) || !['DAY', 'IOC'].includes(input.validity)) throw new Error('Invalid order modification fields.');
    if (input.quantity !== undefined && (!Number.isSafeInteger(input.quantity) || input.quantity <= 0 || input.quantity > 1_000_000)) throw new Error('Modified quantity is invalid.');
    if (input.price !== undefined && (!Number.isFinite(input.price) || input.price <= 0)) throw new Error('Modified price is invalid.');
    if ((input.orderType === 'STOP_LOSS' || input.orderType === 'STOP_LOSS_MARKET') && (!Number.isFinite(input.triggerPrice) || (input.triggerPrice || 0) <= 0)) throw new Error('A positive trigger price is required for stop orders.');
    const payload = {
      dhanClientId: this.credentials.clientId,
      orderId,
      orderType: input.orderType,
      quantity: input.quantity === undefined ? '' : String(input.quantity),
      price: input.price === undefined ? '' : String(input.price),
      disclosedQuantity: input.disclosedQuantity === undefined ? '' : String(input.disclosedQuantity),
      triggerPrice: input.triggerPrice === undefined ? '' : String(input.triggerPrice),
      validity: input.validity,
    };
    const response = await this.request<unknown>(`/orders/${encodeURIComponent(orderId)}`, { method: 'PUT', body: JSON.stringify(payload) }, true);
    return normalizedOrder(response);
  }

  async cancelOrder(orderId: string): Promise<DhanOrderResponse> {
    if (!/^\d{1,32}$/.test(orderId)) throw new Error('A valid Dhan order ID is required.');
    const response = await this.request<unknown>(`/orders/${encodeURIComponent(orderId)}`, { method: 'DELETE' }, true);
    if (response == null) return { orderId, orderStatus: 'UNKNOWN' };
    return normalizedOrder(response);
  }

  async getOrder(orderId: string): Promise<Record<string, unknown>> {
    if (!/^\d{1,32}$/.test(orderId)) throw new Error('A valid Dhan order ID is required.');
    return this.request<Record<string, unknown>>(`/orders/${encodeURIComponent(orderId)}`);
  }

  async getOrderByCorrelationId(correlationId: string): Promise<Record<string, unknown>> {
    if (!/^[A-Za-z0-9 _-]{1,30}$/.test(correlationId)) throw new Error('A valid order correlation ID is required.');
    return this.request<Record<string, unknown>>(`/orders/external/${encodeURIComponent(correlationId)}`);
  }

  async getOrders(): Promise<Record<string, unknown>[]> {
    return this.request<Record<string, unknown>[]>('/orders');
  }

  async getTrades(): Promise<Record<string, unknown>[]> {
    return this.request<Record<string, unknown>[]>('/trades');
  }

  async getTradesForOrder(orderId: string): Promise<Record<string, unknown>[]> {
    if (!/^\d{1,32}$/.test(orderId)) throw new Error('A valid Dhan order ID is required.');
    return this.request<Record<string, unknown>[]>(`/trades/${encodeURIComponent(orderId)}`);
  }

  async getPositions(): Promise<Record<string, unknown>[]> {
    return this.request<Record<string, unknown>[]>('/positions');
  }
}

/** Dhan's documented product enum differs from the strategy builder's internal labels. */
export function mapStrategyProductToDhan(product: 'MIS' | 'CNC' | 'NRML'): DhanProductType {
  if (product === 'MIS') return 'INTRADAY';
  if (product === 'CNC') return 'CNC';
  return 'MARGIN';
}
