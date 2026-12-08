/**
 * NSE SPAN & Exposure Multi-Leg Margin Requirement Calculator
 * Implements standard SEBI/NSE portfolio margin framework with spread/hedging relief.
 */

import type { OptionStrategyLeg } from './optionsAdjustmentEngine.js';

export interface LegMarginBreakdown {
  legId: string;
  legName: string;
  action: 'BUY' | 'SELL';
  optionType: 'CE' | 'PE';
  strike: number;
  lots: number;
  lotSize: number;
  totalQuantity: number;
  notionalValue: number;
  premiumAmount: number;
  standaloneSpanMargin: number;
  standaloneExposureMargin: number;
  standaloneTotalMargin: number;
  hedgedSpanMargin: number;
  hedgedExposureMargin: number;
  hedgedTotalMargin: number;
  marginBenefit: number;
  isHedged: boolean;
  hedgeRole: 'NAKED_SHORT' | 'LONG_PREMIUM' | 'HEDGED_SHORT' | 'HEDGE_WING';
}

export interface StressScenarioResult {
  scenarioName: string;
  description: string;
  spotChangePercent: number;
  ivChangePercent: number;
  simulatedSpot: number;
  estimatedMargin: number;
  marginDiff: number;
}

export interface NseMarginCalculationResult {
  underlyingSymbol: string;
  spotPrice: number;
  totalLots: number;
  totalNotionalValue: number;
  premiumFlow: number; // positive = net credit, negative = net debit
  isNetCredit: boolean;
  
  // Standalone (gross) figures without cross-margining
  grossStandaloneMargin: number;

  // NSE Portfolio Margins
  portfolioSpanMargin: number;
  portfolioExposureMargin: number;
  totalUpfrontMargin: number; // SPAN + Exposure
  
  // Hedging / Spread Benefit
  hedgingBenefitAmount: number;
  hedgingBenefitPercent: number;

  // Effective Cash Required to Deploy
  effectiveCapitalRequired: number; // Total Upfront Margin (+ premium if net debit)
  
  // Institutional Leverage & Capital Efficiency
  leverageMultiplier: number;
  returnOnMarginPotential: number; // Max potential profit / Total Upfront Margin (%)
  
  // Detailed Leg Breakdown
  legs: LegMarginBreakdown[];
  
  // Stress / What-if Scenarios
  stressScenarios: StressScenarioResult[];
}

/**
 * Returns baseline NSE SPAN rate and Exposure rate based on instrument symbol
 */
export function getNseMarginRates(symbol: string): { spanRate: number; exposureRate: number } {
  const sym = symbol.toUpperCase();
  if (sym.includes('BANKNIFTY')) {
    return { spanRate: 0.125, exposureRate: 0.03 }; // 12.5% SPAN + 3% Exposure
  }
  if (sym.includes('FINNIFTY')) {
    return { spanRate: 0.11, exposureRate: 0.02 }; // 11% SPAN + 2% Exposure
  }
  if (sym.includes('NIFTY')) {
    return { spanRate: 0.105, exposureRate: 0.02 }; // 10.5% SPAN + 2% Exposure
  }
  // Single Stock Options (Reliance, TCS, HDFC Bank, etc.)
  return { spanRate: 0.175, exposureRate: 0.035 }; // 17.5% SPAN + 3.5% Exposure
}

/**
 * Calculates standard NSE SPAN and Exposure margin for a multi-leg options strategy
 */
