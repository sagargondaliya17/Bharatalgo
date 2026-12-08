import type { DhanExecutionCredentials } from './dhanExecutionAdapter';

export interface DhanFeedInstrument {
  exchangeSegment: 'NSE_FNO' | 'BSE_FNO' | 'IDX_I' | 'NSE_EQ' | 'BSE_EQ';
  securityId: string;
}

export interface TimestampedDhanQuote extends DhanFeedInstrument {
  lastPrice: number;
  open: number;
  high: number;
  low: number;
  previousClose: number;
  lastTradeAt: string | null;
  bid: number;
  ask: number;
  bidQuantity: number;
  askQuantity: number;
  receivedAt: string;
  timestampQuality: 'STREAM_PACKET_RECEIVED';
}

const SEGMENTS: Record<number, DhanFeedInstrument['exchangeSegment'] | undefined> = {
  0: 'IDX_I', 1: 'NSE_EQ', 2: 'NSE_FNO', 4: 'BSE_EQ', 8: 'BSE_FNO',
};
const FULL_PACKET_RESPONSE_CODE = 8;
const FULL_PACKET_LENGTH = 162;

export function overlayTimestampedOptionQuotes<T extends { securityId: string; lastPrice: number; bid: number; ask: number }>(input: {
  expiry: string;
  quotes: T[];
  contracts: Array<{ expiryDate: string; securityId: string; exchangeSegment: string }>;
  streamedQuotes: TimestampedDhanQuote[];
}): { quotes: Array<T & { feedReceivedAt?: string; lastTradeAt?: string | null }>; receivedAt: string } {
  const contractBySecurityId = new Map(input.contracts.filter((contract) => contract.expiryDate === input.expiry)
    .map((contract) => [contract.securityId, contract]));
  const streamByKey = new Map(input.streamedQuotes.filter((quote): quote is TimestampedDhanQuote => Boolean(quote))
    .map((quote) => [`${quote.exchangeSegment}|${quote.securityId}`, quote]));
  const matched = input.quotes.flatMap((quote) => {
    const contract = contractBySecurityId.get(quote.securityId);
    if (!contract) return [];
    const stream = streamByKey.get(`${contract.exchangeSegment}|${quote.securityId}`);
    if (!stream) throw new Error(`Dhan timestamped quote is missing for contract ${quote.securityId}.`);
    return [[quote.securityId, stream] as const];
  });
  if (!matched.length) throw new Error(`No option-chain quotes match Dhan contracts for expiry ${input.expiry}.`);
  const receivedAt = matched.reduce((oldest, [, stream]) => Date.parse(stream.receivedAt) < Date.parse(oldest)
    ? stream.receivedAt : oldest, matched[0][1].receivedAt);
  const matchedBySecurityId = new Map(matched);
  return {
    receivedAt,
    quotes: input.quotes.map((quote) => {
      const stream = matchedBySecurityId.get(quote.securityId);
      return stream ? { ...quote, lastPrice: stream.lastPrice, bid: stream.bid, ask: stream.ask,
        feedReceivedAt: stream.receivedAt, lastTradeAt: stream.lastTradeAt } : quote;
    }),
  };
}

