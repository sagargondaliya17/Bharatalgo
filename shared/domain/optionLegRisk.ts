import type { Candle, StrategyOptionLeg } from '../types/trading';

export function optionLegStopLoss(leg: StrategyOptionLeg, entryPrice: number): number {
  const value = leg.stopLossValue || 0;
  if (value <= 0) return 0;
  if (leg.stopLossType === 'PERCENT') return entryPrice * (leg.action === 'SELL' ? 1 + value / 100 : 1 - value / 100);
  if (leg.stopLossType === 'POINTS') return entryPrice + (leg.action === 'SELL' ? value : -value);
  return value;
}

export function optionLegTarget(leg: StrategyOptionLeg, entryPrice: number): number {
  const value = leg.takeProfitValue || 0;
  if (value <= 0) return 0;
  if (leg.takeProfitType === 'PERCENT') return entryPrice * (leg.action === 'SELL' ? 1 - value / 100 : 1 + value / 100);
  if (leg.takeProfitType === 'POINTS') return entryPrice + (leg.action === 'SELL' ? -value : value);
  return value;
}

export function advanceOptionLegTrailingStop(input: {
  leg: StrategyOptionLeg;
  entryPrice: number;
  previousBestPrice: number;
  previousStopLoss: number;
  observedPrice: number;
}): { bestPrice: number; stopLoss: number } {
  const { leg, entryPrice, previousBestPrice, previousStopLoss, observedPrice } = input;
  const bestPrice = leg.action === 'BUY'
    ? Math.max(previousBestPrice, observedPrice)
    : Math.min(previousBestPrice, observedPrice);
  let candidate = 0;
  if (leg.trailingSlEnabled && leg.trailingSlType && Number.isFinite(leg.trailingSlTrigger) &&
    Number.isFinite(leg.trailingSlLockAt) && Number.isFinite(leg.trailingSlStepGain) && Number.isFinite(leg.trailingSlStepTrail)) {
    const favorableMove = leg.action === 'BUY' ? bestPrice - entryPrice : entryPrice - bestPrice;
    const gain = leg.trailingSlType === 'PERCENT' ? favorableMove / entryPrice * 100 : favorableMove;
    if (gain >= leg.trailingSlTrigger!) {
      const steps = leg.trailingSlStepGain! > 0
        ? Math.floor(Math.max(0, gain - leg.trailingSlTrigger!) / leg.trailingSlStepGain!)
        : 0;
      const lockedGain = leg.trailingSlLockAt! + steps * leg.trailingSlStepTrail!;
      candidate = leg.trailingSlType === 'PERCENT'
        ? entryPrice * (leg.action === 'BUY' ? 1 + lockedGain / 100 : 1 - lockedGain / 100)
        : entryPrice + (leg.action === 'BUY' ? lockedGain : -lockedGain);
    }
  } else if (leg.trailingSlEnabled && Number.isFinite(leg.trailingSlValue) && (leg.trailingSlValue || 0) > 0) {
    candidate = leg.action === 'BUY' ? bestPrice - leg.trailingSlValue! : bestPrice + leg.trailingSlValue!;
  }
  if (candidate <= 0) return { bestPrice, stopLoss: previousStopLoss };
  if (previousStopLoss <= 0) return { bestPrice, stopLoss: candidate };
  return { bestPrice, stopLoss: leg.action === 'BUY' ? Math.max(previousStopLoss, candidate) : Math.min(previousStopLoss, candidate) };
}

export function validateOptionLegRisk(leg: StrategyOptionLeg): string[] {
  const issues: string[] = [];
  for (const [label, type, value] of [
    ['stop loss', leg.stopLossType, leg.stopLossValue], ['target', leg.takeProfitType, leg.takeProfitValue],
  ] as const) {
    if (type !== undefined && !['POINTS', 'PERCENT', 'PREMIUM_PRICE'].includes(type)) issues.push(`${label} type is invalid.`);
    if (value !== undefined && (!Number.isFinite(value) || value < 0 || value > 1_000_000)) issues.push(`${label} value must be finite and non-negative.`);
  }
  if (leg.trailingSlEnabled) {
    if (leg.trailingSlType !== undefined && !['POINTS', 'PERCENT'].includes(leg.trailingSlType)) issues.push('Trailing stop type is invalid.');
    if (leg.trailingSlType && [leg.trailingSlTrigger, leg.trailingSlLockAt, leg.trailingSlStepGain, leg.trailingSlStepTrail]
      .some((value) => !Number.isFinite(value) || value! < 0 || value! > 1_000_000)) {
      issues.push('Trailing stop trigger, lock, and step values must be finite and non-negative.');
    }
    if (!leg.trailingSlType && (!Number.isFinite(leg.trailingSlValue) || (leg.trailingSlValue || 0) <= 0)) {
      issues.push('A trailing stop requires a configured trigger model or positive point distance.');
    }
  }
  return issues;
}

export function optionStopTouched(leg: StrategyOptionLeg, bar: Candle, stop: number): boolean {
  return stop > 0 && (leg.action === 'SELL' ? bar.high >= stop : bar.low <= stop);
}

export function optionTargetTouched(leg: StrategyOptionLeg, bar: Candle, target: number): boolean {
  return target > 0 && (leg.action === 'SELL' ? bar.low <= target : bar.high >= target);
}
