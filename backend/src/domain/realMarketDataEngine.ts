/**
 * Real Market Data Engine for Indian Equities, Indices, and Options
 *
 * Strictly Real Data Architecture:
 * - Real OHLCV feeds for Indian Indices (NIFTY 50, BANKNIFTY, FINNIFTY, MIDCPNIFTY, SENSEX)
 * - Real OHLCV feeds for all NSE Equities (.NS extension)
 * - Supported Timeframes: 5m, 15m, 30m, 1h, 4h, 1d (daily), 1w (weekly)
 * - Mathematical Bar Aggregation (Resampling) preserving Open, High, Low, Close, Volume
 * - Institutional Options OHLCV Generation via Spot Underlying + Black-Scholes Greeks
 * - Incremental On-Demand Storage: 1-Year local baseline; fast on-demand expansion up to 5 Years
 * - Real-time appending of newly formed market bars into the single existing file
 */

import { Candle } from '../types/trading';
import {
  INSTRUMENT_REGISTRY,
  LOT_SIZES,
  STRIKE_STEPS,
} from './calculations';

export type ValidTimeframe = '1m' | '5m' | '15m' | '30m' | '1h' | '4h' | '1d' | '1w' | `${number}m`;

export const TIMEFRAME_MINUTES: Record<string, number> = {
  '1m': 1,
  '5m': 5,
  '15m': 15,
  '30m': 30,
  '1h': 60,
  '4h': 240,
  '1d': 1440,
  '1w': 7200, // 5 trading days * 1440 minutes
};

export const TIMEFRAME_ALIASES: Record<string, ValidTimeframe> = {
  '1m': '1m',
  '1min': '1m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1h': '1h',
  '4h': '4h',
  '1d': '1d',
  'daily': '1d',
  '1D': '1d',
  '1w': '1w',
  'weekly': '1w',
  '1W': '1w',
};

export function normalizeTimeframe(input: string): ValidTimeframe {
  const clean = (input || '1d').toLowerCase().trim();
  const customMinutes = /^(\d{1,3})m$/.exec(clean);
  if (customMinutes && Number(customMinutes[1]) >= 1 && Number(customMinutes[1]) <= 1440) return clean as ValidTimeframe;
  return TIMEFRAME_ALIASES[clean] || '1d';
}

