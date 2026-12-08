import test from 'node:test';
import assert from 'node:assert/strict';
import { datesMissingOptionCoverage, findMissingOptionSeriesMinutes, isOptionRangeCovered } from './historicalOptionCoveragePlan';

test('historical option downloader schedules only dates outside stored coverage', () => {
  const coverage = [{ from: '2026-11-16', to: '2026-11-17' }, { from: '2026-11-20', to: '2026-11-20' }];
  assert.deepEqual(datesMissingOptionCoverage(
    ['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-20', '2026-11-18'], coverage,
  ), ['2026-11-18']);
});

test('a cached range skips a provider request only when it fully covers the chunk', () => {
  const coverage = [{ from: '2026-11-16', to: '2026-11-17' }];
  assert.equal(isOptionRangeCovered(coverage, '2026-11-16', '2026-11-17'), true);
  assert.equal(isOptionRangeCovered(coverage, '2026-11-16', '2026-11-18'), false);
});

test('final option audit compares every requested session/series against exact timestamps even when no task was scheduled',()=>{
  const dates=['2026-11-05','2026-11-06'];
  const expectedByDate=new Map([
    [dates[0],[{time:'2026-11-05 09:15',timestamp:1000},{time:'2026-11-05 09:16',timestamp:2000}]],
    [dates[1],[{time:'2026-11-06 09:15',timestamp:3000},{time:'2026-11-06 09:16',timestamp:4000}]],
  ]);
  const gaps=findMissingOptionSeriesMinutes({dates,optionTypes:['CE','PE'],offsets:[-1,0],expectedByDate,storedRows:[
    {time:'2026-11-05 09:15',timestamp:1000,optionType:'CE',atmOffset:-1},
    {time:'2026-11-05 09:16',timestamp:2000,optionType:'CE',atmOffset:-1},
    {time:'2026-11-05 09:15',timestamp:1000,optionType:'PE',atmOffset:0},
    {time:'2026-11-06 09:15',timestamp:3000,optionType:'CE',atmOffset:99},
  ]});
  assert.equal(gaps.length,7,'only the one fully stored series/session is complete');
  assert.deepEqual(gaps.find(gap=>gap.date==='2026-11-05'&&gap.optionType==='PE'&&gap.atmOffset===0)?.missing.map(item=>item.time),['2026-11-05 09:16']);
  assert.deepEqual(gaps.find(gap=>gap.date==='2026-11-06'&&gap.optionType==='CE'&&gap.atmOffset===-1)?.missing.map(item=>item.time),['2026-11-06 09:15','2026-11-06 09:16']);
});
