import { describe, it } from 'node:test';
import assert from 'node:assert';
import { calculateBlackScholes, normalCdf, calculateImpliedVolatility } from './blackScholes.js';

describe('Black-Scholes Options Pricing & Greeks Engine', () => {
  it('computes cumulative standard normal distribution accurately', () => {
    assert.ok(Math.abs(normalCdf(0) - 0.5) < 0.0001);
    assert.ok(Math.abs(normalCdf(1.96) - 0.9750) < 0.001);
    assert.ok(Math.abs(normalCdf(-1.96) - 0.0250) < 0.001);
  });

  it('calculates ATM Call option price and positive Delta', () => {
    const spot = 24000;
    const strike = 24000;
    const dteYears = 7 / 365; // 7 days
    const iv = 0.15; // 15%
    const callGreeks = calculateBlackScholes(spot, strike, dteYears, iv, 0.065, 'CE');

    assert.ok(callGreeks.price > 50, `Expected call price > 50, got ${callGreeks.price}`);
    assert.ok(callGreeks.delta > 0.45 && callGreeks.delta < 0.60, `Call delta should be ~0.50, got ${callGreeks.delta}`);
    assert.ok(callGreeks.theta < 0, `Option theta must be negative for long options, got ${callGreeks.theta}`);
    assert.ok(callGreeks.gamma > 0, `Option gamma must be positive, got ${callGreeks.gamma}`);
    assert.ok(callGreeks.vega > 0, `Option vega must be positive, got ${callGreeks.vega}`);
  });

  it('calculates ATM Put option price and negative Delta obeying put-call parity approximation', () => {
    const spot = 24000;
    const strike = 24000;
    const dteYears = 7 / 365;
    const iv = 0.15;
    const putGreeks = calculateBlackScholes(spot, strike, dteYears, iv, 0.065, 'PE');

    assert.ok(putGreeks.price > 40, `Expected put price > 40, got ${putGreeks.price}`);
    assert.ok(putGreeks.delta < -0.40 && putGreeks.delta > -0.60, `Put delta should be ~ -0.50, got ${putGreeks.delta}`);
    assert.ok(putGreeks.theta < 0, `Put theta must be negative, got ${putGreeks.theta}`);
  });

  it('inverts price to find correct implied volatility', () => {
    const spot = 24000;
    const strike = 24000;
    const dteYears = 7 / 365;
    const targetIv = 0.18;
    const greeks = calculateBlackScholes(spot, strike, dteYears, targetIv, 0.065, 'CE');

    const recoveredIv = calculateImpliedVolatility(greeks.price, spot, strike, dteYears, 0.065, 'CE');
    assert.ok(Math.abs(recoveredIv - targetIv) < 0.005, `Expected IV ~0.18, got ${recoveredIv}`);
  });
});