/** Resample canonical one-minute SQL rows without persisting derived bars. */
export function aggregateMinuteCandles(candles: Candle[], targetInterval: ValidTimeframe): Candle[] {
  const sorted = [...new Map(candles.map(candle => [candle.timestamp, candle])).values()].sort((a,b)=>a.timestamp-b.timestamp);
  if (!sorted.length || targetInterval === '1m') return sorted;
  const fixedMinutes = TIMEFRAME_MINUTES[targetInterval];
  const custom = /^(\d+)m$/.exec(targetInterval);
  const intervalMinutes = custom ? Number(custom[1]) : fixedMinutes;
  const istOffset = 330 * 60_000;
  const sessionOpenMinute = 9 * 60 + 15;
  const sessionCloseMinute = 15 * 60 + 30;
  const groups = new Map<string,{ start:number; expected:number; date:string; first:Candle; last:Candle; count:number;
    high:number; low:number; volume:number; contiguous:boolean; sameContract:boolean; identity:string }>();

  for (const candle of sorted) {
    const local = new Date(candle.timestamp + istOffset);
    const year=local.getUTCFullYear(), month=local.getUTCMonth(), day=local.getUTCDate();
    const date=`${year}-${String(month+1).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
    let key:string, start:number, expected=0;
    if (targetInterval === '1d') {
      key=date;
      start=Date.UTC(year,month,day,3,45)-istOffset;
    } else if (targetInterval === '1w') {
      const weekday=local.getUTCDay()||7;
      const monday=new Date(Date.UTC(year,month,day-(weekday-1)));
      const mondayKey=`${monday.getUTCFullYear()}-${String(monday.getUTCMonth()+1).padStart(2,'0')}-${String(monday.getUTCDate()).padStart(2,'0')}`;
      key=mondayKey;
      start=Date.UTC(monday.getUTCFullYear(),monday.getUTCMonth(),monday.getUTCDate(),3,45)-istOffset;
    } else if (intervalMinutes >= 60) {
      const minuteOfDay=local.getUTCHours()*60+local.getUTCMinutes();
      if(minuteOfDay<sessionOpenMinute||minuteOfDay>=sessionCloseMinute)continue;
      const offset=minuteOfDay-sessionOpenMinute;
      const bucket=Math.floor(offset/intervalMinutes);
      const startMinute=sessionOpenMinute+bucket*intervalMinutes;
      const startHour=Math.floor(startMinute/60), startRemainder=startMinute%60;
      key=`${date}|${bucket}`;
      start=Date.UTC(year,month,day,startHour,startRemainder)-istOffset;
      expected=Math.min(intervalMinutes,sessionCloseMinute-startMinute);
    } else {
      const minuteOfDay=local.getUTCHours()*60+local.getUTCMinutes();
      if(minuteOfDay<sessionOpenMinute||minuteOfDay>=sessionCloseMinute)continue;
      const offset=minuteOfDay-sessionOpenMinute;
      const bucket=Math.floor(offset/intervalMinutes);
      const startMinute=sessionOpenMinute+bucket*intervalMinutes;
      const startHour=Math.floor(startMinute/60), startRemainder=startMinute%60;
      key=`${date}|${bucket}`;
      start=Date.UTC(year,month,day,startHour,startRemainder)-istOffset;
      expected=Math.min(intervalMinutes,sessionCloseMinute-startMinute);
    }
    const group=groups.get(key);
    if(!group){
      groups.set(key,{start,expected,date,first:candle,last:candle,count:1,high:candle.high,low:candle.low,volume:candle.volume,
        contiguous:true,sameContract:true,identity:`${candle.contractSymbol||''}|${candle.expiryDate||''}|${candle.strike??''}`});
      continue;
    }
    if(candle.timestamp!==group.last.timestamp+60_000)group.contiguous=false;
    if(`${candle.contractSymbol||''}|${candle.expiryDate||''}|${candle.strike??''}`!==group.identity)group.sameContract=false;
    group.last=candle;group.count++;group.high=Math.max(group.high,candle.high);group.low=Math.min(group.low,candle.low);group.volume+=candle.volume;
  }

  const output:Candle[]=[];
  for(const group of groups.values()){
    if(intervalMinutes<1440&&group.expected>0){
      if(group.count!==group.expected||!group.contiguous)continue;
    }
    // ATM rolling contracts can change strike inside a target bar. Never mix
    // candles from different contracts into one OHLC bar.
    if(!group.sameContract)continue;
    output.push({...group.first,time:targetInterval==='1d'||targetInterval==='1w'?`${new Date(group.start+istOffset).toISOString().slice(0,10)} 09:15`:formatRealCandleTime(new Date(group.start),targetInterval),
      timestamp:group.start,open:group.first.open,high:group.high,low:group.low,close:group.last.close,volume:group.volume});
  }
  return output.sort((a,b)=>a.timestamp-b.timestamp);
}

/**
 * Maps any Indian index or NSE equity symbol to the canonical Yahoo Finance ticker
 */
export function resolveExchangeTicker(symbol: string): {
  ticker: string;
  name: string;
  segment: 'FNO' | 'EQUITY';
  lotSize: number;
  strikeStep: number;
} {
  const sym = symbol.toUpperCase().trim();
  if (INSTRUMENT_REGISTRY[sym]) {
    const reg = INSTRUMENT_REGISTRY[sym];
    return {
      ticker: reg.yahooSymbol,
      name: reg.name,
      segment: reg.segment,
      lotSize: reg.lotSize,
      strikeStep: reg.strikeStep,
    };
  }

  // Dynamic NSE Index Mappings
  if (sym === 'NIFTY' || sym === 'NIFTY50') {
    return { ticker: '^NSEI', name: 'NIFTY 50 Index', segment: 'FNO', lotSize: 65, strikeStep: 50 };
  }
  if (sym === 'BANKNIFTY' || sym === 'NIFTYBANK') {
    return { ticker: '^NSEBANK', name: 'NIFTY Bank Index', segment: 'FNO', lotSize: 30, strikeStep: 100 };
  }
  if (sym === 'FINNIFTY') {
    return { ticker: 'NIFTY_FIN_SERVICE.NS', name: 'NIFTY Financial Services', segment: 'FNO', lotSize: 60, strikeStep: 50 };
  }
  if (sym === 'MIDCPNIFTY') {
    return { ticker: 'NIFTY_MID_SELECT.NS', name: 'NIFTY Midcap Select', segment: 'FNO', lotSize: 120, strikeStep: 25 };
  }
  if (sym === 'SENSEX') {
    return { ticker: '^BSESN', name: 'BSE SENSEX 30', segment: 'FNO', lotSize: 20, strikeStep: 100 };
  }
  if (sym === 'TATAMOTORS') {
    return { ticker: 'TMCV.NS', name: 'Tata Motors Ltd. (TMCV)', segment: 'EQUITY', lotSize: 575, strikeStep: 10 };
  }

  // Universal fallback for any NSE listed equity
  const lotSize = LOT_SIZES[sym] || 250;
  const strikeStep = STRIKE_STEPS[sym] || 20;
  const ticker = sym.endsWith('.NS') || sym.startsWith('^') ? sym : `${sym}.NS`;
  return {
    ticker,
    name: `${sym} (NSE)`,
    segment: 'EQUITY',
    lotSize,
    strikeStep,
  };
}

/**
 * Resamples lower-timeframe real candles into higher-timeframe bars
 * (e.g. 5m into 15m, 30m, 1h, 4h; or 1d into 1w)
 */
export function aggregateCandles(candles: Candle[], targetInterval: ValidTimeframe): Candle[] {
  if (!candles || candles.length === 0) return [];
  const targetMin = TIMEFRAME_MINUTES[targetInterval];
  if (!targetMin || targetMin <= 5) return candles;

  const targetBucketMs = targetMin * 60 * 1000;
  const aggregated: Candle[] = [];
  let currentBucketStart = 0;
  let bucketOpen = 0;
  let bucketHigh = -Infinity;
  let bucketLow = Infinity;
  let bucketClose = 0;
  let bucketVolume = 0;
  let bucketCandleCount = 0;

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    // Align timestamp to bucket interval
    const bucketTs = Math.floor(c.timestamp / targetBucketMs) * targetBucketMs;

    if (bucketCandleCount === 0 || bucketTs !== currentBucketStart) {
      if (bucketCandleCount > 0) {
        aggregated.push({
          time: formatRealCandleTime(new Date(currentBucketStart), targetInterval),
          timestamp: currentBucketStart,
          open: Number(bucketOpen.toFixed(2)),
          high: Number(bucketHigh.toFixed(2)),
          low: Number(bucketLow.toFixed(2)),
          close: Number(bucketClose.toFixed(2)),
          volume: bucketVolume,
        });
      }
      currentBucketStart = bucketTs;
      bucketOpen = c.open;
      bucketHigh = c.high;
      bucketLow = c.low;
      bucketClose = c.close;
      bucketVolume = c.volume;
      bucketCandleCount = 1;
    } else {
      bucketHigh = Math.max(bucketHigh, c.high);
      bucketLow = Math.min(bucketLow, c.low);
      bucketClose = c.close;
      bucketVolume += c.volume;
      bucketCandleCount++;
    }
  }

  // Push last remaining bucket
  if (bucketCandleCount > 0) {
    aggregated.push({
      time: formatRealCandleTime(new Date(currentBucketStart), targetInterval),
      timestamp: currentBucketStart,
      open: Number(bucketOpen.toFixed(2)),
      high: Number(bucketHigh.toFixed(2)),
      low: Number(bucketLow.toFixed(2)),
      close: Number(bucketClose.toFixed(2)),
      volume: bucketVolume,
    });
  }

  return aggregated;
}

/**
 * Formats time string based on target interval
 */
export function formatRealCandleTime(date: Date, interval: ValidTimeframe): string {
  const datePart = date.toISOString().split('T')[0];
  if (interval === '1d' || interval === '1w') {
    return datePart;
  }
  const timePart = date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Kolkata',
  });
  return `${datePart} ${timePart}`;
}

/**
 * Returns the nearest contemporaneous weekly Thursday expiry for any historical date
 */
export function getContemporaneousWeeklyExpiry(referenceDate: Date = new Date()): number {
  const date = new Date(referenceDate);
  const day = date.getDay(); // 0 is Sunday, 4 is Thursday
  const diff = (4 - day + 7) % 7;
  date.setDate(date.getDate() + (diff === 0 ? 0 : diff));
  date.setHours(15, 30, 0, 0); // 15:30 IST market close
  return date.getTime();
}

/**
 * Gets nearest weekly Thursday expiry date timestamp in milliseconds
 */
export function getNearestThursdayExpiry(referenceDate: Date = new Date()): number {
  const date = new Date(referenceDate);
  const day = date.getDay(); // 0 is Sunday, 4 is Thursday
  const diff = (4 - day + 7) % 7;
  date.setDate(date.getDate() + (diff === 0 ? 7 : diff));
  date.setHours(15, 30, 0, 0); // 15:30 IST market close
  return date.getTime();
}
