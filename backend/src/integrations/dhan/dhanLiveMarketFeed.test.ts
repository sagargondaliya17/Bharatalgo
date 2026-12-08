import test from 'node:test';
import assert from 'node:assert/strict';
import { DhanQuoteStreamManager, fetchTimestampedDhanOptionChains, fetchTimestampedDhanQuotes, overlayTimestampedOptionQuotes, parseDhanFullQuotePacket, type DhanFeedInstrument } from './dhanLiveMarketFeed';

function fullPacket(instrument: DhanFeedInstrument, overrides: { ltp?: number; bid?: number; ask?: number; ltt?: number } = {}) {
  const packet = new ArrayBuffer(162);
  const view = new DataView(packet);
  view.setUint8(0, 8); view.setInt16(1, 162, true);
  view.setUint8(3, instrument.exchangeSegment === 'NSE_FNO' ? 2 : instrument.exchangeSegment === 'BSE_FNO' ? 8
    : instrument.exchangeSegment === 'IDX_I' ? 0 : instrument.exchangeSegment === 'BSE_EQ' ? 4 : 1);
  view.setInt32(4, Number(instrument.securityId), true);
  view.setFloat32(8, overrides.ltp ?? 125.5, true);
  view.setInt32(14, overrides.ltt ?? Math.floor(Date.parse('2026-11-22T09:15:00Z') / 1000), true);
  view.setFloat32(46, 120, true); view.setFloat32(50, 123, true);
  view.setFloat32(54, 130, true); view.setFloat32(58, 110, true);
  const depth = 62;
  view.setUint32(depth, 120, true); view.setUint32(depth + 4, 80, true);
  view.setFloat32(depth + 12, overrides.bid ?? 125, true);
  view.setFloat32(depth + 16, overrides.ask ?? 126, true);
  return packet;
}

function tickerPacket(instrument: DhanFeedInstrument, ltp = 26001) {
  const packet = new ArrayBuffer(16);
  const view = new DataView(packet);
  view.setUint8(0, 2); view.setInt16(1, 16, true);
  view.setUint8(3, 0); view.setInt32(4, Number(instrument.securityId), true);
  view.setFloat32(8, ltp, true); view.setInt32(12, Math.floor(Date.parse('2026-11-22T09:15:00Z') / 1000), true);
  return packet;
}

function previousClosePacket(instrument: DhanFeedInstrument, close = 25900) {
  const packet = new ArrayBuffer(16);
  const view = new DataView(packet);
  view.setUint8(0, 6); view.setInt16(1, 16, true); view.setUint8(3, 0);
  view.setInt32(4, Number(instrument.securityId), true); view.setFloat32(8, close, true);
  return packet;
}

function disconnectionPacket(reason: number) {
  const packet = new ArrayBuffer(10);
  const view = new DataView(packet);
  view.setUint8(0, 50); view.setInt16(1, 10, true); view.setUint16(8, reason, true);
  return packet;
}

test('Dhan full packet decoder extracts segment, ID, last trade time, LTP and top book', () => {
  const instrument = { exchangeSegment: 'NSE_FNO', securityId: '12345' } as const;
  const quote = parseDhanFullQuotePacket(fullPacket(instrument), Date.parse('2026-11-22T09:15:01Z'))!;
  assert.equal(quote.exchangeSegment, 'NSE_FNO');
  assert.equal(quote.securityId, '12345');
  assert.equal(quote.lastPrice, 125.5);
  assert.equal(quote.open, 120);
  assert.equal(quote.high, 130);
  assert.equal(quote.low, 110);
  assert.equal(quote.previousClose, 123);
  assert.equal(quote.bid, 125);
  assert.equal(quote.ask, 126);
  assert.equal(quote.bidQuantity, 120);
  assert.equal(quote.askQuantity, 80);
  assert.equal(quote.lastTradeAt, '2026-11-22T09:15:00.000Z');
  assert.equal(quote.receivedAt, '2026-11-22T09:15:01.000Z');
  assert.equal(quote.timestampQuality, 'STREAM_PACKET_RECEIVED');
});

test('Dhan full packet decoder ignores wrong packet codes, sizes, and segments', () => {
  const instrument = { exchangeSegment: 'NSE_FNO', securityId: '12345' } as const;
  const wrongCode = fullPacket(instrument); new DataView(wrongCode).setUint8(0, 4);
  const wrongSize = fullPacket(instrument); new DataView(wrongSize).setInt16(1, 100, true);
  const wrongSegment = fullPacket(instrument); new DataView(wrongSegment).setUint8(3, 3);
  assert.equal(parseDhanFullQuotePacket(wrongCode), null);
  assert.equal(parseDhanFullQuotePacket(wrongSize), null);
  assert.equal(parseDhanFullQuotePacket(wrongSegment), null);
});

