/**
 * Institutional Options Leg Adjustment Engine (Wait-and-Trade, Re-entry, Trailing SL)
 * Modeled after institutional F&O execution patterns (Stockmock & AlgoTest reverse-engineered)
 */

export type StrikeOffset = 
  | 'ATM'
  | 'ITM1' | 'ITM2' | 'ITM3' | 'ITM4' | 'ITM5'
  | 'OTM1' | 'OTM2' | 'OTM3' | 'OTM4' | 'OTM5'
  | 'DELTA_25' | 'DELTA_30' | 'DELTA_40' | 'DELTA_50';

export interface LegAdjustmentRule {
  // Wait and Trade
  waitAndTradeEnabled: boolean;
  waitAndTradeType: 'PERCENT_UP' | 'PERCENT_DOWN' | 'POINTS_UP' | 'POINTS_DOWN';
  waitAndTradeValue: number; // e.g. 10 for 10% or 15 for 15 pts
  waitTimeoutMinutes: number; // e.g. 30 mins

  // Trailing Stop Loss
  trailingSlEnabled: boolean;
  trailingSlType: 'PERCENT' | 'POINTS';
  trailingTrigger: number; // Profit at which lock activates (e.g., +20%)
  trailingLockAt: number;   // Profit level to lock at (e.g., 0% = Cost, 5% = +5%)
  trailingStepGain: number; // For every step gain (e.g., +10%)
  trailingStepTrail: number; // Trail SL upward/downward by (e.g., +5%)

  // Re-entry / Re-execute
  reEntryEnabled: boolean;
  reEntryMode: 'ASAP' | 'COST' | 'REVERSE';
  maxReEntries: number; // e.g. 2 times
}

export const DEFAULT_LEG_ADJUSTMENTS: LegAdjustmentRule = {
  waitAndTradeEnabled: false,
  waitAndTradeType: 'POINTS_DOWN',
  waitAndTradeValue: 10,
  waitTimeoutMinutes: 30,
  trailingSlEnabled: false,
  trailingSlType: 'PERCENT',
  trailingTrigger: 25,
  trailingLockAt: 0,
  trailingStepGain: 10,
  trailingStepTrail: 5,
  reEntryEnabled: false,
  reEntryMode: 'ASAP',
  maxReEntries: 1
};

export interface OptionStrategyLeg {
  id: string;
  name: string;
  action: 'BUY' | 'SELL';
  optionType: 'CE' | 'PE';
  strikeOffset: StrikeOffset;
  strikePrice: number;
  lotSize: number;
  lots: number;
  entryPrice: number;
  stopLossPercent?: number;
  takeProfitPercent?: number;
  adjustments?: LegAdjustmentRule;
}

export interface LegExecutionState {
  legId: string;
  status: 'WAITING_TRIGGER' | 'ACTIVE' | 'STOPPED_OUT' | 'TARGET_REACHED' | 'EXPIRED';
  referencePrice: number;
  actualEntryPrice: number;
  currentStopLoss: number;
  currentTakeProfit?: number;
  maxFavorablePrice: number; // peak profit price achieved
  reEntryCount: number;
  trailingActivated: boolean;
  accumulatedPnl: number;
  tradeLog: Array<{
    timestamp: string;
    event: 'WAIT_START' | 'TRIGGERED' | 'ENTRY' | 'SL_HIT' | 'TARGET_HIT' | 'TRAILED' | 'RE_ENTERED';
    price: number;
    notes: string;
  }>;
}

/**
 * Initializes execution state for a strategy leg
 */
export function initializeLegState(
  leg: OptionStrategyLeg,
  currentMarketPrice: number,
  timestamp: string = new Date().toISOString()
): LegExecutionState {
  const adjustments = leg.adjustments || DEFAULT_LEG_ADJUSTMENTS;
  const isWaitAndTrade = adjustments.waitAndTradeEnabled;
  const initialSl = leg.stopLossPercent
    ? (leg.action === 'SELL' 
        ? currentMarketPrice * (1 + leg.stopLossPercent / 100)
        : currentMarketPrice * (1 - leg.stopLossPercent / 100))
    : 0;

  const initialTp = leg.takeProfitPercent
    ? (leg.action === 'SELL'
        ? currentMarketPrice * (1 - leg.takeProfitPercent / 100)
        : currentMarketPrice * (1 + leg.takeProfitPercent / 100))
    : undefined;

  return {
    legId: leg.id,
    status: isWaitAndTrade ? 'WAITING_TRIGGER' : 'ACTIVE',
    referencePrice: currentMarketPrice,
    actualEntryPrice: isWaitAndTrade ? 0 : currentMarketPrice,
    currentStopLoss: initialSl,
    currentTakeProfit: initialTp,
    maxFavorablePrice: currentMarketPrice,
    reEntryCount: 0,
    trailingActivated: false,
    accumulatedPnl: 0,
    tradeLog: [
      {
        timestamp,
        event: isWaitAndTrade ? 'WAIT_START' : 'ENTRY',
        price: currentMarketPrice,
        notes: isWaitAndTrade 
          ? `Wait-and-Trade active: waiting for ${adjustments.waitAndTradeType} by ${adjustments.waitAndTradeValue}`
          : `Filled at initial reference price ${currentMarketPrice}`
      }
    ]
  };
}

