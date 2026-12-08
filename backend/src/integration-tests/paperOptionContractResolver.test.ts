import test from 'node:test';
import assert from 'node:assert/strict';
import type { StrategyOptionLeg } from '../types/trading';
import type { DhanOptionContract } from './dhanHistoricalOptionStore';
import { paperOptionLegExpiry, resolvePaperOptionLeg, type PaperOptionQuote } from './paperOptionContractResolver';

const sessionDate = '2026-11-23';
const quoteUpdatedAt = '2026-11-23T04:00:00.000Z';

const contracts: DhanOptionContract[] = [
  ...[24950, 25000, 25050, 25100].flatMap((strike) => (['CE', 'PE'] as const).map((optionType) => ({
    underlying: 'NIFTY', securityId: `${optionType === 'CE' ? 10 : 20}${strike}`, tradingSymbol: `NIFTY-26NOV-${strike}-${optionType}`,
    expiryDate: '2026-11-26', expiryFlag: 'W' as const, optionType, strike,
    exchangeSegment: 'NSE_FNO', instrument: 'OPTIDX' as const,
  }))),
  { underlying: 'NIFTY', securityId: '3025000', tradingSymbol: 'NIFTY-26NOV-M-25000-CE', expiryDate: '2026-11-26', expiryFlag: 'M', optionType: 'CE', strike: 25000, exchangeSegment: 'NSE_FNO', instrument: 'OPTIDX' },
  { underlying: 'NIFTY', securityId: '1025051', tradingSymbol: 'NIFTY-03DEC-25050-CE', expiryDate: '2026-12-03', expiryFlag: 'W', optionType: 'CE', strike: 25050, exchangeSegment: 'NSE_FNO', instrument: 'OPTIDX' },
  { underlying: 'BANKNIFTY', securityId: 'OTHER-CE-25000', tradingSymbol: 'BANKNIFTY-26NOV-25000-CE', expiryDate: '2026-11-26', expiryFlag: 'W', optionType: 'CE', strike: 25000, exchangeSegment: 'NSE_FNO', instrument: 'OPTIDX' },
];

const quotes: PaperOptionQuote[] = [
  { strike: 24950, optionType: 'CE', securityId: '1024950', lastPrice: 90, bid: 89.5, ask: 90.5, delta: 0.72 },
  { strike: 25000, optionType: 'CE', securityId: '1025000', lastPrice: 50, bid: 49.5, ask: 50.5, delta: 0.50 },
  { strike: 25050, optionType: 'CE', securityId: '1025050', lastPrice: 25, bid: 24.5, ask: 25.5, delta: 0.35 },
  { strike: 25100, optionType: 'CE', securityId: '1025100', lastPrice: 12, bid: 11.5, ask: 12.5, delta: 0.20 },
  { strike: 24950, optionType: 'PE', securityId: '2024950', lastPrice: 16, bid: 15.5, ask: 16.5, delta: -0.25 },
  { strike: 25000, optionType: 'PE', securityId: '2025000', lastPrice: 50, bid: 49.5, ask: 50.5, delta: -0.50 },
  { strike: 25050, optionType: 'PE', securityId: '2025050', lastPrice: 82, bid: 81.5, ask: 82.5, delta: -0.68 },
  { strike: 25100, optionType: 'PE', securityId: '2025100', lastPrice: 110, bid: 109.5, ask: 110.5, delta: -0.78 },
];

function leg(overrides: Partial<StrategyOptionLeg> = {}): StrategyOptionLeg {
  return {
    id: 'leg_1', action: 'SELL', optionType: 'CE', expiryType: 'CURRENT_WEEKLY', strikeSelection: 'ATM',
    lots: 1, lotSize: 65, quantity: 65, ...overrides,
  };
}

function resolve(overrides: Partial<Parameters<typeof resolvePaperOptionLeg>[0]> = {}) {
  return resolvePaperOptionLeg({
    symbol: 'NIFTY', leg: leg(), sessionDate, spot: 25010, contracts,
    chainExpiry: '2026-11-26', quotes, quoteUpdatedAt, now: Date.parse(quoteUpdatedAt), ...overrides,
  });
}

