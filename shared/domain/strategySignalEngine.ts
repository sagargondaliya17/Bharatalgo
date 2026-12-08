import type { Candle, OrderSide, RuleCondition, Strategy } from '../types/trading';

export interface SupertrendResult {
  supertrend: number[];
  direction: ('UP' | 'DOWN')[];
}

export interface StrategySignalSeries {
  values: Record<string, number[]>;
  supertrendDirection: ('UP' | 'DOWN')[];
}

export interface StrategyEntrySignal {
  side: OrderSide;
  ruleIds: string[];
  ambiguous: boolean;
}

export function calculateEmaSeries(prices: number[], period: number): number[] {
  if (!Number.isInteger(period) || period < 1) throw new Error('EMA period must be a positive whole number.');
  if (!prices.length) return [];
  const k = 2 / (period + 1);
  const ema: number[] = new Array(prices.length);
  let sum = 0;
  const initialPeriod = Math.min(period, prices.length);
  for (let i = 0; i < initialPeriod; i++) sum += prices[i];
  ema[initialPeriod - 1] = sum / initialPeriod;
  for (let i = 0; i < initialPeriod - 1; i++) ema[i] = prices[i];
  for (let i = initialPeriod; i < prices.length; i++) ema[i] = prices[i] * k + ema[i - 1] * (1 - k);
  return ema;
}