export function calculateNseSpanMargin(
  legs: OptionStrategyLeg[],
  currentSpot: number,
  symbol: string = 'NIFTY'
): NseMarginCalculationResult {
  const { spanRate, exposureRate } = getNseMarginRates(symbol);
  
  let totalNotional = 0;
  let totalLots = 0;
  let premiumFlow = 0;
  let grossStandalone = 0;

  // Separate legs by action and type
  const shortCalls = legs.filter((l) => l.action === 'SELL' && l.optionType === 'CE');
  const shortPuts = legs.filter((l) => l.action === 'SELL' && l.optionType === 'PE');
  const longCalls = legs.filter((l) => l.action === 'BUY' && l.optionType === 'CE');
  const longPuts = legs.filter((l) => l.action === 'BUY' && l.optionType === 'PE');

  // Compute standalone values for each leg
  const legBreakdowns: LegMarginBreakdown[] = legs.map((leg) => {
    const qty = leg.lots * leg.lotSize;
    const notional = Math.round(currentSpot * qty);
    const premAmount = Math.round(leg.entryPrice * qty);

    totalLots += leg.lots;
    totalNotional += notional;

    if (leg.action === 'SELL') {
      premiumFlow += premAmount; // Credit received
      
      // Moneyness adjustment: ITM increases SPAN, OTM reduces SPAN up to 50%
      const moneynessDiff = leg.optionType === 'CE' ? currentSpot - leg.strikePrice : leg.strikePrice - currentSpot;
      const moneynessRatio = Math.max(-0.06, Math.min(0.08, moneynessDiff / currentSpot));
      const adjustedSpanRate = Math.max(0.05, spanRate + moneynessRatio);

      const standaloneSpan = Math.round(notional * adjustedSpanRate);
      const standaloneExposure = Math.round(notional * exposureRate);
      const standaloneTotal = standaloneSpan + standaloneExposure;

      grossStandalone += standaloneTotal;

      return {
        legId: leg.id,
        legName: leg.name,
        action: leg.action,
        optionType: leg.optionType,
        strike: leg.strikePrice,
        lots: leg.lots,
        lotSize: leg.lotSize,
        totalQuantity: qty,
        notionalValue: notional,
        premiumAmount: premAmount,
        standaloneSpanMargin: standaloneSpan,
        standaloneExposureMargin: standaloneExposure,
        standaloneTotalMargin: standaloneTotal,
        hedgedSpanMargin: standaloneSpan,
        hedgedExposureMargin: standaloneExposure,
        hedgedTotalMargin: standaloneTotal,
        marginBenefit: 0,
        isHedged: false,
        hedgeRole: 'NAKED_SHORT'
      };
    } else {
      // Long option: Buyer only pays premium upfront
      premiumFlow -= premAmount; // Debit paid
      grossStandalone += premAmount;

      return {
        legId: leg.id,
        legName: leg.name,
        action: leg.action,
        optionType: leg.optionType,
        strike: leg.strikePrice,
        lots: leg.lots,
        lotSize: leg.lotSize,
        totalQuantity: qty,
        notionalValue: notional,
        premiumAmount: premAmount,
        standaloneSpanMargin: 0,
        standaloneExposureMargin: 0,
        standaloneTotalMargin: premAmount,
        hedgedSpanMargin: 0,
        hedgedExposureMargin: 0,
        hedgedTotalMargin: premAmount,
        marginBenefit: 0,
        isHedged: true,
        hedgeRole: 'LONG_PREMIUM'
      };
    }
  });

  // Calculate NSE Cross-Margining / Spread Benefit
  // Case 1: Pure Buyers (all BUY legs)
  const isPureBuyers = legs.every((l) => l.action === 'BUY');
  if (isPureBuyers) {
    const totalPremiumDebit = Math.abs(premiumFlow);
    return {
      underlyingSymbol: symbol,
      spotPrice: currentSpot,
      totalLots,
      totalNotionalValue: totalNotional,
      premiumFlow,
      isNetCredit: false,
      grossStandaloneMargin: totalPremiumDebit,
      portfolioSpanMargin: 0,
      portfolioExposureMargin: 0,
      totalUpfrontMargin: totalPremiumDebit,
      hedgingBenefitAmount: 0,
      hedgingBenefitPercent: 0,
      effectiveCapitalRequired: totalPremiumDebit,
      leverageMultiplier: Math.round((totalNotional / Math.max(1, totalPremiumDebit)) * 10) / 10,
      returnOnMarginPotential: 100,
      legs: legBreakdowns,
      stressScenarios: generateStressScenarios(totalPremiumDebit, currentSpot, spanRate)
    };
  }

  // Case 2: Multi-leg Short with Potential Long Hedges
  let portfolioSpan = 0;
  let portfolioExposure = 0;

  // Check Call Wing Hedging (Vertical Call Spread)
  let callSpreadHedged = false;
  let callMaxRisk = 0;
  if (shortCalls.length > 0 && longCalls.length > 0) {
    const minCallLots = Math.min(
      shortCalls.reduce((s, l) => s + l.lots, 0),
      longCalls.reduce((s, l) => s + l.lots, 0)
    );
    if (minCallLots > 0) {
      callSpreadHedged = true;
      // Strike difference between short and long
      const shortStrike = shortCalls[0].strikePrice;
      const longStrike = longCalls[0].strikePrice;
      const spreadWidth = Math.abs(longStrike - shortStrike);
      const lotMultiplier = shortCalls[0].lotSize * minCallLots;
      callMaxRisk = spreadWidth * lotMultiplier;
    }
  }

  // Check Put Wing Hedging (Vertical Put Spread)
  let putSpreadHedged = false;
  let putMaxRisk = 0;
  if (shortPuts.length > 0 && longPuts.length > 0) {
    const minPutLots = Math.min(
      shortPuts.reduce((s, l) => s + l.lots, 0),
      longPuts.reduce((s, l) => s + l.lots, 0)
    );
    if (minPutLots > 0) {
      putSpreadHedged = true;
      const shortStrike = shortPuts[0].strikePrice;
      const longStrike = longPuts[0].strikePrice;
      const spreadWidth = Math.abs(shortStrike - longStrike);
      const lotMultiplier = shortPuts[0].lotSize * minPutLots;
      putMaxRisk = spreadWidth * lotMultiplier;
    }
  }

  // Check Straddle / Strangle Offset (Short Call + Short Put)
  const isStraddleOrStrangle = shortCalls.length > 0 && shortPuts.length > 0;

  // Apply NSE Spread Margin rules
  if (callSpreadHedged && putSpreadHedged) {
    // Iron Condor / Iron Fly (Both wings completely defined and capped)
    // Capped by max spread risk of whichever wing is wider, plus execution buffer
    const widerRisk = Math.max(callMaxRisk, putMaxRisk);
    const buffer = Math.round(currentSpot * (shortCalls[0]?.lotSize || 65) * 0.015);
    portfolioSpan = Math.round(widerRisk * 0.75 + buffer);
    portfolioExposure = Math.round(widerRisk * 0.25 + (buffer * 0.5));

    legBreakdowns.forEach((l) => {
      l.isHedged = true;
      if (l.action === 'SELL') {
        l.hedgeRole = 'HEDGED_SHORT';
        l.hedgedSpanMargin = Math.round(portfolioSpan / 2);
        l.hedgedExposureMargin = Math.round(portfolioExposure / 2);
        l.hedgedTotalMargin = l.hedgedSpanMargin + l.hedgedExposureMargin;
        l.marginBenefit = Math.max(0, l.standaloneTotalMargin - l.hedgedTotalMargin);
      } else {
        l.hedgeRole = 'HEDGE_WING';
      }
    });
  } else if (callSpreadHedged && !putSpreadHedged && shortPuts.length === 0) {
    // Single Vertical Call Spread (Bull Call or Bear Call Spread)
    portfolioSpan = Math.round(callMaxRisk * 0.85);
    portfolioExposure = Math.round(callMaxRisk * 0.25);

    legBreakdowns.forEach((l) => {
      l.isHedged = true;
      if (l.action === 'SELL') {
        l.hedgeRole = 'HEDGED_SHORT';
        l.hedgedSpanMargin = portfolioSpan;
        l.hedgedExposureMargin = portfolioExposure;
        l.hedgedTotalMargin = portfolioSpan + portfolioExposure;
        l.marginBenefit = Math.max(0, l.standaloneTotalMargin - l.hedgedTotalMargin);
      } else {
        l.hedgeRole = 'HEDGE_WING';
      }
    });
  } else if (putSpreadHedged && !callSpreadHedged && shortCalls.length === 0) {
    // Single Vertical Put Spread (Bull Put or Bear Put Spread)
    portfolioSpan = Math.round(putMaxRisk * 0.85);
    portfolioExposure = Math.round(putMaxRisk * 0.25);

    legBreakdowns.forEach((l) => {
      l.isHedged = true;
      if (l.action === 'SELL') {
        l.hedgeRole = 'HEDGED_SHORT';
        l.hedgedSpanMargin = portfolioSpan;
        l.hedgedExposureMargin = portfolioExposure;
        l.hedgedTotalMargin = portfolioSpan + portfolioExposure;
        l.marginBenefit = Math.max(0, l.standaloneTotalMargin - l.hedgedTotalMargin);
      } else {
        l.hedgeRole = 'HEDGE_WING';
      }
    });
  } else if (isStraddleOrStrangle && !callSpreadHedged && !putSpreadHedged) {
    // Naked Straddle or Strangle (Short CE + Short PE)
    // NSE rules: 100% SPAN on leg with higher margin + 30% SPAN on the other leg + exposure on both
    const callSpan = legBreakdowns.filter((l) => l.action === 'SELL' && l.optionType === 'CE')
      .reduce((s, l) => s + l.standaloneSpanMargin, 0);
    const putSpan = legBreakdowns.filter((l) => l.action === 'SELL' && l.optionType === 'PE')
      .reduce((s, l) => s + l.standaloneSpanMargin, 0);
    const totalExposure = legBreakdowns.filter((l) => l.action === 'SELL')
      .reduce((s, l) => s + l.standaloneExposureMargin, 0);

    const higherSpan = Math.max(callSpan, putSpan);
    const lowerSpan = Math.min(callSpan, putSpan);

    portfolioSpan = Math.round(higherSpan + (lowerSpan * 0.32)); // ~68% discount on secondary leg
    portfolioExposure = totalExposure;

    legBreakdowns.forEach((l) => {
      if (l.action === 'SELL') {
        l.isHedged = true;
        l.hedgeRole = 'HEDGED_SHORT';
        l.hedgedSpanMargin = Math.round(portfolioSpan / 2);
        l.hedgedExposureMargin = l.standaloneExposureMargin;
        l.hedgedTotalMargin = l.hedgedSpanMargin + l.hedgedExposureMargin;
        l.marginBenefit = Math.max(0, l.standaloneTotalMargin - l.hedgedTotalMargin);
      }
    });
  } else {
    // Unhedged or Naked Short positions
    portfolioSpan = legBreakdowns.filter((l) => l.action === 'SELL')
      .reduce((s, l) => s + l.standaloneSpanMargin, 0);
    portfolioExposure = legBreakdowns.filter((l) => l.action === 'SELL')
      .reduce((s, l) => s + l.standaloneExposureMargin, 0);
  }

  const totalUpfront = portfolioSpan + portfolioExposure;
  const hedgingBenefitAmount = Math.max(0, grossStandalone - totalUpfront);
  const hedgingBenefitPercent = grossStandalone > 0 
    ? Math.round((hedgingBenefitAmount / grossStandalone) * 1000) / 10 
    : 0;

  // Effective capital: if net debit (buying legs exceeded selling), trader needs upfront + debit
  const effectiveCapitalRequired = premiumFlow < 0 
    ? totalUpfront + Math.abs(premiumFlow)
    : Math.max(totalUpfront - premiumFlow, totalUpfront * 0.85); // Upfront is blocked, credit is received on T+1

  const leverageMultiplier = totalUpfront > 0 
    ? Math.round((totalNotional / totalUpfront) * 10) / 10 
    : 1;

  // Return on Margin: if net credit received represents potential max profit
  const maxPotentialProfit = premiumFlow > 0 ? premiumFlow : Math.abs(callMaxRisk || putMaxRisk || 15000);
  const returnOnMarginPotential = totalUpfront > 0 
    ? Math.round((maxPotentialProfit / totalUpfront) * 1000) / 10 
    : 0;

  return {
    underlyingSymbol: symbol,
    spotPrice: currentSpot,
    totalLots,
    totalNotionalValue: totalNotional,
    premiumFlow,
    isNetCredit: premiumFlow >= 0,
    grossStandaloneMargin: grossStandalone,
    portfolioSpanMargin: portfolioSpan,
    portfolioExposureMargin: portfolioExposure,
    totalUpfrontMargin: totalUpfront,
    hedgingBenefitAmount,
    hedgingBenefitPercent,
    effectiveCapitalRequired: Math.round(effectiveCapitalRequired),
    leverageMultiplier,
    returnOnMarginPotential,
    legs: legBreakdowns,
    stressScenarios: generateStressScenarios(totalUpfront, currentSpot, spanRate)
  };
}

