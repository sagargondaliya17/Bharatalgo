import type { Candle } from '../types/trading';
import type { DhanHistoricalOptionRow, DhanOptionContract } from './dhanHistoricalOptionStore';
import { expiryForSession } from './dhanOptionFeasibility';
import { dhanAtmStrike } from './dhanOptionContractUtils';

export type DhanOptionSide = 'CE' | 'PE';

export function buildDhanOptionContractPlan(input: {
  spotCandles: Candle[]; contracts: DhanOptionContract[]; cycle: 'WEEKLY'|'MONTHLY';
  optionTypes: DhanOptionSide[]; offsets: number[]; strikeInterval: number; expiryStep?: 0|1; symbol?: string;
}) {
  const { spotCandles, contracts, cycle, optionTypes, offsets, strikeInterval } = input;
  const expiryStep=input.expiryStep??0;
  const contractByKey = new Map(contracts.map(contract => [`${contract.expiryDate}|${contract.optionType}|${contract.strike}`, contract]));
  const planned = new Map<string, DhanOptionContract>();
  const resolvedSeries = new Set<string>();
  const missingContracts = new Set<string>();
  for (const spot of spotCandles) {
    const date = spot.time.slice(0, 10);
    const expiryDate = expiryForSession(date, cycle, contracts,expiryStep,input.symbol);
    if (!expiryDate) {
      for (const side of optionTypes) for (const offset of offsets) missingContracts.add(`${date}|${side}|${offset}`);
      continue;
    }
    const atm = dhanAtmStrike(spot.close,strikeInterval);
    for (const side of optionTypes) for (const offset of offsets) {
      const strike = Number((atm + offset * strikeInterval).toFixed(6));
      const series = `${side}|${offset}`;
      const contract = contractByKey.get(`${expiryDate}|${side}|${strike}`);
      if (!contract) missingContracts.add(`${date}|${side}|${offset}`);
      else { planned.set(contract.securityId, contract); resolvedSeries.add(series); }
    }
  }
  return { contracts: [...planned.values()], resolvedSeries: [...resolvedSeries], missingContracts: [...missingContracts] };
}

export function buildDhanOptionRows(input: {
  candles: Candle[]; contract: DhanOptionContract; spotByTimestamp: Map<number, number>;
  strikeInterval: number; offsets: number[]; interval: string; jobId: string;
  dataSource: DhanHistoricalOptionRow['dataSource'];
  cycle?: 'WEEKLY'|'MONTHLY'; contracts?: DhanOptionContract[]; expiryStep?: 0|1;
}): DhanHistoricalOptionRow[] {
  const { candles, contract, spotByTimestamp, strikeInterval, offsets, interval, jobId, dataSource, cycle, contracts = [] } = input;
  const expiryStep=input.expiryStep??0;
  const allowed = new Set(offsets);
  const rows: DhanHistoricalOptionRow[] = [];
  for (const candle of candles) {
    if (cycle && expiryForSession(candle.time.slice(0, 10), cycle, contracts,expiryStep,contract.underlying) !== contract.expiryDate) continue;
    // Dhan's rolling response provides strike and spot as one aligned record.
    // Prefer that spot: the separately cached index candle can differ at ATM
    // boundaries and would then assign this option bar to the adjacent offset.
    const spot = candle.underlyingSpot ?? spotByTimestamp.get(candle.timestamp);
    if (!Number.isFinite(spot) || Number(spot) <= 0) continue;
    const atm = dhanAtmStrike(Number(spot),strikeInterval);
    const rawOffset = (contract.strike - atm) / strikeInterval;
    const offset = Math.round(rawOffset);
    if (Math.abs(rawOffset - offset) > 1e-5 || !allowed.has(offset)) continue;
    rows.push({
      underlying: contract.underlying, securityId: contract.securityId, expiryDate: contract.expiryDate,
      optionType: contract.optionType, strike: contract.strike, atmOffset: offset, expiryStep, expiryCycle:cycle||'UNKNOWN',
      timestamp: candle.timestamp, time: candle.time, interval, open: candle.open, high: candle.high,
      low: candle.low, close: candle.close, volume: candle.volume, underlyingSpot: Number(spot), dataSource, downloadJobId: jobId,
      ...(Number.isFinite(candle.iv) && (candle.iv || 0) > 0 ? { impliedVolatilityPercent: candle.iv } : {}),
    });
  }
  return rows;
}

