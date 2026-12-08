import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isolateTestDataDirectory } from './testDataDirectory';
import { loadUnderlyingSpotMap, nearestIndexAtm, nearestNiftyAtm, parseHistoricalOptionTextLine } from './historicalOptionArchiveImporter';

test('parses the supplied contract/date/time/OHLCV historical text format', () => {
  assert.deepEqual(parseHistoricalOptionTextLine('CE 8700,2017/03/14,09:15,432.05,460,421,421,11700'), {
    optionType: 'CE', strike: 8700, tradingDate: '2017-03-14', time: '09:15',
    open: 432.05, high: 460, low: 421, close: 421, volume: 11700,
  });
  assert.deepEqual(parseHistoricalOptionTextLine('PE 8750,2017/03/14,09:18,360.9,360.9,360.9,360.9,75'), {
    optionType: 'PE', strike: 8750, tradingDate: '2017-03-14', time: '09:18',
    open: 360.9, high: 360.9, low: 360.9, close: 360.9, volume: 75,
  });
});

test('rejects malformed rows and impossible dates', () => {
  assert.equal(parseHistoricalOptionTextLine('CE 8700,2017/02/30,09:15,10,10,10,10,5'), null);
  assert.equal(parseHistoricalOptionTextLine('CE 8700,2017/03/14,09:15,10,10,10,10'), null);
});

test('maps NIFTY index prices to the nearest 50-point ATM strike', () => {
  assert.equal(nearestNiftyAtm(9087.5), 9100);
  assert.equal(nearestNiftyAtm(9074.9), 9050);
  assert.equal(nearestNiftyAtm(9100), 9100);
});

test('maps supported indices using their configured strike intervals', () => {
  assert.equal(nearestIndexAtm(52449, 'BANKNIFTY'), 52400);
  assert.equal(nearestIndexAtm(52451, 'BANKNIFTY'), 52500);
  assert.equal(nearestIndexAtm(24124, 'FINNIFTY'), 24100);
  assert.equal(nearestIndexAtm(12488, 'MIDCPNIFTY'), 12500);
  assert.equal(nearestIndexAtm(81249, 'SENSEX'), 81200);
  assert.throws(() => nearestIndexAtm(100, 'RELIANCE'), /strike interval/);
});

test('loads the selected index one-minute cache for ATM mapping', async () => {
  const originalCwd = process.cwd();
  const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'algotrade-option-spot-'));
  const restoreDataDirectory = isolateTestDataDirectory(tempDirectory);
  try {
    process.chdir(tempDirectory);
    const cacheDirectory = path.join(tempDirectory, 'data', 'market_cache');
    fs.mkdirSync(cacheDirectory, { recursive: true });
    fs.writeFileSync(path.join(cacheDirectory, 'BANKNIFTY_1m.json'), JSON.stringify({ candles: [
      { time: '2026-01-02 09:15', close: 52450 },
      { time: '2026-01-02 09:16', close: 52475 },
    ] }, null, 2));
    const spots = await loadUnderlyingSpotMap('2026-01-02', '2026-01-02', 'BANKNIFTY');
    assert.equal(spots.get('2026-01-02 09:15'), 52450);
    assert.equal(spots.size, 2);
  } finally {
    restoreDataDirectory();
    process.chdir(originalCwd);
    fs.rmSync(tempDirectory, { recursive: true, force: true });
  }
});