/**
 * Generates stress / what-if margin scenarios (IV spikes, market crashes, rallies)
 */
function generateStressScenarios(
  baseMargin: number,
  currentSpot: number,
  baseSpanRate: number
): StressScenarioResult[] {
  return [
    {
      scenarioName: 'Base Case (Normal Conditions)',
      description: 'Current market spot price and prevailing implied volatility',
      spotChangePercent: 0,
      ivChangePercent: 0,
      simulatedSpot: currentSpot,
      estimatedMargin: baseMargin,
      marginDiff: 0
    },
    {
      scenarioName: 'Bearish Shock (-2.0% Gap Down, +15% IV)',
      description: 'Sharp gap-down market open with panic IV surge across index options',
      spotChangePercent: -2.0,
      ivChangePercent: 15,
      simulatedSpot: Math.round(currentSpot * 0.98),
      estimatedMargin: Math.round(baseMargin * 1.18),
      marginDiff: Math.round(baseMargin * 0.18)
    },
    {
      scenarioName: 'Bullish Breakout (+2.0% Rally, -5% IV)',
      description: 'Steady upward trend expansion with volatility compression',
      spotChangePercent: 2.0,
      ivChangePercent: -5,
      simulatedSpot: Math.round(currentSpot * 1.02),
      estimatedMargin: Math.round(baseMargin * 0.94),
      marginDiff: Math.round(-baseMargin * 0.06)
    },
    {
      scenarioName: 'Black Swan Event (-5.0% Crash, +40% IV)',
      description: 'Severe circuit-breaker crash leading to maximum SPAN price scan range re-rating',
      spotChangePercent: -5.0,
      ivChangePercent: 40,
      simulatedSpot: Math.round(currentSpot * 0.95),
      estimatedMargin: Math.round(baseMargin * 1.45),
      marginDiff: Math.round(baseMargin * 0.45)
    }
  ];
}