/** Map Dhan's rolling response and attach expiry only when a verified effective-dated NSE rule resolves it. */
export function buildDhanRollingOptionRows(input: {
  candles: Candle[]; underlying: string; optionType: DhanOptionSide; requestedOffset: number;
  spotByTimestamp: Map<number, number>; strikeInterval: number; interval: string; jobId: string;
  cycle: 'WEEKLY'|'MONTHLY'; contracts?: DhanOptionContract[]; expiryStep?: 0|1;
  expiryForTimestamp?: (timestamp:number)=>{expiryDate:string;source:string;providerCycle?:'WEEKLY'|'MONTHLY';providerExpiryCode?:1|2|3}|null;
}): DhanHistoricalOptionRow[] {
  return buildDhanRollingOptionRowsWithDiagnostics(input).rows;
}

export function buildDhanRollingOptionRowsWithDiagnostics(input: {
  candles: Candle[]; underlying: string; optionType: DhanOptionSide; requestedOffset: number;
  spotByTimestamp: Map<number, number>; strikeInterval: number; interval: string; jobId: string;
  cycle: 'WEEKLY'|'MONTHLY'; contracts?: DhanOptionContract[]; expiryStep?: 0|1;
  expiryForTimestamp?: (timestamp:number)=>{expiryDate:string;source:string;providerCycle?:'WEEKLY'|'MONTHLY';providerExpiryCode?:1|2|3}|null;
}): {
  rows: DhanHistoricalOptionRow[];
  inputCandles: number;
  missingSpot: number;
  invalidStrike: number;
  offsetMismatch: number;
} {
  const { candles, underlying, optionType, requestedOffset, spotByTimestamp, strikeInterval, interval, jobId, cycle } = input;
  const expiryStep=input.expiryStep??0;
  let missingSpot=0,invalidStrike=0,offsetMismatch=0;
  const rows=candles.flatMap(candle => {
    const spot = candle.underlyingSpot ?? spotByTimestamp.get(candle.timestamp);
    const strike = Number(candle.strike);
    if (!Number.isFinite(spot) || Number(spot) <= 0) { missingSpot++; return []; }
    if (!Number.isFinite(strike) || strike <= 0) { invalidStrike++; return []; }
    const atm = dhanAtmStrike(Number(spot),strikeInterval);
    const rawOffset = (strike - atm) / strikeInterval;
    const atmOffset = Math.round(rawOffset);
    if (Math.abs(rawOffset - atmOffset) > 1e-5 || atmOffset !== requestedOffset) { offsetMismatch++; return []; }
    const expiryResolution=input.expiryForTimestamp?.(candle.timestamp)||null;
    return [{
      underlying, securityId: '', expiryDate: expiryResolution?.expiryDate||`ROLLING_${cycle}_${expiryStep}`,
      optionType, strike, atmOffset, expiryStep, expiryCycle:cycle, timestamp:candle.timestamp, time:candle.time, interval,
      open:candle.open, high:candle.high, low:candle.low, close:candle.close, volume:candle.volume,
      underlyingSpot:Number(spot), dataSource:'dhan-rolling', downloadJobId:jobId,
      ...(Number.isFinite(candle.iv) && (candle.iv || 0) > 0 ? { impliedVolatilityPercent: candle.iv } : {}),
      providerContractId:expiryResolution?.evidenceLevel==='exchange-calendar-inference'
        ? `DHAN_ROLLING_CONTRACT_V1:${expiryResolution.source}:PROVIDER_${expiryResolution.providerCycle||cycle}_${expiryResolution.providerExpiryCode||'UNKNOWN'}:${cycle}:${expiryStep}:${optionType}:${requestedOffset}`
        : `DHAN_ROLLING:${cycle}:${expiryStep}:${optionType}:${requestedOffset}`,
    } satisfies DhanHistoricalOptionRow];
  });
  return {rows,inputCandles:candles.length,missingSpot,invalidStrike,offsetMismatch};
}

export function formatDhanOptionTxtRow(row: Pick<DhanHistoricalOptionRow, 'optionType'|'strike'|'time'|'open'|'high'|'low'|'close'|'volume'>) {
  const [date, time] = row.time.split(' ');
  if (!date || !time) throw new Error(`Invalid IST candle time: ${row.time}`);
  const formattedDate = date.replaceAll('-', '/');
  return `${row.optionType} ${row.strike},${formattedDate},${time.slice(0, 5)},${row.open},${row.high},${row.low},${row.close},${row.volume}`;
}

