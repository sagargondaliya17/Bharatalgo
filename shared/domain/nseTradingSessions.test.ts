import test from 'node:test';
import assert from 'node:assert/strict';
import { expectedIndexOptionSessionCandles, expectedIndexSessionCandles, expectedNseSessionCandles, getIndexOptionTradingSession, getIndexTradingSession, getNseTradingSession, listIndexTradingSessions, listNseTradingSessions, NSE_HOLIDAY_CALENDAR_FIRST_YEAR, NSE_HOLIDAY_CALENDAR_LAST_YEAR } from './nseTradingSessions';
import { NSE_TRADING_HOLIDAY_SOURCES } from './nseTradingHolidays';

test('regular sessions expose 375 one-minute timestamps in IST', () => {
  const session = getNseTradingSession('2026-11-09');
  const candles = expectedNseSessionCandles([session.date]);
  assert.equal(session.kind, 'regular');
  assert.equal(session.expectedMinutes, 375);
  assert.equal(candles.length, 375);
  assert.equal(candles[0].time, '2026-11-09 09:15');
  assert.equal(candles.at(-1)?.time, '2026-11-09 15:29');
  assert.equal(candles[0].timestamp, Date.parse('2026-11-09T09:15:00+05:30'));
});

test('exchange holidays and weekends are closed, not missing-data sessions', () => {
  assert.equal(getNseTradingSession('2026-11-10').kind, 'holiday');
  assert.equal(getNseTradingSession('2026-11-07').kind, 'weekend');
  assert.deepEqual(expectedNseSessionCandles(['2026-11-10', '2026-11-07']), []);
});

test('Muhurat trading uses its own F&O window and does not use the regular grid', () => {
  const session = getNseTradingSession('2026-11-08');
  const candles = expectedNseSessionCandles([session.date]);
  assert.equal(session.kind, 'special');
  assert.equal(session.expectedMinutes, 80);
  assert.equal(candles.length, 80);
  assert.equal(candles[0].time, '2026-11-08 14:20');
  assert.equal(candles.at(-1)?.time, '2026-11-08 15:39');
});

test('other Muhurat sessions use their exchange-notified F&O times', () => {
  const diwali2024 = expectedNseSessionCandles(['2024-11-01']);
  const diwali2025 = expectedNseSessionCandles(['2025-10-21']);
  assert.equal(getNseTradingSession('2024-11-01').expectedMinutes, 60);
  assert.equal(diwali2024[0].time, '2024-11-01 18:00');
  assert.equal(diwali2024.at(-1)?.time, '2024-11-01 18:59');
  assert.equal(getNseTradingSession('2025-10-21').expectedMinutes, 60);
  assert.equal(diwali2025[0].time, '2025-10-21 13:45');
  assert.equal(diwali2025.at(-1)?.time, '2025-10-21 14:44');
});

test('historical NSE holiday calendar covers 2021-2023 and 2024 one-off closures', () => {
  for (const date of ['2021-11-05', '2022-11-08', '2023-11-14', '2024-01-22', '2024-05-20', '2024-11-20', '2026-01-15']) {
    const session = getNseTradingSession(date);
    assert.equal(session.kind, 'holiday', `${date} should be an exchange holiday`);
    assert.equal(session.calendarVerified, true);
    assert.deepEqual(expectedNseSessionCandles([date]), []);
  }
  assert.equal(getNseTradingSession('2021-01-26').kind, 'holiday');
  assert.equal(getNseTradingSession('2020-12-31').calendarVerified, false);
  assert.equal(NSE_HOLIDAY_CALENDAR_FIRST_YEAR, 2021);
  assert.equal(NSE_HOLIDAY_CALENDAR_LAST_YEAR, 2026);
  for (let year = 2021; year <= 2026; year++) assert.ok(NSE_TRADING_HOLIDAY_SOURCES[year]?.length, `missing source provenance for ${year}`);
});

test('2021-2023 Muhurat sessions use their circular-published F&O minute windows', () => {
  for (const [date, start] of [['2021-11-04', '18:15'], ['2022-10-24', '18:15'], ['2023-11-12', '18:15']] as const) {
    const session = getNseTradingSession(date);
    const candles = expectedNseSessionCandles([date]);
    assert.equal(session.kind, 'special');
    assert.equal(session.startTime, start);
    assert.equal(session.expectedMinutes, 60);
    assert.equal(candles.length, 60);
    assert.equal(candles[0].time, `${date} ${start}`);
  }
});

test('weekday dates outside the verified holiday range remain unclassified', () => {
  const session = getNseTradingSession('2020-11-02');
  assert.equal(session.kind, 'calendar-unknown');
  assert.equal(session.calendarVerified, false);
  assert.equal(session.expectedMinutes, 0);
});

test('date ranges include closed dates without promoting them to sessions', () => {
  const days = listNseTradingSessions('2026-11-09', '2026-11-11');
  assert.deepEqual(days.map((day) => day.kind), ['regular', 'holiday', 'regular']);
});

test('SENSEX coverage uses the BSE June 2023 holiday revision', () => {
  assert.equal(getNseTradingSession('2023-06-28').kind, 'holiday');
  assert.equal(getNseTradingSession('2023-06-29').kind, 'regular');
  assert.equal(getIndexTradingSession('SENSEX', '2023-06-28').kind, 'regular');
  assert.equal(getIndexTradingSession('SENSEX', '2023-06-29').kind, 'holiday');
  assert.equal(expectedIndexSessionCandles('SENSEX', ['2023-06-28']).length, 375);
  assert.deepEqual(expectedIndexSessionCandles('SENSEX', ['2023-06-29']), []);
  assert.deepEqual(listIndexTradingSessions('SENSEX', '2023-06-28', '2023-06-29').map((day) => day.kind), ['regular', 'holiday']);
});

test('NSE symbols retain the NSE calendar and SENSEX keeps the 2026 F&O Muhurat grid', () => {
  assert.equal(getIndexTradingSession('NIFTY', '2023-06-28').kind, 'holiday');
  const muhurat = expectedIndexSessionCandles('SENSEX', ['2026-11-08']);
  assert.equal(muhurat.length, 80);
  assert.equal(muhurat[0].time, '2026-11-08 14:20');
  assert.equal(muhurat.at(-1)?.time, '2026-11-08 15:39');
});

test('index-option expected grid follows effective-dated NSE F&O closing times',()=>{
  assert.equal(expectedIndexOptionSessionCandles('NIFTY',['2026-08-02']).length,375);
  assert.equal(expectedIndexOptionSessionCandles('NIFTY',['2026-08-03']).length,385);
  assert.equal(expectedIndexOptionSessionCandles('NIFTY',['2026-11-05']).at(-1)?.time,'2026-11-05 15:39');
  assert.equal(expectedIndexOptionSessionCandles('NIFTY',['2026-11-08']).length,80);
  assert.equal(getIndexOptionTradingSession('NIFTY','2026-12-07').endTimeExclusive,'15:45');
  assert.equal(expectedIndexOptionSessionCandles('NIFTY',['2026-12-07'],date=>date).length,375,
    'expiring index contracts stop at 15:30 from 7 December 2026');
  assert.equal(expectedIndexOptionSessionCandles('NIFTY',['2026-12-07'],()=>null).length,390,
    'non-expiring index contracts trade until 15:45');
  assert.equal(expectedIndexOptionSessionCandles('SENSEX',['2026-11-05']).length,375,
    'the NSE closing change does not alter the BSE session model');
});