test('paper resolver selects the exact ATM, ITM, and OTM contract relative to option type and spot', () => {
  assert.equal(resolve().strike, 25000);
  assert.equal(resolve({ leg: leg({ optionType: 'CE', strikeSelection: 'ITM_1' }) }).strike, 24950);
  assert.equal(resolve({ leg: leg({ optionType: 'PE', strikeSelection: 'ITM_1' }) }).strike, 25050);
  assert.equal(resolve({ leg: leg({ optionType: 'CE', strikeSelection: 'OTM_1' }) }).strike, 25050);
  assert.equal(resolve({ leg: leg({ optionType: 'PE', strikeSelection: 'OTM_1' }) }).strike, 24950);
});

test('paper bot expiry choice matches historical nearest/next rolling semantics across expiry day', () => {
  const expiries = ['2026-11-17', '2026-11-24', '2026-12-01'];
  const contracts: DhanOptionContract[] = expiries.map(expiryDate => ({
    underlying: 'NIFTY', securityId: `paper-${expiryDate}`, tradingSymbol: `NIFTY-${expiryDate}-25000-CE`,
    expiryDate, expiryFlag: 'W', optionType: 'CE', strike: 25000, exchangeSegment: 'NSE_FNO', instrument: 'OPTIDX',
  }));
  const nearest = { ...leg(), expiryType: 'CURRENT_WEEKLY' as const };
  const next = { ...leg(), expiryType: 'NEXT_WEEKLY' as const };
  assert.equal(paperOptionLegExpiry(nearest, '2026-11-15', contracts), '2026-11-17');
  assert.equal(paperOptionLegExpiry(nearest, '2026-11-18', contracts), '2026-11-24');
  assert.equal(paperOptionLegExpiry(next, '2026-11-15', contracts), '2026-11-24');
  assert.equal(paperOptionLegExpiry(next, '2026-11-18', contracts), '2026-12-01');
});

test('paper resolver selects premium and signed delta from fresh matching option-chain quotes', () => {
  const premium = resolve({ leg: leg({ strikeSelection: 'PREMIUM_CLOSEST', targetPremium: 27 }) });
  assert.equal(premium.strike, 25050);
  assert.equal(premium.quotePrice, 25);

  const delta = resolve({ leg: leg({ strikeSelection: 'DELTA_CLOSEST', targetDelta: -0.65, optionType: 'PE' }) });
  assert.equal(delta.strike, 25050);
  assert.equal(delta.delta, -0.68);
  assert.throws(() => resolve({ leg: leg({ strikeSelection: 'DELTA_CLOSEST', targetDelta: -0.65, optionType: 'CE' }) }), /signed target delta/);
  assert.throws(() => resolve({ leg: leg({ strikeSelection: 'DELTA_CLOSEST', targetDelta: 0.65, optionType: 'PE' }) }), /signed target delta/);
});

test('paper resolver accepts exact strikes and computes quantity from the saved leg configuration', () => {
  const selected = resolve({ leg: leg({ strikeSelection: 'POINTS_OFFSET', strikePrice: 25100, quantity: 0, lots: 2 }) });
  assert.equal(selected.strike, 25100);
  assert.equal(selected.quantity, 130);
  assert.equal(selected.action, 'SELL');
  assert.equal(selected.exchangeSegment, 'NSE_FNO');
});

test('paper resolver refuses stale, expiry-mismatched, missing, and ambiguous contract quotes', () => {
  assert.throws(() => resolve({ now: Date.parse(quoteUpdatedAt) + 30_001 }), /stale/);
  assert.throws(() => resolve({ chainExpiry: '2026-12-10' }), /does not match the selected expiry/);
  assert.throws(() => resolve({ leg: leg({ strikeSelection: 'POINTS_OFFSET', strikePrice: 25200 }) }), /missing or ambiguous/);
  assert.throws(() => resolve({ quotes: quotes.map((quote) => quote.strike === 25000 && quote.optionType === 'CE' ? { ...quote, securityId: '9999999' } : quote) }), /missing or ambiguous|No unique fresh Dhan quote/);
  assert.throws(() => resolve({ quotes: [...quotes, quotes[1]] }), /missing or ambiguous|No unique fresh Dhan quote/);
});

test('paper resolver refuses unavailable expiries and futures instead of synthesizing option contracts', () => {
  assert.throws(() => resolve({ leg: leg({ expiryType: 'NEXT_WEEKLY' }), chainExpiry: '2026-11-26' }), /does not match the selected expiry/);
  assert.throws(() => resolve({ leg: leg({ optionType: 'FUT' as StrategyOptionLeg['optionType'] }) }), /must use a CE or PE/);
});
