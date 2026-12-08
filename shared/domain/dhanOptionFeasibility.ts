import { DhanOptionContract } from './dhanHistoricalOptionStore';
import { resolveNseIndexOptionExpiry } from './historicalIndexExpiryCalendar';
import { dhanAtmStrike } from './dhanOptionContractUtils';

export type RetrievalMode = 'INDIVIDUAL_CONTRACT' | 'ROLLING_API' | 'HYBRID';
export type DhanOptionSide = 'CE'|'PE';
export const DHAN_INDEX_OPTION_SYMBOLS = ['NIFTY','BANKNIFTY','FINNIFTY','MIDCPNIFTY','SENSEX'] as const;

// NSE/FAOP/64506 discontinued these weekly series after their listed last expiries.
const NSE_LAST_WEEKLY_INDEX_OPTION_EXPIRY:Readonly<Record<string,string>>={
  BANKNIFTY:'2024-11-13',FINNIFTY:'2024-11-19',MIDCPNIFTY:'2024-11-18',
};

/** NSE discontinued weekly index options for these symbols after their final published expiry dates. */
export function indexOptionCycleUnavailableReason(symbolInput:string,cycle:'WEEKLY'|'MONTHLY',date:string):string|null{
  if(cycle!=='WEEKLY')return null;
  const symbol=symbolInput.trim().toUpperCase();
  const finalExpiry=NSE_LAST_WEEKLY_INDEX_OPTION_EXPIRY[symbol];
  if(!finalExpiry||date<=finalExpiry)return null;
  return `NSE weekly ${symbol} options were discontinued after the final expiry on ${finalExpiry}. Select monthly expiry for later dates.`;
}

type ExpiryCalendar = { W: string[]; M: string[] };
const expiryCalendarCache = new WeakMap<DhanOptionContract[], ExpiryCalendar>();

function getExpiryCalendar(contracts: DhanOptionContract[]): ExpiryCalendar {
  const cached = expiryCalendarCache.get(contracts);
  if (cached) return cached;
  const weekly = new Set<string>();
  const monthly = new Set<string>();
  for (const contract of contracts) {
    (contract.expiryFlag === 'W' ? weekly : monthly).add(contract.expiryDate);
  }
  const calendar = { W: [...weekly].sort(), M: [...monthly].sort() };
  expiryCalendarCache.set(contracts, calendar);
  return calendar;
}

export function isSupportedDhanIndexOptionSymbol(symbol: string): boolean {
  return (DHAN_INDEX_OPTION_SYMBOLS as readonly string[]).includes(symbol.trim().toUpperCase());
}

export function expiryForSession(date: string, cycle: 'WEEKLY' | 'MONTHLY', contracts: DhanOptionContract[], expiryStep = 0, symbolInput?: string): string | null {
  if(symbolInput){
    const historical=resolveNseIndexOptionExpiry(date,symbolInput,cycle,expiryStep as 0|1);
    if(historical)return historical.expiryDate;
  }
  const flag = cycle === 'WEEKLY' ? 'W' : 'M';
  const dates = getExpiryCalendar(contracts)[flag];
  // NIFTY may skip a weekly listing when it coincides with the monthly expiry
  // or an exchange holiday. The nearest valid weekly expiry can therefore be
  // more than seven calendar days away. Keep this bounded so current contracts
  // are never incorrectly applied to old historical sessions.
  const lookAheadDays = cycle === 'WEEKLY' ? 16 + expiryStep * 7 : 40 + expiryStep * 35;
  const maxExpiry = new Date(Date.parse(`${date}T00:00:00Z`) + lookAheadDays * 86400000).toISOString().slice(0, 10);
  let low = 0;
  let high = dates.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (dates[middle] < date) low = middle + 1;
    else high = middle;
  }
  const nearby: string[] = [];
  for (let index = low; index < dates.length && dates[index] <= maxExpiry; index++) nearby.push(dates[index]);
  if (cycle === 'WEEKLY') return nearby[expiryStep] || null;
  const month = date.slice(0,7);
  const monthGroups = [...new Set(nearby.map(expiry => expiry.slice(0,7)))];
  const selectedMonth = monthGroups[expiryStep];
  if (!selectedMonth) return null;
  const selectedMonthExpiries = nearby.filter(expiry => expiry.slice(0,7) === selectedMonth);
  return selectedMonth === month ? selectedMonthExpiries.at(-1) || null : selectedMonthExpiries[0] || null;
}