export async function fetchTimestampedDhanOptionChains<T extends {
  symbol: string;
  expiry: string;
  underlyingPrice: number;
  quotes: Array<{ securityId: string; lastPrice: number; bid: number; ask: number }>;
}>(input: {
  chains: T[];
  contracts: Array<{ expiryDate: string; securityId: string; exchangeSegment: string }>;
  credentials: DhanExecutionCredentials;
  timeoutMs?: number;
  now?: () => number;
  fetchQuotes?: typeof fetchTimestampedDhanQuotes;
}): Promise<Array<Omit<T, 'quotes'> & {
  quotes: Array<T['quotes'][number] & { feedReceivedAt?: string; lastTradeAt?: string | null }>;
  updatedAt: string;
  receivedAt: string;
  timestampQuality: 'STREAM_PACKET_RECEIVED';
}>> {
  if (!input.chains.length) return [];
  const validSegments = new Set<DhanFeedInstrument['exchangeSegment']>(['NSE_FNO', 'BSE_FNO', 'IDX_I', 'NSE_EQ', 'BSE_EQ']);
  const contractByExpiryAndSecurityId = new Map(input.contracts.map((contract) => [`${contract.expiryDate}|${contract.securityId}`, contract]));
  const instruments = [...new Map(input.chains.flatMap((chain) => chain.quotes.flatMap((quote) => {
    const contract = contractByExpiryAndSecurityId.get(`${chain.expiry}|${quote.securityId}`);
    if (!contract || !validSegments.has(contract.exchangeSegment as DhanFeedInstrument['exchangeSegment']) || !/^\d{1,20}$/.test(quote.securityId)) return [];
    const instrument = { exchangeSegment: contract.exchangeSegment as DhanFeedInstrument['exchangeSegment'], securityId: quote.securityId };
    return [[`${instrument.exchangeSegment}|${instrument.securityId}`, instrument] as const];
  })))].map(([, instrument]) => instrument);
  if (!instruments.length) throw new Error('No option contracts from the current chain match Dhan\'s instrument master.');
  const streamedQuotes = await (input.fetchQuotes || fetchTimestampedDhanQuotes)({
    credentials: input.credentials,
    instruments,
    timeoutMs: input.timeoutMs,
    now: input.now,
  });
  const overlays = new Map(input.chains.map((chain) => {
    const overlay = overlayTimestampedOptionQuotes({ expiry: chain.expiry, quotes: chain.quotes, contracts: input.contracts, streamedQuotes });
    return [chain.expiry, overlay] as const;
  }));
  const overlayValues = [...overlays.values()];
  const receivedAt = overlayValues.reduce((oldest, overlay) =>
    Date.parse(overlay.receivedAt) < Date.parse(oldest) ? overlay.receivedAt : oldest, overlayValues[0].receivedAt);
  const now = (input.now || Date.now)();
  if (!Number.isFinite(Date.parse(receivedAt)) || Date.parse(receivedAt) > now + 5_000 || now - Date.parse(receivedAt) > 10_000) {
    throw new Error('Dhan timestamped option-feed snapshot is stale.');
  }
  return input.chains.map((chain) => ({
    ...chain,
    quotes: overlays.get(chain.expiry)!.quotes,
    updatedAt: receivedAt,
    receivedAt,
    timestampQuality: 'STREAM_PACKET_RECEIVED',
  }));
}

function packetBytes(input: ArrayBuffer | ArrayBufferView): Uint8Array {
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
}

/** Parse Dhan's little-endian 5-level full packet. Packet receipt time is recorded separately from LTT. */
export function parseDhanFullQuotePacket(input: ArrayBuffer | ArrayBufferView, receivedAt = Date.now()): TimestampedDhanQuote | null {
  const bytes = packetBytes(input);
  if (bytes.byteLength < FULL_PACKET_LENGTH || bytes[0] !== FULL_PACKET_RESPONSE_CODE) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const messageLength = view.getInt16(1, true);
  if (messageLength !== FULL_PACKET_LENGTH) return null;
  const exchangeSegment = SEGMENTS[view.getUint8(3)];
  if (!exchangeSegment) return null;
  const securityId = String(view.getInt32(4, true));
  if (!/^\d{1,20}$/.test(securityId)) return null;
  const lastPrice = view.getFloat32(8, true);
  const lastTradeEpoch = view.getInt32(14, true);
  // Dhan v2 Full packet places OHLC after the OI fields.
  const open = view.getFloat32(46, true);
  const previousClose = view.getFloat32(50, true);
  const high = view.getFloat32(54, true);
  const low = view.getFloat32(58, true);
  const depthStart = 62;
  const bidQuantity = view.getUint32(depthStart, true);
  const askQuantity = view.getUint32(depthStart + 4, true);
  const bid = view.getFloat32(depthStart + 12, true);
  const ask = view.getFloat32(depthStart + 16, true);
  if (![lastPrice, open, high, low, previousClose, bid, ask].every(Number.isFinite) ||
      lastPrice <= 0 || open < 0 || high < 0 || low < 0 || previousClose <= 0 || bid < 0 || ask < 0 ||
      high < Math.max(open, low) || low > Math.min(open, high)) return null;
  const lastTradeAt = lastTradeEpoch > 0 ? new Date(lastTradeEpoch * 1000).toISOString() : null;
  return {
    exchangeSegment, securityId, lastPrice, open, high, low, previousClose, lastTradeAt, bid, ask, bidQuantity, askQuantity,
    receivedAt: new Date(receivedAt).toISOString(), timestampQuality: 'STREAM_PACKET_RECEIVED',
  };
}

