import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isolateTestDataDirectory } from './testDataDirectory';
import { getUserWorkspaceState, saveUserWorkspaceState } from './userWorkspaceStore';
import { normalizeUserWorkspacePayload } from './userWorkspaceState';
import type { AuthUser } from './authService';

const user: AuthUser = { id: 'usr_a', name: 'Workspace User', email: 'workspace@example.test', role: 'trader', tier: 'free' };

test('workspace state persists strategies and settings by authenticated owner', () => {
  const originalCwd = process.cwd();
  const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'algotrade-workspace-state-'));
  const restoreDataDirectory = isolateTestDataDirectory(tempDirectory);
  try {
    process.chdir(tempDirectory);
    const strategy = { id: 'strategy-1', name: 'NIFTY setup', segment: 'FNO' as const, symbol: 'NIFTY' };
    const settings = normalizeUserWorkspacePayload({ strategies: [strategy], settings: { defaultBrokeragePerOrder: 25 } }, user).settings;
    saveUserWorkspaceState('usr_a', [strategy as any], settings);
    saveUserWorkspaceState('usr_b', [], { ...settings, defaultBrokeragePerOrder: 10 });
    assert.equal(getUserWorkspaceState('usr_a')?.strategies[0].name, 'NIFTY setup');
    assert.equal(getUserWorkspaceState('usr_a')?.settings.defaultBrokeragePerOrder, 25);
    assert.deepEqual(getUserWorkspaceState('usr_b')?.strategies, []);
    assert.throws(() => getUserWorkspaceState('usr_a OR 1=1'), /valid authenticated owner ID/);
  } finally {
    restoreDataDirectory();
    process.chdir(originalCwd);
    fs.rmSync(tempDirectory, { recursive: true, force: true });
  }
});

test('workspace payload validates strategy data and strips credentials', () => {
  const normalized = normalizeUserWorkspacePayload({
    strategies: [{ id: 's1', name: 'Test', segment: 'FNO', symbol: 'NIFTY', apiKey: 'discard-me', nested: { accessToken: 'discard-me-too', value: 1 } }],
    settings: { defaultSlippagePercent: 0, defaultBidAskSpreadPercent: 0.1, defaultBrokeragePerOrder: 20 },
  }, user);
  assert.equal((normalized.strategies[0] as any).apiKey, undefined);
  assert.deepEqual((normalized.strategies[0] as any).nested, { value: 1 });
  assert.equal(normalized.settings.defaultSlippagePercent, 0);
  assert.equal(normalized.settings.defaultBidAskSpreadPercent, 0.1);
  assert.throws(() => normalizeUserWorkspacePayload({
    strategies: [{ id: 's1', name: 'Test', segment: 'FNO', symbol: 'NIFTY' }, { id: 's1', name: 'Duplicate', segment: 'FNO', symbol: 'NIFTY' }],
    settings: {},
  }, user), /unique/);
  assert.throws(() => normalizeUserWorkspacePayload({ strategies: [], settings: { defaultBrokeragePerOrder: -1 } }, user), /defaultBrokeragePerOrder/);
});

test('workspace strategy validation preserves exact strikes and rejects unresolved strike selections', () => {
  const strategy = {
    id: 'exact', name: 'Exact strike', segment: 'FNO', symbol: 'NIFTY',
    multiLegs: [{ id: 'leg-1', action: 'BUY', optionType: 'CE', expiryType: 'CURRENT_WEEKLY',
      strikeSelection: 'POINTS_OFFSET', strikePrice: 24800, lots: 1, lotSize: 65, quantity: 65 }],
  };
  const normalized = normalizeUserWorkspacePayload({ strategies: [strategy], settings: {} }, user);
  assert.equal(normalized.strategies[0].multiLegs?.[0].strikePrice, 24800);
  assert.throws(() => normalizeUserWorkspacePayload({
    strategies: [{ ...strategy, multiLegs: [{ ...strategy.multiLegs[0], strikePrice: 0 }] }], settings: {},
  }, user), /positive exact strike price/);
  assert.throws(() => normalizeUserWorkspacePayload({
    strategies: [{ ...strategy, multiLegs: [{ ...strategy.multiLegs[0], quantity: 130 }] }], settings: {},
  }, user), /quantity that does not match/);
  const deltaStrategy = { ...strategy, multiLegs: [{ ...strategy.multiLegs[0], strikeSelection: 'DELTA_CLOSEST', targetDelta: 0.3 }] };
  assert.equal(normalizeUserWorkspacePayload({ strategies: [deltaStrategy], settings: {} }, user).strategies[0].multiLegs?.[0].targetDelta, 0.3);
  assert.throws(() => normalizeUserWorkspacePayload({
    strategies: [{ ...deltaStrategy, multiLegs: [{ ...deltaStrategy.multiLegs[0], optionType: 'PE' }] }], settings: {},
  }, user), /signed target delta/);
});

test('workspace strategy validation restricts entry and exit combinations to AND or OR', () => {
  const base = { id: 'rules', name: 'Rule logic', segment: 'EQUITY', symbol: 'RELIANCE', entryRules: [], exitRules: [] };
  const normalized = normalizeUserWorkspacePayload({ strategies: [{ ...base, entryRuleLogic: 'AND', exitRuleLogic: 'OR' }], settings: {} }, user);
  assert.equal(normalized.strategies[0].entryRuleLogic, 'AND');
  assert.throws(() => normalizeUserWorkspacePayload({ strategies: [{ ...base, entryRuleLogic: 'XOR' }], settings: {} }, user), /condition-combination/);
});
