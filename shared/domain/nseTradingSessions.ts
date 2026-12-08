import { getNseTradingHoliday } from './nseTradingHolidays';

export type NseSessionKind = 'regular' | 'special' | 'holiday' | 'weekend' | 'calendar-unknown';
export type NseTradingSession = {
  date: string;
  kind: NseSessionKind;
  label: string;
  startTime?: string;
  endTimeExclusive?: string;
  expectedMinutes: number;
  calendarVerified: boolean;
};

type SpecialSession = { date: string; label: string; startTime: string; endTimeExclusive: string; source: string };

// Verified F&O regular-trading windows from NSE special-session circulars.
// The pre-open, block and closing sessions are intentionally excluded because
// the option-history dataset stores continuous-market OHLC candles.
export const NSE_SPECIAL_TRADING_SESSIONS: readonly SpecialSession[] = [
  { date: '2021-11-04', label: 'Diwali Muhurat', startTime: '18:15', endTimeExclusive: '19:15', source: 'NSE/FAOP/50049' },
  { date: '2022-10-24', label: 'Diwali Muhurat', startTime: '18:15', endTimeExclusive: '19:15', source: 'NSE/FAOP/54024' },
  { date: '2023-11-12', label: 'Diwali Muhurat', startTime: '18:15', endTimeExclusive: '19:15', source: 'NSE/FAOP/59126' },
  { date: '2024-11-01', label: 'Diwali Muhurat', startTime: '18:00', endTimeExclusive: '19:00', source: 'NSE/FAOP/64630' },
  { date: '2025-10-21', label: 'Diwali Muhurat', startTime: '13:45', endTimeExclusive: '14:45', source: 'NSE/FAOP/70320' },
  { date: '2026-11-08', label: 'Diwali Muhurat', startTime: '14:20', endTimeExclusive: '15:40', source: 'NSE/FAOP/76940' },
];

// The checked full-day holiday dataset currently spans these years. Dates
// outside the range are not silently treated as open weekdays: they require
// an exchange calendar before the application can assert a session.
export const NSE_HOLIDAY_CALENDAR_FIRST_YEAR = 2021;
export const NSE_HOLIDAY_CALENDAR_LAST_YEAR = 2026;


function validDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === date;
}

function minuteOfDay(time: string): number {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
}

export function getNseTradingSession(date: string): NseTradingSession {
  if (!validDate(date)) throw new Error(`Invalid NSE session date: ${date}`);
  const special = NSE_SPECIAL_TRADING_SESSIONS.find((session) => session.date === date);
  if (special) {
    return {
      date,
      kind: 'special',
      label: special.label,
      startTime: special.startTime,
      endTimeExclusive: special.endTimeExclusive,
      expectedMinutes: minuteOfDay(special.endTimeExclusive) - minuteOfDay(special.startTime),
      calendarVerified: true,
    };
  }

  const holiday = getNseTradingHoliday(date);
  if (holiday) return { date, kind: 'holiday', label: holiday.name, expectedMinutes: 0, calendarVerified: true };

  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  if (weekday === 0 || weekday === 6) return { date, kind: 'weekend', label: 'Weekend', expectedMinutes: 0, calendarVerified: true };

  const year = Number(date.slice(0, 4));
  if (year < NSE_HOLIDAY_CALENDAR_FIRST_YEAR || year > NSE_HOLIDAY_CALENDAR_LAST_YEAR) {
    return { date, kind: 'calendar-unknown', label: 'Exchange calendar unavailable', expectedMinutes: 0, calendarVerified: false };
  }

  return { date, kind: 'regular', label: 'Regular session', startTime: '09:15', endTimeExclusive: '15:30', expectedMinutes: 375, calendarVerified: true };
}

export function listNseTradingSessions(from: string, to: string): NseTradingSession[] {
  if (!validDate(from) || !validDate(to) || from > to) throw new Error('Choose a valid NSE session date range.');
  const sessions: NseTradingSession[] = [];
  for (let cursor = Date.parse(`${from}T00:00:00Z`), end = Date.parse(`${to}T00:00:00Z`); cursor <= end; cursor += 86_400_000) {
    sessions.push(getNseTradingSession(new Date(cursor).toISOString().slice(0, 10)));
  }
  return sessions;
}