/** Dhan sends Index (IDX_I) instruments in ticker mode; these do not carry OHLC or depth. */
function parseDhanTickerPacket(input: ArrayBuffer | ArrayBufferView, receivedAt = Date.now()): TimestampedDhanQuote | null {
  const bytes = packetBytes(input);
  if (bytes.byteLength < 16 || bytes[0] !== 2) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getInt16(1, true) !== 16) return null;
  const exchangeSegment = SEGMENTS[view.getUint8(3)];
  const securityId = String(view.getInt32(4, true));
  const lastPrice = view.getFloat32(8, true);
  const lastTradeEpoch = view.getInt32(12, true);
  if (exchangeSegment !== 'IDX_I' || !/^\d{1,20}$/.test(securityId) || !Number.isFinite(lastPrice) || lastPrice <= 0) return null;
  return {
    exchangeSegment, securityId, lastPrice, open: 0, high: 0, low: 0, previousClose: 0,
    lastTradeAt: lastTradeEpoch > 0 ? new Date(lastTradeEpoch * 1000).toISOString() : null,
    bid: 0, ask: 0, bidQuantity: 0, askQuantity: 0,
    receivedAt: new Date(receivedAt).toISOString(), timestampQuality: 'STREAM_PACKET_RECEIVED',
  };
}

type WebSocketLike = Pick<WebSocket, 'addEventListener' | 'send' | 'close' | 'binaryType' | 'readyState'>;
type WebSocketFactory = (url: string) => WebSocketLike;

export type DhanQuoteStreamState = 'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'stale';

export interface DhanQuoteStreamStatus {
  state: DhanQuoteStreamState;
  connectedAt: string | null;
  lastMessageAt: string | null;
  lastError: string | null;
  reconnectAttempt: number;
  receivedInstruments: number;
  subscribedInstruments: number;
}

function parseDhanPreviousClosePacket(input: ArrayBuffer | ArrayBufferView): { exchangeSegment: TimestampedDhanQuote['exchangeSegment']; securityId: string; previousClose: number } | null {
  const bytes = packetBytes(input);
  if (bytes.byteLength < 16 || bytes[0] !== 6) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getInt16(1, true) !== 16) return null;
  const exchangeSegment = SEGMENTS[view.getUint8(3)];
  const securityId = String(view.getInt32(4, true));
  const previousClose = view.getFloat32(8, true);
  if (!exchangeSegment || !/^\d{1,20}$/.test(securityId) || !Number.isFinite(previousClose) || previousClose <= 0) return null;
  return { exchangeSegment, securityId, previousClose };
}

function dhanDisconnectReason(input: ArrayBuffer | ArrayBufferView): string | null {
  const bytes = packetBytes(input);
  if (bytes.byteLength < 10 || bytes[0] !== 50) return null;
  const code = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(8, true);
  const messages: Record<number, string> = {
    805: 'Dhan closed the feed because the account connection limit was exceeded.',
    806: 'Dhan Data APIs are not subscribed for this account.',
    807: 'The Dhan access token expired.',
    808: 'Dhan rejected the configured client ID.',
    809: 'Dhan rejected WebSocket authentication.',
  };
  return messages[code] || `Dhan closed the feed (reason ${code}).`;
}

/** Long-lived, credential-scoped Dhan stream for the platform's canonical quotes. */
export class DhanQuoteStreamManager {
  private socket: WebSocketLike | null = null;
  private credentials: DhanExecutionCredentials | null = null;
  private instruments: DhanFeedInstrument[] = [];
  private quoteByKey = new Map<string, TimestampedDhanQuote>();
  private previousCloseByKey = new Map<string, number>();
  private state: DhanQuoteStreamState = 'disconnected';
  private connectedAt: string | null = null;
  private lastMessageAt: string | null = null;
  private lastError: string | null = null;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private generation = 0;
  private waiters = new Set<() => void>();

