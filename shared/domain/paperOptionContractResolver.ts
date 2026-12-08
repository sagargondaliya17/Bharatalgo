import type { StrategyOptionLeg } from '../types/trading';
import type { DhanOptionContract } from './dhanHistoricalOptionStore';
import { dhanOptionStrikeInterval } from './dhanOptionContractUtils';
import { expiryForSession } from './dhanOptionFeasibility';

export interface PaperOptionQuote {
  strike: number;
  optionType: 'CE' | 'PE';
  securityId: string;
  lastPrice: number;
  bid: number;
  ask: number;
  delta: number;
}

export interface PaperResolvedOptionContract {
  legId: string;
  symbol: string;
  expiryFlag: 'W' | 'M';
  action: 'BUY' | 'SELL';
  optionType: 'CE' | 'PE';
  securityId: string;
  exchangeSegment: string;
  tradingSymbol: string;
  expiryDate: string;
  strike: number;
  quantity: number;
  quotePrice: number;
  bid: number;
  ask: number;
  delta: number;
  quoteUpdatedAt: string;
}

function selectionOffset(leg: StrategyOptionLeg): number | null {
  const selection = String(leg.strikeSelection || '').toUpperCase();
  if (selection === 'ATM') return 0;
  const match = /^(ITM|OTM)_(\d+)$/.exec(selection);
  if (!match) return null;
  const count = Number(match[2]);
  if (!Number.isSafeInteger(count) || count < 1 || count > 100) throw new Error(`Leg ${leg.id} has an invalid ATM offset.`);
  const itm = match[1] === 'ITM';
  const increaseStrike = leg.optionType === 'PE' ? itm : !itm;
  return increaseStrike ? count : -count;
}

export function paperOptionLegExpiry(leg: StrategyOptionLeg, sessionDate: string, contracts: DhanOptionContract[]): string {
  const cycle = leg.expiryType.includes('MONTHLY') ? 'MONTHLY' : 'WEEKLY';
  const expiryStep = leg.expiryType.startsWith('NEXT_') ? 1 : 0;
  const expiry = expiryForSession(sessionDate, cycle, contracts, expiryStep,contracts[0]?.underlying);
  if (!expiry) throw new Error(`No current ${cycle.toLowerCase()} expiry contract is available for leg ${leg.id}.`);
  return expiry;
}

function legQuantity(leg: StrategyOptionLeg): number {
  const quantity = Number.isSafeInteger(leg.quantity) && leg.quantity > 0
    ? leg.quantity
    : Number.isSafeInteger(leg.lots) && Number.isSafeInteger(leg.lotSize) && leg.lots > 0 && leg.lotSize > 0
      ? leg.lots * leg.lotSize
      : 0;
  if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 1_000_000) {
    throw new Error(`Leg ${leg.id} has no valid whole-number quantity.`);
  }
  return quantity;
}

function canonicalSelection(leg: StrategyOptionLeg, input: {
  symbol: string;
  expiryFlag: 'W' | 'M';
  spot: number;
  expiry: string;
  contracts: DhanOptionContract[];
  quotes: PaperOptionQuote[];
}): { contract: DhanOptionContract; quote: PaperOptionQuote } {
  const contracts = input.contracts.filter((contract) =>
    contract.underlying === input.symbol && contract.expiryDate === input.expiry &&
    contract.expiryFlag === input.expiryFlag && contract.optionType === leg.optionType && contract.instrument === 'OPTIDX'
  );
  const byContract = new Map<string, PaperOptionQuote[]>();
  for (const quote of input.quotes) {
    if (!/^[0-9]{1,20}$/.test(quote.securityId) || quote.optionType !== leg.optionType ||
        !Number.isFinite(quote.strike) || quote.strike <= 0 || !Number.isFinite(quote.lastPrice) || quote.lastPrice <= 0) continue;
    const contract = contracts.find((item) => item.strike === quote.strike && item.securityId === quote.securityId);
    if (!contract) continue;
    const values = byContract.get(contract.securityId) || [];
    values.push(quote);
    byContract.set(contract.securityId, values);
  }

  const candidates = contracts.flatMap((contract) => {
    const quotes = byContract.get(contract.securityId) || [];
    if (quotes.length !== 1) return [];
    const quote = quotes[0];
    return [{ contract, quote }];
  });
  if (!candidates.length) throw new Error(`No unique fresh Dhan quote maps to a current ${leg.optionType} contract for leg ${leg.id}.`);

  const selection = String(leg.strikeSelection || 'ATM').toUpperCase();
  if (selection === 'PREMIUM_CLOSEST') {
    if (!Number.isFinite(leg.targetPremium) || (leg.targetPremium || 0) <= 0) throw new Error(`Leg ${leg.id} requires a positive target premium.`);
    return candidates.sort((a, b) => Math.abs(a.quote.lastPrice - leg.targetPremium!) - Math.abs(b.quote.lastPrice - leg.targetPremium!) ||
      Math.abs(a.contract.strike - input.spot) - Math.abs(b.contract.strike - input.spot) || a.contract.strike - b.contract.strike)[0];
  }
  if (selection === 'DELTA_CLOSEST') {
    if (!Number.isFinite(leg.targetDelta) || Math.abs(leg.targetDelta || 0) > 1 ||
        leg.optionType === 'CE' && (leg.targetDelta || 0) < 0 || leg.optionType === 'PE' && (leg.targetDelta || 0) > 0) {
      throw new Error(`Leg ${leg.id} requires a signed target delta between -1 and 1 that matches its option type.`);
    }
    const withDelta = candidates.filter((candidate) => Number.isFinite(candidate.quote.delta));
    if (!withDelta.length) throw new Error(`Dhan did not return valid deltas for leg ${leg.id}.`);
    return withDelta.sort((a, b) => Math.abs(a.quote.delta - leg.targetDelta!) - Math.abs(b.quote.delta - leg.targetDelta!) ||
      Math.abs(a.contract.strike - input.spot) - Math.abs(b.contract.strike - input.spot) || a.contract.strike - b.contract.strike)[0];
  }

  let wantedStrike: number;
  if (selection === 'POINTS_OFFSET') {
    if (!Number.isFinite(leg.strikePrice) || (leg.strikePrice || 0) <= 0) throw new Error(`Leg ${leg.id} requires an exact positive strike price.`);
    wantedStrike = leg.strikePrice!;
  } else {
    const offset = selectionOffset(leg);
    if (offset === null) throw new Error(`Leg ${leg.id} uses an unsupported strike selection (${selection}).`);
    const strikeStep = dhanOptionStrikeInterval(contracts);
    if (!strikeStep || !Number.isFinite(strikeStep) || strikeStep <= 0) throw new Error(`The Dhan contract master has no valid strike interval for leg ${leg.id}.`);
    const atm = Math.floor(input.spot / strikeStep + 0.5) * strikeStep;
    wantedStrike = Number((atm + offset * strikeStep).toFixed(6));
  }
  const exact = candidates.filter((candidate) => candidate.contract.strike === wantedStrike);
  if (exact.length !== 1) throw new Error(`The exact ${wantedStrike} strike for leg ${leg.id} is missing or ambiguous in Dhan's current contract and quote data.`);
  return exact[0];
}

