import type { OptionStrategyLeg } from './optionsAdjustmentEngine';
import type { Strategy, StrategyOptionLeg } from '../types/trading';

export type InstitutionalStrategyConversion = { strategy?: Strategy; errors: string[] };

function convertLeg(leg: OptionStrategyLeg): { value?: StrategyOptionLeg; errors: string[] } {
  const errors: string[] = [];
  if (leg.action !== 'BUY' && leg.action !== 'SELL') errors.push(`${leg.name}: choose BUY or SELL.`);
  if (leg.optionType !== 'CE' && leg.optionType !== 'PE') errors.push(`${leg.name}: only CE and PE options are supported.`);
  if (!Number.isSafeInteger(leg.lots) || leg.lots < 1 || !Number.isSafeInteger(leg.lotSize) || leg.lotSize < 1) {
    errors.push(`${leg.name}: lot count and lot size must be positive whole numbers.`);
  }
  const adjustments = leg.adjustments;
  if (adjustments?.waitAndTradeEnabled) errors.push(`${leg.name}: Wait-and-Trade is not supported by the shared paper engine yet.`);
  if (adjustments?.reEntryEnabled) errors.push(`${leg.name}: per-leg re-entry is not supported by the shared paper engine yet.`);
  if (adjustments?.trailingSlEnabled) {
    const trailValues = [adjustments.trailingTrigger, adjustments.trailingLockAt, adjustments.trailingStepGain, adjustments.trailingStepTrail];
    if (trailValues.some((value) => !Number.isFinite(value) || value < 0) ||
      !['PERCENT', 'POINTS'].includes(adjustments.trailingSlType)) {
      errors.push(`${leg.name}: trailing stop trigger, lock, and step values must be finite non-negative numbers.`);
    }
  }
  const offset = leg.strikeOffset;
  const fixedStrike = /^(ATM|ITM[1-5]|OTM[1-5])$/.test(offset);
  const deltaMatch = /^DELTA_(25|30|40|50)$/.exec(offset);
  if (!fixedStrike && !deltaMatch) errors.push(`${leg.name}: ${offset} strike selection cannot be mapped safely.`);
  for (const [label, value] of [['stop loss', leg.stopLossPercent], ['take profit', leg.takeProfitPercent]] as const) {
    if (value !== undefined && (!Number.isFinite(value) || value < 0 || value > 10_000)) {
      errors.push(`${leg.name}: ${label} must be a finite percentage from 0 to 10,000.`);
    }
  }
  if (errors.length) return { errors };

  const offsetSelections: Record<string, StrategyOptionLeg['strikeSelection']> = {
    ITM1: 'ITM_1', ITM2: 'ITM_2', ITM3: 'ITM_3', ITM4: 'ITM_4', ITM5: 'ITM_5',
    OTM1: 'OTM_1', OTM2: 'OTM_2', OTM3: 'OTM_3', OTM4: 'OTM_4', OTM5: 'OTM_5',
  };
  const selection: StrategyOptionLeg['strikeSelection'] = deltaMatch ? 'DELTA_CLOSEST' : offset === 'ATM' ? 'ATM' : offsetSelections[offset];
  const multiLeg: StrategyOptionLeg = {
    id: leg.id,
    name: leg.name,
    action: leg.action,
    optionType: leg.optionType,
    expiryType: 'CURRENT_WEEKLY',
    strikeSelection: selection,
    ...(deltaMatch ? { targetDelta: Number(deltaMatch[1]) / 100 * (leg.optionType === 'PE' ? -1 : 1) } : {}),
    strikeOffset: offset,
    lots: leg.lots,
    lotSize: leg.lotSize,
    quantity: leg.lots * leg.lotSize,
    ...(leg.stopLossPercent ? { stopLossType: 'PERCENT' as const, stopLossValue: leg.stopLossPercent } : {}),
    ...(leg.takeProfitPercent ? { takeProfitType: 'PERCENT' as const, takeProfitValue: leg.takeProfitPercent } : {}),
    ...(adjustments?.trailingSlEnabled ? {
      trailingSlEnabled: true,
      trailingSlType: adjustments.trailingSlType,
      trailingSlTrigger: adjustments.trailingTrigger,
      trailingSlLockAt: adjustments.trailingLockAt,
      trailingSlStepGain: adjustments.trailingStepGain,
      trailingSlStepTrail: adjustments.trailingStepTrail,
    } : {}),
  };
  return { value: multiLeg, errors: [] };
}

/** Convert the legacy institutional leg editor to the shared strategy model without dropping unsupported behavior. */
export function buildInstitutionalOptionsStrategy(input: {
  id: string;
  symbol: string;
  legs: OptionStrategyLeg[];
  now?: string;
}): InstitutionalStrategyConversion {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(input.id)) return { errors: ['A valid strategy ID is required.'] };
  const symbol = input.symbol.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9&.-]{0,19}$/.test(symbol)) return { errors: ['Choose a valid underlying symbol.'] };
  if (!input.legs.length || input.legs.length > 6) return { errors: ['A paper strategy requires one to six option legs.'] };
  const converted = input.legs.map(convertLeg);
  const errors = converted.flatMap((item) => item.errors);
  if (errors.length) return { errors };
  const multiLegs = converted.flatMap((item) => item.value ? [item.value] : []);
  const name = input.legs.map((leg) => `${leg.action} ${leg.strikeOffset} ${leg.optionType}`).join(' + ');
  return {
    errors: [],
    strategy: {
      id: input.id,
      name,
      description: 'Converted from the institutional options builder. The shared paper engine uses live exact-contract quotes; estimated builder premiums are not used as fills.',
      segment: 'FNO',
      symbol,
      timeframe: '5m',
      productType: 'MIS',
      strategyType: 'MULTI_LEG_OPTIONS',
      indicators: [],
      entryRules: [],
      exitRules: [],
      entryRuleLogic: 'OR',
      exitRuleLogic: 'OR',
      stopLossPercent: 0,
      targetPercent: 0,
      multiLegs,
      createdAt: input.now || new Date().toISOString(),
    },
  };
}