export function expectedNseSessionCandles(dates: readonly string[]): Array<{ time: string; timestamp: number }> {
  const expected: Array<{ time: string; timestamp: number }> = [];
  for (const date of dates) {
    const session = getNseTradingSession(date);
    if (session.kind !== 'regular' && session.kind !== 'special') continue;
    const start = minuteOfDay(session.startTime!);
    for (let index = 0; index < session.expectedMinutes; index++) {
      const minute = start + index;
      const time = `${date} ${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
      const timestamp = Date.parse(`${date}T${time.slice(11)}:00+05:30`);
      expected.push({ time, timestamp });
    }
  }
  return expected;
}

/** Return the expected exchange session for an index-option symbol. */
export function getIndexTradingSession(symbol: string, date: string): NseTradingSession {
  const normalized = symbol.trim().toUpperCase();
  if (normalized !== 'SENSEX') return getNseTradingSession(date);

  // The BSE's June 2023 circular moved this closure by one day. Keep this
  // exchange-specific correction before consulting the shared yearly holiday
  // baseline; the 2023 BSE master circular is notice 20230630-19 and records
  // the amendment in notices 20230627-2/-4.
  if (date === '2023-06-28') {
    return { date, kind: 'regular', label: 'Regular BSE session', startTime: '09:15', endTimeExclusive: '15:30', expectedMinutes: 375, calendarVerified: true };
  }
  if (date === '2023-06-29') {
    return { date, kind: 'holiday', label: 'Bakri Id (BSE holiday)', expectedMinutes: 0, calendarVerified: true };
  }
  return getNseTradingSession(date);
}

/** NSE index-option session clock, which differs from cash/index-spot hours. */
export function getIndexOptionTradingSession(symbol:string,date:string,expiryDate?:string|null):NseTradingSession{
  const normalized=symbol.trim().toUpperCase();
  const session=getIndexTradingSession(normalized,date);
  if(normalized==='SENSEX'||session.kind!=='regular')return session;
  let endTimeExclusive=session.endTimeExclusive||'15:30';
  // NSE/FAOP/74467 moved F&O close to 15:40 from 2026-08-03. NSE/FAOP/77356
  // moved non-expiry index derivatives to 15:45 from 2026-12-07; expiring
  // index derivatives still stop at 15:30 on their expiry session.
  if(date>='2026-08-03'&&date<'2026-12-07')endTimeExclusive='15:40';
  else if(date>='2026-12-07')endTimeExclusive=expiryDate===date?'15:30':'15:45';
  const [startHour,startMinute]=(session.startTime||'09:15').split(':').map(Number);
  const [endHour,endMinute]=endTimeExclusive.split(':').map(Number);
  return {...session,endTimeExclusive,expectedMinutes:endHour*60+endMinute-startHour*60-startMinute};
}

export function listIndexTradingSessions(symbol: string, from: string, to: string): NseTradingSession[] {
  if (!validDate(from) || !validDate(to) || from > to) throw new Error('Choose a valid exchange session date range.');
  const sessions: NseTradingSession[] = [];
  for (let cursor = Date.parse(`${from}T00:00:00Z`), end = Date.parse(`${to}T00:00:00Z`); cursor <= end; cursor += 86_400_000) {
    sessions.push(getIndexTradingSession(symbol, new Date(cursor).toISOString().slice(0, 10)));
  }
  return sessions;
}

export function expectedIndexSessionCandles(symbol: string, dates: readonly string[]): Array<{ time: string; timestamp: number }> {
  const expected: Array<{ time: string; timestamp: number }> = [];
  for (const date of dates) {
    const session = getIndexTradingSession(symbol, date);
    if (session.kind !== 'regular' && session.kind !== 'special') continue;
    const start = minuteOfDay(session.startTime!);
    for (let index = 0; index < session.expectedMinutes; index++) {
      const minute = start + index;
      const time = `${date} ${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
      const timestamp = Date.parse(`${date}T${time.slice(11)}:00+05:30`);
      expected.push({ time, timestamp });
    }
  }
  return expected;
}

/** Expected option candles use NSE F&O hours, including effective-dated closing changes. */
export function expectedIndexOptionSessionCandles(
  symbol:string,dates:readonly string[],expiryDateForSession?:(date:string)=>string|null
):Array<{time:string;timestamp:number}>{
  const expected:Array<{time:string;timestamp:number}>=[];
  for(const date of dates){
    const session=getIndexOptionTradingSession(symbol,date,expiryDateForSession?.(date));
    if(session.kind!=='regular'&&session.kind!=='special')continue;
    const [startHour,startMinute]=(session.startTime||'09:15').split(':').map(Number);
    const start=startHour*60+startMinute;
    for(let index=0;index<session.expectedMinutes;index++){
      const minute=start+index;
      const time=`${date} ${String(Math.floor(minute/60)).padStart(2,'0')}:${String(minute%60).padStart(2,'0')}`;
      expected.push({time,timestamp:Date.parse(`${date}T${time.slice(11)}:00+05:30`)});
    }
  }
  return expected;
}