export function calculateRsiSeries(prices: number[], period = 14): number[] {
  if (!Number.isInteger(period) || period < 1) throw new Error('RSI period must be a positive whole number.');
  const rsi: number[] = new Array(prices.length).fill(50);
  if (prices.length <= period) return rsi;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = prices[i] - prices[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  rsi[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < prices.length; i++) {
    const diff = prices[i] - prices[i - 1];
    avgGain = (avgGain * (period - 1) + (diff > 0 ? diff : 0)) / period;
    avgLoss = (avgLoss * (period - 1) + (diff < 0 ? -diff : 0)) / period;
    rsi[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return rsi;
}

export function calculateSupertrendSeries(candles: Candle[], period = 7, multiplier = 3): SupertrendResult {
  const len = candles.length;
  const supertrend = new Array<number>(len).fill(0);
  const direction = new Array<'UP' | 'DOWN'>(len).fill('UP');
  if (len < 2) return { supertrend, direction };
  const tr = new Array<number>(len).fill(0);
  tr[0] = candles[0].high - candles[0].low;
  for (let i = 1; i < len; i++) {
    const hl = candles[i].high - candles[i].low;
    const hpc = Math.abs(candles[i].high - candles[i - 1].close);
    const lpc = Math.abs(candles[i].low - candles[i - 1].close);
    tr[i] = Math.max(hl, hpc, lpc);
  }
  const atr = calculateEmaSeries(tr, period);
  let prevUpper = 0;
  let prevLower = 0;
  let prevDir: 'UP' | 'DOWN' = 'UP';
  for (let i = 0; i < len; i++) {
    const hl2 = (candles[i].high + candles[i].low) / 2;
    const currentAtr = atr[i] || tr[i];
    const basicUpper = hl2 + multiplier * currentAtr;
    const basicLower = hl2 - multiplier * currentAtr;
    const finalUpper = i === 0 || basicUpper < prevUpper || candles[i - 1].close > prevUpper ? basicUpper : prevUpper;
    const finalLower = i === 0 || basicLower > prevLower || candles[i - 1].close < prevLower ? basicLower : prevLower;
    const dir: 'UP' | 'DOWN' = i === 0 ? 'UP' : prevDir === 'UP'
      ? candles[i].close < finalLower ? 'DOWN' : 'UP'
      : candles[i].close > finalUpper ? 'UP' : 'DOWN';
    supertrend[i] = dir === 'UP' ? finalLower : finalUpper;
    direction[i] = dir;
    prevUpper = finalUpper;
    prevLower = finalLower;
    prevDir = dir;
  }
  return { supertrend, direction };
}

function smaSeries(values: number[], period: number): number[] {
  const result = new Array<number>(values.length).fill(Number.NaN);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) result[i] = sum / period;
  }
  return result;
}

function sessionVwap(candles: Candle[]): number[] {
  const result: number[] = [];
  let session = '';
  let pv = 0;
  let volume = 0;
  for (const candle of candles) {
    const localDate = candle.time.match(/^\d{4}-\d{2}-\d{2}/)?.[0]
      || new Date(candle.timestamp + 330 * 60_000).toISOString().slice(0, 10);
    if (localDate !== session) { session = localDate; pv = 0; volume = 0; }
    const barVolume = Number.isFinite(candle.volume) && candle.volume > 0 ? candle.volume : 0;
    pv += ((candle.high + candle.low + candle.close) / 3) * barVolume;
    volume += barVolume;
    result.push(volume > 0 ? pv / volume : candle.close);
  }
  return result;
}

function requestedPeriods(strategy: Strategy, kind: 'EMA' | 'SMA' | 'RSI'): number[] {
  const periods = new Set<number>(kind === 'EMA' ? [9, 21, 50, 200] : kind === 'RSI' ? [14] : []);
  for (const indicator of strategy.indicators || []) if (indicator.type === kind) periods.add(indicator.period);
  for (const rule of [...(strategy.entryRules || []), ...(strategy.exitRules || [])]) {
    for (const key of [rule.indicatorA, rule.indicatorB]) {
      const match = new RegExp(`^${kind}_(\\d+)$`, 'i').exec(key);
      if (match) periods.add(Number(match[1]));
    }
  }
  return [...periods].filter((period) => Number.isInteger(period) && period > 0 && period <= 500);
}

export function buildStrategySignalSeries(strategy: Strategy, candles: Candle[]): StrategySignalSeries {
  const close = candles.map((candle) => candle.close);
  const values: Record<string, number[]> = {
    PRICE: close,
    CLOSE: close,
    VOLUME: candles.map((candle) => candle.volume),
    TIME: candles.map((candle) => minuteOfDay(candle.timestamp)),
  };
  for (const period of requestedPeriods(strategy, 'EMA')) values[`EMA_${period}`] = calculateEmaSeries(close, period);
  for (const period of requestedPeriods(strategy, 'SMA')) values[`SMA_${period}`] = smaSeries(close, period);
  for (const period of requestedPeriods(strategy, 'RSI')) values[`RSI_${period}`] = calculateRsiSeries(close, period);
  values.VWAP = sessionVwap(candles);

  const supertrendConfig = strategy.indicators?.find((indicator) => indicator.type === 'SUPERTREND');
  const supertrend = calculateSupertrendSeries(candles, supertrendConfig?.period || 7, supertrendConfig?.multiplier || 3);
  values.SUPERTREND = supertrend.supertrend;

  const macdConfig = strategy.indicators?.find((indicator) => indicator.type === 'MACD');
  const fastPeriod = macdConfig?.period || 12;
  const slowPeriod = macdConfig?.period2 || 26;
  const fast = calculateEmaSeries(close, fastPeriod);
  const slow = calculateEmaSeries(close, slowPeriod);
  const macd = fast.map((value, index) => value - slow[index]);
  values.MACD = macd;
  values.MACD_SIGNAL = calculateEmaSeries(macd, 9);
  values.MACD_HISTOGRAM = macd.map((value, index) => value - values.MACD_SIGNAL[index]);

  const bollingerConfig = strategy.indicators?.find((indicator) => indicator.type === 'BOLLINGER');
  const bbPeriod = bollingerConfig?.period || 20;
  const bbMultiplier = bollingerConfig?.multiplier || 2;
  const middle = smaSeries(close, bbPeriod);
  values.BOLLINGER_MIDDLE = middle;
  values.BOLLINGER_UPPER = middle.map((mean, index) => {
    if (!Number.isFinite(mean)) return Number.NaN;
    const window = close.slice(Math.max(0, index - bbPeriod + 1), index + 1);
    const variance = window.reduce((sum, value) => sum + (value - mean) ** 2, 0) / window.length;
    return mean + bbMultiplier * Math.sqrt(variance);
  });
  values.BOLLINGER_LOWER = middle.map((mean, index) => {
    if (!Number.isFinite(mean)) return Number.NaN;
    const window = close.slice(Math.max(0, index - bbPeriod + 1), index + 1);
    const variance = window.reduce((sum, value) => sum + (value - mean) ** 2, 0) / window.length;
    return mean - bbMultiplier * Math.sqrt(variance);
  });
  // Short aliases ease migration of strategies created by earlier UI versions.
  values.BB_MIDDLE = values.BOLLINGER_MIDDLE;
  values.BB_UPPER = values.BOLLINGER_UPPER;
  values.BB_LOWER = values.BOLLINGER_LOWER;
  return { values, supertrendDirection: supertrend.direction };
}

function seriesValue(key: string, index: number, series: StrategySignalSeries, rule: RuleCondition): number | null {
  const normalized = key.trim().toUpperCase().replace(/[\s-]+/g, '_');
  const clockMatch = /^(\d{1,2}):(\d{2})$/.exec(normalized);
  if (clockMatch && Number(clockMatch[1]) <= 23 && Number(clockMatch[2]) <= 59) return Number(clockMatch[1]) * 60 + Number(clockMatch[2]);
  const valueMatch = /^VALUE_([-+]?\d+(?:\.\d+)?)$/.exec(normalized);
  if (valueMatch) return Number(valueMatch[1]);
  if ((normalized === 'THRESHOLD' || normalized === 'VALUE') && Number.isFinite(rule.thresholdValue)) return rule.thresholdValue!;
  const values = series.values[normalized];
  const value = values?.[index];
  return Number.isFinite(value) ? value : null;
}

function supportedIndicatorKey(key: string): boolean {
  const normalized = key.trim().toUpperCase().replace(/[\s-]+/g, '_');
  const periodMatch = /^(EMA|SMA|RSI)_(\d+)$/.exec(normalized);
  return /^VALUE_[-+]?\d+(?:\.\d+)?$/.test(normalized) || normalized === 'THRESHOLD' || normalized === 'VALUE' ||
    Boolean(periodMatch && Number(periodMatch[2]) <= 500) ||
    normalized === 'TIME' || /^\d{1,2}:\d{2}$/.test(normalized) ||
    ['PRICE', 'CLOSE', 'VOLUME', 'VWAP', 'SUPERTREND', 'MACD', 'MACD_SIGNAL', 'MACD_HISTOGRAM',
      'BOLLINGER_MIDDLE', 'BOLLINGER_UPPER', 'BOLLINGER_LOWER', 'BB_MIDDLE', 'BB_UPPER', 'BB_LOWER'].includes(normalized);
}

export function validateStrategyConditions(strategy: Strategy): string[] {
  const errors: string[] = [];
  if (strategy.entryRuleLogic !== undefined && !['AND', 'OR'].includes(strategy.entryRuleLogic)) {
    errors.push('Entry condition combination must be AND or OR.');
  }
  if (strategy.exitRuleLogic !== undefined && !['AND', 'OR'].includes(strategy.exitRuleLogic)) {
    errors.push('Exit condition combination must be AND or OR.');
  }
  const isOrb = strategy.strategyType === 'ORB_BREAKOUT' || Boolean(strategy.orbConfig?.enabled);
  const phases = [
    ['entry', isOrb ? [] : strategy.entryRules || []],
    ['exit', strategy.exitRules || []],
  ] as const;
  for (const [phase, rules] of phases) {
    rules.forEach((rule, index) => {
      if (!['CROSSES_ABOVE', 'CROSSES_BELOW', 'GREATER_THAN', 'LESS_THAN', 'EQUALS'].includes(rule.operator)) {
        errors.push(`${phase} condition ${index + 1} uses an unsupported operator.`);
      }
      if (!supportedIndicatorKey(rule.indicatorA)) {
        errors.push(`${phase} condition ${index + 1} has an unsupported left indicator (${rule.indicatorA}).`);
      }
      const rightIsThreshold = ['THRESHOLD', 'VALUE'].includes(rule.indicatorB.trim().toUpperCase());
      if (!supportedIndicatorKey(rule.indicatorB)) {
        errors.push(`${phase} condition ${index + 1} has an unsupported right indicator (${rule.indicatorB}).`);
      }
      if (rightIsThreshold && !Number.isFinite(rule.thresholdValue)) errors.push(`${phase} condition ${index + 1} needs a numeric threshold.`);
    });
  }
  return errors;
}

export function evaluateRuleCondition(rule: RuleCondition, index: number, series: StrategySignalSeries): boolean {
  if (index < 0) return false;
  const currentA = seriesValue(rule.indicatorA, index, series, rule);
  const currentB = seriesValue(rule.indicatorB, index, series, rule);
  if (currentA == null || currentB == null) return false;
  switch (rule.operator) {
    case 'GREATER_THAN': return currentA > currentB;
    case 'LESS_THAN': return currentA < currentB;
    case 'EQUALS': return Math.abs(currentA - currentB) <= Math.max(1, Math.abs(currentA), Math.abs(currentB)) * 1e-9;
    case 'CROSSES_ABOVE': {
      if (index === 0) return false;
      const previousA = seriesValue(rule.indicatorA, index - 1, series, rule);
      const previousB = seriesValue(rule.indicatorB, index - 1, series, rule);
      return previousA != null && previousB != null && previousA <= previousB && currentA > currentB;
    }
    case 'CROSSES_BELOW': {
      if (index === 0) return false;
      const previousA = seriesValue(rule.indicatorA, index - 1, series, rule);
      const previousB = seriesValue(rule.indicatorB, index - 1, series, rule);
      return previousA != null && previousB != null && previousA >= previousB && currentA < currentB;
    }
    default: return false;
  }
}

function minuteOfDay(timestamp: number): number {
  const timestampMs = timestamp < 1_000_000_000_000 ? timestamp * 1000 : timestamp;
  const dayMs = 86_400_000;
  return Math.floor((((timestampMs + 330 * 60_000) % dayMs) + dayMs) % dayMs / 60_000);
}

function configuredMinute(strategy: Strategy): number | null {
  const value = strategy.backtestConfig?.entryTime || strategy.promptMeta?.entryTime;
  const match = value?.match(/^(\d{1,2}):(\d{2})$/);
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function evaluateStrategyEntrySignal(
  strategy: Strategy,
  candles: Candle[],
  index: number,
  series: StrategySignalSeries
): StrategyEntrySignal | null {
  if (index <= 0 || index >= candles.length) return null;
  const candle = candles[index];
  const previous = candles[index - 1];
  if (strategy.strategyType === 'ORB_BREAKOUT' || strategy.orbConfig?.enabled) {
    if (candle.close > previous.high) return { side: 'BUY', ruleIds: ['ORB_UP'], ambiguous: false };
    if (candle.close < previous.low) return { side: 'SELL', ruleIds: ['ORB_DOWN'], ambiguous: false };
    return null;
  }
  const rules = strategy.entryRules || [];
  if (!rules.length) {
    if (strategy.strategyType === 'MULTI_LEG_OPTIONS' && strategy.multiLegs?.length) {
      return { side: 'SELL', ruleIds: [], ambiguous: false };
    }
    if (strategy.strategyType !== 'TIME_BASED') return null;
    const configured = configuredMinute(strategy);
    if (configured == null) return null;
    return minuteOfDay(previous.timestamp) < configured && minuteOfDay(candle.timestamp) >= configured
      ? { side: 'BUY', ruleIds: ['TIME_ENTRY'], ambiguous: false }
      : null;
  }
  const matched = rules.filter((rule) => evaluateRuleCondition(rule, index, series));
  const logic = strategy.entryRuleLogic || 'OR';
  if (!matched.length || (logic === 'AND' && matched.length !== rules.length)) return null;
  const sides = new Set<OrderSide>(matched.map((rule) => rule.operator === 'CROSSES_BELOW' || rule.operator === 'LESS_THAN' ? 'SELL' : 'BUY'));
  return { side: sides.size === 1 ? [...sides][0] : 'BUY', ruleIds: matched.map((rule) => rule.id), ambiguous: sides.size > 1 };
}

export function evaluateStrategyExitSignal(strategy: Strategy, index: number, series: StrategySignalSeries): boolean {
  const rules = strategy.exitRules || [];
  if (!rules.length) return false;
  const matched = rules.filter((rule) => evaluateRuleCondition(rule, index, series)).length;
  return strategy.exitRuleLogic === 'AND' ? matched === rules.length : matched > 0;
}
