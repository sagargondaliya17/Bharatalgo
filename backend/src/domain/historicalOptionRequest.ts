import type { StrategyOptionLeg } from '../types/trading';

const EXPIRIES = new Set(['CURRENT_WEEKLY', 'NEXT_WEEKLY', 'CURRENT_MONTHLY', 'NEXT_MONTHLY']);
const FIXED_SELECTIONS = /^(?:ATM|ATM[+-]\d+|(?:ITM|OTM)_[1-5])$/;
const OPTION_INTERVALS = new Set(['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w']);

export function isSupportedHistoricalOptionInterval(value: unknown): value is string {
  return typeof value === 'string' && (OPTION_INTERVALS.has(value.toLowerCase()) || /^([1-9]\d{0,2})m$/.test(value) && Number(value.slice(0,-1)) <= 240);
}

function isRealDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Validate an untrusted browser request before any historical market-data calls are made. */
export function validateHistoricalOptionBacktestRequest(input: {
  symbol: unknown;
  startDate: unknown;
  endDate: unknown;
  legs: unknown;
}): string | null {
  if (typeof input.symbol !== 'string' || !/^[A-Z][A-Z0-9&.-]{0,19}$/i.test(input.symbol.trim())) {
    return 'Choose a valid options underlying symbol.';
  }
  if (!isRealDate(input.startDate) || !isRealDate(input.endDate) || input.startDate > input.endDate) {
    return 'Choose real calendar dates with the start date on or before the end date.';
  }
  if ((Date.parse(`${input.endDate}T00:00:00.000Z`) - Date.parse(`${input.startDate}T00:00:00.000Z`)) / 86400000 > 366) {
    return 'Historical option backtests support a one-year date window per request.';
  }
  if (!Array.isArray(input.legs) || input.legs.length < 1 || input.legs.length > 6) {
    return 'Historical option backtests require one to six option legs.';
  }

  const ids = new Set<string>();
  for (const value of input.legs) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return 'Each option leg must be a valid object.';
    const leg = value as Partial<StrategyOptionLeg>;
    if (typeof leg.id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(leg.id) || ids.has(leg.id)) {
      return 'Option leg IDs must be unique and contain only letters, numbers, underscores, or hyphens.';
    }
    ids.add(leg.id);
    if (leg.action !== 'BUY' && leg.action !== 'SELL') return `Leg ${leg.id} must use BUY or SELL.`;
    if (leg.optionType !== 'CE' && leg.optionType !== 'PE') return `Leg ${leg.id} must use CE or PE; futures history is not supported here.`;
    if (typeof leg.expiryType !== 'string' || !EXPIRIES.has(leg.expiryType)) return `Leg ${leg.id} has an unsupported expiry selection.`;
    if (typeof leg.strikeSelection !== 'string') return `Leg ${leg.id} has no strike selection.`;
    if (leg.strikeSelection === 'PREMIUM_CLOSEST' && (!Number.isFinite(leg.targetPremium) || (leg.targetPremium || 0) <= 0)) {
      return `Leg ${leg.id} requires a positive target premium for historical closest-premium selection.`;
    }
    if (leg.strikeSelection === 'DELTA_CLOSEST') {
      if (!Number.isFinite(leg.targetDelta) || Math.abs(leg.targetDelta || 0) > 1 ||
          leg.optionType === 'CE' && (leg.targetDelta || 0) < 0 || leg.optionType === 'PE' && (leg.targetDelta || 0) > 0) {
        return `Leg ${leg.id} requires a signed target delta between -1 and 1 that matches its option type.`;
      }
    }
    if (!FIXED_SELECTIONS.test(leg.strikeSelection) && leg.strikeSelection !== 'POINTS_OFFSET' &&
        leg.strikeSelection !== 'PREMIUM_CLOSEST' && leg.strikeSelection !== 'DELTA_CLOSEST') {
      return `Leg ${leg.id} uses an unsupported historical strike selection.`;
    }
    const atmOffset = /^ATM[+-](\d+)$/.exec(leg.strikeSelection);
    if (atmOffset && Number(atmOffset[1]) > 20) return `Leg ${leg.id} requests an ATM offset beyond the supported ATM ±20 historical range.`;
    if (leg.strikeSelection === 'POINTS_OFFSET' && (!Number.isFinite(leg.strikePrice) || (leg.strikePrice || 0) <= 0)) {
      return `Leg ${leg.id} requires a positive exact strike price.`;
    }
    if (!Number.isSafeInteger(leg.lots) || (leg.lots || 0) < 1 || !Number.isSafeInteger(leg.lotSize) || (leg.lotSize || 0) < 1 ||
        !Number.isSafeInteger(leg.quantity) || (leg.quantity || 0) < 1 || (leg.quantity || 0) > 1_000_000 ||
        leg.quantity !== Number(leg.lots) * Number(leg.lotSize)) {
      return `Leg ${leg.id} must have a valid quantity equal to lots multiplied by lot size.`;
    }
  }
  return null;
}