test('timestamped option quotes replace REST prices while preserving chain Greeks and contract identity', () => {
  const packet = parseDhanFullQuotePacket(fullPacket({ exchangeSegment: 'NSE_FNO', securityId: '12345' }, { ltp: 127, bid: 126.5, ask: 127.5 }), Date.parse('2026-11-22T09:15:01Z'))!;
  const result = overlayTimestampedOptionQuotes({
    expiry: '2026-11-26',
    quotes: [{ securityId: '12345', strike: 26000, optionType: 'CE', lastPrice: 125, bid: 124, ask: 126, delta: 0.52 }],
    contracts: [{ expiryDate: '2026-11-26', securityId: '12345', exchangeSegment: 'NSE_FNO' }],
    streamedQuotes: [packet],
  });
  assert.equal(result.quotes[0].securityId, '12345');
  assert.equal(result.quotes[0].lastPrice, 127);
  assert.equal(result.quotes[0].bid, 126.5);
  assert.equal(result.quotes[0].ask, 127.5);
  assert.equal(result.quotes[0].delta, 0.52);
  assert.equal(result.quotes[0].feedReceivedAt, '2026-11-22T09:15:01.000Z');
  assert.equal(result.quotes[0].lastTradeAt, '2026-11-22T09:15:00.000Z');
  assert.equal(result.receivedAt, '2026-11-22T09:15:01.000Z');
});

test('timestamped option quote overlay fails closed when a matching contract has no feed quote', () => {
  assert.throws(() => overlayTimestampedOptionQuotes({
    expiry: '2026-11-26',
    quotes: [{ securityId: '12345', lastPrice: 125, bid: 124, ask: 126 }],
    contracts: [{ expiryDate: '2026-11-26', securityId: '12345', exchangeSegment: 'NSE_FNO' }],
    streamedQuotes: [],
  }), /missing for contract 12345/);
});

test('timestamped chain refresh subscribes only exact expiry contracts and overlays the matching feed packets', async () => {
  const now = Date.parse('2026-11-22T09:15:01Z');
  let requested: DhanFeedInstrument[] = [];
  const chains = await fetchTimestampedDhanOptionChains({
    credentials: { clientId: '123456789', accessToken: 'mock-valid-token-for-feed-test' },
    now: () => now,
    chains: [{ symbol: 'NIFTY', expiry: '2026-11-26', underlyingPrice: 26012, quotes: [
      { securityId: '12345', strike: 26000, optionType: 'CE', lastPrice: 125, bid: 124, ask: 126, delta: 0.52 },
    ] }],
    contracts: [
      { expiryDate: '2026-11-26', securityId: '12345', exchangeSegment: 'NSE_FNO' },
      { expiryDate: '2026-12-03', securityId: '99999', exchangeSegment: 'NSE_FNO' },
    ],
    fetchQuotes: async ({ instruments }) => {
      requested = instruments;
      return [parseDhanFullQuotePacket(fullPacket(instruments[0], { ltp: 128, bid: 127.5, ask: 128.5 }), now)!];
    },
  });
  assert.deepEqual(requested, [{ exchangeSegment: 'NSE_FNO', securityId: '12345' }]);
  assert.equal(chains[0].quotes[0].lastPrice, 128);
  assert.equal(chains[0].quotes[0].delta, 0.52);
  assert.equal(chains[0].updatedAt, '2026-11-22T09:15:01.000Z');
  assert.equal(chains[0].timestampQuality, 'STREAM_PACKET_RECEIVED');
});

test('timestamped chain refresh refuses a stale stream snapshot', async () => {
  const now = Date.parse('2026-11-22T09:15:20Z');
  await assert.rejects(fetchTimestampedDhanOptionChains({
    credentials: { clientId: '123456789', accessToken: 'mock-valid-token-for-feed-test' },
    now: () => now,
    chains: [{ symbol: 'NIFTY', expiry: '2026-11-26', underlyingPrice: 26012, quotes: [
      { securityId: '12345', lastPrice: 125, bid: 124, ask: 126 },
    ] }],
    contracts: [{ expiryDate: '2026-11-26', securityId: '12345', exchangeSegment: 'NSE_FNO' }],
    fetchQuotes: async ({ instruments }) => [parseDhanFullQuotePacket(fullPacket(instruments[0]), now - 20_000)!],
  }), /snapshot is stale/);
});

test('timestamped Dhan feed subscribes in bounded batches and resolves only after all requested quotes arrive', async () => {
  const instruments = [
    { exchangeSegment: 'NSE_FNO', securityId: '12345' },
    { exchangeSegment: 'NSE_FNO', securityId: '12346' },
  ] as const;
  class MockSocket extends EventTarget {
    binaryType = 'blob';
    readyState: number = WebSocket.OPEN;
    sent: string[] = [];
    send(value: string) {
      this.sent.push(value);
      const request = JSON.parse(value);
      if (request.RequestCode === 21) queueMicrotask(() => request.InstrumentList.forEach((item: { ExchangeSegment: string; SecurityId: string }) => {
        this.dispatchEvent(new MessageEvent('message', { data: fullPacket({ exchangeSegment: item.ExchangeSegment as DhanFeedInstrument['exchangeSegment'], securityId: item.SecurityId }) }));
      }));
    }
    close() { this.readyState = WebSocket.CLOSED; }
  }
  let socket: MockSocket | null = null;
  const quotesPromise = fetchTimestampedDhanQuotes({
    credentials: { clientId: '123456789', accessToken: 'mock-valid-token-for-feed-test' },
    instruments: [...instruments], now: () => Date.parse('2026-11-22T09:15:01Z'),
    createWebSocket: () => { socket = new MockSocket(); return socket as unknown as WebSocket; },
  });
  socket!.dispatchEvent(new Event('open'));
  const quotes = await quotesPromise;
  assert.equal(quotes.length, 2);
  assert.deepEqual(quotes.map((quote) => quote.securityId), ['12345', '12346']);
  const subscriptions = socket!.sent.map((value) => JSON.parse(value)).filter((value) => value.RequestCode === 21);
  assert.equal(subscriptions.length, 1);
  assert.equal(subscriptions[0].InstrumentCount, 2);
  assert.equal(subscriptions[0].InstrumentList.length, 2);
  assert.equal(socket!.sent.at(-1) && JSON.parse(socket!.sent.at(-1)!).RequestCode, 12);
});

