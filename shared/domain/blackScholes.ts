/**
 * Black-Scholes-Merton Options Pricing and Greeks Engine for Indian Markets (NIFTY/BANKNIFTY)
 */

export interface OptionGreeks {
  price: number;
  delta: number;
  gamma: number;
  theta: number; // daily theta in INR or index points
  vega: number;  // 1% change in IV
  rho: number;
  intrinsicValue: number;
  timeValue: number;
}

// Standard normal cumulative distribution function (Abramowitz & Stegun approximation)
export function normalCdf(x: number): number {
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const p = 0.3275911;

  const sign = x < 0 ? -1 : 1;
  const absX = Math.abs(x) / Math.SQRT2;

  const t = 1.0 / (1.0 + p * absX);
  const y = 1.0 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * Math.exp(-absX * absX);

  return 0.5 * (1.0 + sign * y);
}

// Standard normal probability density function
export function normalPdf(x: number): number {
  return (1 / Math.sqrt(2 * Math.PI)) * Math.exp(-0.5 * x * x);
}

/**
 * Calculate Black-Scholes price and Greeks for European options
 * @param spot Spot price (e.g., NIFTY 24,500)
 * @param strike Strike price (e.g., 24,500)
 * @param timeToExpiryYears Time to expiry in years (e.g., 7 days = 7 / 365)
 * @param volatility Annualized volatility as decimal (e.g., 14% = 0.14)
 * @param riskFreeRate Annualized risk-free interest rate (e.g., 6.5% = 0.065 for India RBI Repo rate)
 * @param optionType 'CE' for Call or 'PE' for Put
 */
export function calculateBlackScholes(
  spot: number,
  strike: number,
  timeToExpiryYears: number,
  volatility: number,
  riskFreeRate: number = 0.065,
  optionType: 'CE' | 'PE'
): OptionGreeks {
  // Edge case: at expiration or non-positive time
  if (timeToExpiryYears <= 0.00001) {
    const intrinsic = optionType === 'CE' ? Math.max(0, spot - strike) : Math.max(0, strike - spot);
    const delta = optionType === 'CE' ? (spot > strike ? 1 : 0) : (spot < strike ? -1 : 0);
    return {
      price: intrinsic,
      delta,
      gamma: 0,
      theta: 0,
      vega: 0,
      rho: 0,
      intrinsicValue: intrinsic,
      timeValue: 0
    };
  }

  const s = Math.max(0.01, spot);
  const k = Math.max(0.01, strike);
  const t = Math.max(0.0001, timeToExpiryYears);
  const v = Math.max(0.0001, volatility);
  const r = riskFreeRate;

  const sqrtT = Math.sqrt(t);
  const d1 = (Math.log(s / k) + (r + 0.5 * v * v) * t) / (v * sqrtT);
  const d2 = d1 - v * sqrtT;

  const pdfD1 = normalPdf(d1);
  const discountFactor = Math.exp(-r * t);

  let price: number;
  let delta: number;
  let theta: number;
  let rho: number;

  const intrinsicValue = optionType === 'CE' ? Math.max(0, s - k) : Math.max(0, k - s);

  if (optionType === 'CE') {
    price = s * normalCdf(d1) - k * discountFactor * normalCdf(d2);
    delta = normalCdf(d1);
    // Theta per calendar day (divide annual by 365)
    theta = (-(s * pdfD1 * v) / (2 * sqrtT) - r * k * discountFactor * normalCdf(d2)) / 365;
    rho = (k * t * discountFactor * normalCdf(d2)) / 100;
  } else {
    price = k * discountFactor * normalCdf(-d2) - s * normalCdf(-d1);
    delta = normalCdf(d1) - 1;
    theta = (-(s * pdfD1 * v) / (2 * sqrtT) + r * k * discountFactor * normalCdf(-d2)) / 365;
    rho = (-k * t * discountFactor * normalCdf(-d2)) / 100;
  }

  // Gamma and Vega are identical for both Calls and Puts
  const gamma = pdfD1 / (s * v * sqrtT);
  // Vega per 1 percentage point change in volatility (e.g. IV +1%)
  const vega = (s * sqrtT * pdfD1) / 100;

  const timeValue = Math.max(0, price - intrinsicValue);

  return {
    price: Math.max(0.05, price),
    delta,
    gamma,
    theta,
    vega,
    rho,
    intrinsicValue,
    timeValue
  };
}

/**
 * Newton-Raphson Implied Volatility (IV) solver
 */
export function calculateImpliedVolatility(
  marketPrice: number,
  spot: number,
  strike: number,
  timeToExpiryYears: number,
  riskFreeRate: number = 0.065,
  optionType: 'CE' | 'PE',
  maxIterations: number = 50,
  tolerance: number = 1e-4
): number {
  if (marketPrice <= 0 || timeToExpiryYears <= 0) return 0.15;

  let iv = 0.20; // Initial guess 20%
  for (let i = 0; i < maxIterations; i++) {
    const greeks = calculateBlackScholes(spot, strike, timeToExpiryYears, iv, riskFreeRate, optionType);
    const diff = greeks.price - marketPrice;
    if (Math.abs(diff) < tolerance) {
      return iv;
    }
    // Vega is derivative of price w.r.t volatility (in 1% steps, so multiply by 100 for actual derivative)
    const vegaDerivative = greeks.vega * 100;
    if (Math.abs(vegaDerivative) < 1e-6) break;
    iv = iv - diff / vegaDerivative;
    if (iv < 0.01) iv = 0.01;
    if (iv > 3.0) iv = 3.0; // clamp between 1% and 300%
  }
  return iv;
}

/**
 * Generate theoretical Theta decay curve over Days-to-Expiry (DTE)
 */
export function generateThetaDecayCurve(
  spot: number,
  strike: number,
  volatility: number,
  optionType: 'CE' | 'PE',
  maxDte: number = 14
): Array<{ dte: number; price: number; theta: number; timeValue: number }> {
  const points: Array<{ dte: number; price: number; theta: number; timeValue: number }> = [];
  for (let dte = maxDte; dte >= 0; dte -= 0.5) {
    const t = Math.max(0.0001, dte / 365);
    const g = calculateBlackScholes(spot, strike, t, volatility, 0.065, optionType);
    points.push({
      dte,
      price: Math.round(g.price * 100) / 100,
      theta: Math.round(g.theta * 100) / 100,
      timeValue: Math.round(g.timeValue * 100) / 100
    });
  }
  return points;
}

/**
 * Estimates annualized historical volatility from a series of close prices or candles
 */
export function estimateHistoricalVolatility(
  candles: Array<{ close: number }>,
  annualizationFactor: number = 252
): number {
  if (!candles || candles.length < 2) return 0.15; // default 15% IV baseline for Indian market (India VIX)

  const logReturns: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const prev = candles[i - 1].close;
    const curr = candles[i].close;
    if (prev > 0 && curr > 0) {
      logReturns.push(Math.log(curr / prev));
    }
  }

  if (logReturns.length === 0) return 0.15;

  const mean = logReturns.reduce((sum, val) => sum + val, 0) / logReturns.length;
  const variance =
    logReturns.reduce((sum, val) => sum + Math.pow(val - mean, 2), 0) /
    Math.max(1, logReturns.length - 1);

  const stdDev = Math.sqrt(variance);
  const annualizedVol = stdDev * Math.sqrt(annualizationFactor);

  // Clamp between 8% and 90%
  return Math.min(0.9, Math.max(0.08, Number(annualizedVol.toFixed(4))));
}
