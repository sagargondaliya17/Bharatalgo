/**
 * Quantitative Analytics Suite for Indian Equities & F&O
 * Includes:
 * 1. Black-Scholes Option Pricing & Greeks Engine (Delta, Gamma, Theta, Vega)
 * 2. Multi-Leg Payoff Generator (Expiry & T+Target Date curves, Break-evens, Risk/Reward)
 * 3. Monte Carlo Simulation & Value at Risk (VaR 95%, 99%, CVaR, Probability of Ruin)
 * 4. Trade Execution Quality & MAE / MFE Analytics
 * 5. Indian Regulatory Drag & Friction Decomposition (STT, GST, SEBI, Stamp Duty, Slippage)
 * 6. Market Regime & Volatility Classifier (ADX, India VIX, CPR width)
 */

export interface OptionLeg {
  id: string;
  type: 'CE' | 'PE';
  action: 'BUY' | 'SELL';
  strike: number;
  premium: number;
  lotSize: number;
  numLots: number;
  iv?: number; // implied volatility percentage e.g. 14.5
}

export interface StrategyPayoffPoint {
  spotPrice: number;
  pnlExpiry: number;
  pnlTargetDate: number;
}

export interface GreeksSummary {
  delta: number;
  gamma: number;
  theta: number; // daily decay in ₹
  vega: number;  // ₹ change per 1% IV shift
}

export interface StrategyPayoffResult {
  points: StrategyPayoffPoint[];
  maxProfit: number | 'UNLIMITED';
  maxLoss: number | 'UNLIMITED';
  breakEvens: number[];
  netGreeks: GreeksSummary;
  riskRewardRatio: string;
}

// -------------------------------------------------------------
// 1. Black-Scholes Numerical Approximations & Greeks
// -------------------------------------------------------------

/**
 * Standard Normal cumulative distribution function (Abramowitz and Stegun)
 */
