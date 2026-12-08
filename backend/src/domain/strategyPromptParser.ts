import {
  AlgoBacktestParams,
  BreakEvenScope,
  ExecutionProductMode,
  IndicatorConfig,
  MarketSegment,
  OrbBreakoutConfig,
  OverallRiskType,
  ProductType,
  ReentryModeType,
  RuleCondition,
  SquareOffMode,
  Strategy,
  StrategyAdjustmentRule,
  StrategyOptionLeg,
  StrategyType,
  StrikeSelectionType,
  TrailingOptionMode,
  UnderlyingSource,
} from '../types/trading';
import { getOfficialNseLotSize } from './calculations';
import { computeDateRangeFromPreset, inferSegmentCategory } from './algoBacktestConfig';

function normalizeHhMm(rawHour: string, rawMin: string, meridiem?: string): string {
  let hour = Math.min(23, Math.max(0, parseInt(rawHour, 10) || 0));
  const meridiemLower = (meridiem || '').trim().toLowerCase();
  if (meridiemLower === 'pm' && hour < 12) hour += 12;
  else if (meridiemLower === 'am' && hour === 12) hour = 0;
  else if (!meridiemLower && hour >= 1 && hour <= 6) hour += 12;
  const hh = String(Math.min(23, hour)).padStart(2, '0');
  const mm = String(Math.min(59, Math.max(0, parseInt(rawMin, 10) || 0))).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function parseStrategyPromptFallback(
  prompt: string,
  segment?: string,
  defaultSymbol?: string
): Strategy {
  const promptLower = prompt.toLowerCase();

  let symbol = (defaultSymbol || 'NIFTY').toUpperCase();
  if (promptLower.includes('banknifty') || promptLower.includes('bank nifty')) symbol = 'BANKNIFTY';
  else if (promptLower.includes('finnifty') || promptLower.includes('fin nifty')) symbol = 'FINNIFTY';
  else if (promptLower.includes('midcpnifty') || promptLower.includes('midcap')) symbol = 'MIDCPNIFTY';
  else if (promptLower.includes('sensex')) symbol = 'SENSEX';
  else if (promptLower.includes('nifty') || promptLower.includes('nifty 50')) symbol = 'NIFTY';
  else if (promptLower.includes('reliance')) symbol = 'RELIANCE';
  else if (promptLower.includes('tata motors') || promptLower.includes('tatamotors')) symbol = 'TATAMOTORS';
  else if (promptLower.includes('hdfc')) symbol = 'HDFCBANK';
  else if (promptLower.includes('infosys') || promptLower.includes('infy')) symbol = 'INFY';
  else if (promptLower.includes('tcs')) symbol = 'TCS';
  else if (promptLower.includes('icici')) symbol = 'ICICIBANK';
  else if (promptLower.includes('sbi') || promptLower.includes('sbin')) symbol = 'SBIN';
  else if (promptLower.includes('itc')) symbol = 'ITC';

  const isEquityStock = ['RELIANCE', 'TATAMOTORS', 'HDFCBANK', 'INFY', 'TCS', 'ICICIBANK', 'SBIN', 'ITC'].includes(symbol);

  const hasCeWord = /\bce\b/i.test(promptLower);
  const hasPeWord = /\bpe\b/i.test(promptLower);
  const hasCallWord = /\bcalls?\b/i.test(promptLower);
  const hasPutWord = /\bputs?\b/i.test(promptLower);

  const targetSegment: MarketSegment =
    segment === 'EQUITY' ||
    promptLower.includes('cash') ||
    promptLower.includes('equity') ||
    promptLower.includes('delivery') ||
    promptLower.includes('cnc') ||
    (isEquityStock && !hasCeWord && !hasPeWord && !promptLower.includes('option') && !promptLower.includes('future') && !promptLower.includes('f&o'))
      ? 'EQUITY'
      : 'FNO';

  const stdLotSize = getOfficialNseLotSize(symbol, targetSegment);

  let strategyType: StrategyType = 'INDICATOR_CROSSOVER';
  let multiLegs: StrategyOptionLeg[] | undefined = undefined;
  let orbConfig: OrbBreakoutConfig | undefined = undefined;
  let adjustmentRules: StrategyAdjustmentRule[] | undefined = undefined;

  // Execution Product Mode (Intraday | BTST | Positional)
  let strategyMode: ExecutionProductMode = 'Intraday';
  if (promptLower.includes('btst')) {
    strategyMode = 'BTST';
  } else if (
    promptLower.includes('positional') ||
    promptLower.includes('swing') ||
    promptLower.includes('delivery') ||
    promptLower.includes('cnc') ||
    promptLower.includes('nrml') ||
    promptLower.includes('overnight')
  ) {
    strategyMode = 'Positional';
  }
  const productType: ProductType =
    strategyMode === 'Intraday' ? 'MIS' : targetSegment === 'EQUITY' ? 'CNC' : 'NRML';

  // Underlying source
  const underlyingFrom: UnderlyingSource = promptLower.includes('underlying from futures') || promptLower.includes('from futures')
    ? 'FUTURES'
    : 'CASH';

  // Entry & Exit Time parsing
  const entryTimeMatch = promptLower.match(/(?:entry|enter|start|deploy|begin|trade\s*from)\b[^.!?]{0,100}?(\d{1,2}):(\d{2})\s*(am|pm)?/);
  const exitTimeMatch = promptLower.match(/(?:exit|square[-\s]*off|close|flatten|leave|finish\s*trading)\b[^.!?]{0,100}?(\d{1,2}):(\d{2})\s*(am|pm)?/);
  const noReentryMatch = promptLower.match(/no\s*re-?entry\s*(?:after|post)?\s*(\d{1,2}):(\d{2})\s*(am|pm)?/);
  const stopMonitorMatch = promptLower.match(/stop\s*monitoring\s*(?:after)?\s*(\d{1,2}):(\d{2})\s*(am|pm)?/);

  // Extract Lots count (e.g. "10 lots", "2 lots")
  const lotsMatch = promptLower.match(/(\d+)\s*lots?/);
  const parsedLots = lotsMatch ? Math.max(1, parseInt(lotsMatch[1], 10)) : 2;

  // Extract Target Premium (e.g. "inr 25", "rs 25", "₹25", "25 options")
  const premiumMatch =
    promptLower.match(/(?:inr|rs\.?|₹|option\s*price|premium)\s*(\d+(?:\.\d+)?)/i) ||
    promptLower.match(/sell\s+(?:inr|rs\.?|₹)?\s*(\d+(?:\.\d+)?)/i);
  const targetPremium = premiumMatch ? parseFloat(premiumMatch[1]) : undefined;

  // Extract Stop Loss / Adjustment Trigger Price (e.g. "increases to 30", "price increases to 30", "sl 30")
  const priceThresholdMatch = promptLower.match(
    /(?:increases\s*to|price\s*reaches|hits?|increases\s*by)\s*(?:inr|rs\.?|₹)?\s*(\d+(?:\.\d+)?)/i
  );
  const triggerPrice = priceThresholdMatch ? parseFloat(priceThresholdMatch[1]) : undefined;
  const explicitCrossMatch = promptLower.match(/(?:price|premium|ltp|underlying|spot)?\s*(?:cross(?:es|ing)?|break(?:s|ing)?)\s*(above|up|over|below|down|under)\s*(?:at|through|past)?\s*(?:inr|rs\.?|₹)?\s*(\d+(?:\.\d+)?)(?![\d.]|\s*(?:ema|sma|rsi|macd|vwap|supertrend|bollinger)\b)/i);
  const effectiveTriggerPrice = triggerPrice ?? (explicitCrossMatch ? Number(explicitCrossMatch[2]) : undefined);
  const isWatchingTrigger = /\bwatch(?:ing)?\b/.test(promptLower);
  const bearishCross = Boolean(explicitCrossMatch && /below|down|under/.test(explicitCrossMatch[1]));

  // Overall SL & Target parsing
  const slMatch = promptLower.match(/(?:stop\s*loss|stoploss|\bsl\b)\s*(?:of|at|is|:)?\s*(?:inr|rs\.?|₹)?\s*(\d+(?:\.\d+)?)\s*(%|percent|pts|points|inr|rs)?/i);
  const tgtMatch = promptLower.match(/(?:target|take\s*profit|\btgt\b|\btp\b)\s*(?:of|at|is|:)?\s*(?:inr|rs\.?|₹)?\s*(\d+(?:\.\d+)?)\s*(%|percent|pts|points|inr|rs)?/i);
  const overallLossMatch = promptLower.match(/(?:max\s*loss|overall\s*(?:stop\s*loss|sl))\s*(?:of|at|is|:)?\s*(?:inr|rs\.?|₹)?\s*(\d+(?:\.\d+)?)/i);
  const overallTargetMatch = promptLower.match(/(?:max\s*profit|overall\s*(?:target|tgt))\s*(?:of|at|is|:)?\s*(?:inr|rs\.?|₹)?\s*(\d+(?:\.\d+)?)/i);

  // Check Expiry (e.g. "current +1", "next expiry", "next week", "monthly")
  const isNextExpiry =
    promptLower.includes('current +1') ||
    promptLower.includes('current + 1') ||
    promptLower.includes('next expiry') ||
    promptLower.includes('+1 expiry') ||
    promptLower.includes('next week');
  const isMonthly = promptLower.includes('monthly');
  const expiryType = isMonthly ? 'CURRENT_MONTHLY' : isNextExpiry ? 'NEXT_WEEKLY' : 'CURRENT_WEEKLY';
  const expiryDisplay = isMonthly ? 'Current Monthly' : isNextExpiry ? 'Next Weekly (+1 Expiry)' : 'Current Weekly';

  // Strike Selection
  let strikeSelection: StrikeSelectionType = targetPremium ? 'PREMIUM_CLOSEST' : 'ATM';
  if (promptLower.includes('itm')) strikeSelection = 'ITM_1';
  else if (promptLower.includes('otm')) strikeSelection = 'OTM_1';

  // Check Re-entry and repeat loop
  const hasReentry =
    promptLower.includes('reenter') ||
    promptLower.includes('re-enter') ||
    promptLower.includes('re-entry') ||
    promptLower.includes('reentry') ||
    promptLower.includes('repeat');
  const isContinuous =
    promptLower.includes('continue repeating') ||
    promptLower.includes('keep repeating') ||
    promptLower.includes('repeat the same') ||
    promptLower.includes('continuous');

  const reentryMode: ReentryModeType = promptLower.includes('re cost') || promptLower.includes('re-cost')
    ? 'RE_COST'
    : promptLower.includes('re execute')
    ? 'RE_EXECUTE'
    : 'RE_ASAP';

  // Trailing & Lock Profit
  const lockMatch = promptLower.match(/profit\s*reaches\s*(?:inr|rs\.?|₹)?\s*(\d+(?:\.\d+)?)\s*(?:,?\s*lock(?:\s*profit)?\s*(?:at)?\s*(?:inr|rs\.?|₹)?\s*(\d+(?:\.\d+)?))?/i);
  const hasTrailing = promptLower.includes('trail') || Boolean(lockMatch);
  const trailingMode: TrailingOptionMode =
    promptLower.includes('lock & trail') || promptLower.includes('lock and trail')
      ? 'LOCK_AND_TRAIL'
      : lockMatch
      ? 'LOCK'
      : 'TRAIL_SL';

  const breakEvenEnabled = promptLower.includes('break-even') || promptLower.includes('breakeven') || promptLower.includes('trail sl to cost');
  const breakEvenScope: BreakEvenScope = promptLower.includes('sl legs') ? 'SL_LEGS' : 'ALL_LEGS';
  const squareOffMode: SquareOffMode = promptLower.includes('partial') ? 'PARTIAL' : 'COMPLETE';

  // Opening Range pattern
  const rangeTimeMatch = promptLower.match(/(\d{1,2}):(\d{2})\s*(am|pm)?\s*(?:to|and|until|through|-|\u2013|\u2014)\s*(\d{1,2}):(\d{2})\s*(am|pm)?/);
  const isOrbPattern =
    promptLower.includes('opening range') ||
    /\borb\b/i.test(promptLower) ||
    ((promptLower.includes('mark high') || promptLower.includes('high or low')) && promptLower.includes('breakout'));

  // Multi-Leg Options pattern
  const isMultiLegOptions =
    ((hasCeWord || hasCallWord) && (hasPeWord || hasPutWord)) ||
    promptLower.includes('strangle') ||
    promptLower.includes('straddle') ||
    promptLower.includes('iron condor') ||
    promptLower.includes('iron fly') ||
    (promptLower.includes('options') && (promptLower.includes('both') || promptLower.includes('legs')));

  const singlePutOnly = hasPeWord || hasPutWord;
  const singleCallOnly = hasCeWord || hasCallWord;
  const isSingleBuyOption =
    !isOrbPattern &&
    !isMultiLegOptions &&
    targetSegment === 'FNO' &&
    (singlePutOnly || singleCallOnly || promptLower.includes('future'));

  let orbRangeStart = '09:15';
  let orbRangeEnd = '09:30';
  if (rangeTimeMatch) {
    orbRangeStart = normalizeHhMm(rangeTimeMatch[1], rangeTimeMatch[2], rangeTimeMatch[3]);
    orbRangeEnd = normalizeHhMm(rangeTimeMatch[4], rangeTimeMatch[5], rangeTimeMatch[6]);
  }

  if (isOrbPattern) {
    strategyType = 'ORB_BREAKOUT';
    orbConfig = {
      enabled: true,
      rangeStartTime: orbRangeStart,
      rangeEndTime: orbRangeEnd,
      referenceCandleTimeframe: '15m',
      breakoutType: promptLower.includes('high only')
        ? 'HIGH_ONLY'
        : promptLower.includes('low only')
        ? 'LOW_ONLY'
        : 'HIGH_LOW_BREAKOUT',
      upperBreakoutAction: 'BUY_CE',
      lowerBreakdownAction: 'BUY_PE',
      strikeOffset: strikeSelection === 'ITM_1' ? 'ITM_1' : strikeSelection === 'OTM_1' ? 'OTM_1' : 'ATM',
      lots: parsedLots,
      sameDaySquareOff: strategyMode === 'Intraday' || promptLower.includes('same day'),
      squareOffTime: exitTimeMatch ? normalizeHhMm(exitTimeMatch[1], exitTimeMatch[2], exitTimeMatch[3]) : '15:15',
    };
  } else if (isMultiLegOptions) {
    strategyType = 'MULTI_LEG_OPTIONS';
    const hasSellAction = /\b(?:sell|short)\b/.test(promptLower);
    const hasBuyAction = /\b(?:buy|long)\b/.test(promptLower);
    const legAction: 'BUY' | 'SELL' = hasSellAction && !hasBuyAction ? 'SELL' : hasBuyAction && !hasSellAction ? 'BUY' : 'SELL';
    const actionForOption = (optionType: 'CE' | 'PE'): 'BUY' | 'SELL' => {
      const optionWord = optionType === 'CE' ? '(?:ce|calls?)' : '(?:pe|puts?)';
      const verbBefore = promptLower.match(new RegExp(`\\b(buy|long|sell|short)\\b[^.!?]{0,40}\\b${optionWord}\\b`));
      const verbAfter = promptLower.match(new RegExp(`\\b${optionWord}\\b[^.!?]{0,20}\\b(buy|long|sell|short)\\b`));
      const verb = (verbBefore?.[1] || verbAfter?.[1] || '').toLowerCase();
      if (verb === 'buy' || verb === 'long') return 'BUY';
      if (verb === 'sell' || verb === 'short') return 'SELL';
      return legAction;
    };

    multiLegs = [
      {
        id: 'leg-1',
        name: `${symbol} ${legAction} ${targetPremium ? `₹${targetPremium} ` : ''}CE (${expiryDisplay})`,
        action: actionForOption('CE'),
        optionType: 'CE',
        expiryType,
        strikeSelection,
        targetPremium,
        lots: parsedLots,
        lotSize: stdLotSize,
        quantity: parsedLots * stdLotSize,
        stopLossType: triggerPrice ? 'PREMIUM_PRICE' : 'PERCENT',
        stopLossValue: triggerPrice || (slMatch ? parseFloat(slMatch[1]) : 25),
        reEntryMode: hasReentry ? 'ASAP' : 'NONE',
        maxReEntries: isContinuous ? 99 : 2,
      },
      {
        id: 'leg-2',
        name: `${symbol} ${legAction} ${targetPremium ? `₹${targetPremium} ` : ''}PE (${expiryDisplay})`,
        action: actionForOption('PE'),
        optionType: 'PE',
        expiryType,
        strikeSelection,
        targetPremium,
        lots: parsedLots,
        lotSize: stdLotSize,
        quantity: parsedLots * stdLotSize,
        stopLossType: triggerPrice ? 'PREMIUM_PRICE' : 'PERCENT',
        stopLossValue: triggerPrice || (slMatch ? parseFloat(slMatch[1]) : 25),
        reEntryMode: hasReentry ? 'ASAP' : 'NONE',
        maxReEntries: isContinuous ? 99 : 2,
      },
    ];

    if (triggerPrice || promptLower.includes('square off every') || promptLower.includes('adjust')) {
      adjustmentRules = [
        {
          triggerType: 'ANY_LEG_PRICE_REACHED',
          triggerValue: triggerPrice || 30,
          actionOnTrigger: 'SQUARE_OFF_ALL_AND_REENTER',
          reEntryMode: 'ASAP_SAME_RULE',
          continuousRepeat: isContinuous,
          maxRepeats: isContinuous ? 99 : 3,
        },
      ];
    }
  } else if (isSingleBuyOption) {
    const legAction = promptLower.includes('sell') || promptLower.includes('short') ? 'SELL' : 'BUY';
    const optionType: 'CE' | 'PE' | 'FUT' =
      promptLower.includes('future') ? 'FUT' : singlePutOnly && !singleCallOnly ? 'PE' : 'CE';
    multiLegs = [
      {
        id: 'leg-1',
        name: `${symbol} ${legAction} ${optionType} (${expiryDisplay})`,
        action: legAction,
        optionType,
        expiryType,
        strikeSelection,
        targetPremium,
        lots: parsedLots,
        lotSize: stdLotSize,
        quantity: parsedLots * stdLotSize,
        stopLossType: slMatch && (slMatch[2]?.includes('pt') || slMatch[2]?.includes('point')) ? 'POINTS' : 'PERCENT',
        stopLossValue: slMatch ? parseFloat(slMatch[1]) : 15,
        takeProfitType: tgtMatch && (tgtMatch[2]?.includes('pt') || tgtMatch[2]?.includes('point')) ? 'POINTS' : 'PERCENT',
        takeProfitValue: tgtMatch ? parseFloat(tgtMatch[1]) : 30,
        reEntryMode: hasReentry ? 'ASAP' : 'NONE',
        maxReEntries: isContinuous ? 99 : 1,
      },
    ];
  }

  // Indicators & Rules extraction
  const indicators: IndicatorConfig[] = [];
  const entryRules: RuleCondition[] = [];

  if (promptLower.includes('200 ema') || promptLower.includes('200ema')) {
    indicators.push({ type: 'EMA', period: 200 });
    entryRules.push({ id: 'r-ema200', indicatorA: 'PRICE', operator: 'GREATER_THAN', indicatorB: 'EMA_200' });
  }
  if (promptLower.includes('ema') || (!isOrbPattern && !isMultiLegOptions && !promptLower.includes('supertrend') && !promptLower.includes('vwap'))) {
    indicators.push({ type: 'EMA', period: 9 }, { type: 'EMA', period: 21 });
    if (bearishCross || promptLower.includes('breakdown') || (promptLower.includes('bearish') && !promptLower.includes('cross above'))) {
      entryRules.push({ id: 'r-ema', indicatorA: 'EMA_9', operator: 'CROSSES_BELOW', indicatorB: 'EMA_21' });
    } else {
      entryRules.push({ id: 'r-ema', indicatorA: 'EMA_9', operator: 'CROSSES_ABOVE', indicatorB: 'EMA_21' });
    }
  }
  if (promptLower.includes('supertrend')) {
    indicators.push({ type: 'SUPERTREND', period: 7, multiplier: 3 });
    const isBear = promptLower.includes('below') || promptLower.includes('breakdown') || promptLower.includes('sell') || promptLower.includes('pe') || promptLower.includes('put');
    entryRules.push({
      id: 'r-st',
      indicatorA: 'PRICE',
      operator: isBear ? 'CROSSES_BELOW' : 'CROSSES_ABOVE',
      indicatorB: 'SUPERTREND',
    });
  }
  if (promptLower.includes('vwap')) {
    indicators.push({ type: 'VWAP', period: 1 });
    entryRules.push({ id: 'r-vwap', indicatorA: 'PRICE', operator: 'GREATER_THAN', indicatorB: 'VWAP' });
  }
  if (promptLower.includes('rsi')) {
    indicators.push({ type: 'RSI', period: 14 });
    const rsiNumMatch = promptLower.match(/rsi\s*(?:>|above|greater\s*than|<|below|less\s*than|to)?\s*(\d+)/);
    const rsiVal = rsiNumMatch ? parseInt(rsiNumMatch[1], 10) : 55;
    const isLess = promptLower.includes('rsi <') || promptLower.includes('rsi below') || rsiVal <= 45;
    entryRules.push({
      id: 'r-rsi',
      indicatorA: 'RSI_14',
      operator: isLess ? 'LESS_THAN' : 'GREATER_THAN',
      indicatorB: 'VALUE',
      thresholdValue: rsiVal,
    });
  }
  if (promptLower.includes('macd')) {
    indicators.push({ type: 'MACD', period: 12, period2: 26 });
  }

  if (explicitCrossMatch) {
    entryRules.push({
      id: 'r-price-cross', indicatorA: 'PRICE',
      operator: bearishCross ? 'CROSSES_BELOW' : 'CROSSES_ABOVE',
      indicatorB: 'VALUE', thresholdValue: effectiveTriggerPrice,
    });
  }
  if (promptLower.includes('bollinger')) {
    indicators.push({ type: 'BOLLINGER', period: 20, multiplier: 2 });
  }

  // Construct Strategy Title & Description
  let strategyName = `${symbol} Algorithmic Strategy`;
  let strategyDesc = `Quantitative algorithmic strategy synthesized from: "${prompt}"`;

  if (strategyType === 'MULTI_LEG_OPTIONS') {
    const pStr = targetPremium ? `₹${targetPremium} Premium ` : '';
    const adjStr = triggerPrice ? ` (Exit @ ₹${triggerPrice} + Re-entry Loop)` : '';
    strategyName = `${symbol} Short Strangle ${pStr}${expiryDisplay}${adjStr}`;
    strategyDesc = `Sells ${targetPremium ? `INR ${targetPremium}` : 'ATM'} Call & Put options on ${symbol} (${expiryDisplay}) in ${parsedLots} lots. ${
      triggerPrice
        ? `When any option price increases to INR ${triggerPrice}, all positions are squared off and re-entered systematically.`
        : ''
    }`;
  } else if (strategyType === 'ORB_BREAKOUT') {
    strategyName = `${symbol} 15-Min Opening Range Breakout (${orbRangeStart}–${orbRangeEnd} ORB)`;
    strategyDesc = `Observes the ${orbRangeStart} to ${orbRangeEnd} candle range on ${symbol}. Executes directional breakout by buying ATM Call Options on high breach or ATM Put Options on low breach, with same-day square-off at ${orbConfig?.squareOffTime || '15:15'} IST.`;
  } else if (targetSegment === 'EQUITY') {
    strategyName = `${symbol} ${strategyMode} Equity Strategy`;
  } else if (isSingleBuyOption) {
    const optLbl = multiLegs?.[0]?.optionType || 'CE';
    strategyName = `${symbol} ${multiLegs?.[0]?.action || 'BUY'} ${optLbl} Momentum Strategy`;
  }

  // Build AlgoBacktestParams populated directly from prompt
  const resolvedTimeframe: '1m' | '5m' | '15m' | '1h' | '1D' =
    strategyType === 'ORB_BREAKOUT'
      ? '15m'
      : promptLower.includes('daily') || promptLower.includes('1d') || strategyMode === 'Positional'
      ? '1D'
      : promptLower.includes('15m')
      ? '15m'
      : promptLower.includes('1h')
      ? '1h'
      : '5m';

  const defaultDates = computeDateRangeFromPreset(
    resolvedTimeframe === '1D' ? '1Y' : resolvedTimeframe === '1h' ? '3M' : '1M'
  );
  const parsedEntryTime = entryTimeMatch
    ? normalizeHhMm(entryTimeMatch[1], entryTimeMatch[2], entryTimeMatch[3])
    : rangeTimeMatch && !isOrbPattern
    ? normalizeHhMm(rangeTimeMatch[1], rangeTimeMatch[2], rangeTimeMatch[3])
    : isOrbPattern
    ? orbRangeEnd
    : '09:15';
  const parsedExitTime = exitTimeMatch
    ? normalizeHhMm(exitTimeMatch[1], exitTimeMatch[2], exitTimeMatch[3])
    : rangeTimeMatch && !isOrbPattern
    ? normalizeHhMm(rangeTimeMatch[4], rangeTimeMatch[5], rangeTimeMatch[6])
    : '15:15';

  const slUnitStr = (slMatch?.[2] || '').toLowerCase();
  const slRiskType: OverallRiskType = overallLossMatch
    ? 'MAX_AMOUNT'
    : slUnitStr.includes('pt') || slUnitStr.includes('point')
    ? 'POINTS'
    : slUnitStr.includes('inr') || slUnitStr.includes('rs')
    ? 'MAX_AMOUNT'
    : isMultiLegOptions
    ? 'MAX_AMOUNT'
    : 'PERCENT';

  const tgtUnitStr = (tgtMatch?.[2] || '').toLowerCase();
  const tgtRiskType: OverallRiskType = overallTargetMatch
    ? 'MAX_AMOUNT'
    : tgtUnitStr.includes('pt') || tgtUnitStr.includes('point')
    ? 'POINTS'
    : tgtUnitStr.includes('inr') || tgtUnitStr.includes('rs')
    ? 'MAX_AMOUNT'
    : isMultiLegOptions
    ? 'MAX_AMOUNT'
    : 'PERCENT';

  const slVal = overallLossMatch
    ? parseFloat(overallLossMatch[1])
    : slMatch
    ? parseFloat(slMatch[1])
    : isMultiLegOptions
    ? 5000
    : 1.5;

  const tgtVal = overallTargetMatch
    ? parseFloat(overallTargetMatch[1])
    : tgtMatch
    ? parseFloat(tgtMatch[1])
    : isMultiLegOptions
    ? 12000
    : 3.0;

  const backtestConfig: AlgoBacktestParams = {
    segmentTab: inferSegmentCategory(symbol, targetSegment),
    underlyingFrom,
    strategyMode,
    entryTime: parsedEntryTime,
    exitTime: parsedExitTime,
    noReentryAfterEnabled: Boolean(noReentryMatch),
    noReentryAfterTime: noReentryMatch
      ? normalizeHhMm(noReentryMatch[1], noReentryMatch[2], noReentryMatch[3])
      : '14:45',
    stopMonitoringAfterEnabled: Boolean(stopMonitorMatch) || isOrbPattern,
    stopMonitoringAfterTime: stopMonitorMatch
      ? normalizeHhMm(stopMonitorMatch[1], stopMonitorMatch[2], stopMonitorMatch[3])
      : isOrbPattern
      ? orbRangeEnd
      : '15:14',
    squareOffMode,
    trailSlToBreakEven: breakEvenEnabled,
    breakEvenScope,
    overallStopLoss: {
      enabled: Boolean(overallLossMatch || slMatch || isMultiLegOptions || isOrbPattern),
      type: slRiskType,
      value: slVal,
    },
    overallTarget: {
      enabled: Boolean(overallTargetMatch || tgtMatch || isMultiLegOptions || isOrbPattern),
      type: tgtRiskType,
      value: tgtVal,
    },
    overallMomentum: {
      enabled: Boolean(triggerPrice),
      type: triggerPrice ? 'ANY_LEG_PRICE' : 'POINTS_UP',
      value: triggerPrice || 0,
    },
    overallReentryOnSl: {
      enabled: hasReentry || isContinuous,
      mode: reentryMode,
      maxCount: isContinuous ? 99 : hasReentry ? 3 : 1,
    },
    overallReentryOnTarget: {
      enabled: false,
      mode: 'RE_ASAP',
      maxCount: 1,
    },
    trailingOptions: {
      enabled: hasTrailing,
      mode: trailingMode,
      ifProfitReaches: lockMatch ? parseFloat(lockMatch[1]) : 4000,
      lockProfit: lockMatch && lockMatch[2] ? parseFloat(lockMatch[2]) : 1500,
      increaseProfitBy: 1000,
      trailBy: 500,
    },
    startDate: defaultDates.startDate,
    endDate: defaultDates.endDate,
  };

  const entryRuleLogic: 'AND' | 'OR' = strategyType === 'ORB_BREAKOUT' || /\b(or|either)\b/.test(promptLower)
    ? 'OR'
    : entryRules.length > 1 ? 'AND' : 'OR';

  return {
    id: `strat-${Date.now()}`,
    name: strategyName,
    description: strategyDesc,
    strategyType,
    promptOriginal: prompt,
    promptMeta: {
      entryTime: parsedEntryTime,
      exitTime: parsedExitTime,
      timeZone: 'Asia/Kolkata',
      noReentryAfter: noReentryMatch ? normalizeHhMm(noReentryMatch[1], noReentryMatch[2], noReentryMatch[3]) : undefined,
      stopMonitoringAfter: stopMonitorMatch ? normalizeHhMm(stopMonitorMatch[1], stopMonitorMatch[2], stopMonitorMatch[3]) : undefined,
      trigger: effectiveTriggerPrice !== undefined ? {
        value: effectiveTriggerPrice,
        operator: bearishCross ? 'CROSSES_BELOW' : explicitCrossMatch ? 'CROSSES_ABOVE' : 'AT_OR_ABOVE',
        source: /premium|option price|ltp/.test(promptLower) ? 'OPTION_PREMIUM' : 'PRICE',
        kind: explicitCrossMatch ? 'CROSS' : 'THRESHOLD',
        watch: isWatchingTrigger,
      } : undefined,
    },
    segment: targetSegment,
    symbol,
    timeframe: resolvedTimeframe,
    productType,
    indicators,
    entryRuleLogic,
    exitRuleLogic: 'OR',
    entryRules:
      strategyType === 'ORB_BREAKOUT'
        ? [
            { id: 'orb-1', indicatorA: 'PRICE', operator: 'CROSSES_ABOVE', indicatorB: 'RANGE_HIGH_915_930' },
            { id: 'orb-2', indicatorA: 'PRICE', operator: 'CROSSES_BELOW', indicatorB: 'RANGE_LOW_915_930' },
          ]
        : entryRules.length > 0 || strategyType === 'MULTI_LEG_OPTIONS'
        ? entryRules
        : [{ id: 'r1', indicatorA: 'EMA_9', operator: 'CROSSES_ABOVE', indicatorB: 'EMA_21' }],
    exitRules: [{ id: 'e1', indicatorA: 'TIME', operator: 'GREATER_THAN', indicatorB: parsedExitTime }],
    stopLossPercent:
      triggerPrice && targetPremium
        ? Math.round(((triggerPrice - targetPremium) / targetPremium) * 100)
        : slMatch
        ? parseFloat(slMatch[1])
        : 15,
    targetPercent: tgtMatch ? parseFloat(tgtMatch[1]) : 30,
    trailingStopLossPercent: hasTrailing ? 1.0 : 0,
    autoSquareOffTime: parsedExitTime,
    fnoConfig:
      targetSegment === 'FNO'
        ? {
            contractType: singlePutOnly && !singleCallOnly ? 'PE' : 'CE',
            strikeOffset: strikeSelection === 'ITM_1' ? 'ITM_1' : strikeSelection === 'OTM_1' ? 'OTM_1' : 'ATM',
            expiry: expiryDisplay,
            lotSize: stdLotSize,
            numLots: parsedLots,
            quantity: parsedLots * stdLotSize,
            inputMode: 'LOTS',
          }
        : undefined,
    multiLegs,
    orbConfig,
    adjustmentRules,
    backtestConfig,
    equityShares: targetSegment === 'EQUITY' ? 100 : undefined,
    createdAt: new Date().toISOString(),
  };
}
