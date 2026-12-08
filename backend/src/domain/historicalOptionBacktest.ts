import type { Candle } from '../types/trading';
import { calculateBlackScholes } from './blackScholes';
import { dhanAtmStrike } from './dhanOptionContractUtils';
import { isVerifiedDhanRollingContractIdentity } from './historicalIndexExpiryCalendar';

export type StoredOptionBacktestRow={underlying?:string;time:string;timestamp:number;strike:number;expiryDate:string;optionType:string;atmOffset:number;expiryStep?:number;expiryCycle?:'WEEKLY'|'MONTHLY'|'UNKNOWN';
  open:number;high:number;low:number;close:number;volume:number;impliedVolatilityPercent?:number;dataSource:string;providerContractId?:string;underlyingSpot:number};

function verifiedRollingRow(row:StoredOptionBacktestRow,strikeInterval:number):boolean{
  const expectedStrike=dhanAtmStrike(row.underlyingSpot,strikeInterval)+row.atmOffset*strikeInterval;
  return row.dataSource==='dhan-rolling'&&Boolean(row.underlying)&&(row.expiryCycle==='WEEKLY'||row.expiryCycle==='MONTHLY')&&
    Number.isFinite(expectedStrike)&&row.strike===expectedStrike&&
    (row.optionType==='CE'||row.optionType==='PE')&&isVerifiedDhanRollingContractIdentity({sessionDate:row.time.slice(0,10),symbol:row.underlying!,
      cycle:row.expiryCycle,expiryStep:(row.expiryStep??0) as 0|1,optionType:row.optionType,atmOffset:row.atmOffset,
      expiryDate:row.expiryDate,providerContractId:row.providerContractId});
}

/** Return the exact expected timestamps absent from a stored/provider candle set. */
export function findMissingExpectedTimestamps(expectedTimestamps:readonly number[],actualTimestamps:Iterable<number>):number[]{
  const present=new Set(actualTimestamps);
  return [...new Set(expectedTimestamps)].filter(timestamp=>!present.has(timestamp)).sort((a,b)=>a-b);
}

/** Return expected session candles absent from storage, retaining their canonical IST display time. */
export function findMissingExpectedCandles(expectedCandles:readonly {time:string;timestamp:number}[],actualTimestamps:Iterable<number>):Array<{time:string;timestamp:number}>{
  const missing=new Set(findMissingExpectedTimestamps(expectedCandles.map(candle=>candle.timestamp),actualTimestamps));
  return expectedCandles.filter(candle=>missing.has(candle.timestamp)).sort((a,b)=>a.timestamp-b.timestamp);
}

/** Resolve an old session's rolling expiry from actual stored contract rows when the current master no longer lists it. */
export function expiryForStoredSession(date:string,cycle:'WEEKLY'|'MONTHLY',expiryStep:0|1,rows:StoredOptionBacktestRow[]):string|null{
  const expiries=[...new Set(rows.filter(row=>row.time.slice(0,10)===date&&row.expiryCycle===cycle&&(row.expiryStep??0)===expiryStep&&/^\d{4}-\d{2}-\d{2}$/.test(row.expiryDate))
    .map(row=>row.expiryDate))].sort();
  return expiries.length===1?expiries[0]:null;
}

/** Keep only candles whose contract identity can be verified against the strategy at that timestamp. */
export function filterVerifiedOptionContractCandles(input:{candles:Candle[];expectedStrikeAt:(timestamp:number)=>number|null;
  expectedExpiryAt:(timestamp:number)=>string|null;rollingExpiryMarker?:string}){
  return input.candles.filter(candle=>{
    if(!Number.isFinite(candle.strike)||!candle.strike||!candle.expiryDate)return false;
    const expectedStrike=input.expectedStrikeAt(candle.timestamp);
    const expectedExpiry=input.expectedExpiryAt(candle.timestamp);
    if(expectedStrike===null||candle.strike!==expectedStrike||expectedExpiry===null||candle.expiryDate!==expectedExpiry||candle.expiryDate.startsWith('ROLLING_'))return false;
    if(candle.contractSymbol?.startsWith('DHAN_ROLLING_CONTRACT_V1:')){
      return Boolean(candle.underlying&&(candle.expiryCycle==='WEEKLY'||candle.expiryCycle==='MONTHLY')&&
        (candle.optionType==='CE'||candle.optionType==='PE')&&Number.isInteger(candle.atmOffset)&&
        isVerifiedDhanRollingContractIdentity({sessionDate:candle.time.slice(0,10),symbol:candle.underlying,cycle:candle.expiryCycle,
          expiryStep:(candle.expiryStep??0) as 0|1,optionType:candle.optionType,atmOffset:candle.atmOffset!,expiryDate:candle.expiryDate,
          providerContractId:candle.contractSymbol}));
    }
    return !candle.contractSymbol?.startsWith('DHAN_ROLLING');
  });
}