/**
 * Evaluates Wait-and-Trade breakout logic
 */
export function evaluateWaitAndTrade(
  leg: OptionStrategyLeg,
  state: LegExecutionState,
  currentPrice: number,
  elapsedMinutes: number,
  timestamp: string = new Date().toISOString()
): { triggered: boolean; newState: LegExecutionState } {
  if (state.status !== 'WAITING_TRIGGER') {
    return { triggered: false, newState: state };
  }

  const rule = leg.adjustments || DEFAULT_LEG_ADJUSTMENTS;

  // Check timeout
  if (elapsedMinutes >= rule.waitTimeoutMinutes) {
    const expiredState: LegExecutionState = {
      ...state,
      status: 'EXPIRED',
      tradeLog: [
        ...state.tradeLog,
        {
          timestamp,
          event: 'SL_HIT',
          price: currentPrice,
          notes: `Wait-and-Trade timeout exceeded (${elapsedMinutes}m >= ${rule.waitTimeoutMinutes}m)`
        }
      ]
    };
    return { triggered: false, newState: expiredState };
  }

  const ref = state.referencePrice;
  let triggered = false;

  switch (rule.waitAndTradeType) {
    case 'PERCENT_UP':
      triggered = currentPrice >= ref * (1 + rule.waitAndTradeValue / 100);
      break;
    case 'PERCENT_DOWN':
      triggered = currentPrice <= ref * (1 - rule.waitAndTradeValue / 100);
      break;
    case 'POINTS_UP':
      triggered = currentPrice >= ref + rule.waitAndTradeValue;
      break;
    case 'POINTS_DOWN':
      triggered = currentPrice <= ref - rule.waitAndTradeValue;
      break;
  }

  if (triggered) {
    const initialSl = leg.stopLossPercent
      ? (leg.action === 'SELL' 
          ? currentPrice * (1 + leg.stopLossPercent / 100)
          : currentPrice * (1 - leg.stopLossPercent / 100))
      : 0;

    const initialTp = leg.takeProfitPercent
      ? (leg.action === 'SELL'
          ? currentPrice * (1 - leg.takeProfitPercent / 100)
          : currentPrice * (1 + leg.takeProfitPercent / 100))
      : undefined;

    const updatedState: LegExecutionState = {
      ...state,
      status: 'ACTIVE',
      actualEntryPrice: currentPrice,
      currentStopLoss: initialSl,
      currentTakeProfit: initialTp,
      maxFavorablePrice: currentPrice,
      tradeLog: [
        ...state.tradeLog,
        {
          timestamp,
          event: 'TRIGGERED',
          price: currentPrice,
          notes: `Wait-and-trade triggered at ${currentPrice} from ref ${ref}`
        }
      ]
    };
    return { triggered: true, newState: updatedState };
  }

  return { triggered: false, newState: state };
}

/**
 * Evaluates Trailing Stop Loss step transitions
 */