test('timestamped Dhan feed fails closed when any instrument does not report a full packet', async () => {
  class MockSocket extends EventTarget {
    binaryType = 'blob';
    readyState: number = WebSocket.OPEN;
    send() {}
    close() { this.readyState = WebSocket.CLOSED; }
  }
  let socket: MockSocket | null = null;
  const promise = fetchTimestampedDhanQuotes({
    credentials: { clientId: '123456789', accessToken: 'mock-valid-token-for-feed-test' },
    instruments: [{ exchangeSegment: 'NSE_FNO', securityId: '12345' }], timeoutMs: 100,
    createWebSocket: () => { socket = new MockSocket(); return socket as unknown as WebSocket; },
  });
  socket!.dispatchEvent(new Event('open'));
  await assert.rejects(promise, /did not return timestamped quotes/);
});

test('persistent Dhan quote stream stays connected after initial packets and reports disconnect/reconnect state', async () => {
  class MockSocket extends EventTarget {
    binaryType = 'blob';
    readyState: number = WebSocket.OPEN;
    sent: string[] = [];
    send(value: string) { this.sent.push(value); }
    close() { this.readyState = WebSocket.CLOSED; this.dispatchEvent(new Event('close')); }
  }
  const sockets: MockSocket[] = [];
  const manager = new DhanQuoteStreamManager({
    createWebSocket: () => { const next = new MockSocket(); sockets.push(next); return next as unknown as WebSocket; },
    random: () => 0,
  });
  const instruments = [{ exchangeSegment: 'IDX_I' as const, securityId: '13' }];
  manager.configure({ clientId: '123456789', accessToken: 'mock-valid-token-for-feed-test' }, instruments);
  const socket = sockets[0];
  socket!.dispatchEvent(new Event('open'));
  const request = JSON.parse(socket!.sent[0]);
  assert.equal(request.RequestCode, 15, 'indices use Dhan ticker mode');
  socket!.dispatchEvent(new MessageEvent('message', { data: previousClosePacket(instruments[0]) }));
  socket!.dispatchEvent(new MessageEvent('message', { data: tickerPacket(instruments[0]) }));
  const quotes = await manager.waitForSnapshot(100);
  assert.equal(quotes.length, 1);
  assert.equal(quotes[0].lastPrice, 26001);
  assert.equal(quotes[0].previousClose, 25900);
  assert.equal(manager.status().state, 'connected');
  assert.equal(manager.status().receivedInstruments, 1);
  assert.equal(socket!.readyState, WebSocket.OPEN, 'persistent stream remains open after first quote');
  socket!.dispatchEvent(new Event('close'));
  assert.equal(manager.status().state, 'reconnecting');
  assert.equal(manager.status().reconnectAttempt, 1);
  await new Promise((resolve) => setTimeout(resolve, 1_100));
  assert.equal(sockets.length, 2, 'manager opens a replacement socket after backoff');
  sockets[1].dispatchEvent(new Event('open'));
  assert.equal(manager.status().state, 'connected');
  assert.equal(JSON.parse(sockets[1].sent[0]).RequestCode, 15, 'manager re-subscribes index instruments after reconnect');
  manager.stop();
  assert.equal(manager.status().state, 'disconnected');
});

test('persistent Dhan stream reports an explicit provider authorization failure without reconnecting in a loop', async () => {
  class MockSocket extends EventTarget {
    binaryType = 'blob';
    readyState: number = WebSocket.OPEN;
    send() {}
    close() { this.readyState = WebSocket.CLOSED; }
  }
  let socket: MockSocket | null = null;
  const manager = new DhanQuoteStreamManager({ createWebSocket: () => {
    socket = new MockSocket(); return socket as unknown as WebSocket;
  } });
  manager.configure({ clientId: '123456789', accessToken: 'mock-valid-token-for-feed-test' }, [{ exchangeSegment: 'IDX_I', securityId: '13' }]);
  socket!.dispatchEvent(new Event('open'));
  socket!.dispatchEvent(new MessageEvent('message', { data: disconnectionPacket(806) }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(manager.status().state, 'disconnected');
  assert.match(manager.status().lastError || '', /Data APIs are not subscribed/);
  manager.stop();
});