export function selectStoredOptionCandlesForLeg(input:{rows:StoredOptionBacktestRow[];spotCandles:Candle[];strikeInterval:number;offset:number;exactStrike?:number;
  optionType:'CE'|'PE';expectedExpiryAt:(timestamp:number)=>string|null;expiryCycle?:'WEEKLY'|'MONTHLY';expiryStep?:0|1;rollingExpiryMarker?:string;
  selection?:{type:'PREMIUM_CLOSEST';targetPremium:number}|{type:'DELTA_CLOSEST';targetDelta:number}}){
  const spotByTimestamp=new Map(input.spotCandles.map(candle=>[candle.timestamp,candle.close]));
  const grouped=new Map<number,StoredOptionBacktestRow[]>();
  for(const row of input.rows){const list=grouped.get(row.timestamp)||[];list.push(row);grouped.set(row.timestamp,list);}
  const candles:Candle[]=[];
  for(const [timestamp,rows] of grouped){
    const spot=spotByTimestamp.get(timestamp);
    const spotPrice=spot??rows.find(row=>Number.isFinite(row.underlyingSpot)&&row.underlyingSpot>0)?.underlyingSpot;
    if(input.exactStrike===undefined&&!input.selection&&spot===undefined)continue;
    if(input.exactStrike!==undefined&&(!Number.isFinite(input.exactStrike)||input.exactStrike<=0))continue;
    const atm=spot===undefined?0:dhanAtmStrike(spot,input.strikeInterval);
    const expectedExpiry=input.expectedExpiryAt(timestamp);
    const candidates=rows.filter(row=>row.optionType===input.optionType&&(input.selection||input.exactStrike!==undefined||
      (row.dataSource==='dhan-rolling'?row.atmOffset===input.offset:row.strike===Number((atm+input.offset*input.strikeInterval).toFixed(6))))&&
      (input.exactStrike===undefined||row.strike===input.exactStrike)&&(row.expiryStep??0)===(input.expiryStep??0)&&
      (row.dataSource!=='dhan-rolling'||verifiedRollingRow(row,input.strikeInterval))&&
      (!input.expiryCycle||row.expiryCycle===input.expiryCycle)&&row.expiryCycle!=='UNKNOWN'&&
      !row.expiryDate.startsWith('ROLLING_')&&expectedExpiry!==null&&row.expiryDate===expectedExpiry);
    if(!candidates.length)continue;
    const ranked = candidates.flatMap((row) => {
      if (!input.selection) return [{ row, score: 0 }];
      if (input.selection.type === 'PREMIUM_CLOSEST') return [{ row, score: Math.abs(row.close - input.selection.targetPremium) }];
      const ivPercent = row.impliedVolatilityPercent;
      if (!Number.isFinite(ivPercent) || (ivPercent || 0) <= 0 || !Number.isFinite(spotPrice) || !expectedExpiry) return [];
      const expiryTimestamp = Date.parse(`${expectedExpiry}T15:30:00+05:30`);
      if (!Number.isFinite(expiryTimestamp) || expiryTimestamp <= timestamp) return [];
      const timeToExpiryYears = (expiryTimestamp - timestamp) / (365 * 24 * 60 * 60 * 1000);
      const delta = calculateBlackScholes(spotPrice!, row.strike, timeToExpiryYears, ivPercent! / 100, 0.065, input.optionType).delta;
      return [{ row, score: Math.abs(delta - input.selection.targetDelta) }];
    });
    ranked.sort((a, b) => a.score - b.score || Math.abs(a.row.strike - (spotPrice ?? a.row.strike)) - Math.abs(b.row.strike - (spotPrice ?? b.row.strike)) || a.row.strike - b.row.strike);
    if (!ranked.length || (ranked.length > 1 && Math.abs(ranked[0].score - ranked[1].score) < 1e-12 &&
      Math.abs(ranked[0].row.strike - (spotPrice ?? ranked[0].row.strike)) === Math.abs(ranked[1].row.strike - (spotPrice ?? ranked[1].row.strike)) &&
      ranked[0].row.strike === ranked[1].row.strike)) continue;
    const row=ranked[0].row;
    candles.push({time:row.time,timestamp,open:row.open,high:row.high,low:row.low,close:row.close,volume:row.volume,
      strike:row.strike,expiryDate:row.expiryDate,underlyingSpot:row.underlyingSpot,
      ...(row.underlying?{underlying:row.underlying}:{}),optionType:row.optionType as 'CE'|'PE',atmOffset:row.atmOffset,
      ...(row.expiryCycle?{expiryCycle:row.expiryCycle}:{}),expiryStep:(row.expiryStep??0) as 0|1,dataSource:row.dataSource,
      ...(Number.isFinite(row.impliedVolatilityPercent)?{iv:row.impliedVolatilityPercent}:{}),
      contractSymbol:row.providerContractId||`${row.expiryDate} ${row.optionType} ${row.strike}`});
  }
  return candles.sort((a,b)=>a.timestamp-b.timestamp);
}