export function evaluateTrailingStopLoss(
  leg: OptionStrategyLeg,
  state: LegExecutionState,
  currentPrice: number,
  timestamp: string = new Date().toISOString()
): LegExecutionState {
  const rule = leg.adjustments || DEFAULT_LEG_ADJUSTMENTS;
  if (state.status !== 'ACTIVE' || !rule.trailingSlEnabled) {
    return state;
  }

  const entry = state.actualEntryPrice;
  const isSell = leg.action === 'SELL';

  // Calculate favorable move: For SELL, price falling is profit. For BUY, price rising is profit.
  const favorableGain = isSell ? (entry - currentPrice) : (currentPrice - entry);
  const favorablePercent = (favorableGain / entry) * 100;

  let currentSl = state.currentStopLoss;
  let trailingActivated = state.trailingActivated;
  let maxFavorable = Math.max(state.maxFavorablePrice, currentPrice);
  if (isSell) {
    maxFavorable = Math.min(state.maxFavorablePrice, currentPrice);
  }

  // 1. Check if initial lock activates
  const triggerMet = rule.trailingSlType === 'PERCENT'
    ? favorablePercent >= rule.trailingTrigger
    : favorableGain >= rule.trailingTrigger;

  let loggedEvent: LegExecutionState['tradeLog'][0] | null = null;

  if (triggerMet && !trailingActivated) {
    trailingActivated = true;
    if (rule.trailingSlType === 'PERCENT') {
      currentSl = isSell
        ? entry * (1 - rule.trailingLockAt / 100)
        : entry * (1 + rule.trailingLockAt / 100);
    } else {
      currentSl = isSell
        ? entry - rule.trailingLockAt
        : entry + rule.trailingLockAt;
    }
    loggedEvent = {
      timestamp,
      event: 'TRAILED',
      price: currentPrice,
      notes: `Trailing SL activated! Locked at ${currentSl.toFixed(2)} (Gain: ${favorablePercent.toFixed(1)}%)`
    };
  } else if (trailingActivated && rule.trailingStepGain > 0 && rule.trailingStepTrail > 0) {
    // 2. Step Trailing beyond lock
    const excessGain = rule.trailingSlType === 'PERCENT'
      ? (favorablePercent - rule.trailingTrigger)
      : (favorableGain - rule.trailingTrigger);

    if (excessGain > 0) {
      const steps = Math.floor(excessGain / rule.trailingStepGain);
      if (steps > 0) {
        const trailOffset = steps * rule.trailingStepTrail;
        const newSl = rule.trailingSlType === 'PERCENT'
          ? (isSell ? entry * (1 - (rule.trailingLockAt + trailOffset) / 100) : entry * (1 + (rule.trailingLockAt + trailOffset) / 100))
          : (isSell ? entry - (rule.trailingLockAt + trailOffset) : entry + (rule.trailingLockAt + trailOffset));

        // Only trail in a tightening direction
        const isTightening = isSell ? newSl < currentSl : newSl > currentSl;
        if (isTightening) {
          currentSl = newSl;
          loggedEvent = {
            timestamp,
            event: 'TRAILED',
            price: currentPrice,
            notes: `Trailed SL by ${steps} step(s) to ${currentSl.toFixed(2)}`
          };
        }
      }
    }
  }

  return {
    ...state,
    currentStopLoss: currentSl,
    trailingActivated,
    maxFavorablePrice: maxFavorable,
    tradeLog: loggedEvent ? [...state.tradeLog, loggedEvent] : state.tradeLog
  };
}

/**
 * Evaluates Re-Entry transitions after Stop-Loss
 */
export function evaluateReEntry(
  leg: OptionStrategyLeg,
  state: LegExecutionState,
  currentPrice: number,
  timestamp: string = new Date().toISOString()
): LegExecutionState {
  const rule = leg.adjustments || DEFAULT_LEG_ADJUSTMENTS;
  if (state.status !== 'STOPPED_OUT' || !rule.reEntryEnabled) {
    return state;
  }

  if (state.reEntryCount >= rule.maxReEntries) {
    return state;
  }

  let shouldReEnter = false;
  let reEntryReason = '';

  if (rule.reEntryMode === 'ASAP') {
    shouldReEnter = true;
    reEntryReason = `ASAP Re-entry attempt ${state.reEntryCount + 1}/${rule.maxReEntries}`;
  } else if (rule.reEntryMode === 'COST') {
    // Re-cross initial entry price
    const initialEntry = state.actualEntryPrice;
    if (leg.action === 'SELL' && currentPrice <= initialEntry) {
      shouldReEnter = true;
      reEntryReason = `Re-crossed cost price ${initialEntry}`;
    } else if (leg.action === 'BUY' && currentPrice >= initialEntry) {
      shouldReEnter = true;
      reEntryReason = `Re-crossed cost price ${initialEntry}`;
    }
  }

  if (shouldReEnter) {
    const newSl = leg.stopLossPercent
      ? (leg.action === 'SELL' ? currentPrice * (1 + leg.stopLossPercent / 100) : currentPrice * (1 - leg.stopLossPercent / 100))
      : 0;

    return {
      ...state,
      status: 'ACTIVE',
      actualEntryPrice: currentPrice,
      currentStopLoss: newSl,
      reEntryCount: state.reEntryCount + 1,
      trailingActivated: false,
      tradeLog: [
        ...state.tradeLog,
        {
          timestamp,
          event: 'RE_ENTERED',
          price: currentPrice,
          notes: reEntryReason
        }
      ]
    };
  }

  return state;
}