  constructor(private readonly options: {
    createWebSocket?: WebSocketFactory;
    now?: () => number;
    random?: () => number;
    onUpdate?: (quotes: TimestampedDhanQuote[], status: DhanQuoteStreamStatus) => void;
    staleAfterMs?: number;
  } = {}) {}

  configure(credentials: DhanExecutionCredentials, instruments: DhanFeedInstrument[]): void {
    const unique = [...new Map(instruments.map((item) => [`${item.exchangeSegment}|${item.securityId}`, item])).values()];
    if (!unique.length || unique.length > 5_000 || unique.some((item) => !/^\d{1,20}$/.test(item.securityId))) {
      throw new Error('Configure the Dhan stream with between one and 5,000 valid instruments.');
    }
    if (this.credentials?.clientId === credentials.clientId && this.credentials.accessToken === credentials.accessToken &&
        JSON.stringify(this.instruments) === JSON.stringify(unique)) return;
    this.stop();
    this.credentials = { ...credentials };
    this.instruments = unique;
    this.quoteByKey.clear();
    this.previousCloseByKey.clear();
    this.connect();
  }

  stop(): void {
    this.generation++;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    const old = this.socket;
    this.socket = null;
    this.credentials = null;
    this.instruments = [];
    this.quoteByKey.clear();
    this.previousCloseByKey.clear();
    this.connectedAt = null;
    this.lastMessageAt = null;
    this.lastError = null;
    this.reconnectAttempt = 0;
    this.state = 'disconnected';
    try { old?.close(); } catch { /* best-effort teardown */ }
    this.notify();
  }

  status(): DhanQuoteStreamStatus {
    let state = this.state;
    const latest = this.lastMessageAt ? Date.parse(this.lastMessageAt) : 0;
    const oldest = this.instruments.reduce((value, item) => {
      const quote = this.quoteByKey.get(`${item.exchangeSegment}|${item.securityId}`);
      return quote ? Math.min(value, Date.parse(quote.receivedAt)) : 0;
    }, Number.POSITIVE_INFINITY);
    const staleAfter = this.options.staleAfterMs ?? 15_000;
    if (state === 'connected' && (!latest || Date.now() - latest > staleAfter || !Number.isFinite(oldest) || Date.now() - oldest > staleAfter)) state = 'stale';
    return {
      state,
      connectedAt: this.connectedAt,
      lastMessageAt: this.lastMessageAt,
      lastError: this.lastError || (state === 'stale' ? 'The stream is open but one or more tracked instruments have not sent a recent quote.' : null),
      reconnectAttempt: this.reconnectAttempt,
      receivedInstruments: this.quoteByKey.size,
      subscribedInstruments: this.instruments.length,
    };
  }

  snapshot(): TimestampedDhanQuote[] {
    return this.instruments.flatMap((item) => {
      const quote = this.quoteByKey.get(`${item.exchangeSegment}|${item.securityId}`);
      return quote ? [quote] : [];
    });
  }

  missingInstruments(): DhanFeedInstrument[] {
    return this.instruments.filter((item) => !this.quoteByKey.has(`${item.exchangeSegment}|${item.securityId}`));
  }

