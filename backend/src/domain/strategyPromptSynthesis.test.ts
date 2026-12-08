import { describe, it } from 'node:test';
import assert from 'node:assert';
import { parseStrategyPromptFallback } from './strategyPromptParser';
import { getOfficialNseLotSize } from './calculations';

describe('Strategy Studio Prompt-to-Architecture Synthesizer', () => {
  it('synthesizes User Strategy 1: Multi-Leg ₹25 Strangle (+1 Expiry, 10 Lots, Trigger on 30 Loop)', () => {
    const prompt =
      'Sell INR 25 options of CE and PE both of current +1 expiry of Nifty 50 in 10 lots and adjust when any option price increases to 30 square off every trades and then reenter again with the same rule and continue repeating the same.';

    const strategy = parseStrategyPromptFallback(prompt);

    assert.strictEqual(strategy.strategyType, 'MULTI_LEG_OPTIONS');
    assert.strictEqual(strategy.symbol, 'NIFTY');
    assert.strictEqual(strategy.segment, 'FNO');

    // Multi-legs verification
    assert.ok(strategy.multiLegs && strategy.multiLegs.length === 2, 'Must have exactly 2 legs');
    const ceLeg = strategy.multiLegs.find((l) => l.optionType === 'CE');
    const peLeg = strategy.multiLegs.find((l) => l.optionType === 'PE');

    assert.ok(ceLeg, 'CE leg must exist');
    assert.ok(peLeg, 'PE leg must exist');

    assert.strictEqual(ceLeg.action, 'SELL');
    assert.strictEqual(peLeg.action, 'SELL');

    assert.strictEqual(ceLeg.targetPremium, 25);
    assert.strictEqual(peLeg.targetPremium, 25);

    assert.strictEqual(ceLeg.expiryType, 'NEXT_WEEKLY');
    assert.strictEqual(peLeg.expiryType, 'NEXT_WEEKLY');

    // NIFTY lot size is 65 -> 10 lots = 650 quantity
    assert.strictEqual(ceLeg.lots, 10);
    assert.strictEqual(ceLeg.lotSize, 65);
    assert.strictEqual(ceLeg.quantity, 650);

    assert.strictEqual(peLeg.lots, 10);
    assert.strictEqual(peLeg.lotSize, 65);
    assert.strictEqual(peLeg.quantity, 650);

    // Stop Loss & Adjustment Rule
    assert.strictEqual(ceLeg.stopLossValue, 30);
    assert.strictEqual(peLeg.stopLossValue, 30);

    assert.ok(strategy.adjustmentRules && strategy.adjustmentRules.length > 0, 'Must have adjustment rule');
    const rule = strategy.adjustmentRules[0];
    assert.strictEqual(rule.triggerType, 'ANY_LEG_PRICE_REACHED');
    assert.strictEqual(rule.triggerValue, 30);
    assert.strictEqual(rule.actionOnTrigger, 'SQUARE_OFF_ALL_AND_REENTER');
    assert.strictEqual(rule.continuousRepeat, true);
  });

  it('synthesizes User Strategy 2: 09:15 to 09:30 Opening Range Breakout (ORB)', () => {
    const prompt =
      'Wait for 9:15 to 9:30, mark high or low of nifty and buy CE or PE on either side breakout according to the direction. Square off on the same day.';

    const strategy = parseStrategyPromptFallback(prompt);

    assert.strictEqual(strategy.strategyType, 'ORB_BREAKOUT');
    assert.strictEqual(strategy.symbol, 'NIFTY');
    assert.strictEqual(strategy.timeframe, '15m');

    assert.ok(strategy.orbConfig, 'Must have orbConfig');
    assert.strictEqual(strategy.orbConfig.rangeStartTime, '09:15');
    assert.strictEqual(strategy.orbConfig.rangeEndTime, '09:30');
    assert.strictEqual(strategy.orbConfig.upperBreakoutAction, 'BUY_CE');
    assert.strictEqual(strategy.orbConfig.lowerBreakdownAction, 'BUY_PE');
    assert.strictEqual(strategy.orbConfig.sameDaySquareOff, true);
    assert.strictEqual(strategy.orbConfig.squareOffTime, '15:15');
  });

  it('keeps conjunctions and explicit alternatives in the synthesized entry-rule logic', () => {
    const combined = parseStrategyPromptFallback('Buy NIFTY ATM CE when 9 EMA crosses above 21 EMA with RSI above 55');
    assert.equal(combined.entryRules.length, 2);
    assert.equal(combined.entryRuleLogic, 'AND');
    const alternative = parseStrategyPromptFallback('Buy NIFTY ATM CE when 9 EMA crosses above 21 EMA or RSI above 55');
    assert.equal(alternative.entryRuleLogic, 'OR');
  });

  it('correctly maps official Indian Index lot sizes across all prompt targets', () => {
    assert.strictEqual(getOfficialNseLotSize('NIFTY', 'FNO'), 65);
    assert.strictEqual(getOfficialNseLotSize('FINNIFTY', 'FNO'), 60);
    assert.strictEqual(getOfficialNseLotSize('SENSEX', 'FNO'), 20);
    assert.strictEqual(getOfficialNseLotSize('BANKNIFTY', 'FNO'), 30);
    assert.strictEqual(getOfficialNseLotSize('MIDCPNIFTY', 'FNO'), 120);

    // Verify SENSEX multi-leg synthesis
    const sensexStrat = parseStrategyPromptFallback('Sell 50 premium CE and PE on Sensex in 5 lots');
    assert.strictEqual(sensexStrat.symbol, 'SENSEX');
    assert.strictEqual(sensexStrat.multiLegs?.[0]?.lotSize, 20);
    assert.strictEqual(sensexStrat.multiLegs?.[0]?.quantity, 100); // 5 * 20

    // Verify FINNIFTY multi-leg synthesis
    const finStrat = parseStrategyPromptFallback('Sell 30 premium CE and PE on Finnifty in 2 lots');
    assert.strictEqual(finStrat.symbol, 'FINNIFTY');
    assert.strictEqual(finStrat.multiLegs?.[0]?.lotSize, 60);
    assert.strictEqual(finStrat.multiLegs?.[0]?.quantity, 120); // 2 * 60
  });

  it('records entry/exit windows and directional watch triggers as structured prompt metadata', () => {
    const strategy = parseStrategyPromptFallback('Enter NIFTY when price crosses below 22000 at 10:05, stop monitoring after 14:30, square off at 14:45');
    assert.equal(strategy.backtestConfig?.entryTime, '10:05');
    assert.equal(strategy.backtestConfig?.exitTime, '14:45');
    assert.equal(strategy.backtestConfig?.stopMonitoringAfterTime, '14:30');
    assert.deepEqual(strategy.promptMeta?.trigger, { value: 22000, operator: 'CROSSES_BELOW', source: 'PRICE', kind: 'CROSS', watch: false });
    assert.equal(strategy.promptMeta?.timeZone, 'Asia/Kolkata');
  });

  it('parses watch limits, crossing direction and time suffixes into execution metadata', () => {
    const strategy = parseStrategyPromptFallback('Watch NIFTY and enter when price crosses up at 22600 at 10:00 am; no re-entry after 2:00 pm; stop monitoring after 2:30 pm; exit at 3:00 pm');
    assert.equal(strategy.backtestConfig?.entryTime, '10:00');
    assert.equal(strategy.backtestConfig?.exitTime, '15:00');
    assert.equal(strategy.backtestConfig?.noReentryAfterTime, '14:00');
    assert.equal(strategy.backtestConfig?.stopMonitoringAfterTime, '14:30');
    assert.deepEqual(strategy.promptMeta?.trigger, { value: 22600, operator: 'CROSSES_ABOVE', source: 'PRICE', kind: 'CROSS', watch: true });
    assert.ok(strategy.entryRules.some((rule) => rule.operator === 'CROSSES_ABOVE' && rule.thresholdValue === 22600));
  });
});