type StoredCoverage = { optionType: DhanOptionSide; atmOffset: number; bars: number };
type RequestEstimate = { spotRequests?: number; rollingRequests?: number; individualRequests?: number; fyersRequests?: number;
  fyersHistoryRequests?: number; fyersDailyLimit?: number; fyersRequestsUsedToday?: number; fyersQuotaResetInMs?: number;
  cachedRequests?: number; secondsPerRequest?: number; fyersSecondsPerRequest?: number };

function istDate() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

export function dhanFiveYearApiStart(today = istDate()) {
  const cutoff = new Date(`${today}T00:00:00Z`);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 5);
  return cutoff.toISOString().slice(0, 10);
}

export function buildDhanOptionFeasibility(input: {
  symbol: string; startDate: string; endDate: string; interval: string; cycle: 'WEEKLY' | 'MONTHLY'; expiryStep?: 0 | 1;
  mode: RetrievalMode; offsets: number[]; optionTypes: DhanOptionSide[]; strikeInterval: number | null;
  spotByTime: Map<string,number>; contracts: DhanOptionContract[]; authStatus: number | null;
  rollingProbeStatus: number | null; activeContractProbeStatus: number | null; expiredContractProbeStatus: number | null;
  rollingProbeCandles?: number; activeContractProbeCandles?: number; expiredContractProbeCandles?: number;
  fyersConfigured?: boolean; fyersProbeCandles?: number; storedCoverage?: StoredCoverage[]; estimate?: RequestEstimate; today?: string;
}) {
  const { symbol,startDate,endDate,interval,cycle,mode,offsets,optionTypes,strikeInterval,spotByTime,contracts } = input;
  const expiryStep = input.expiryStep ?? 0;
  const today = input.today || istDate();
  const apiRangeStart = dhanFiveYearApiStart(today);
  const spotBars = [...spotByTime.entries()]
    .filter(([time, spot]) => time.slice(0,10) >= startDate && time.slice(0,10) <= endDate && Number.isFinite(spot) && spot > 0)
    .sort(([a],[b]) => a.localeCompare(b));
  const sessions = [...new Set(spotBars.map(([time]) => time.slice(0,10)))].sort();
  const cycleUnavailableDates=sessions.filter(date=>indexOptionCycleUnavailableReason(symbol,cycle,date)!==null);
  const cycleUnavailableSet=new Set(cycleUnavailableDates);
  const eligibleSpotBars=spotBars.filter(([time])=>!cycleUnavailableSet.has(time.slice(0,10)));
  const eligibleSessions=sessions.filter(date=>!cycleUnavailableSet.has(date));
  const contractIndex = new Map(contracts.map(contract => [`${contract.expiryDate}|${contract.optionType}|${contract.strike}`,contract]));
  const requestedSides: DhanOptionSide[] = ['CE','PE'];
  const selectedSides = new Set(optionTypes);
  const offsetsAll = [...new Set(offsets)].sort((a,b) => a-b);
  const activeProbeVerified = input.activeContractProbeStatus === 200 && (input.activeContractProbeCandles || 0) > 0;
  const rollingProbeVerified = input.rollingProbeStatus === 200 && (input.rollingProbeCandles || 0) > 0;
  const dateRequirements = new Map<string, Set<number>>();
  for (const [time, spot] of spotBars) {
    const date = time.slice(0,10);
    const atms = dateRequirements.get(date) || new Set<number>();
    if (strikeInterval) atms.add(dhanAtmStrike(spot,strikeInterval));
    dateRequirements.set(date, atms);
  }

  const seriesBySide = Object.fromEntries(requestedSides.map(optionType => {
    const series = offsetsAll.map(offset => {
      let expectedMappings = 0;
      let mappedMappings = 0;
      let downloadMappings = 0;
      let mappedSessions = 0;
      let supportedSessions = 0;
      const missingSessions = new Set<string>();
      for (const date of sessions) {
        if(cycleUnavailableSet.has(date))continue;
        const expiry = expiryForSession(date,cycle,contracts,expiryStep,symbol);
        const atms = dateRequirements.get(date) || new Set<number>();
        if (!atms.size) continue;
        let dateMapped = true;
        let dateSupported = true;
        for (const atm of atms) {
          expectedMappings++;
          const strike = Number((atm + offset * (strikeInterval || 0)).toFixed(6));
          const contract = expiry ? contractIndex.get(`${expiry}|${optionType}|${strike}`) : null;
          const exists = Boolean(contract);
          if (exists) mappedMappings++; else dateMapped = false;
          const insideRollingWindow = date >= apiRangeStart;
          const individualStateSupported = exists && Boolean(contract && contract.expiryDate >= today) && activeProbeVerified;
          // The rolling endpoint resolves expired contracts from underlying,
          // expiry cycle, and ATM offset. It does not accept an option Security
          // ID, so historical master rows are not a prerequisite for this source.
          const rollingStateSupported = Boolean(expiry) && insideRollingWindow && Math.abs(offset) <= 10 && rollingProbeVerified;
          const fyersExpiredStateSupported = mode === 'HYBRID' && input.fyersConfigured === true && date >= '2018-10-10' && date < today &&
            Math.abs(offset) >= 11 && Math.abs(offset) <= 20;
          const sourceSupported = mode === 'ROLLING_API' ? rollingStateSupported
            : mode === 'INDIVIDUAL_CONTRACT' ? individualStateSupported
              : rollingStateSupported || individualStateSupported || fyersExpiredStateSupported;
          if (sourceSupported) downloadMappings++; else dateSupported = false;
        }
        if (dateMapped) mappedSessions++; else missingSessions.add(date);
        if (dateSupported) supportedSessions++; 
      }
      const status = downloadMappings === 0 ? 'unavailable'
        : downloadMappings === expectedMappings ? 'full' : 'partial';
      const mappingStatus = mappedMappings === 0 ? 'unavailable'
        : mappedMappings === expectedMappings ? 'full' : 'partial';
      const sourceWithinRange = mode === 'INDIVIDUAL_CONTRACT'
        ? expectedMappings > 0 && activeProbeVerified
        : mode === 'ROLLING_API'
          ? Math.abs(offset) <= 10 && rollingProbeVerified
          : Math.abs(offset) <= 10 && rollingProbeVerified || Math.abs(offset) > 10 &&
            (activeProbeVerified || mode === 'HYBRID' && input.fyersConfigured === true);
      const supported = downloadMappings > 0 && sourceWithinRange;
      return { offset, status: supported ? status : 'unavailable', mappingStatus, expectedMappings, mappedMappings, downloadMappings,
        mappedSessions, supportedSessions, missingSessionCount: missingSessions.size,
        selected: selectedSides.has(optionType), sourceEligible: supported };
    });
    return [optionType, {
      requested: offsetsAll.length, selected: selectedSides.has(optionType),
      fullyCovered: series.filter(item => item.status === 'full').length,
      partiallyCovered: series.filter(item => item.status === 'partial').length,
      unavailable: series.filter(item => item.status === 'unavailable').length,
      masterFullyMapped: series.filter(item => item.mappingStatus === 'full').length,
      masterPartiallyMapped: series.filter(item => item.mappingStatus === 'partial').length,
      masterUnavailable: series.filter(item => item.mappingStatus === 'unavailable').length,
      series,
    }];
  })) as Record<DhanOptionSide, { requested:number; selected:boolean; fullyCovered:number; partiallyCovered:number; unavailable:number;
    masterFullyMapped:number; masterPartiallyMapped:number; masterUnavailable:number; series:Array<any> }>;

  const allSeries = requestedSides.flatMap(side => seriesBySide[side].series.map(item => ({ side, ...item })));
  const selectedSeries = allSeries.filter(item => selectedSides.has(item.side));
  const seriesUniverse = requestedSides.length * offsetsAll.length;
  const selectedSeriesCount = optionTypes.length * offsetsAll.length;
  const supportedSelectedSeries = selectedSeries.filter(item => item.sourceEligible).length;
  const supportedDates = new Set(eligibleSessions.filter(date => date >= apiRangeStart));
  const rollOffsets = offsetsAll.filter(offset => Math.abs(offset) <= 10);
  const supportedRollingCalls = input.estimate?.rollingRequests ?? 0;
  const supportedIndividualCalls = input.estimate?.individualRequests ?? 0;
  const supportedFyersCalls = input.estimate?.fyersRequests ?? 0;
  const fyersHistoryRequests = input.estimate?.fyersHistoryRequests ?? supportedFyersCalls;
  const fyersDailyLimit = input.estimate?.fyersDailyLimit ?? 10;
  const fyersRequestsUsedToday = input.estimate?.fyersRequestsUsedToday ?? 0;
  const fyersDailyRemaining = fyersDailyLimit > 0 ? Math.max(0,fyersDailyLimit-fyersRequestsUsedToday) : Number.POSITIVE_INFINITY;
  const cachedCalls = input.estimate?.cachedRequests ?? 0;
  const spotRequests = input.estimate?.spotRequests ?? 0;
  const expectedRequests = spotRequests + supportedRollingCalls + supportedIndividualCalls + supportedFyersCalls;
  const secondsPerRequest = input.estimate?.secondsPerRequest ?? 0.3;
  const fyersSecondsPerRequest = input.estimate?.fyersSecondsPerRequest ?? 1.3;
  const fyersQuotaDays = fyersDailyLimit > 0
    ? Math.ceil(Math.max(0,fyersHistoryRequests-fyersDailyRemaining)/fyersDailyLimit) : 0;
  const fyersQuotaWaitMs = fyersQuotaDays > 0
    ? Math.max(0,input.estimate?.fyersQuotaResetInMs ?? 0) + Math.max(0,fyersQuotaDays-1)*86400000 : 0;

  const selectedDate = sessions[0] || null;
  const selectedDateBar = selectedDate ? spotBars.find(([time]) => time.slice(0,10) === selectedDate) : null;
  const selectedAtm = selectedDateBar && strikeInterval
    ? dhanAtmStrike(selectedDateBar[1],strikeInterval) : null;
  const selectedExpiry = selectedDate ? expiryForSession(selectedDate,cycle,contracts,expiryStep,symbol) : null;
  const selectedRequirements = selectedDate && selectedAtm && strikeInterval
    ? requestedSides.flatMap(optionType => offsetsAll.map(offset => {
      const strike = Number((selectedAtm + offset * strikeInterval).toFixed(6));
      const contract = selectedExpiry ? contractIndex.get(`${selectedExpiry}|${optionType}|${strike}`) : null;
      return { date:selectedDate, expiryDate:selectedExpiry, optionType, offset, strike,
        securityId:contract?.securityId || null, tradingSymbol:contract?.tradingSymbol || null,
        mappingStatus:contract ? 'exact match' : 'missing',
        reason:contract ? null : !selectedExpiry
          ? `No ${cycle.toLowerCase()} expiry matching this historical session exists in the available instrument-master snapshots.`
          : `No exact ${selectedExpiry} ${optionType} ${strike} contract exists in the available instrument-master snapshots.` };
    })) : [];
  const storedBySeries = new Map((input.storedCoverage || []).map(row => [`${row.optionType}|${row.atmOffset}`,row.bars]));
  const spotAlignedExpectedBars = eligibleSpotBars.length * seriesUniverse;
  const actualCandleBars = [...storedBySeries.values()].reduce((sum,bars) => sum + bars,0);
  const selectedStoredBars = selectedSeries.reduce((sum,item)=>sum+(storedBySeries.get(`${item.side}|${item.offset}`)||0),0);
  const missingCandleBars = Math.max(0,spotAlignedExpectedBars - actualCandleBars);
  const candleCoverage = {
    actualBars: actualCandleBars, expectedSpotAlignedBars: spotAlignedExpectedBars, missingBars: missingCandleBars,
    percent: spotAlignedExpectedBars ? Number((Math.min(actualCandleBars,spotAlignedExpectedBars) * 100 / spotAlignedExpectedBars).toFixed(2)) : 0,
    basis: 'Stored option rows compared with matching NIFTY spot timestamps; no-trade option minutes can be naturally absent.',
    bySide: Object.fromEntries(requestedSides.map(side => {
      const bars = offsetsAll.reduce((sum,offset) => sum + (storedBySeries.get(`${side}|${offset}`) || 0),0);
      const expected = eligibleSpotBars.length * offsetsAll.length;
      return [side,{actualBars:bars,expectedSpotAlignedBars:expected,missingBars:Math.max(0,expected-bars),percent:expected?Number((Math.min(bars,expected)*100/expected).toFixed(2)):0}];
    })),
    bySeries: requestedSides.flatMap(side=>offsetsAll.map(offset=>{
      const bars=storedBySeries.get(`${side}|${offset}`)||0,expected=spotBars.length;
      return {optionType:side,offset,actualBars:bars,expectedSpotAlignedBars:expected,missingBars:Math.max(0,expected-bars),
        percent:expected?Number((Math.min(bars,expected)*100/expected).toFixed(2)):0};
    })),
  };
  const coverageBands = Object.fromEntries((['inner','outer'] as const).map(band=>{
    const bandOffsets=offsetsAll.filter(offset=>band==='inner'?Math.abs(offset)<=10:Math.abs(offset)>=11&&Math.abs(offset)<=20);
    const bySide=Object.fromEntries(requestedSides.map(side=>{
      const items=seriesBySide[side].series.filter(item=>bandOffsets.includes(item.offset));
      const actualBars=bandOffsets.reduce((sum,offset)=>sum+(storedBySeries.get(`${side}|${offset}`)||0),0);
      const expectedBars=eligibleSpotBars.length*bandOffsets.length;
      return [side,{series:items.length,sourceFull:items.filter(item=>item.status==='full').length,
        sourcePartial:items.filter(item=>item.status==='partial').length,sourceUnavailable:items.filter(item=>item.status==='unavailable').length,
        actualBars,expectedSpotAlignedBars:expectedBars,missingBars:Math.max(0,expectedBars-actualBars),
        percent:expectedBars?Number((Math.min(actualBars,expectedBars)*100/expectedBars).toFixed(2)):0}];
    }));
    const actualBars=Object.values(bySide).reduce((sum:any,row:any)=>sum+row.actualBars,0);
    const expectedSpotAlignedBars=Object.values(bySide).reduce((sum:any,row:any)=>sum+row.expectedSpotAlignedBars,0);
    return [band,{offsets:bandOffsets,bySide,actualBars,expectedSpotAlignedBars,missingBars:Math.max(0,expectedSpotAlignedBars-actualBars),
      percent:expectedSpotAlignedBars?Number((Math.min(actualBars,expectedSpotAlignedBars)*100/expectedSpotAlignedBars).toFixed(2)):0}];
  }));

  const supportedSelectedSession = selectedSeries.some(item => item.sourceEligible && item.downloadMappings > 0);
  const canDownload = input.authStatus === 200 && spotBars.length > 0 && strikeInterval != null && supportedSelectedSession &&
    (expectedRequests > 0 || selectedStoredBars > 0);
  const fullSelectedCoverage = selectedSeries.length > 0 && selectedSeries.every(item => item.status === 'full');
  const selectedOuterFyersDates = mode === 'HYBRID' && input.fyersConfigured === true &&
    selectedSeries.some(item => Math.abs(item.offset) >= 11 && Math.abs(item.offset) <= 20) &&
    sessions.some(date => date >= '2018-10-10' && date < today);
  const partial = !fullSelectedCoverage || sessions.some(date => date < apiRangeStart) || selectedSeries.some(item => item.status !== 'full') || selectedOuterFyersDates || cycleUnavailableDates.length>0;
  const archivedExpiredIds = contracts.filter(contract => contract.expiryDate < today).length;
  const expiries = [...new Set(contracts.map(contract => contract.expiryDate))].sort();
  const warnings: string[] = [];
  if (!spotBars.length) warnings.push('No cached NIFTY spot candles overlap this date range. The ATM strike cannot be calculated.');
  if (!strikeInterval) warnings.push('The instrument master has no valid strike ladder for this expiry cycle.');
  if (!contracts.length) warnings.push('No valid NIFTY index-option contracts were parsed from the current or archived instrument masters.');
  if (!activeProbeVerified && mode !== 'ROLLING_API') warnings.push('The active individual-contract probe did not return OHLCV candles; HTTP 200 alone is not a verified source.');
  if (!rollingProbeVerified && mode !== 'INDIVIDUAL_CONTRACT') warnings.push('The rolling-options probe did not return OHLCV candles; HTTP 200 alone is not a verified source.');
  if (archivedExpiredIds === 0) warnings.push('The available instrument-master snapshots contain no expired NIFTY contract Security IDs; exact historical expiry/strike mapping cannot be reconstructed from this master.');
  if (startDate < apiRangeStart) warnings.push(`Dhan minute history starts at ${apiRangeStart}; earlier requested sessions are outside the five-year API window.`);
  if(cycleUnavailableDates.length){
    const reason=indexOptionCycleUnavailableReason(symbol,cycle,cycleUnavailableDates[0]);
    warnings.push(`${cycleUnavailableDates.length} selected session(s) have no listed ${symbol} ${cycle.toLowerCase()} expiry. ${reason||'Those dates are excluded from download planning.'}`);
  }
  if (mode !== 'ROLLING_API' && offsetsAll.some(offset => Math.abs(offset) > 10)) warnings.push('Individual contract IDs can extend coverage outside ATM ±10 only while those contracts are active. Expired contracts outside ATM ±10 have no Dhan rolling endpoint fallback.');
  if (mode==='HYBRID'&&offsetsAll.some(offset=>Math.abs(offset)>=11&&Math.abs(offset)<=20)&&input.fyersConfigured!==true&&sessions.some(date=>date>='2018-10-10'&&date<today)) {
    warnings.push('FYERS is not configured. Expired ATM ±11–20 history is unavailable; Dhan individual IDs cover only eligible active contracts.');
  }
  if (mode==='HYBRID'&&input.fyersConfigured===true&&offsetsAll.some(offset=>Math.abs(offset)>=11&&Math.abs(offset)<=20)) {
    warnings.push('FYERS credentials are configured, so expired outer requests can be attempted. Candle support has not been live-probed; these series remain unverified until actual candles return. Provider quotas and exchange history availability can leave gaps.');
    if (fyersDailyLimit>0&&fyersHistoryRequests>fyersDailyRemaining) {
      warnings.push(`The configured FYERS expired-intraday ceiling is ${fyersDailyLimit} history requests/day; this cold-cache plan needs about ${fyersHistoryRequests} candle requests and will wait across approximately ${fyersQuotaDays} quota reset(s).`);
    }
  }
  if (!supportedSelectedSession) warnings.push('No requested side/offset has an eligible configured source within its date and strike limits. Download is disabled.');
  if (supportedSelectedSeries < selectedSeriesCount) warnings.push(`Only ${supportedSelectedSeries} of ${selectedSeriesCount} selected side/offset series have an eligible configured source. Stored candle coverage remains a separate actual-data measure.`);
  if (input.expiredContractProbeStatus != null && (input.expiredContractProbeCandles || 0) === 0) warnings.push('The expired individual-contract probe returned no candles; it is not counted as expired-history support.');

  return {
    symbol,startDate,endDate,interval,cycle,expiryStep,mode,strikeInterval,cycleUnavailableDates,
    spot:{available:spotBars.length>0,bars:spotBars.length,sessions:sessions.length,first:spotBars[0]?.[0]||null,last:spotBars.at(-1)?.[0]||null},
    diagnostic:{selectedDate,spot:selectedDateBar?.[1]??null,atm:selectedAtm,expiry:selectedExpiry,
      expectedContracts:selectedRequirements.length,matchedContracts:selectedRequirements.filter(item=>item.securityId).length,
      missingContracts:selectedRequirements.filter(item=>!item.securityId),requirements:selectedRequirements},
    instrumentMaster:{contractCount:contracts.length,firstExpiry:expiries[0]||null,lastExpiry:expiries.at(-1)||null,
      archivedExpiredContractIds:archivedExpiredIds,hasHistoricalExpiredIds:archivedExpiredIds>0},
    contracts:{masterCount:contracts.length,resolvedUnique:new Set(selectedRequirements.map(item=>item.securityId).filter(Boolean)).size,
      resolvableSeries:selectedSeries.filter(item=>item.mappedMappings>0).length,supportedSeries:supportedSelectedSeries,
      requestedSeries:selectedSeriesCount,allSideOffsetSeries:seriesUniverse,expiries},
    seriesCoverage:{bySide:seriesBySide,total:{requested:seriesUniverse,fullyCovered:allSeries.filter(item=>item.status==='full').length,
      partiallyCovered:allSeries.filter(item=>item.status==='partial').length,unavailable:allSeries.filter(item=>item.status==='unavailable').length,
      masterFullyMapped:allSeries.filter(item=>item.mappingStatus==='full').length,
      masterPartiallyMapped:allSeries.filter(item=>item.mappingStatus==='partial').length,
      masterUnavailable:allSeries.filter(item=>item.mappingStatus==='unavailable').length},
      selected:{requested:selectedSeriesCount,available:supportedSelectedSeries}},
    candleCoverage,coverageBands,
    api:{authStatus:input.authStatus,activeContractStatus:input.activeContractProbeStatus,activeContractCandles:input.activeContractProbeCandles||0,
      activeContractVerified:activeProbeVerified,expiredContractStatus:input.expiredContractProbeStatus,expiredContractCandles:input.expiredContractProbeCandles||0,
      expiredContractVerified:false,rollingStatus:input.rollingProbeStatus,rollingCandles:input.rollingProbeCandles||0,
      rollingVerified:rollingProbeVerified,rollingOffsetLimit:10,apiRangeStart,withinIntradayLimit:startDate>=apiRangeStart,
      fyersExpiredConfigured:input.fyersConfigured===true,fyersExpiredCandles:input.fyersProbeCandles||0,
      fyersExpiredVerified:false,fyersExpiredHistoryStart:'2018-10-10',
      fyersEstimateMethod:'Cold-cache estimate: selected expired outer side/offset series per expiry plus expiry/contract discovery; existing FYERS cache can reduce actual requests.',
      eligibleSessions:supportedDates.size},
    estimate:{spotRequests,rollingRequests:supportedRollingCalls,individualRequests:supportedIndividualCalls,cachedRequests:cachedCalls,
      fyersRequests:supportedFyersCalls,fyersHistoryRequests,fyersDailyLimit:fyersDailyLimit||null,fyersRequestsUsedToday,
      fyersDailyRemaining:Number.isFinite(fyersDailyRemaining)?fyersDailyRemaining:null,fyersQuotaDays,fyersQuotaWaitMs,
      expectedRequests,secondsPerRequest,fyersSecondsPerRequest,
      estimatedMs:Math.round((spotRequests+supportedRollingCalls+supportedIndividualCalls)*secondsPerRequest*1000+
        supportedFyersCalls*fyersSecondsPerRequest*1000+fyersQuotaWaitMs)},
    expectedRequests,rollingRequests:supportedRollingCalls,individualRequests:supportedIndividualCalls,cachedRequests:cachedCalls,
    canDownload,partial,warnings,
    // This metric is actual rows already stored, not the number of source probes that returned HTTP 200.
    coveragePercent:candleCoverage.percent,
  };
}