  async waitForSnapshot(timeoutMs = 1_500): Promise<TimestampedDhanQuote[]> {
    if (this.quoteByKey.size === this.instruments.length && this.instruments.length) return this.snapshot();
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.waiters.delete(finish);
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      this.waiters.add(finish);
    });
    return this.snapshot();
  }

  private connect(): void {
    if (!this.credentials || !this.instruments.length) return;
    const generation = ++this.generation;
    this.state = this.reconnectAttempt ? 'reconnecting' : 'connecting';
    let socket: WebSocketLike;
    try {
      const create = this.options.createWebSocket || ((url: string) => new WebSocket(url));
      socket = create(feedUrl(this.credentials));
      socket.binaryType = 'arraybuffer';
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : 'Could not create Dhan market feed connection.';
      this.scheduleReconnect(generation);
      return;
    }
    this.socket = socket;
    let reconnectScheduled = false;
    const reconnect = (reason: string) => {
      if (reconnectScheduled || generation !== this.generation) return;
      reconnectScheduled = true;
      this.lastError = reason;
      try { socket.close(); } catch { /* reconnect below */ }
      this.scheduleReconnect(generation);
    };
    socket.addEventListener('open', () => {
      if (generation !== this.generation) return;
      this.state = 'connected';
      this.connectedAt = new Date((this.options.now || Date.now)()).toISOString();
      this.reconnectAttempt = 0;
      this.lastError = null;
      try {
        for (const [requestCode, instruments] of [[15, this.instruments.filter((item) => item.exchangeSegment === 'IDX_I')],
          [21, this.instruments.filter((item) => item.exchangeSegment !== 'IDX_I')]] as const) {
          for (let start = 0; start < instruments.length; start += 100) {
            const batch = instruments.slice(start, start + 100);
            if (batch.length) socket.send(JSON.stringify({ RequestCode: requestCode, InstrumentCount: batch.length,
              InstrumentList: batch.map(({ exchangeSegment, securityId }) => ({ ExchangeSegment: exchangeSegment, SecurityId: securityId })) }));
          }
        }
      } catch (error) {
        reconnect(error instanceof Error ? error.message : 'Dhan subscription request failed.');
      }
      this.notify();
    });
    socket.addEventListener('message', (event: MessageEvent) => {
      void eventBytes(event.data).then((bytes) => {
        if (!bytes || generation !== this.generation) return;
        const disconnectReason = dhanDisconnectReason(bytes);
        if (disconnectReason) {
          this.generation++;
          this.socket = null;
          this.state = 'disconnected';
          this.lastError = disconnectReason;
          try { socket.close(); } catch { /* server already closed it */ }
          this.notify();
          return;
        }
        const previousClose = parseDhanPreviousClosePacket(bytes);
        if (previousClose) {
          const key = `${previousClose.exchangeSegment}|${previousClose.securityId}`;
          if (this.instruments.some((instrument) => `${instrument.exchangeSegment}|${instrument.securityId}` === key)) {
            this.previousCloseByKey.set(key, previousClose.previousClose);
            const existing = this.quoteByKey.get(key);
            if (existing && existing.previousClose <= 0) this.quoteByKey.set(key, { ...existing, previousClose: previousClose.previousClose });
            this.lastMessageAt = new Date((this.options.now || Date.now)()).toISOString();
            this.notify();
          }
          return;
        }
        const quote = parseDhanFullQuotePacket(bytes, (this.options.now || Date.now)()) || parseDhanTickerPacket(bytes, (this.options.now || Date.now)());
        if (!quote) return;
        const key = `${quote.exchangeSegment}|${quote.securityId}`;
        if (!this.instruments.some((instrument) => `${instrument.exchangeSegment}|${instrument.securityId}` === key)) return;
        const priorQuoteClose = this.quoteByKey.get(key)?.previousClose;
        const priorClose = this.previousCloseByKey.get(key) || priorQuoteClose || quote.previousClose;
        this.quoteByKey.set(key, { ...quote, previousClose: priorClose });
        this.lastMessageAt = quote.receivedAt;
        this.notify();
      }).catch(() => reconnect('Dhan market feed packet could not be decoded.'));
    });
    socket.addEventListener('error', () => reconnect('Dhan market feed connection failed.'));
    socket.addEventListener('close', () => {
      if (!reconnectScheduled && generation === this.generation) reconnect('Dhan market feed disconnected.');
    });
    this.notify();
  }

  private scheduleReconnect(generation: number): void {
    if (generation !== this.generation || !this.credentials || this.reconnectTimer) return;
    this.socket = null;
    this.reconnectAttempt++;
    this.state = 'reconnecting';
    const base = Math.min(30_000, 1_000 * 2 ** Math.min(this.reconnectAttempt - 1, 5));
    const jitter = Math.floor((this.options.random || Math.random)() * Math.min(1_000, base * 0.25));
    this.notify();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (generation === this.generation) this.connect();
    }, base + jitter);
  }

  private notify(): void {
    const status = this.status();
    this.options.onUpdate?.(this.snapshot(), status);
    if (this.quoteByKey.size === this.instruments.length && this.instruments.length) {
      for (const waiter of [...this.waiters]) waiter();
    }
  }
}