/** Resolve an option leg only from an exact current Dhan contract and a fresh option-chain quote. */
export function resolvePaperOptionLeg(input: {
  symbol: string;
  leg: StrategyOptionLeg;
  sessionDate: string;
  spot: number;
  contracts: DhanOptionContract[];
  chainExpiry: string;
  quotes: PaperOptionQuote[];
  quoteUpdatedAt: string;
  now?: number;
  maxQuoteAgeMs?: number;
}): PaperResolvedOptionContract {
  const symbol = input.symbol.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9]{0,19}$/.test(symbol)) throw new Error('Choose a supported options underlying.');
  if (input.leg.optionType !== 'CE' && input.leg.optionType !== 'PE') throw new Error(`Leg ${input.leg.id} must use a CE or PE option; futures paper execution is unavailable.`);
  if (!Number.isFinite(input.spot) || input.spot <= 0) throw new Error(`A verified underlying spot quote is required for leg ${input.leg.id}.`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.sessionDate) || !Number.isFinite(Date.parse(`${input.sessionDate}T00:00:00Z`))) throw new Error('A valid India-market session date is required.');
  const expiry = paperOptionLegExpiry(input.leg, input.sessionDate, input.contracts);
  if (input.chainExpiry !== expiry) throw new Error(`Dhan option-chain expiry does not match the selected expiry for leg ${input.leg.id}.`);
  const quoteTime = Date.parse(input.quoteUpdatedAt);
  const now = input.now ?? Date.now();
  const maxQuoteAgeMs = input.maxQuoteAgeMs ?? 30_000;
  if (!Number.isFinite(quoteTime) || quoteTime > now + 5_000 || now - quoteTime > maxQuoteAgeMs) {
    throw new Error(`Dhan option-chain quote for leg ${input.leg.id} is stale or has an invalid timestamp.`);
  }
  const selected = canonicalSelection(input.leg, {
    symbol,
    expiryFlag: input.leg.expiryType.includes('MONTHLY') ? 'M' : 'W',
    spot: input.spot,
    expiry,
    contracts: input.contracts.filter((contract) => contract.underlying === symbol),
    quotes: input.quotes,
  });
  return {
    legId: input.leg.id,
    symbol,
    expiryFlag: input.leg.expiryType.includes('MONTHLY') ? 'M' : 'W',
    action: input.leg.action,
    optionType: input.leg.optionType,
    securityId: selected.contract.securityId,
    exchangeSegment: selected.contract.exchangeSegment,
    tradingSymbol: selected.contract.tradingSymbol,
    expiryDate: selected.contract.expiryDate,
    strike: selected.contract.strike,
    quantity: legQuantity(input.leg),
    quotePrice: selected.quote.lastPrice,
    bid: Number.isFinite(selected.quote.bid) && selected.quote.bid >= 0 ? selected.quote.bid : 0,
    ask: Number.isFinite(selected.quote.ask) && selected.quote.ask >= 0 ? selected.quote.ask : 0,
    delta: Number.isFinite(selected.quote.delta) ? selected.quote.delta : 0,
    quoteUpdatedAt: new Date(quoteTime).toISOString(),
  };
}

