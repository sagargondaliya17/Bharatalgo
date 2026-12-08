import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  initializeLegState,
  evaluateWaitAndTrade,
  evaluateTrailingStopLoss,
  evaluateReEntry,
  type OptionStrategyLeg
} from './optionsAdjustmentEngine.js';

describe('Institutional Options Adjustment Engine', () => {
  const sampleLeg: OptionStrategyLeg = {
    id: 'leg-1',
    name: 'NIFTY ATM Short CE',
    action: 'SELL',
    optionType: 'CE',
    strikeOffset: 'ATM',
    strikePrice: 24000,
    lotSize: 25,
    lots: 1,
    entryPrice: 100,
    stopLossPercent: 25, // 25% SL = 125
    takeProfitPercent: 70, // 70% TP = 30
    adjustments: {
      waitAndTradeEnabled: true,
      waitAndTradeType: 'POINTS_DOWN',
      waitAndTradeValue: 10, // Wait for 10 pts drop before entering
      waitTimeoutMinutes: 30,
      trailingSlEnabled: true,
      trailingSlType: 'POINTS',
      trailingTrigger: 20, // when profit >= 20 pts
      trailingLockAt: 0,   // lock at cost
      trailingStepGain: 10, // for every +10 pts gain
      trailingStepTrail: 5, // trail SL by 5 pts
      reEntryEnabled: true,
      reEntryMode: 'ASAP',
      maxReEntries: 2
    }
  };

  it('initializes in WAITING_TRIGGER state when Wait-and-Trade is enabled', () => {
    const state = initializeLegState(sampleLeg, 100);
    assert.strictEqual(state.status, 'WAITING_TRIGGER');
    assert.strictEqual(state.referencePrice, 100);
    assert.strictEqual(state.actualEntryPrice, 0);
  });

  it('triggers Wait-and-Trade when target breakout price is achieved', () => {
    const state = initializeLegState(sampleLeg, 100);
    // Price moves to 95 (only 5 pts drop, needs 10)
    const pending = evaluateWaitAndTrade(sampleLeg, state, 95, 5);
    assert.strictEqual(pending.triggered, false);
    assert.strictEqual(pending.newState.status, 'WAITING_TRIGGER');

    // Price moves to 88 (12 pts drop >= 10 pts target)
    const triggered = evaluateWaitAndTrade(sampleLeg, state, 88, 10);
    assert.strictEqual(triggered.triggered, true);
    assert.strictEqual(triggered.newState.status, 'ACTIVE');
    assert.strictEqual(triggered.newState.actualEntryPrice, 88);
    // SL should be 25% above 88 = 110
    assert.strictEqual(triggered.newState.currentStopLoss, 110);
  });

  it('locks and trails stop loss systematically when profit target thresholds are crossed', () => {
    const activeLeg: OptionStrategyLeg = {
      ...sampleLeg,
      adjustments: {
        ...sampleLeg.adjustments!,
        waitAndTradeEnabled: false
      }
    };
    let state = initializeLegState(activeLeg, 100); // SELL at 100, SL at 125
    assert.strictEqual(state.status, 'ACTIVE');
    assert.strictEqual(state.currentStopLoss, 125);

    // Premium drops to 80 (gain = 20 pts >= trailingTrigger 20 pts)
    state = evaluateTrailingStopLoss(activeLeg, state, 80);
    assert.strictEqual(state.trailingActivated, true);
    // Locked at cost = 100
    assert.strictEqual(state.currentStopLoss, 100);

    // Premium drops further to 65 (excess gain = 35 - 20 = 15 pts -> 1 step of 10)
    state = evaluateTrailingStopLoss(activeLeg, state, 65);
    // Trail locked cost by 1 step * 5 pts = 95
    assert.strictEqual(state.currentStopLoss, 95);
  });

  it('executes ASAP Re-entry up to maximum configured attempts', () => {
    let state = initializeLegState(sampleLeg, 100);
    state.status = 'STOPPED_OUT';
    state.actualEntryPrice = 100;

    // First re-entry
    state = evaluateReEntry(sampleLeg, state, 125);
    assert.strictEqual(state.status, 'ACTIVE');
    assert.strictEqual(state.reEntryCount, 1);
    assert.strictEqual(state.actualEntryPrice, 125);

    // Second re-entry after another stop out
    state.status = 'STOPPED_OUT';
    state = evaluateReEntry(sampleLeg, state, 155);
    assert.strictEqual(state.status, 'ACTIVE');
    assert.strictEqual(state.reEntryCount, 2);

    // Third attempt should be rejected because maxReEntries = 2
    state.status = 'STOPPED_OUT';
    state = evaluateReEntry(sampleLeg, state, 190);
    assert.strictEqual(state.status, 'STOPPED_OUT');
    assert.strictEqual(state.reEntryCount, 2);
  });
});