async function eventBytes(data: unknown): Promise<Uint8Array | null> {
  if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) return packetBytes(data);
  if (typeof Blob !== 'undefined' && data instanceof Blob) return new Uint8Array(await data.arrayBuffer());
  return null;
}

function feedUrl(credentials: DhanExecutionCredentials): string {
  if (!/^\d{5,15}$/.test(credentials.clientId) || typeof credentials.accessToken !== 'string' || credentials.accessToken.length < 20) {
    throw new Error('Valid Dhan credentials are required for timestamped market data.');
  }
  const url = new URL('wss://api-feed.dhan.co/');
  url.searchParams.set('version', '2');
  url.searchParams.set('token', credentials.accessToken);
  url.searchParams.set('clientId', credentials.clientId);
  url.searchParams.set('authType', '2');
  return url.toString();
}

export async function fetchTimestampedDhanQuotes(input: {
  credentials: DhanExecutionCredentials;
  instruments: DhanFeedInstrument[];
  timeoutMs?: number;
  now?: () => number;
  createWebSocket?: WebSocketFactory;
}): Promise<TimestampedDhanQuote[]> {
  const unique = [...new Map(input.instruments.map((item) => [`${item.exchangeSegment}|${item.securityId}`, item])).values()];
  if (!unique.length || unique.length > 5000 || unique.some((item) => !/^\d{1,20}$/.test(item.securityId))) {
    throw new Error('Subscribe to between one and 5,000 valid Dhan instruments.');
  }
  const timeoutMs = input.timeoutMs ?? 5_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30_000) throw new Error('Invalid Dhan market-feed timeout.');
  const createWebSocket = input.createWebSocket || ((url: string) => new WebSocket(url));
  const socket = createWebSocket(feedUrl(input.credentials));
  socket.binaryType = 'arraybuffer';
  const wanted = new Set(unique.map((item) => `${item.exchangeSegment}|${item.securityId}`));
  const quotes = new Map<string, TimestampedDhanQuote>();
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = (reason?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ RequestCode: 12 })); } catch { /* best-effort disconnect */ }
      try { socket.close(); } catch { /* best-effort disconnect */ }
      if (reason) reject(reason);
      else resolve(unique.map((item) => quotes.get(`${item.exchangeSegment}|${item.securityId}`)!));
    };
    const timer = setTimeout(() => cleanup(new Error(`Dhan market feed did not return timestamped quotes for ${wanted.size - quotes.size} instrument(s).`)), timeoutMs);
    socket.addEventListener('open', () => {
      for (let start = 0; start < unique.length; start += 100) {
        const batch = unique.slice(start, start + 100);
        socket.send(JSON.stringify({ RequestCode: 21, InstrumentCount: batch.length,
          InstrumentList: batch.map(({ exchangeSegment, securityId }) => ({ ExchangeSegment: exchangeSegment, SecurityId: securityId })) }));
      }
    });
    socket.addEventListener('message', (event: MessageEvent) => {
      void eventBytes(event.data).then((bytes) => {
        if (!bytes || settled) return;
        const quote = parseDhanFullQuotePacket(bytes, (input.now || Date.now)());
        if (!quote) return;
        const key = `${quote.exchangeSegment}|${quote.securityId}`;
        if (!wanted.has(key)) return;
        quotes.set(key, quote);
        if (quotes.size === wanted.size) cleanup();
      }).catch(() => cleanup(new Error('Dhan market feed packet could not be decoded.')));
    });
    socket.addEventListener('error', () => cleanup(new Error('Dhan timestamped market feed connection failed.')));
    socket.addEventListener('close', () => {
      if (!settled) cleanup(new Error(`Dhan market feed closed before all timestamped quotes arrived (${quotes.size}/${wanted.size}).`));
    });
  });
}