export function normalCdf(x: number): number {
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const p = 0.3275911;

  const sign = x < 0 ? -1 : 1;
  const absX = Math.abs(x) / Math.SQRT2;

  // Error function approximation
  const t = 1.0 / (1.0 + p * absX);
  const erf = 1.0 - ((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t * Math.exp(-absX * absX);

  return 0.5 * (1.0 + sign * erf);
}

/**
 * Standard normal probability density function
 */
export function normalPdf(x: number): number {
  return (1.0 / Math.sqrt(2 * Math.PI)) * Math.exp(-0.5 * x * x);
}

/**
 * Calculates Black-Scholes price and individual Greeks for an option contract
 */
export function calculateBlackScholes(
  spot: number,
  strike: number,
  daysToExpiry: number,
  annualVolatility: number, // e.g. 0.15 for 15%
  riskFreeRate: number = 0.065, // RBI Repo / T-Bill rate ~6.5%
  isCall: boolean = true
) {
  const T = Math.max(daysToExpiry / 365, 0.0001);
  const sigma = Math.max(annualVolatility, 0.01);
  const S = Math.max(spot, 0.01);
  const K = strike;
  const r = riskFreeRate;

  const d1 = (Math.log(S / K) + (r + 0.5 * sigma * sigma) * T) / (sigma * Math.sqrt(T));
  const d2 = d1 - sigma * Math.sqrt(T);

  const Nd1 = normalCdf(d1);
  const Nd2 = normalCdf(d2);
  const N_minus_d1 = normalCdf(-d1);
  const N_minus_d2 = normalCdf(-d2);
  const nd1 = normalPdf(d1);

  let price: number;
  let delta: number;

  if (isCall) {
    price = S * Nd1 - K * Math.exp(-r * T) * Nd2;
    delta = Nd1;
  } else {
    price = K * Math.exp(-r * T) * N_minus_d2 - S * N_minus_d1;
    delta = Nd1 - 1;
  }

  // Gamma is identical for Call and Put
  const gamma = nd1 / (S * sigma * Math.sqrt(T));

  // Theta (in price units per year, convert to per calendar day)
  let thetaYear: number;
  if (isCall) {
    thetaYear = -(S * nd1 * sigma) / (2 * Math.sqrt(T)) - r * K * Math.exp(-r * T) * Nd2;
  } else {
    thetaYear = -(S * nd1 * sigma) / (2 * Math.sqrt(T)) + r * K * Math.exp(-r * T) * N_minus_d2;
  }
  const thetaDay = thetaYear / 365;

  // Vega (price change per 1% change in volatility, i.e. 0.01)
  const vega = (S * Math.sqrt(T) * nd1) * 0.01;

  return {
    price: Math.max(price, 0.05),
    delta,
    gamma,
    theta: thetaDay,
    vega,
  };
}

// -------------------------------------------------------------
// 2. Multi-Leg Payoff Generator
// -------------------------------------------------------------

export function calculateMultiLegPayoff(
  legs: OptionLeg[],
  currentSpot: number,
  targetDaysRemaining: number, // 0 for expiry
  totalDaysToExpiry: number,
  ivShiftPercent: number = 0, // e.g. +2 for +2% IV increase
  stepPercent: number = 0.08 // +/- 8% spot range
): StrategyPayoffResult {
  if (legs.length === 0) {
    return {
      points: [],
      maxProfit: 0,
      maxLoss: 0,
      breakEvens: [],
      netGreeks: { delta: 0, gamma: 0, theta: 0, vega: 0 },
      riskRewardRatio: 'N/A',
    };
  }

  const rangeSteps = 60;
  const minSpot = currentSpot * (1 - stepPercent);
  const maxSpot = currentSpot * (1 + stepPercent);
  const stepSize = (maxSpot - minSpot) / rangeSteps;

  const points: StrategyPayoffPoint[] = [];
  let maxProfit = -Infinity;
  let maxLoss = Infinity;

  // Calculate net portfolio Greeks at current spot
  let netDelta = 0;
  let netGamma = 0;
  let netTheta = 0;
  let netVega = 0;

  for (const leg of legs) {
    const totalQty = leg.lotSize * leg.numLots;
    const direction = leg.action === 'BUY' ? 1 : -1;
    const effectiveIv = ((leg.iv || 15) + ivShiftPercent) / 100;

    const bs = calculateBlackScholes(
      currentSpot,
      leg.strike,
      totalDaysToExpiry,
      effectiveIv,
      0.065,
      leg.type === 'CE'
    );

    netDelta += bs.delta * totalQty * direction;
    netGamma += bs.gamma * totalQty * direction;
    netTheta += bs.theta * totalQty * direction;
    netVega += bs.vega * totalQty * direction;
  }

  // Iterate over spot prices to build payoff curve
  for (let i = 0; i <= rangeSteps; i++) {
    const s = minSpot + i * stepSize;
    let pnlExpiry = 0;
    let pnlTargetDate = 0;

    for (const leg of legs) {
      const totalQty = leg.lotSize * leg.numLots;
      const isCall = leg.type === 'CE';
      const isBuy = leg.action === 'BUY';
      const direction = isBuy ? 1 : -1;

      // Payoff at Expiry
      let intrinsicAtExpiry = 0;
      if (isCall) {
        intrinsicAtExpiry = Math.max(0, s - leg.strike);
      } else {
        intrinsicAtExpiry = Math.max(0, leg.strike - s);
      }
      const legPnlExpiry = (intrinsicAtExpiry - leg.premium) * totalQty * direction;
      pnlExpiry += legPnlExpiry;

      // Payoff at Target Date (T+target)
      if (targetDaysRemaining <= 0.05) {
        pnlTargetDate += legPnlExpiry;
      } else {
        const effectiveIv = ((leg.iv || 15) + ivShiftPercent) / 100;
        const targetBs = calculateBlackScholes(
          s,
          leg.strike,
          targetDaysRemaining,
          effectiveIv,
          0.065,
          isCall
        );
        const legPnlTarget = (targetBs.price - leg.premium) * totalQty * direction;
        pnlTargetDate += legPnlTarget;
      }
    }

    if (pnlExpiry > maxProfit) maxProfit = pnlExpiry;
    if (pnlExpiry < maxLoss) maxLoss = pnlExpiry;

    points.push({
      spotPrice: Math.round(s * 10) / 10,
      pnlExpiry: Math.round(pnlExpiry),
      pnlTargetDate: Math.round(pnlTargetDate),
    });
  }

  // Find break-evens (zero crossings) in expiry payoff
  const breakEvens: number[] = [];
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    if ((prev.pnlExpiry <= 0 && curr.pnlExpiry >= 0) || (prev.pnlExpiry >= 0 && curr.pnlExpiry <= 0)) {
      // Linear interpolation
      const fraction = Math.abs(prev.pnlExpiry) / (Math.abs(prev.pnlExpiry) + Math.abs(curr.pnlExpiry) || 1);
      const be = prev.spotPrice + fraction * (curr.spotPrice - prev.spotPrice);
      breakEvens.push(Math.round(be));
    }
  }

  // Check if tail profit or loss is unbounded
  const firstPoint = points[0];
  const lastPoint = points[points.length - 1];
  const isLossUnbounded = firstPoint.pnlExpiry < -100000 || lastPoint.pnlExpiry < -100000;
  const isProfitUnbounded = firstPoint.pnlExpiry > 100000 || lastPoint.pnlExpiry > 100000;

  const displayMaxProfit = isProfitUnbounded ? 'UNLIMITED' : Math.max(0, maxProfit);
  const displayMaxLoss = isLossUnbounded ? 'UNLIMITED' : Math.min(0, maxLoss);

  let riskRewardRatio = '1:1.5';
  if (typeof displayMaxProfit === 'number' && typeof displayMaxLoss === 'number' && displayMaxLoss !== 0) {
    const ratio = Math.abs(displayMaxProfit / displayMaxLoss).toFixed(2);
    riskRewardRatio = `1:${ratio}`;
  } else if (displayMaxProfit === 'UNLIMITED') {
    riskRewardRatio = 'Unlimited Upside';
  } else if (displayMaxLoss === 'UNLIMITED') {
    riskRewardRatio = 'Undefined Risk';
  }

  return {
    points,
    maxProfit: displayMaxProfit,
    maxLoss: displayMaxLoss,
    breakEvens,
    netGreeks: {
      delta: Math.round(netDelta * 100) / 100,
      gamma: Math.round(netGamma * 10000) / 10000,
      theta: Math.round(netTheta),
      vega: Math.round(netVega),
    },
    riskRewardRatio,
  };
}

// -------------------------------------------------------------
// 3. Monte Carlo Simulation & Value at Risk (VaR) Engine
// -------------------------------------------------------------

export interface MonteCarloInput {
  initialCapital: number;
  numSimulations: number; // e.g. 1000
  tradingDays: number;    // e.g. 30
  winRate: number;        // e.g. 0.58
  avgWinPercent: number;  // e.g. 2.4%
  avgLossPercent: number; // e.g. 1.2%
  tradesPerDay: number;   // e.g. 3
  stressFactor?: number;  // 1.0 = normal, 1.5 = elevated vol shock
}

export interface MonteCarloPathPoint {
  day: number;
  p5: number;   // 5th percentile (Worst Case tail)
  p25: number;  // 25th percentile
  p50: number;  // Median projected curve
  p75: number;  // 75th percentile
  p95: number;  // 95th percentile (Bull Case)
}

export interface MonteCarloResult {
  percentileCurves: MonteCarloPathPoint[];
  oneDayVaR95: number;
  oneDayVaR99: number;
  horizonVaR95: number;
  horizonVaR99: number;
  cVaR95: number; // Conditional VaR / Expected Shortfall
  probabilityOfRuin: number; // Probability of drawdown > 20%
  expectedDrawdownPercent: number;
  maxDrawdownDistribution: { bucket: string; frequency: number }[];
  projectedMedianReturn: number;
}

export function runMonteCarloSimulation(input: MonteCarloInput): MonteCarloResult {
  const {
    initialCapital,
    numSimulations = 1000,
    tradingDays = 30,
    winRate = 0.58,
    avgWinPercent = 2.4,
    avgLossPercent = 1.2,
    tradesPerDay = 3,
    stressFactor = 1.0,
  } = input;

  const totalTrades = Math.max(1, Math.round(tradingDays * tradesPerDay));
  const simEndEquities: number[] = [];
  const maxDrawdowns: number[] = [];
  const dailyEquityMatrix: number[][] = Array.from({ length: tradingDays + 1 }, () => []);

  // Initialize day 0
  for (let s = 0; s < numSimulations; s++) {
    dailyEquityMatrix[0].push(initialCapital);
  }

  let ruinCount = 0; // Drawdown > 20%
  const ruinThreshold = 0.20;

  for (let s = 0; s < numSimulations; s++) {
    let currentEquity = initialCapital;
    let peakEquity = initialCapital;
    let maxDd = 0;

    let tradeIndex = 0;
    for (let day = 1; day <= tradingDays; day++) {
      for (let t = 0; t < tradesPerDay; t++) {
        tradeIndex++;
        const isWin = Math.random() < winRate;
        // Introduce normal variance around mean
        const noise = (Math.random() + Math.random() + Math.random() - 1.5) * 0.4;
        let returnPct: number;

        if (isWin) {
          returnPct = (avgWinPercent / 100) * (1 + noise);
        } else {
          returnPct = -(avgLossPercent / 100) * (1 + noise) * stressFactor;
        }

        // Position sizing assumption: 15% risk allocated per trade
        const tradePnl = currentEquity * 0.15 * returnPct;
        currentEquity = Math.max(1000, currentEquity + tradePnl);

        if (currentEquity > peakEquity) {
          peakEquity = currentEquity;
        }
        const currentDd = (peakEquity - currentEquity) / peakEquity;
        if (currentDd > maxDd) {
          maxDd = currentDd;
        }
      }

      dailyEquityMatrix[day].push(currentEquity);
    }

    simEndEquities.push(currentEquity);
    maxDrawdowns.push(maxDd);
    if (maxDd >= ruinThreshold) {
      ruinCount++;
    }
  }

  // Calculate percentiles at each day
  const percentileCurves: MonteCarloPathPoint[] = [];

  for (let day = 0; day <= tradingDays; day++) {
    const dayEquities = dailyEquityMatrix[day].slice().sort((a, b) => a - b);
    const p5 = dayEquities[Math.floor(dayEquities.length * 0.05)];
    const p25 = dayEquities[Math.floor(dayEquities.length * 0.25)];
    const p50 = dayEquities[Math.floor(dayEquities.length * 0.50)];
    const p75 = dayEquities[Math.floor(dayEquities.length * 0.75)];
    const p95 = dayEquities[Math.floor(dayEquities.length * 0.95)];

    percentileCurves.push({
      day,
      p5: Math.round(p5),
      p25: Math.round(p25),
      p50: Math.round(p50),
      p75: Math.round(p75),
      p95: Math.round(p95),
    });
  }

  // Value at Risk Calculations (Loss from initial capital)
  const sortedEndEquities = simEndEquities.slice().sort((a, b) => a - b);
  const endLosses = sortedEndEquities.map((eq) => initialCapital - eq);

  const horizonVaR95 = Math.max(0, endLosses[Math.floor(numSimulations * 0.95)]);
  const horizonVaR99 = Math.max(0, endLosses[Math.floor(numSimulations * 0.99)]);

  // 1-Day VaR using 1-day equity changes
  const day1Losses = dailyEquityMatrix[1].map((eq) => initialCapital - eq).sort((a, b) => a - b);
  const oneDayVaR95 = Math.max(0, day1Losses[Math.floor(numSimulations * 0.95)]);
  const oneDayVaR99 = Math.max(0, day1Losses[Math.floor(numSimulations * 0.99)]);

  // Conditional VaR (Expected Shortfall): Average loss when VaR95 is exceeded
  const tailLosses = endLosses.slice(Math.floor(numSimulations * 0.95));
  const cVaR95 = Math.max(0, tailLosses.reduce((sum, v) => sum + v, 0) / (tailLosses.length || 1));

  const probabilityOfRuin = Math.round((ruinCount / numSimulations) * 1000) / 10;
  const expectedDrawdownPercent = Math.round((maxDrawdowns.reduce((sum, d) => sum + d, 0) / maxDrawdowns.length) * 1000) / 10;

  // Max Drawdown Distribution histogram
  const buckets = [
    { label: '< 5%', min: 0, max: 0.05, count: 0 },
    { label: '5-10%', min: 0.05, max: 0.10, count: 0 },
    { label: '10-15%', min: 0.10, max: 0.15, count: 0 },
    { label: '15-20%', min: 0.15, max: 0.20, count: 0 },
    { label: '20-30%', min: 0.20, max: 0.30, count: 0 },
    { label: '> 30%', min: 0.30, max: Infinity, count: 0 },
  ];

  for (const dd of maxDrawdowns) {
    for (const b of buckets) {
      if (dd >= b.min && dd < b.max) {
        b.count++;
        break;
      }
    }
  }

  const maxDrawdownDistribution = buckets.map((b) => ({
    bucket: b.label,
    frequency: Math.round((b.count / numSimulations) * 100),
  }));

  const medianEnd = sortedEndEquities[Math.floor(numSimulations * 0.5)];
  const projectedMedianReturn = Math.round(((medianEnd - initialCapital) / initialCapital) * 1000) / 10;

  return {
    percentileCurves,
    oneDayVaR95: Math.round(oneDayVaR95),
    oneDayVaR99: Math.round(oneDayVaR99),
    horizonVaR95: Math.round(horizonVaR95),
    horizonVaR99: Math.round(horizonVaR99),
    cVaR95: Math.round(cVaR95),
    probabilityOfRuin,
    expectedDrawdownPercent,
    maxDrawdownDistribution,
    projectedMedianReturn,
  };
}

// -------------------------------------------------------------
// 4. Trade Quality & Execution Analytics (MAE / MFE)
// -------------------------------------------------------------

export interface MaeMfeTradeRecord {
  id: string;
  symbol: string;
  strategyName: string;
  pnl: number;
  returnPercent: number;
  maePercent: number; // Maximum Adverse Excursion % (max unrealized drawdown suffered)
  mfePercent: number; // Maximum Favorable Excursion % (peak potential run-up)
  holdingDurationMinutes: number;
  entryEfficiency: number; // % (0 to 100)
  exitEfficiency: number;  // % (0 to 100)
  isWinner: boolean;
}

export function generateMaeMfeData(): MaeMfeTradeRecord[] {
  return [
    {
      id: 'T1',
      symbol: 'NIFTY 24800 CE',
      strategyName: '9/21 EMA Scalp',
      pnl: 1111.8,
      returnPercent: 17.3,
      maePercent: -2.1,
      mfePercent: 19.8,
      holdingDurationMinutes: 28,
      entryEfficiency: 92,
      exitEfficiency: 87,
      isWinner: true,
    },
    {
      id: 'T2',
      symbol: 'TATAMOTORS',
      strategyName: '200 EMA Pullback',
      pnl: 1585.7,
      returnPercent: 1.74,
      maePercent: -0.4,
      mfePercent: 2.1,
      holdingDurationMinutes: 1320,
      entryEfficiency: 85,
      exitEfficiency: 83,
      isWinner: true,
    },
    {
      id: 'T3',
      symbol: 'BANKNIFTY 51200 PE',
      strategyName: 'Breakdown Short',
      pnl: -820.0,
      returnPercent: -8.5,
      maePercent: -9.2,
      mfePercent: 3.4,
      holdingDurationMinutes: 45,
      entryEfficiency: 45,
      exitEfficiency: 20,
      isWinner: false,
    },
    {
      id: 'T4',
      symbol: 'RELIANCE',
      strategyName: 'VWAP Mean Reversion',
      pnl: 720.0,
      returnPercent: 0.82,
      maePercent: -0.3,
      mfePercent: 1.1,
      holdingDurationMinutes: 38,
      entryEfficiency: 94,
      exitEfficiency: 75,
      isWinner: true,
    },
    {
      id: 'T5',
      symbol: 'NIFTY 24900 PE',
      strategyName: 'Gamma Scalp',
      pnl: 2450.0,
      returnPercent: 24.5,
      maePercent: -4.8,
      mfePercent: 28.0,
      holdingDurationMinutes: 18,
      entryEfficiency: 88,
      exitEfficiency: 87,
      isWinner: true,
    },
    {
      id: 'T6',
      symbol: 'HDFCBANK',
      strategyName: 'Opening Range Breakout',
      pnl: -450.0,
      returnPercent: -0.65,
      maePercent: -1.1,
      mfePercent: 0.7,
      holdingDurationMinutes: 62,
      entryEfficiency: 52,
      exitEfficiency: 35,
      isWinner: false,
    },
    {
      id: 'T7',
      symbol: 'INFY',
      strategyName: 'Supertrend Trend Run',
      pnl: 1840.0,
      returnPercent: 2.1,
      maePercent: -0.5,
      mfePercent: 2.4,
      holdingDurationMinutes: 240,
      entryEfficiency: 91,
      exitEfficiency: 88,
      isWinner: true,
    },
    {
      id: 'T8',
      symbol: 'BANKNIFTY 51500 CE',
      strategyName: 'Straddle Wing Fade',
      pnl: -1250.0,
      returnPercent: -12.5,
      maePercent: -14.2,
      mfePercent: 2.0,
      holdingDurationMinutes: 74,
      entryEfficiency: 38,
      exitEfficiency: 15,
      isWinner: false,
    },
    {
      id: 'T9',
      symbol: 'TCS',
      strategyName: 'IT Sector Momentum',
      pnl: 2150.0,
      returnPercent: 1.6,
      maePercent: -0.2,
      mfePercent: 1.9,
      holdingDurationMinutes: 480,
      entryEfficiency: 95,
      exitEfficiency: 84,
      isWinner: true,
    },
    {
      id: 'T10',
      symbol: 'NIFTY 24750 CE',
      strategyName: 'VWAP Reclaim',
      pnl: 1420.0,
      returnPercent: 14.2,
      maePercent: -1.9,
      mfePercent: 16.5,
      holdingDurationMinutes: 22,
      entryEfficiency: 90,
      exitEfficiency: 86,
      isWinner: true,
    },
  ];
}

// -------------------------------------------------------------
// 5. Indian Regulatory Drag & Friction Decomposition
// -------------------------------------------------------------

export interface RegulatoryFrictionData {
  grossPnl: number;
  stt: number;
  brokerage: number;
  exchangeCharges: number;
  gst: number;
  sebiTurnover: number;
  stampDuty: number;
  slippageCost: number;
  totalFrictions: number;
  netPnl: number;
  dragPercentageOnGross: number;
  breakEvenHurdlePerLot: number;
}

export function computeFrictionDecomposition(
  grossPnl: number = 8450,
  turnover: number = 2450000,
  executedOrders: number = 18,
  lotsTraded: number = 26
): RegulatoryFrictionData {
  // Typical Indian F&O + Intraday composite breakdown
  const brokerage = executedOrders * 20; // Flat ₹20 discount broker model
  const stt = turnover * 0.00045;       // Blended STT (options sell + intraday)
  const exchangeCharges = turnover * 0.00028;
  const sebiTurnover = (turnover / 10000000) * 10; // ₹10 per crore
  const stampDuty = turnover * 0.000025;
  const gst = (brokerage + exchangeCharges + sebiTurnover) * 0.18; // 18% GST on fees
  const slippageCost = turnover * 0.00015; // Realistic 0.015% execution slippage

  const totalFrictions = brokerage + stt + exchangeCharges + sebiTurnover + stampDuty + gst + slippageCost;
  const netPnl = grossPnl - totalFrictions;
  const dragPercentageOnGross = grossPnl > 0 ? (totalFrictions / grossPnl) * 100 : 100;
  const breakEvenHurdlePerLot = lotsTraded > 0 ? totalFrictions / lotsTraded : 0;

  return {
    grossPnl: Math.round(grossPnl),
    stt: Math.round(stt),
    brokerage: Math.round(brokerage),
    exchangeCharges: Math.round(exchangeCharges),
    gst: Math.round(gst),
    sebiTurnover: Math.round(sebiTurnover * 10) / 10,
    stampDuty: Math.round(stampDuty),
    slippageCost: Math.round(slippageCost),
    totalFrictions: Math.round(totalFrictions),
    netPnl: Math.round(netPnl),
    dragPercentageOnGross: Math.round(dragPercentageOnGross * 10) / 10,
    breakEvenHurdlePerLot: Math.round(breakEvenHurdlePerLot),
  };
}

// -------------------------------------------------------------
// 6. Market Regime & Volatility Classifier
// -------------------------------------------------------------

export type RegimeType =
  | 'TRENDING_BULLISH'
  | 'TRENDING_BEARISH'
  | 'CHOPPY_SIDEWAYS'
  | 'HIGH_VOLATILITY_EXPANSION';

export interface RegimeAnalysis {
  symbol: string;
  regime: RegimeType;
  adx: number;
  plusDi: number;
  minusDi: number;
  indiaVix: number;
  vixRegime: 'COMPLACENT_LOW' | 'NORMAL' | 'ELEVATED' | 'HIGH_ALERT';
  cprWidthPercent: number; // < 0.25% is narrow (trending), > 0.6% is wide (sideways)
  cprType: 'ULTRA_NARROW' | 'AVERAGE' | 'WIDE';
  strategyFit: {
    name: string;
    suitabilityScore: number; // 0-100
    status: 'OPTIMAL' | 'ACCEPTABLE' | 'AVOID';
    reason: string;
  }[];
  algorithmicDirectives: string[];
}

export function classifyMarketRegime(symbol: string = 'NIFTY'): RegimeAnalysis {
  if (symbol === 'BANKNIFTY') {
    return {
      symbol: 'BANKNIFTY',
      regime: 'TRENDING_BEARISH',
      adx: 28.4,
      plusDi: 14.2,
      minusDi: 32.8,
      indiaVix: 13.9,
      vixRegime: 'NORMAL',
      cprWidthPercent: 0.22,
      cprType: 'ULTRA_NARROW',
      strategyFit: [
        {
          name: 'Supertrend Trend Follower (PE)',
          suitabilityScore: 92,
          status: 'OPTIMAL',
          reason: 'High ADX (28.4) with strong -DI divergence favours short momentum bots.',
        },
        {
          name: 'VWAP Pullback Short',
          suitabilityScore: 86,
          status: 'OPTIMAL',
          reason: 'Price trading below session VWAP with negative slope.',
        },
        {
          name: 'Short Straddle / Strangle',
          suitabilityScore: 24,
          status: 'AVOID',
          reason: 'Narrow CPR and directional breakdown create severe Gamma blowout risk.',
        },
        {
          name: 'Iron Condor',
          suitabilityScore: 45,
          status: 'ACCEPTABLE',
          reason: 'Wing hedges protect tail risk, but call-side premium will collapse rapidly.',
        },
      ],
      algorithmicDirectives: [
        'Trailing Stop Loss: Tighten to 1.2x ATR to lock in trending run-ups.',
        'Delta Exposure: Keep portfolio Net Delta negative to neutral.',
        'Avoid selling naked ATM PEs until price reclaims 20 EMA on 15m chart.',
      ],
    };
  }

  // Default NIFTY regime
  return {
    symbol: 'NIFTY',
    regime: 'CHOPPY_SIDEWAYS',
    adx: 16.8,
    plusDi: 21.2,
    minusDi: 19.8,
    indiaVix: 13.4,
    vixRegime: 'NORMAL',
    cprWidthPercent: 0.68,
    cprType: 'WIDE',
    strategyFit: [
      {
        name: 'Iron Condor / Range Bound',
        suitabilityScore: 94,
        status: 'OPTIMAL',
        reason: 'Low ADX (16.8) and wide CPR confirm rangebound chop; ideal for premium decay (Theta).',
      },
      {
        name: 'VWAP Mean Reversion Scalper',
        suitabilityScore: 89,
        status: 'OPTIMAL',
        reason: 'Price oscillating within 1.5 standard deviation Bollinger Bands.',
      },
      {
        name: 'Supertrend Trend Follower',
        suitabilityScore: 32,
        status: 'AVOID',
        reason: 'Low directional momentum causes repetitive whipsaws and false breakout SL hits.',
      },
      {
        name: 'Naked Option Buying',
        suitabilityScore: 18,
        status: 'AVOID',
        reason: 'Time decay (Theta) will erode premium without sufficient underlying velocity.',
      },
    ],
    algorithmicDirectives: [
      'Throttle lot sizes on trend-breakout bots by 50% until ADX rises above 22.',
      'Deploy short delta-neutral gamma-hedged strategies (e.g. Iron Fly / Iron Condor).',
      'Target booking: Use CPR Top Central (TC) and Bottom Central (BC) as mean-reversion targets.',
    ],
  };
}
