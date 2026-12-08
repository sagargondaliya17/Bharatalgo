import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useTrading } from '../context/TradingContext';
import {
  AlgoBacktestParams,
  BacktestMetrics,
  Candle,
  IndicatorConfig,
  MarketSegment,
  OrbBreakoutConfig,
  RuleCondition,
  SimulationResult,
  SimulationTick,
  Strategy,
  StrategyOptionLeg,
  StrategyType,
} from '../types/trading';
import { getTierCapabilities } from '../core/calculations';
import { BACKTEST_ENGINE_VERSION } from '../core/backtestEngine';
import { rangeToMonths } from '../core/marketDataRanges';
import {
  buildStrategyFromAlgoParams,
  computeDateRangeFromPreset,
  createDefaultAlgoBacktestParams,
  deriveRangeFromDates,
  filterCandlesByDateRange,
} from '../core/algoBacktestConfig';
import { AlgoBacktestParameterWindow } from './AlgoBacktestParameterWindow';
import {
  BarChart3,
  Download,
  Database,
  RefreshCw,
  Sparkles,
  Play,
  Pause,
  RotateCcw,
  SkipForward,
  FastForward,
  Activity,
  Zap,
  FileSpreadsheet,
  HardDrive,
  Lock,
  Crown,
  Eye,
  X,
  Search,
  CheckCircle2,
  Sliders,
  Send,
} from 'lucide-react';
import { Rupee } from './Currency';

interface BacktestViewProps {
  initialStrategy?: Strategy;
  onDeployLive?: (strat: Strategy) => void;
  isAdmin?: boolean;
}

interface StoredFileMeta {
  fileName: string; symbol: string; interval: string; totalStoredBars: number;
  newlyAppendedBars: number; earliestBarTime: string; latestBarTime: string; lastUpdatedIso: string;
}
type BacktestInterval = `${number}m` | '1d' | '1w';

const PROMPT_STARTERS = [
  {
    label: 'NIFTY ₹25 Strangle (+1 Expiry Loop)',
    prompt:
      'Sell INR 25 options of CE and PE both of current +1 expiry of Nifty 50 in 10 lots and adjust when any option price increases to 30 square off every trades and then reenter again with the same rule and continue repeating the same.',
  },
  {
    label: 'NIFTY 09:15–09:30 ORB Breakout',
    prompt:
      'Wait for 9:15 to 9:30, mark high or low of nifty and buy CE or PE on either side breakout according to the direction. Square off on the same day.',
  },
  {
    label: 'BANKNIFTY Supertrend + Lock Profit',
    prompt:
      'Buy BANKNIFTY ATM PE on 15m candle when price breaks below Supertrend and RSI below 45 in 4 lots. If profit reaches 5000 lock 2000.',
  },
  {
    label: 'RELIANCE 200 EMA Positional Swing',
    prompt:
      'Positional buy Reliance in Cash CNC when daily price is above 200 EMA and RSI above 55. Stop loss 2.5%, Target 8%.',
  },
];

export const BacktestView: React.FC<BacktestViewProps> = ({ initialStrategy, onDeployLive, isAdmin = false }) => {
  const {
    addStrategy,
    runTickSimulation,
    fetchHistoricalDataWithMeta,
    currentUser,
    setIsUpgradeModalOpen,
  } = useTrading();

  const tierCaps = getTierCapabilities(currentUser.tier);
  const resumeDraftRef = useRef<any>(undefined);
  if (resumeDraftRef.current === undefined) {
    try { resumeDraftRef.current = JSON.parse(localStorage.getItem(`algotrade:${currentUser.id}:backtest-draft`) || 'null'); }
    catch { resumeDraftRef.current = null; }
  }
  const resumeDraft = initialStrategy ? null : resumeDraftRef.current;
  const savedSeedStrategy: Strategy | undefined = initialStrategy || resumeDraft?.strategy;
  // Admin backtests may use arbitrary custom date inputs. The provider's own
  // history/entitlement limits still apply at request time.
  const caps = isAdmin ? {
    ...tierCaps,
    allowedDailyRanges: ['1y', '2y', '3y', '5y'],
    allowTickByTickSimulation: true,
    allowCsvExport: true,
  } : tierCaps;

  const [selectedStrategyId, setSelectedStrategyId] = useState<string>(resumeDraft?.strategy?.id || '');

  // Prompt-First Hidden Parameter Window State:
  // Initially hidden unless user arrived from Strategy Studio with an explicit strategy
  const [isParameterWindowOpen, setIsParameterWindowOpen] = useState<boolean>(
    false
  );
  const [promptInput, setPromptInput] = useState<string>(
    initialStrategy?.promptOriginal || resumeDraft?.promptInput || ''
  );
  const [isSynthesizingPrompt, setIsSynthesizingPrompt] = useState<boolean>(false);
  const [promptError, setPromptError] = useState<string | null>(null);
  const [promptSourceBadge, setPromptSourceBadge] = useState<string | null>(null);
  const [saveToast, setSaveToast] = useState<string | null>(null);

  // Editable AlgoTest-style Backtest Parameters (filled automatically on every prompt)
  const seedStrat: Strategy | undefined = savedSeedStrategy;
  const [paramStrategyName, setParamStrategyName] = useState<string>(
    seedStrat?.name || 'NIFTY Algorithmic Strategy'
  );
  const [paramStrategyDescription, setParamStrategyDescription] = useState<string>(
    seedStrat?.description || ''
  );
  const [paramStrategyType, setParamStrategyType] = useState<StrategyType>(
    seedStrat?.strategyType || 'INDICATOR_CROSSOVER'
  );
  const [paramSymbol, setParamSymbol] = useState<string>(seedStrat?.symbol || 'NIFTY');
  const [paramSegment, setParamSegment] = useState<MarketSegment>(
    seedStrat?.segment || 'FNO'
  );
  const [algoParams, setAlgoParams] = useState<AlgoBacktestParams>(() =>
    resumeDraft?.algoParams || createDefaultAlgoBacktestParams(seedStrat, computeDateRangeFromPreset('1Y'))
  );
  const [paramLegs, setParamLegs] = useState<StrategyOptionLeg[]>(
    seedStrat?.multiLegs || []
  );
  const [paramOrbConfig, setParamOrbConfig] = useState<OrbBreakoutConfig | undefined>(
    seedStrat?.orbConfig
  );
  const [paramIndicators, setParamIndicators] = useState<IndicatorConfig[]>(
    seedStrat?.indicators || []
  );
  const [paramEntryRules, setParamEntryRules] = useState<RuleCondition[]>(
    seedStrat?.entryRules || []
  );
  const [paramExitRules, setParamExitRules] = useState<RuleCondition[]>(
    seedStrat?.exitRules || []
  );
  const [paramEquityShares, setParamEquityShares] = useState<number>(
    seedStrat?.equityShares || 100
  );

  // Raw market candles are stored once at one-minute resolution; only the
  // simulation timeframe varies and is aggregated from the SQLite rows.
  const [runInterval,setRunInterval]=useState<BacktestInterval>(()=>{
    const saved=String(resumeDraft?.backtestInterval||seedStrat?.timeframe||'1m').toLowerCase();
    return /^(?:[1-9]\d{0,2}m|1d|1w)$/.test(saved)&&(!saved.endsWith('m')||Number(saved.slice(0,-1))<=240)?saved as BacktestInterval:'1m';
  });
  const [selectedRange, setSelectedRange] = useState<string>(resumeDraft?.selectedRange || (caps.allowedDailyRanges.includes('1y') ? '1y' : '6mo'));
  const [initialCapital, setInitialCapital] = useState<number>(() => {
    const saved = Number(resumeDraft?.initialCapital);
    return Number.isFinite(saved) && saved > 0 ? saved : 100000;
  });
  const [isLoadingData, setIsLoadingData] = useState<boolean>(false);
  const activeBacktestControllerRef = useRef<AbortController | null>(null);
  const [candleCount, setCandleCount] = useState<number>(0);
  const [storageSource, setStorageSource] = useState<string>('Ready on demand');
  const [optionDatasetMeta, setOptionDatasetMeta] = useState<{
    version: string;
    providers: string[];
    completeBars: number;
    requestedBars: number;
    legCoverage: Array<Record<string, unknown>>;
    datasetSummaries: Array<Record<string, unknown>>;
    timingsMs?: Record<string, number>;
  } | null>(null);
  const [activeFileMeta, setActiveFileMeta] = useState<StoredFileMeta | null>(null);
  const [clampNotice, setClampNotice] = useState<string | null>(null);

  // Simulation Mode: 'tick' (Walk-Forward) vs 'instant'
  const [simulationMode, setSimulationMode] = useState<'tick' | 'instant'>(resumeDraft?.mode === 'tick' ? 'tick' : 'instant');

  // Sync mode & allowed window when user upgrades/downgrades active subscription package
  useEffect(() => {
    if (!caps.allowTickByTickSimulation && simulationMode === 'tick') {
      setSimulationMode('instant');
      setIsPlaying(false);
    }
    if (!caps.allowedDailyRanges.includes(selectedRange)) {
      setSelectedRange('1y');
    }
  }, [currentUser.tier]);

  // Metrics and tick simulation state
  const [metrics, setMetrics] = useState<BacktestMetrics | null>(null);
  const [simResult, setSimResult] = useState<SimulationResult | null>(null);

  // Tick-by-tick playback state
  const [currentTickIndex, setCurrentTickIndex] = useState<number>(0);
  const [intraTickPhase, setIntraTickPhase] = useState<number>(3);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(10);
  const playbackTimerRef = useRef<any>(null);

  // Data Inspector & Options Verification Modal State
  const [isInspectorOpen, setIsInspectorOpen] = useState<boolean>(false);
  const [inspectorTab, setInspectorTab] = useState<'underlying' | 'options'>('underlying');
  const [inspectorSymbol, setInspectorSymbol] = useState<string>('NIFTY');
  const [inspectorInterval, setInspectorInterval] = useState<string>('1d');
  const [inspectorStrike, setInspectorStrike] = useState<number>(24800);
  const [inspectorOptionType, setInspectorOptionType] = useState<'CE' | 'PE'>('CE');
  const [inspectorCandles, setInspectorCandles] = useState<any[]>([]);
  const [isInspectorLoading, setIsInspectorLoading] = useState<boolean>(false);
  const [inspectorSearch, setInspectorSearch] = useState<string>('');

  const activeStrat = useMemo(() => {
    return buildStrategyFromAlgoParams({
      id: selectedStrategyId || 'prompt-strategy-draft',
      name: paramStrategyName,
      description: paramStrategyDescription,
      promptOriginal: promptInput,
      symbol: paramSymbol,
      segment: paramSegment,
      timeframe: (runInterval==='1d'?'1D':runInterval) as Strategy['timeframe'],
      strategyType: paramStrategyType,
      params: algoParams,
      legs: paramLegs,
      orbConfig: paramOrbConfig,
      indicators: paramIndicators,
      entryRules: paramEntryRules,
      exitRules: paramExitRules,
      equityShares: paramEquityShares,
    });
  }, [
    selectedStrategyId,
    paramStrategyName,
    paramStrategyDescription,
    promptInput,
    paramSymbol,
    paramSegment,
    runInterval,
    paramStrategyType,
    algoParams,
    paramLegs,
    paramOrbConfig,
    paramIndicators,
    paramEntryRules,
    paramExitRules,
    paramEquityShares,
  ]);

  const applyStrategyIntoParameters = (s: Strategy, sourceBadge?: string) => {
    setParamStrategyName(s.name || `${s.symbol} Strategy`);
    setParamStrategyDescription(s.description || '');
    setParamStrategyType(s.strategyType || 'INDICATOR_CROSSOVER');
    setParamSymbol(s.symbol || 'NIFTY');
    setParamSegment(s.segment || 'FNO');
    const savedInterval=String(s.timeframe||'1m').toLowerCase();
    setRunInterval(/^(?:[1-9]\d{0,2}m|1d|1w)$/.test(savedInterval)&&(!savedInterval.endsWith('m')||Number(savedInterval.slice(0,-1))<=240)?savedInterval as BacktestInterval:'1m');
    setParamLegs(s.multiLegs || []);
    setParamOrbConfig(s.orbConfig);
    setParamIndicators(s.indicators || []);
    setParamEntryRules(s.entryRules || []);
    setParamExitRules(s.exitRules || []);
    setParamEquityShares(s.equityShares || 100);

    const isDailyPositional =
      s.productType === 'CNC' || s.productType === 'NRML' || s.timeframe === '1D';
    const defaultDates = computeDateRangeFromPreset(isDailyPositional ? '1Y' : '1M');
    const nextParams = createDefaultAlgoBacktestParams(s, defaultDates);
    setAlgoParams(nextParams);

    setSelectedRange(caps.allowedDailyRanges.includes('1y') ? '1y' : '6mo');

    if (sourceBadge) setPromptSourceBadge(sourceBadge);
  };

  // Fetch existing disk cache metadata without downloading any market data
  const refreshCacheStatus = async () => {
    try {
      const res = await fetch('/api/market/cache-status');
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.files)) {
          const matching = data.files.find(
            (f: { symbol: string; interval: string }) =>
              f.symbol === activeStrat?.symbol?.toUpperCase() && f.interval === runInterval
          );
          if (matching) {
            setActiveFileMeta(matching);
          }
        }
      }
    } catch {
      // ignore offline status check
    }
  };

  useEffect(() => {
    refreshCacheStatus();
  }, [activeStrat?.symbol, runInterval]);

  // Synthesize prompt into AlgoBacktestParameterWindow and automatically reveal it
  const handlePromptSubmit = async (customPrompt?: string) => {
    const activePrompt = (customPrompt ?? promptInput).trim();
    if (!activePrompt) {
      setPromptError('Enter a strategy prompt to populate the backtest parameters.');
      return;
    }
    if (customPrompt !== undefined) {
      setPromptInput(customPrompt);
    }

    setPromptError(null);
    setIsSynthesizingPrompt(true);

    // Clear previous backtest results so stale output from a different strategy isn't shown
    setMetrics(null);
    setSimResult(null);
    setCandleCount(0);
    setStorageSource('Ready on demand');
      setOptionDatasetMeta(null);
    setClampNotice(null);
    setPromptSourceBadge(null);

    try {
      const res = await fetch('/api/ai/strategy-from-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: activePrompt,
          segment: paramSegment,
          defaultSymbol: paramSymbol,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.strategy) {
        setPromptError(data.error || 'Unable to parse strategy prompt.');
        return;
      }

      const synthesized = data.strategy as Strategy;
      const sourceLabel =
        data.source === 'gemini' ? 'Gemini AI Synthesized' : 'Quant Parser Populated';

      // Generate a fresh ID so the prompt-driven strategy is independent of any saved strategies
      synthesized.id = `prompt-strat-${Date.now()}`;
      synthesized.promptOriginal = activePrompt;

      applyStrategyIntoParameters(synthesized, sourceLabel);
      setSelectedStrategyId(synthesized.id);
      setIsParameterWindowOpen(true);
    } catch {
      setPromptError('Network error while parsing strategy prompt.');
    } finally {
      setIsSynthesizingPrompt(false);
    }
  };

  // Execute on-demand backtest & incremental file update for chosen Start Date -> End Date
  const handleExecuteSimulation = async (
    forceAppendDelta: boolean = false,
    modeOverride?: 'tick' | 'instant'
  ) => {
    if (!activeStrat) return;
    if (activeBacktestControllerRef.current) return;
    if (!Number.isFinite(initialCapital) || initialCapital <= 0 || initialCapital > 1_000_000_000_000) {
      setClampNotice('Starting capital must be greater than zero and at most ₹1,000,000,000,000. No backtest was run.');
      return;
    }
    const targetMode = modeOverride || simulationMode;
    if (targetMode === 'tick' && !caps.allowTickByTickSimulation) {
      setIsUpgradeModalOpen(true);
      return;
    }

    setSimulationMode(targetMode);
    try {
    localStorage.setItem(`algotrade:${currentUser.id}:backtest-draft`, JSON.stringify({ strategy: activeStrat, promptInput, algoParams, selectedRange, initialCapital, backtestInterval:runInterval, mode: targetMode, resumePending: false }));
    } catch { /* keep the in-memory backtest available when browser storage is full */ }
    setIsLoadingData(true);
    setIsPlaying(false);
    const requestController = new AbortController();
    activeBacktestControllerRef.current = requestController;
    let adminActivityEventId:string|undefined;
    let adminActivityStatus:'complete'|'failed'|'cancelled'='failed';
    let adminActivityDetails:Record<string,unknown>={symbol:activeStrat.symbol,interval:runInterval,startDate:algoParams.startDate,endDate:algoParams.endDate};
    let dataRunWarnings:string[]=[];

    try {
      if(isAdmin){
        try{
          const activityResponse=await fetch('/api/admin/operational-log/simulation',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({status:'running',details:adminActivityDetails})});
          const activityPayload=await activityResponse.json().catch(()=>({}));
          if(activityResponse.ok&&typeof activityPayload.eventId==='string')adminActivityEventId=activityPayload.eventId;
        }catch{/* activity logging must not block a backtest */}
      }
      const updateAdminPhase=(message:string,details:Record<string,unknown>={})=>{
        if(!isAdmin||!adminActivityEventId)return;
        void fetch('/api/admin/operational-log/simulation',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({status:'phase',eventId:adminActivityEventId,message,details:{...adminActivityDetails,...details}})}).catch(()=>undefined);
      };
      updateAdminPhase('Checking historical SQL coverage',{phase:'SQL coverage',sqlStatus:'checking'});
      const derivedRange = deriveRangeFromDates(
        algoParams.startDate,
        algoParams.endDate,
        runInterval
      );
      setSelectedRange(derivedRange);

      const response = await fetchHistoricalDataWithMeta(
        activeStrat.symbol,
        derivedRange,
        runInterval,
        forceAppendDelta,
        'dhan',
        false,
        { from: algoParams.startDate, to: algoParams.endDate },
        requestController.signal,
        true
      );
      if (requestController.signal.aborted) {
        const cancelled = new Error('Backtest data preparation was cancelled.');
        cancelled.name = 'AbortError';
        throw cancelled;
      }
      if (response.error || response.candles.length < 2) {
        setSimResult(null);
        setMetrics(null);
        setCandleCount(0);
        setStorageSource('Historical market data unavailable');
        setClampNotice(response.error || `The market-data service returned fewer than two candles for ${activeStrat.symbol}. No backtest was run.`);
        return;
      }
      updateAdminPhase(response.source==='cache'?'Historical candles loaded from the persistent cache':'Historical candles checked and missing range filled before simulation',{
        phase:'Historical data ready',sqlStatus:response.sqlCache?.status||'unknown',bars:response.candles.length,
        ...(response.sqlCache?.candles!==undefined?{cachedBars:response.sqlCache.candles}:{}),
        ...(response.sqlCache?.error?{sqlError:response.sqlCache.error}:{})});
      const rawCandles = response.candles;
      const dateFiltered = filterCandlesByDateRange(
        rawCandles,
        algoParams.startDate,
        algoParams.endDate
      );
      let evaluatedCandles = dateFiltered;

      if (evaluatedCandles.length < 2) {
        setSimResult(null);
        setMetrics(null);
        setCandleCount(0);
        setStorageSource('Market data does not cover the selected dates');
        setClampNotice(`Market data was returned, but none falls within ${algoParams.startDate} to ${algoParams.endDate}. No backtest was run.`);
        return;

      }

      let optionCandlesByLeg: Record<string, Candle[]> | undefined;
      let optionRunMeta: {
        version: string;
        providers: string[];
        completeBars: number;
        requestedBars: number;
        legCoverage: Array<Record<string, unknown>>;
        datasetSummaries: Array<Record<string, unknown>>;
        timingsMs?: Record<string, number>;
      } | null = null;
      if (activeStrat.segment === 'FNO') {
        if (!activeStrat.multiLegs?.length) {
          throw new Error('The prompt did not produce any F&O option legs to price with real contract history.');
        }
        updateAdminPhase('Checking option leg SQL coverage; missing candles will be downloaded and stored before simulation',{phase:'Option SQL coverage',sqlStatus:'checking',legs:activeStrat.multiLegs.length});
        const fnoResponse = await fetch('/api/market/fno-backtest-history', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: requestController.signal,
          body: JSON.stringify({
            symbol: activeStrat.symbol,
            interval: runInterval,
            startDate: algoParams.startDate,
            endDate: algoParams.endDate,
            legs: activeStrat.multiLegs,
          }),
        });
        const fnoData = await fnoResponse.json().catch(() => ({}));
        if (!fnoResponse.ok || !Array.isArray(fnoData.legSeries)) {
          if (fnoData.error === 'Underlying candles and at least one option leg are required.') {
            throw new Error('The backtest server is still running the old F&O route. Restart the server (`npm run dev`) and run the backtest again.');
          }
          const dataWarnings = Array.isArray(fnoData.dataWarnings) ? fnoData.dataWarnings.map(String) : [];
          throw new Error([fnoData.error || `Option history request failed (${fnoResponse.status}).`, ...dataWarnings].join(' '));
        }
        optionCandlesByLeg = Object.fromEntries(fnoData.legSeries.map((series: { legId: string; candles: Candle[] }) => [series.legId, series.candles]));
        const providers = Array.isArray(fnoData.dataProvider) ? fnoData.dataProvider.map(String) : [];
        const coverage = fnoData.coverage || {};
        optionRunMeta = { version:String(fnoData.datasetVersion || 'unknown'),providers,
          completeBars:Number(coverage.completeBars || 0),requestedBars:Number(coverage.requestedSpotBars || evaluatedCandles.length),
          legCoverage:Array.isArray(fnoData.legCoverage) ? fnoData.legCoverage : [],
          datasetSummaries:Array.isArray(fnoData.datasetSummaries) ? fnoData.datasetSummaries : [],
          timingsMs:fnoData.timingsMs && typeof fnoData.timingsMs==='object' ? fnoData.timingsMs : undefined };
        setOptionDatasetMeta(optionRunMeta);
        const optionLegIds = activeStrat.multiLegs.map((leg) => leg.id);
        const optionTimestampsByLeg = new Map(optionLegIds.map((legId) => [
          legId,
          new Set((optionCandlesByLeg?.[legId] || []).map((optionCandle) => optionCandle.timestamp)),
        ]));
        const commonTimestampCount = evaluatedCandles.filter((candle) =>
          optionLegIds.every((legId) => optionTimestampsByLeg.get(legId)?.has(candle.timestamp))
        ).length;
        if (commonTimestampCount < 2) {
          throw new Error('Fewer than two timestamps with real candles were returned for every option leg. No complete multi-leg backtest can be calculated.');
        }
        const missingRanges = Array.isArray(fnoData.missingRanges) ? fnoData.missingRanges as Array<{
          from: string; to: string; legIds: string[]; bars: number;
        }> : [];
        const unavailableBars = evaluatedCandles.length - commonTimestampCount;
        if (unavailableBars > 0) {
          const shown = missingRanges.slice(0, 12).map((range) => `${range.from} to ${range.to} (${range.legIds.join(', ')})`);
          const remainder = missingRanges.length > shown.length ? `; plus ${missingRanges.length - shown.length} more gaps` : '';
          const detail = shown.length ? ` Missing option intervals: ${shown.join('; ')}${remainder}.` : '';
          dataRunWarnings.push(`Skipped ${unavailableBars} timestamp(s) without genuine candles for every option leg.${detail}`);
          evaluatedCandles = evaluatedCandles.filter((candle) =>
            optionLegIds.every((legId) => optionTimestampsByLeg.get(legId)?.has(candle.timestamp))
          );
        }
        const spotMissingRanges = Array.isArray(fnoData.spotMissingRanges) ? fnoData.spotMissingRanges as Array<{
          from: string; to: string; bars: number;
        }> : [];
        if (spotMissingRanges.length) {
          const shown = spotMissingRanges.slice(0, 12).map((range) => `${range.from} to ${range.to} (${range.bars} candle(s) missing)`);
          const remainder = spotMissingRanges.length > shown.length ? `; plus ${spotMissingRanges.length - shown.length} more gaps` : '';
          const coverage = fnoData.coverage || {};
          dataRunWarnings.push(`Underlying history has ${Number(coverage.storedSpotBars || 0)}/${Number(coverage.expectedSpotBars || 0)} expected one-minute candles. Missing intervals: ${shown.join('; ')}${remainder}. No candles were fabricated.`);
        }
        const apiWarnings = Array.isArray(fnoData.dataWarnings) ? fnoData.dataWarnings.map(String) : [];
        dataRunWarnings.push(...apiWarnings);
      }

      setCandleCount(evaluatedCandles.length);
      updateAdminPhase('Historical data ready in SQL; running strategy simulation',{phase:'Simulation',sqlStatus:'ready',bars:evaluatedCandles.length,
        ...(optionRunMeta?{completeBars:optionRunMeta.completeBars,requestedBars:optionRunMeta.requestedBars,dataPrepMs:optionRunMeta.timingsMs?.totalPreparation}:{})});

      if (response.meta) {
        setActiveFileMeta(response.meta);
      }

      const providerLabel = activeStrat.segment === 'FNO'
        ? `Option data: ${optionRunMeta?.providers.join(', ') || 'provider unavailable'}`
        : response.dataProvider || 'Platform market data';
      const windowNote =
        dateFiltered.length >= 2
          ? `${algoParams.startDate} → ${algoParams.endDate}`
          : `latest ${evaluatedCandles.length} available bars`;

      if (response.source === 'live-fetch') {
        setStorageSource(`[${providerLabel}] Fetched ${evaluatedCandles.length} bars from market data (${windowNote})`);
      } else if (response.source === 'cache') {
        setStorageSource(
          `[${providerLabel}] Reused persistent file ${response.meta?.fileName || ''} (${evaluatedCandles.length} bars · ${windowNote})`
        );
      } else if (response.source === 'incremental_append') {
        setStorageSource(
          `[${providerLabel}] Updated ${response.meta?.fileName || ''} (+${response.meta?.newlyAppendedBars || 0} appended · ${windowNote})`
        );
      } else {
        setStorageSource(
          `[${providerLabel}] Created ${response.meta?.fileName || ''} (${evaluatedCandles.length} bars · ${windowNote})`
        );
      }

      const runNotices = [response.wasClamped
        ? `Requested date range exceeded the available market-data history window. Clamped to ${response.maxAllowed.toUpperCase()}.`
        : null, ...dataRunWarnings].filter(Boolean);
      setClampNotice(runNotices.join(' '));

      updateAdminPhase('Running strategy simulation in a background worker',{phase:'Simulation',bars:evaluatedCandles.length});
      const simulation = await runTickSimulation(
        activeStrat,
        rangeToMonths(response.range),
        evaluatedCandles,
        undefined,
        optionCandlesByLeg,
        initialCapital,
        targetMode === 'tick',
        requestController.signal
      );
      adminActivityStatus='complete';
      adminActivityDetails={...adminActivityDetails,bars:evaluatedCandles.length,trades:simulation.metrics.totalTrades,netProfit:simulation.metrics.netProfit,
        engineMs:simulation.timingsMs?.total,indicatorMs:simulation.timingsMs?.indicatorCalculation,simulationMs:simulation.timingsMs?.strategySimulation,
        aggregationMs:simulation.timingsMs?.resultAggregation,dataPrepMs:optionRunMeta?.timingsMs?.totalPreparation};
      setSimResult(simulation);
      setMetrics(simulation.metrics);

      if (targetMode === 'tick') {
        setCurrentTickIndex(Math.min(10, Math.max(0, simulation.ticks.length - 1)));
        setIntraTickPhase(0);
        setIsPlaying(true);
      } else {
        setCurrentTickIndex(Math.max(0, simulation.ticks.length - 1));
        setIntraTickPhase(3);
      }

      await refreshCacheStatus();
    } catch (e) {
      adminActivityStatus=requestController.signal.aborted?'cancelled':'failed';
      if (!requestController.signal.aborted) console.warn('Simulation execution error:', e);
      setMetrics(null);
      setSimResult(null);
      setStorageSource('Historical market data unavailable');
      setClampNotice(requestController.signal.aborted
        ? 'Backtest data preparation was cancelled. Any fully downloaded SQL chunks remain available for the next run.'
        : e instanceof Error ? e.message : 'Backtest failed while processing historical market data. No result was produced.');
    } finally {
      if (activeBacktestControllerRef.current === requestController) activeBacktestControllerRef.current = null;
      if(isAdmin&&adminActivityEventId){
        void fetch('/api/admin/operational-log/simulation',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({status:adminActivityStatus,eventId:adminActivityEventId,details:adminActivityDetails})}).catch(()=>undefined);
      }
      setIsLoadingData(false);
    }
  };

  useEffect(() => {
    try {
      localStorage.setItem(`algotrade:${currentUser.id}:backtest-draft`, JSON.stringify({
        strategy: activeStrat, promptInput, algoParams, selectedRange, initialCapital, backtestInterval:runInterval, mode: simulationMode, resumePending: false,
      }));
    } catch { /* the backtest can still run for this page session */ }
  }, [currentUser.id, activeStrat, promptInput, algoParams, selectedRange, initialCapital, runInterval, simulationMode]);

  const handleSaveCurrentStrategy = () => {
    addStrategy(activeStrat);
    setSelectedStrategyId(activeStrat.id);
    setSaveToast(`Saved "${activeStrat.name}" to Strategy Library.`);
    setTimeout(() => setSaveToast(null), 3500);
  };

  const handleExportAlgoConfig = () => {
    const blob = new Blob([JSON.stringify(activeStrat, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `${activeStrat.symbol}_strategy_config.json`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleImportAlgoConfig = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Strategy;
      if (parsed && parsed.symbol) {
        applyStrategyIntoParameters(parsed, 'Imported Config');
        setIsParameterWindowOpen(true);
      }
    } catch {
      setPromptError('Invalid strategy JSON config file.');
    }
  };

  // Tick-by-tick playback timer (steps through intra-candle ticks O -> L/H -> H/L -> C and across bars)
  useEffect(() => {
    if (!isPlaying || !simResult || simResult.ticks.length === 0) {
      if (playbackTimerRef.current) clearInterval(playbackTimerRef.current);
      return;
    }

    const intervalMs = Math.max(25, Math.floor(400 / playbackSpeed));
    playbackTimerRef.current = setInterval(() => {
      setIntraTickPhase((prevPhase) => {
        if (playbackSpeed >= 20 || prevPhase >= 3) {
          setCurrentTickIndex((prevIdx) => {
            const step = playbackSpeed >= 50 ? 3 : 1;
            if (prevIdx + step >= simResult.ticks.length - 1) {
              setIsPlaying(false);
              return simResult.ticks.length - 1;
            }
            return prevIdx + step;
          });
          return 0;
        }
        return prevPhase + 1;
      });
    }, intervalMs);

    return () => {
      if (playbackTimerRef.current) clearInterval(playbackTimerRef.current);
    };
  }, [isPlaying, playbackSpeed, simResult]);

  // Current tick data
  const currentTick: SimulationTick | null = useMemo(() => {
    if (!simResult || simResult.ticks.length === 0) return null;
    const safeIdx = Math.max(0, Math.min(currentTickIndex, simResult.ticks.length - 1));
    return simResult.ticks[safeIdx] || null;
  }, [simResult, currentTickIndex]);

  // Compute instantaneous intra-bar tick price based on intraTickPhase (0=Open, 1=Dip/Spike, 2=Spike/Dip, 3=Close)
  const liveIntraTickPrice = useMemo(() => {
    if (!currentTick) return 0;
    const isBull = currentTick.close >= currentTick.open;
    if (intraTickPhase === 0) return currentTick.open;
    if (intraTickPhase === 1) return isBull ? currentTick.low : currentTick.high;
    if (intraTickPhase === 2) return isBull ? currentTick.high : currentTick.low;
    return currentTick.close;
  }, [currentTick, intraTickPhase]);

  const liveIntraTickLabel = useMemo(() => {
    if (!currentTick) return 'CLOSE';
    const isBull = currentTick.close >= currentTick.open;
    if (intraTickPhase === 0) return 'TICK 1/4 · OPEN';
    if (intraTickPhase === 1) return isBull ? 'TICK 2/4 · SESSION LOW' : 'TICK 2/4 · SESSION HIGH';
    if (intraTickPhase === 2) return isBull ? 'TICK 3/4 · SESSION HIGH' : 'TICK 3/4 · SESSION LOW';
    return 'TICK 4/4 · CLOSE';
  }, [currentTick, intraTickPhase]);

  // Download Backtest Run Output CSV on user demand
  const handleDownloadBacktestOutputCsv = () => {
    if (!caps.allowCsvExport) {
      setIsUpgradeModalOpen(true);
      return;
    }
    if (!metrics || !activeStrat) return;
    const header = [
      `# AlgoTrade IN Backtest Run Output`,
      `# Strategy: ${activeStrat.name} (${activeStrat.symbol} - ${activeStrat.segment})`,
      `# Run Type: One-minute event evaluation | Window: ${algoParams.startDate} to ${algoParams.endDate} | Bars: ${candleCount} | Engine: AlgoTrade IN ${simResult?.engineVersion || BACKTEST_ENGINE_VERSION}`,
      `# Initial capital: INR ${simResult?.initialCapital ?? initialCapital}`,
      ...(optionDatasetMeta ? [`# Options dataset: ${optionDatasetMeta.version} | Providers: ${optionDatasetMeta.providers.join(', ') || 'none'} | Complete bars: ${optionDatasetMeta.completeBars}/${optionDatasetMeta.requestedBars}`] : []),
      ...(optionDatasetMeta ? [`# Options data provenance: ${JSON.stringify({legCoverage:optionDatasetMeta.legCoverage,datasetSummaries:optionDatasetMeta.datasetSummaries})}`] : []),
      ...(optionDatasetMeta?.timingsMs ? [`# Options data preparation timings (ms): ${JSON.stringify(optionDatasetMeta.timingsMs)}`] : []),
      ...(activeStrat.segment === 'FNO' && simResult ? [`# Execution assumptions: ${simResult.executionAssumptions.priceReference} reference; ${simResult.executionAssumptions.slippagePercent}% slippage plus half of ${simResult.executionAssumptions.bidAskSpreadPercent}% assumed spread on each fill; bid/ask quotes unavailable; ₹${simResult.executionAssumptions.brokeragePerOrder} brokerage per order; fees dated by entry/exit IST date.`] : []),
      ...(simResult ? [`# Same-bar SL/target collision policy: ${simResult.executionAssumptions.sameBarStopTargetPolicy === 'STOP_LOSS_FIRST' ? 'assume stop-loss is hit first because OHLC data does not identify intrabar order' : simResult.executionAssumptions.sameBarStopTargetPolicy}.`] : []),
      ...(metrics.trades.some((trade) => trade.chargeBreakdown?.usesEstimatedLegacyExchangeRates) ? ['# Charge warning: NSE transaction charges before 2024-10-01 are estimated because charges were member-volume tiered.'] : []),
      `# Strategy configuration: ${JSON.stringify(activeStrat)}`,
      ...(clampNotice ? [`# Data notice: ${clampNotice}`] : []),
      `# Net Profit: INR ${metrics.netProfit} (${metrics.netProfitPercent}%) | Win Rate: ${metrics.winRate}% | Sharpe: ${metrics.sharpeRatio} | Max DD: -${metrics.maxDrawdownPercent}%`,
      ``,
      `TradeID,Contract,Side,Quantity,EntryTime,ExitTime,EntryPrice,ExitPrice,GrossPnL,BrokerageAndTaxes,NetPnL,Status,OptionLegsJSON`,
    ].join('\n');

    const rows = metrics.trades.map(
      (t) =>
        `${t.id},"${t.contractDisplay}",${t.side},${t.quantity},"${t.entryTime}","${t.exitTime}",${t.entryPrice.toFixed(
          2
        )},${t.exitPrice.toFixed(2)},${t.grossPnl.toFixed(2)},${t.brokerageAndTaxes.toFixed(2)},${t.netPnl.toFixed(
          2
        )},${t.status},"${JSON.stringify(t.optionLegs || []).replace(/"/g,'""')}"`
    );

    const csvContent = `${header}\n${rows.join('\n')}\n`;
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute(
      'download',
      `${activeStrat.symbol}_1M_${selectedRange.toUpperCase()}_Backtest_Output.csv`
    );
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // Direct CSV download for persistent incremental candle file on disk
  const handleDownloadPersistentFile = (symbol: string, interval: string, range?: string) => {
    const r = range || selectedRange;
    const url = `/api/market/download-csv?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&range=${encodeURIComponent(r)}`;
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `${symbol}_${interval.toUpperCase()}_Persistent_Candles.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Export the real rolling ATM option candles returned by the market-data service.
  const handleDownloadOptionsData = (symbol: string, interval: string, range?: string, optionType?: 'CE' | 'PE') => {
    const r = range || selectedRange;
    const optType = optionType || inspectorOptionType;
    const url = `/api/market/download-options-csv?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&range=${encodeURIComponent(r)}&optionType=${encodeURIComponent(optType)}`;
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `${symbol}_Rolling_ATM_${optType}_${interval.toUpperCase()}_Options_Data.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Open Raw Disk Data & Options Inspector Modal
  const openInspector = async (symbol: string, interval: string, tab: 'underlying' | 'options' = 'underlying') => {
    const sym = symbol.toUpperCase();
    const defaultStrike = sym === 'BANKNIFTY' ? 54000 : sym === 'FINNIFTY' ? 24700 : sym === 'SENSEX' ? 81000 : sym === 'TATAMOTORS' ? 950 : 24800;
    setInspectorSymbol(sym);
    setInspectorInterval(interval);
    setInspectorTab(tab);
    setInspectorStrike(defaultStrike);
    setIsInspectorOpen(true);
    setIsInspectorLoading(true);

    try {
      if (tab === 'underlying') {
        const res = await fetch(`/api/market/history?symbol=${encodeURIComponent(sym)}&interval=${encodeURIComponent(interval)}&range=1y`);
        if (res.ok) {
          const d = await res.json();
          setInspectorCandles(d.candles || []);
        }
      } else {
        const res = await fetch(`/api/market/options-history?symbol=${encodeURIComponent(sym)}&interval=${encodeURIComponent(interval)}&range=1y&strike=${defaultStrike}&optionType=${inspectorOptionType}`);
        if (res.ok) {
          const d = await res.json();
          setInspectorCandles(d.candles || []);
        }
      }
    } catch (e) {
      console.warn('Failed to load inspector data:', e);
    } finally {
      setIsInspectorLoading(false);
    }
  };

  const refreshInspectorData = async (tab = inspectorTab, sym = inspectorSymbol, int = inspectorInterval, strike = inspectorStrike, optType = inspectorOptionType) => {
    setIsInspectorLoading(true);
    try {
      if (tab === 'underlying') {
        const res = await fetch(`/api/market/history?symbol=${encodeURIComponent(sym)}&interval=${encodeURIComponent(int)}&range=1y`);
        if (res.ok) {
          const d = await res.json();
          setInspectorCandles(d.candles || []);
        }
      } else {
        const res = await fetch(`/api/market/options-history?symbol=${encodeURIComponent(sym)}&interval=${encodeURIComponent(int)}&range=1y&strike=${strike}&optionType=${optType}`);
        if (res.ok) {
          const d = await res.json();
          setInspectorCandles(d.candles || []);
        }
      }
    } catch (e) {
      console.warn('Failed to refresh inspector data:', e);
    } finally {
      setIsInspectorLoading(false);
    }
  };

  // Render SVG equity curve
  const renderEquityCurve = () => {
    if (!metrics || metrics.equityCurve.length < 2) return null;

    let curve = metrics.equityCurve;
    if (simulationMode === 'tick' && simResult && currentTickIndex < simResult.ticks.length - 1) {
      const ratio = currentTickIndex / Math.max(1, simResult.ticks.length - 1);
      const sliceCount = Math.max(2, Math.floor(ratio * curve.length));
      curve = curve.slice(0, sliceCount);
    }

    if (curve.length < 2) return null;

    const minEquity = Math.min(...curve.map((c) => c.equity));
    const maxEquity = Math.max(...curve.map((c) => c.equity));
    const range = maxEquity - minEquity || 1;

    const width = 800;
    const height = 220;
    const padding = 20;

    const points = curve
      .map((c, i) => {
        const x = padding + (i / (curve.length - 1)) * (width - 2 * padding);
        const y = height - padding - ((c.equity - minEquity) / range) * (height - 2 * padding);
        return `${x},${y}`;
      })
      .join(' ');

    const lastPoint = points.split(' ').pop() || '';
    const [lastX, lastY] = lastPoint.split(',').map(Number);

    const isOverallProfit = (currentTick ? currentTick.realizedPnl : metrics.netProfit) >= 0;
    const strokeColor = isOverallProfit ? '#10B981' : '#EF4444';
    const fillGradientId = isOverallProfit ? 'profitGrad' : 'lossGrad';

    const areaPoints = `${points} ${lastX || width - padding},${height - padding} ${padding},${height - padding}`;

    return (
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-52 overflow-visible">
        <defs>
          <linearGradient id="profitGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#10B981" stopOpacity="0.25" />
            <stop offset="100%" stopColor="#10B981" stopOpacity="0.0" />
          </linearGradient>
          <linearGradient id="lossGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#EF4444" stopOpacity="0.25" />
            <stop offset="100%" stopColor="#EF4444" stopOpacity="0.0" />
          </linearGradient>
        </defs>

        <line x1={padding} y1={padding} x2={width - padding} y2={padding} stroke="#1E293B" strokeDasharray="4 4" />
        <line x1={padding} y1={height / 2} x2={width - padding} y2={height / 2} stroke="#1E293B" strokeDasharray="4 4" />
        <line x1={padding} y1={height - padding} x2={width - padding} y2={height - padding} stroke="#1E293B" />

        <polygon points={areaPoints} fill={`url(#${fillGradientId})`} />
        <polyline
          fill="none"
          stroke={strokeColor}
          strokeWidth="2.5"
          points={points}
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {lastX && lastY && <circle cx={lastX} cy={lastY} r="4.5" fill={strokeColor} />}
      </svg>
    );
  };

  return (
    <div className="space-y-6 pb-12">
      {/* Save Feedback Toast */}
      {saveToast && (
        <div className="p-3 rounded-xl bg-emerald-950/70 border border-emerald-700/50 text-emerald-200 text-xs flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            <span>{saveToast}</span>
          </div>
          <button
            type="button"
            onClick={() => setSaveToast(null)}
            className="text-emerald-300 hover:text-white"
            aria-label="Dismiss save notice"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Prompt-First Strategy Command Bar */}
      <div className="bg-[#0C111E] border border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <BarChart3 className="w-4 h-4 text-indigo-400" />
              <h1 className="text-lg font-bold text-white tracking-tight">
                AI Prompt-Driven Backtest &amp; Walk-Forward Studio
              </h1>
            </div>
            <p className="text-xs text-slate-400">
              Describe any trading strategy below to synthesize and reveal its AlgoTest-grade input parameters, choose your date range, and run Walk-Forward or Instant backtests.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isLoadingData && (
              <button type="button" onClick={() => activeBacktestControllerRef.current?.abort()}
                className="px-3 py-2 text-xs font-semibold text-rose-200 bg-rose-950/60 hover:bg-rose-900/70 border border-rose-700/50 rounded-lg transition-colors">
                Cancel backtest
              </button>
            )}
            <label className="flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-300">
              <span>Starting capital (INR)</span>
              <input aria-label="Backtest starting capital in INR" type="number" min={1} max={1_000_000_000_000} step={10000}
                value={initialCapital || ''} onChange={(event) => setInitialCapital(event.target.value === '' ? 0 : Number(event.target.value))}
                className="w-28 bg-transparent text-right font-mono text-white outline-none" />
            </label>
            {!isParameterWindowOpen && (
              <button
                type="button"
                onClick={() => setIsParameterWindowOpen(true)}
                className="px-3 py-2 text-xs font-semibold text-slate-200 bg-slate-900 hover:bg-slate-800 border border-slate-700 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Sliders className="w-3.5 h-3.5 text-indigo-400" />
                <span>Show Parameters</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => openInspector(activeStrat?.symbol || 'NIFTY', runInterval, 'underlying')}
              className="px-3 py-2 text-xs font-semibold text-cyan-300 bg-cyan-950/60 hover:bg-cyan-900/70 border border-cyan-700/50 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
              title="Open the Raw Data & Options Inspector to view and verify every bar on disk"
            >
              <Eye className="w-3.5 h-3.5" />
              <span>Verify / Inspect Data</span>
            </button>

            {metrics && metrics.trades.length > 0 && (
              <button
                type="button"
                onClick={handleDownloadBacktestOutputCsv}
                className="px-3 py-2 text-xs font-semibold text-emerald-300 bg-emerald-950/60 hover:bg-emerald-900/70 border border-emerald-700/50 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                {caps.allowCsvExport ? (
                  <Download className="w-3.5 h-3.5" />
                ) : (
                  <Lock className="w-3.5 h-3.5 text-amber-300" />
                )}
                <span>{caps.allowCsvExport ? 'Download Run Trades' : 'Download CSV (Pro)'}</span>
              </button>
            )}
          </div>
        </div>

        {/* AI Strategy Prompt Input Row */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handlePromptSubmit();
          }}
          className="flex flex-col sm:flex-row gap-2.5"
        >
          <div className="relative flex-1">
            <label htmlFor="backtest-prompt-input" className="sr-only">
              Strategy Prompt
            </label>
            <input
              id="backtest-prompt-input"
              type="text"
              value={promptInput}
              onChange={(e) => {
                setPromptInput(e.target.value);
                if (promptError) setPromptError(null);
              }}
              placeholder="Ask or describe any strategy (e.g. 'Sell INR 25 options of CE and PE both of current +1 expiry of Nifty 50 in 10 lots and adjust at 30...')"
              className="w-full bg-[#090D16] border border-slate-700 rounded-xl pl-4 pr-4 py-3 text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500"
            />
          </div>
          <button
            type="submit"
            disabled={isSynthesizingPrompt}
            className="px-5 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs sm:text-sm font-bold flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0"
          >
            {isSynthesizingPrompt ? (
              <RefreshCw className="w-4 h-4 animate-spin" />
            ) : (
              <Send className="w-4 h-4" />
            )}
            <span>
              {isSynthesizingPrompt
                ? 'Synthesizing...'
                : isParameterWindowOpen
                ? 'Update Parameters'
                : 'Synthesize & Configure'}
            </span>
          </button>
        </form>

        {promptError && (
          <div className="text-xs text-rose-400 font-medium">{promptError}</div>
        )}

        {/* Quick Strategy Starters */}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <span className="text-[11px] font-semibold text-slate-400">
            Quick Prompts:
          </span>
          {PROMPT_STARTERS.map((starter) => (
            <button
              key={starter.label}
              type="button"
              onClick={() => handlePromptSubmit(starter.prompt)}
              className="px-2.5 py-1 rounded-lg bg-[#090D16] hover:bg-slate-800 border border-slate-800 hover:border-indigo-500/50 text-[11px] font-medium text-slate-300 hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              {starter.label}
            </button>
          ))}
        </div>

        {/* Status / File Telemetry Strip when results or cache notice active */}
        {(candleCount > 0 || clampNotice) && (
          <div className="pt-2 border-t border-slate-800/70 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
            <div className="flex items-center gap-2 font-mono">
              <HardDrive className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              <span>{storageSource}</span>
            </div>
            {clampNotice && <span className="text-amber-300 font-medium">{clampNotice}</span>}
          </div>
        )}
      </div>

      {/* HIDDEN UNTIL PROMPT: AlgoTest-Style Strategy Parameter Window */}
      {isParameterWindowOpen && (
        <AlgoBacktestParameterWindow
          key={selectedStrategyId || paramStrategyName}
          strategyName={paramStrategyName}
          onStrategyNameChange={setParamStrategyName}
          strategyType={paramStrategyType}
          symbol={paramSymbol}
          backtestInterval={runInterval}
          onBacktestIntervalChange={value=>setRunInterval(value as BacktestInterval)}
          onSymbolChange={(sym) => {
            setParamSymbol(sym);
            const lot = sym === 'BANKNIFTY' ? 30 : sym === 'FINNIFTY' ? 60 : sym === 'SENSEX' ? 20 : sym === 'MIDCPNIFTY' ? 120 : 65;
            setParamLegs((prev) =>
              prev.map((l) => ({ ...l, lotSize: lot, quantity: l.lots * lot }))
            );
          }}
          segment={paramSegment}
          onSegmentChange={setParamSegment}
          params={algoParams}
          onParamsChange={setAlgoParams}
          legs={paramLegs}
          onLegsChange={setParamLegs}
          orbConfig={paramOrbConfig}
          onOrbConfigChange={setParamOrbConfig}
          indicators={paramIndicators}
          entryRules={paramEntryRules}
          equityShares={paramEquityShares}
          onEquitySharesChange={setParamEquityShares}
          caps={caps}
          onOpenUpgradeModal={() => setIsUpgradeModalOpen(true)}
          onDeployLive={onDeployLive ? () => onDeployLive(activeStrat) : undefined}
          activeFileMeta={activeFileMeta}
          candleCount={candleCount}
          isLoadingData={isLoadingData}
          onRunWalkForward={() => handleExecuteSimulation(false, 'tick')}
          onRunInstantOutput={() => handleExecuteSimulation(false, 'instant')}
          onSaveStrategy={handleSaveCurrentStrategy}
          onHideWindow={() => setIsParameterWindowOpen(false)}
          onOpenInspector={() => openInspector(paramSymbol, runInterval, 'underlying')}
          onDownloadCsv={() => handleDownloadPersistentFile(paramSymbol, runInterval, selectedRange)}
          onExportConfig={handleExportAlgoConfig}
          onImportConfig={handleImportAlgoConfig}
          promptSourceBadge={promptSourceBadge}
        />
      )}

      {/* TICK-BY-TICK SIMULATION PLAYER */}
      {simulationMode === 'tick' && simResult && simResult.ticks.length > 0 && (
        <div className="bg-[#0D1424] border border-slate-800 rounded-xl p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-800">
            <div>
              <h2 className="text-sm font-bold text-white flex items-center gap-2">
                <span>Tick-by-Tick Simulation Engine</span>
                <span className="text-xs font-mono text-amber-400 font-normal">
                  · {liveIntraTickLabel}
                </span>
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Simulates intra-candle price ticks (Open → Low/High → High/Low → Close) with live EMA/RSI confluence and dynamic trailing stop-loss.
              </p>
            </div>

            {/* Playback Transport Controls */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setCurrentTickIndex(Math.min(20, simResult.ticks.length - 1));
                  setIntraTickPhase(0);
                  setIsPlaying(false);
                }}
                aria-label="Reset Simulation"
                title="Reset Simulation"
                className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setIsPlaying(!isPlaying)}
                className={`px-4 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                  isPlaying
                    ? 'bg-amber-600 hover:bg-amber-500 text-white'
                    : 'bg-emerald-600 hover:bg-emerald-500 text-white'
                }`}
              >
                {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                <span>{isPlaying ? 'Pause Tick Stream' : 'Start Tick-by-Tick'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsPlaying(false);
                  if (intraTickPhase < 3) {
                    setIntraTickPhase((p) => p + 1);
                  } else {
                    setIntraTickPhase(0);
                    setCurrentTickIndex((prev) => Math.min(prev + 1, simResult.ticks.length - 1));
                  }
                }}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition-colors flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                <SkipForward className="w-3.5 h-3.5" />
                <span>Next Tick</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsPlaying(false);
                  setCurrentTickIndex(simResult.ticks.length - 1);
                  setIntraTickPhase(3);
                }}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition-colors flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                <FastForward className="w-3.5 h-3.5" />
                <span>Jump to End</span>
              </button>

              {/* Speed Selector */}
              <div className="flex items-center bg-slate-900 border border-slate-800 rounded-lg p-0.5 text-[11px] font-mono">
                {[1, 5, 10, 25, 50].map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setPlaybackSpeed(s)}
                    className={`px-2 py-1 rounded transition-colors ${
                      playbackSpeed === s
                        ? 'bg-indigo-600 text-white font-bold'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {s}x
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Progress Scrubber */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-400 font-mono tabular-nums">
              <span>
                Candle {currentTickIndex + 1} / {simResult.ticks.length} · Intra-Tick {(intraTickPhase || 0) + 1}/4 (
                {Math.round(((currentTickIndex + 1) / simResult.ticks.length) * 100)}%)
              </span>
              <span>
                Timestamp: <strong className="text-white">{currentTick?.time || '-'}</strong>
              </span>
            </div>
            <input
              type="range"
              aria-label="Simulation Timeline Scrubber"
              min={0}
              max={Math.max(0, simResult.ticks.length - 1)}
              value={currentTickIndex}
              onChange={(e) => {
                setIsPlaying(false);
                setCurrentTickIndex(Number(e.target.value));
                setIntraTickPhase(3);
              }}
              className="w-full h-2 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-indigo-500"
            />
          </div>

          {/* Live Tick Telemetry Grid */}
          {currentTick && (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 bg-[#090D16] border border-slate-800 rounded-xl p-3.5 font-mono tabular-nums">
              <div>
                <span className="text-[10px] font-sans text-slate-400 uppercase font-semibold block">
                  Live Tick LTP
                </span>
                <div className="text-base font-bold text-white mt-0.5">
                  <Rupee amount={liveIntraTickPrice} />
                </div>
                <span className="text-[10px] text-slate-500 block mt-0.5">
                  O: {currentTick.open} · H: {currentTick.high} · L: {currentTick.low}
                </span>
              </div>

              <div>
                <span className="text-[10px] font-sans text-slate-400 uppercase font-semibold block">
                  Indicator State
                </span>
                <div className="text-xs font-bold text-indigo-300 mt-1">
                  EMA9: {currentTick.ema9} / EMA21: {currentTick.ema21}
                </div>
                <span className="text-[10px] text-slate-400 block mt-0.5">
                  RSI(14): {currentTick.rsi14} · ST: {currentTick.supertrendDir}
                </span>
              </div>

              <div>
                <span className="text-[10px] font-sans text-slate-400 uppercase font-semibold block">
                  Position Status
                </span>
                {currentTick.inPosition ? (
                  <div className="mt-0.5">
                    <span className="text-xs font-bold text-emerald-400 block">
                      {currentTick.positionSide || 'BUY'} @ <Rupee amount={currentTick.entryPrice} />
                    </span>
                    <span className="text-[10px] text-slate-400 block mt-0.5">
                      SL: <Rupee amount={currentTick.stopLossPrice} /> · Tgt: <Rupee amount={currentTick.targetPrice} />
                      {currentTick.lockedProfitFloor !== undefined ? ` · Lock: ₹${currentTick.lockedProfitFloor}` : ''}
                    </span>
                  </div>
                ) : (
                  <span className="text-xs font-sans text-slate-500 mt-1 block">
                    Scanning Tick Triggers...
                  </span>
                )}
              </div>

              <div>
                <span className="text-[10px] font-sans text-slate-400 uppercase font-semibold block">
                  Unrealized MTM
                </span>
                <div
                  className={`text-base font-bold mt-0.5 ${
                    currentTick.unrealizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  <Rupee amount={currentTick.unrealizedPnl} showPlusSign={true} />
                </div>
                <span className="text-[10px] font-sans text-slate-500 block mt-0.5">
                  Open Mark-to-Market
                </span>
              </div>

              <div>
                <span className="text-[10px] font-sans text-slate-400 uppercase font-semibold block">
                  Realized Net P&L
                </span>
                <div
                  className={`text-base font-bold mt-0.5 ${
                    currentTick.realizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  <Rupee amount={currentTick.realizedPnl} showPlusSign={true} />
                </div>
                <span className="text-[10px] text-slate-400 block mt-0.5">
                  {currentTick.winCount}W / {currentTick.lossCount}L ({currentTick.tradesCompleted} Trades)
                </span>
              </div>

              <div>
                <span className="text-[10px] font-sans text-slate-400 uppercase font-semibold block">
                  Live Portfolio Equity
                </span>
                <div className="text-base font-bold text-white mt-0.5">
                  <Rupee amount={currentTick.currentCapital} />
                </div>
                <span className="text-[10px] text-rose-400 block mt-0.5">
                  Drawdown: -{currentTick.drawdownPct}%
                </span>
              </div>
            </div>
          )}

          {/* Tick Trigger Alert */}
          {currentTick?.event && (
            <div
              className={`p-3 rounded-lg border flex items-center gap-2.5 text-xs ${
                currentTick.event.type === 'TARGET'
                  ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300'
                  : currentTick.event.type === 'ENTRY'
                  ? 'bg-indigo-950/60 border-indigo-500/40 text-indigo-300'
                  : 'bg-rose-950/60 border-rose-500/40 text-rose-300'
              }`}
            >
              <Activity className="w-4 h-4 shrink-0" />
              <span>
                <strong>TICK ORDER TRIGGERED ({currentTick.time}):</strong> {currentTick.event.description}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Primary Quantitative Metrics Strip */}
      {metrics && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <div className="bg-[#121A2D] border border-slate-800 rounded-xl p-3.5">
            <div className="text-[11px] font-semibold text-slate-400">Net Profit (After charges)</div>
            <div
              className={`text-lg font-bold font-mono tabular-nums mt-1 ${
                metrics.netProfit >= 0 ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              <Rupee amount={metrics.netProfit} showPlusSign={true} iconClassName="w-3.5 h-3.5 inline -mt-0.5 mr-0.5" />
            </div>
            <div className="text-[10px] text-slate-400 mt-0.5 font-mono tabular-nums">
              ({metrics.netProfitPercent >= 0 ? '+' : ''}
              {metrics.netProfitPercent}%)
            </div>
          </div>

          <div className="bg-[#121A2D] border border-slate-800 rounded-xl p-3.5">
            <div className="text-[11px] font-semibold text-slate-400">Win Rate</div>
            <div className="text-lg font-bold font-mono text-white tabular-nums mt-1">
              {metrics.winRate}%
            </div>
            <div className="text-[10px] text-slate-400 mt-0.5 font-mono tabular-nums">
              {metrics.winningTrades}W / {metrics.losingTrades}L
            </div>
          </div>

          <div className="bg-[#121A2D] border border-slate-800 rounded-xl p-3.5">
            <div className="text-[11px] font-semibold text-slate-400">Profit Factor</div>
            <div className="text-lg font-bold font-mono text-white tabular-nums mt-1">
              {metrics.profitFactor}
            </div>
            <div className="text-[10px] text-slate-400 mt-0.5">Gross Win / Gross Loss</div>
          </div>

          <div className="bg-[#121A2D] border border-slate-800 rounded-xl p-3.5">
            <div className="text-[11px] font-semibold text-slate-400">Sharpe Ratio</div>
            <div className="text-lg font-bold font-mono text-white tabular-nums mt-1">
              {metrics.sharpeRatio}
            </div>
            <div className="text-[10px] text-slate-400 mt-0.5">Rf = 6.5% (RBI Repo)</div>
          </div>

          <div className="bg-[#121A2D] border border-slate-800 rounded-xl p-3.5">
            <div className="text-[11px] font-semibold text-slate-400">Max Drawdown</div>
            <div className="text-lg font-bold font-mono text-rose-400 tabular-nums mt-1">
              -{metrics.maxDrawdownPercent}%
            </div>
            <div className="text-[10px] text-slate-400 mt-0.5 font-mono tabular-nums">
              -<Rupee amount={metrics.maxDrawdown} iconClassName="w-2.5 h-2.5 inline -mt-0.5 mr-0.5" />
            </div>
          </div>

          <div className="bg-[#121A2D] border border-slate-800 rounded-xl p-3.5">
            <div className="text-[11px] font-semibold text-slate-400">Executed Trades</div>
            <div className="text-lg font-bold font-mono text-white tabular-nums mt-1">
              {metrics.totalTrades}
            </div>
            <div className="text-[10px] text-slate-400 mt-0.5 font-mono tabular-nums">
              Avg: <Rupee amount={metrics.averageTradePnl} iconClassName="w-2.5 h-2.5 inline -mt-0.5" />/trade
            </div>
          </div>
        </div>
      )}

      {metrics && (
        <div className="mt-3 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {[
            ['Gross P&L', metrics.grossPnl],
            ['Brokerage and charges', metrics.totalCharges],
            ['Average winner', metrics.averageWinningTrade],
            ['Average loser', metrics.averageLosingTrade],
            ['Expectancy / trade', metrics.expectancy],
            ['Average reward / risk', metrics.rewardRiskRatio],
            ['Largest win', metrics.largestWin],
            ['Largest loss', metrics.largestLoss],
            ['Longest win streak', metrics.maxConsecutiveWins],
            ['Longest loss streak', metrics.maxConsecutiveLosses],
            ['Average duration (min)', metrics.averageTradeDurationMinutes],
          ].map(([label, value]) => (
            <div key={String(label)} className="bg-[#121A2D] border border-slate-800 rounded-xl p-3">
              <div className="text-[10px] font-semibold text-slate-400">{label}</div>
              <div className="mt-1 text-sm font-bold font-mono text-white tabular-nums">
                {label === 'Longest win streak' || label === 'Longest loss streak' || label === 'Average duration (min)' || label === 'Average reward / risk'
                  ? (value ?? 0)
                  : <Rupee amount={Number(value || 0)} showPlusSign iconClassName="w-3 h-3 inline -mt-0.5 mr-0.5" />}
              </div>
            </div>
          ))}
        </div>
      )}

      {metrics && (
        <details className="mt-3 rounded-xl border border-slate-800 bg-[#0D1424]">
          <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-slate-200">Daily, monthly and yearly net P&L</summary>
          <div className="grid gap-4 p-4 pt-0 lg:grid-cols-3">
            {([
              ['Daily', metrics.dailyPerformance?.map(({ period, netPnl }) => ({ period, netPnl })) || []],
              ['Monthly', metrics.monthlyPerformance || []],
              ['Yearly', metrics.yearlyPerformance || []],
            ] as const).map(([title, rows]) => (
              <div key={title} className="max-h-64 overflow-auto rounded-lg border border-slate-800">
                <div className="sticky top-0 bg-slate-900 px-3 py-2 text-xs font-bold text-slate-300">{title}</div>
                {rows.length ? rows.map((row) => (
                  <div key={row.period} className="flex justify-between gap-3 border-t border-slate-800 px-3 py-2 text-xs">
                    <span className="text-slate-400">{row.period}</span>
                    <span className={row.netPnl >= 0 ? 'font-mono text-emerald-300' : 'font-mono text-rose-300'}><Rupee amount={row.netPnl} showPlusSign /></span>
                  </div>
                )) : <div className="px-3 py-2 text-xs text-slate-500">No dated trades.</div>}
              </div>
            ))}
          </div>
        </details>
      )}

      {/* Execution Governance Telemetry Strip */}
      {metrics && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-xl bg-[#0D1424] border border-slate-800 text-xs font-mono tabular-nums">
          <div className="flex flex-wrap items-center gap-3 text-slate-300">
            <span className="px-2 py-0.5 rounded bg-emerald-950/60 border border-emerald-700/40 text-emerald-300 font-semibold">
              Order Sequence: BUY → SELL {metrics.buyFirstSequenceApplied ? '(Active)' : ''}
            </span>
            <span className="px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-200">
              SL Jump Policy:{' '}
              <strong className={currentUser.settings?.squareOffOnSlJump !== false ? 'text-amber-300' : 'text-indigo-300'}>
                {currentUser.settings?.squareOffOnSlJump !== false ? 'Market Exit' : 'Limit Hold'}
              </strong>{' '}
              ({metrics.slJumpsTriggered || 0} triggered / {metrics.slJumpsWaited || 0} waited)
            </span>
          </div>
          {(metrics.marginRejectionsCount || 0) > 0 && (
            <span className="px-2.5 py-0.5 rounded bg-rose-950/70 border border-rose-700/60 text-rose-300 font-semibold">
              Insufficient Margin Skips: {metrics.marginRejectionsCount}
            </span>
          )}
        </div>
      )}

      {/* Equity Curve Chart (shown after running Walk-Forward or Instant Output) */}
      {metrics && (
        <div className="bg-[#121A2D] border border-slate-800 rounded-xl p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="text-sm font-bold text-white tracking-tight">
                {simulationMode === 'tick'
                  ? 'Walk-Forward Live Equity Trajectory'
                  : 'Historical Capital Equity Curve'}
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Starting Capital: <Rupee amount={simResult?.initialCapital ?? initialCapital} /> · OHLC-close fills with {simResult?.executionAssumptions.slippagePercent ?? currentUser.settings?.defaultSlippagePercent ?? 0.05}% slippage and half of {simResult?.executionAssumptions.bidAskSpreadPercent ?? currentUser.settings?.defaultBidAskSpreadPercent ?? 0}% assumed spread. When an OHLC bar touches both stop and target, the stop is assumed first. Bid/ask quotes are unavailable.
              </p>
            </div>
            <span className="text-xs font-mono text-slate-400 tabular-nums">
              {candleCount} One-minute Bars Evaluated
            </span>
          </div>
          {renderEquityCurve()}
        </div>
      )}

      {/* Trade Execution Ledger */}
      {metrics && metrics.trades.length > 0 && (
        <div className="bg-[#121A2D] border border-slate-800 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-white tracking-tight">
                Backtest Run Trade Ledger
              </h3>
              <p className="text-xs text-slate-400">
                Chronological execution log. Charges use entry/exit date schedules and configured per-order brokerage; pre-2024-10-01 exchange charges are estimated.
                {optionDatasetMeta ? ` · ${optionDatasetMeta.version} · ${optionDatasetMeta.providers.join(', ')} · ${optionDatasetMeta.completeBars}/${optionDatasetMeta.requestedBars} complete bars${optionDatasetMeta.timingsMs ? ` · data prep ${optionDatasetMeta.timingsMs.totalPreparation} ms (spot ${optionDatasetMeta.timingsMs.spotDownloadAndCache}, SQLite ${optionDatasetMeta.timingsMs.sqliteLoad}, options ${optionDatasetMeta.timingsMs.optionProviderFallback})` : ''}` : ''}
              </p>
            </div>
            <div className="flex items-center gap-3">
              <span className="text-xs font-mono text-slate-400 tabular-nums">
                {metrics.trades.length} Trades
              </span>
              <button
                type="button"
                onClick={handleDownloadBacktestOutputCsv}
                className="px-3 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-500 rounded-lg transition-colors flex items-center gap-1.5"
              >
                {caps.allowCsvExport ? (
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                ) : (
                  <Lock className="w-3.5 h-3.5 text-amber-300" />
                )}
                <span>{caps.allowCsvExport ? 'Export Run CSV' : 'Export CSV (Pro)'}</span>
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#090D16] text-slate-400 font-semibold uppercase tracking-wider text-[10px] border-b border-slate-800">
                <tr>
                  <th className="py-2.5 px-4">Trade ID</th>
                  <th className="py-2.5 px-4">Contract</th>
                  <th className="py-2.5 px-4">Entry Time</th>
                  <th className="py-2.5 px-4">Exit Time</th>
                  <th className="py-2.5 px-4 text-right">Entry Price</th>
                  <th className="py-2.5 px-4 text-right">Exit Price</th>
                  <th className="py-2.5 px-4 text-right">Gross P&L</th>
                  <th className="py-2.5 px-4 text-right">Brokerage & Charges</th>
                  <th className="py-2.5 px-4 text-right">Net P&L</th>
                  <th className="py-2.5 px-4 text-right">Exit Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800 font-mono tabular-nums">
                {metrics.trades.map((t) => (
                  <tr key={t.id} className="hover:bg-slate-800/40 transition-colors">
                    <td className="py-2.5 px-4 text-slate-400 text-[11px]">{t.id}</td>
                    <td className="py-2.5 px-4 font-sans font-semibold text-white">{t.contractDisplay}</td>
                    <td className="py-2.5 px-4 text-slate-400">{t.entryTime}</td>
                    <td className="py-2.5 px-4 text-slate-400">{t.exitTime || '-'}</td>
                    <td className="py-2.5 px-4 text-right"><Rupee amount={t.entryPrice} /></td>
                    <td className="py-2.5 px-4 text-right"><Rupee amount={t.exitPrice} /></td>
                    <td
                      className={`py-2.5 px-4 text-right font-semibold ${
                        t.grossPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      <Rupee amount={t.grossPnl} showPlusSign={true} />
                    </td>
                    <td className="py-2.5 px-4 text-right text-slate-400">
                      -<Rupee amount={t.brokerageAndTaxes} />
                    </td>
                    <td
                      className={`py-2.5 px-4 text-right font-bold ${
                        t.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      <Rupee amount={t.netPnl} showPlusSign={true} />
                    </td>
                    <td className="py-2.5 px-4 text-right font-sans text-[11px] text-slate-300">
                      {t.status.replace('_', ' ')}
                    </td>
                    {t.optionLegs?.length ? <td colSpan={10} className="px-4 pb-3 text-left text-[11px] text-slate-400">
                      {t.optionLegs.map(leg=><span key={leg.legId} className="mr-4 inline-block">{leg.action} {leg.contract}{leg.expiryDate ? ` · ${leg.expiryDate}` : ''} × {leg.quantity}: ref ₹{leg.entryReferencePrice?.toFixed(2) ?? '—'} → ₹{leg.exitReferencePrice?.toFixed(2) ?? '—'}; fill ₹{leg.entryPrice.toFixed(2)} → ₹{leg.exitPrice.toFixed(2)} · Gross ₹{leg.grossPnl.toFixed(2)} · Charges ₹{leg.charges.toFixed(2)}</span>)}
                      {t.chargeBreakdown ? <span className="block mt-1">Fees: brokerage ₹{t.chargeBreakdown.brokerage.toFixed(2)}, STT ₹{t.chargeBreakdown.stt.toFixed(2)}, exchange ₹{t.chargeBreakdown.exchangeTurnoverCharges.toFixed(2)}, GST ₹{t.chargeBreakdown.gst.toFixed(2)}, SEBI ₹{t.chargeBreakdown.sebiCharges.toFixed(2)}, stamp ₹{t.chargeBreakdown.stampDuty.toFixed(2)} · {t.chargeBreakdown.scheduleId || 'equity schedule'}{t.chargeBreakdown.usesEstimatedLegacyExchangeRates ? ' · legacy exchange-rate estimate' : ''}</span> : null}
                    </td> : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Raw Data & Options Inspector Modal */}
      {isInspectorOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6 animate-in fade-in duration-200">
          <div className="bg-[#0C111E] border border-slate-700/80 rounded-2xl w-full max-w-6xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden">
            {/* Modal Header */}
            <div className="p-4 sm:p-5 border-b border-slate-800 bg-[#090D16] flex items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-xl bg-indigo-950/70 border border-indigo-700/50 text-indigo-400">
                  <Database className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-white flex items-center gap-2">
                    <span>Persistent Candle File & Options Data Inspector</span>
                    <span className="text-xs px-2 py-0.5 rounded bg-emerald-950/80 text-emerald-400 border border-emerald-800 font-mono">
                      {inspectorTab === 'underlying'
                        ? `${inspectorSymbol}_${inspectorInterval}.json`
                        : `${inspectorSymbol} rolling ATM ${inspectorOptionType} (${inspectorInterval})`}
                    </span>
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Verify raw persistent single-file disk cache and institutional options chain data across all timeframes.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsInspectorOpen(false)}
                className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white transition-colors"
                title="Close Inspector"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Navigation Tabs & Top Controls */}
            <div className="px-5 py-3 border-b border-slate-800 bg-[#0A0F1D] flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <div className="inline-flex rounded-lg bg-slate-900 p-0.5 border border-slate-800 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setInspectorTab('underlying');
                      refreshInspectorData('underlying');
                    }}
                    className={`px-3 py-1.5 rounded-md font-semibold transition-all flex items-center gap-1.5 ${
                      inspectorTab === 'underlying'
                        ? 'bg-indigo-600 text-white shadow-sm'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    <HardDrive className="w-3.5 h-3.5" />
                    <span>Underlying Disk File</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setInspectorTab('options');
                      refreshInspectorData('options');
                    }}
                    className={`px-3 py-1.5 rounded-md font-semibold transition-all flex items-center gap-1.5 ${
                      inspectorTab === 'options'
                        ? 'bg-amber-600 text-white shadow-sm'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    <span>Rolling Option History</span>
                  </button>
                </div>

                {/* Symbol Switcher */}
                <select
                  value={inspectorSymbol}
                  onChange={(e) => {
                    const newSym = e.target.value;
                    const defStrike = newSym === 'BANKNIFTY' ? 54000 : newSym === 'FINNIFTY' ? 24700 : newSym === 'SENSEX' ? 81000 : newSym === 'TATAMOTORS' ? 950 : 24800;
                    setInspectorSymbol(newSym);
                    setInspectorStrike(defStrike);
                    refreshInspectorData(inspectorTab, newSym, inspectorInterval, defStrike, inspectorOptionType);
                  }}
                  className="bg-[#070A12] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500 font-bold"
                >
                  {['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'SENSEX', 'TATAMOTORS', 'RELIANCE', 'TCS', 'INFY', 'HDFCBANK', 'ICICIBANK'].map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>

                {/* Interval Switcher */}
                <select
                  value={inspectorInterval}
                  onChange={(e) => {
                    const newInt = e.target.value;
                    setInspectorInterval(newInt);
                    refreshInspectorData(inspectorTab, inspectorSymbol, newInt, inspectorStrike, inspectorOptionType);
                  }}
                  className="bg-[#070A12] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500 font-mono"
                >
                  {['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w'].map((int) => (
                    <option key={int} value={int}>{int}</option>
                  ))}
                </select>

                {/* Options Controls (Strike & CE/PE) */}
                {inspectorTab === 'options' && (
                  <div className="flex items-center gap-1.5">
                    <div className="inline-flex rounded-lg bg-slate-900 p-0.5 border border-slate-800 text-xs">
                      <button
                        type="button"
                        onClick={() => {
                          setInspectorOptionType('CE');
                          refreshInspectorData('options', inspectorSymbol, inspectorInterval, inspectorStrike, 'CE');
                        }}
                        className={`px-2.5 py-1 rounded font-bold transition-colors ${
                          inspectorOptionType === 'CE' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        CE
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setInspectorOptionType('PE');
                          refreshInspectorData('options', inspectorSymbol, inspectorInterval, inspectorStrike, 'PE');
                        }}
                        className={`px-2.5 py-1 rounded font-bold transition-colors ${
                          inspectorOptionType === 'PE' ? 'bg-rose-600 text-white' : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        PE
                      </button>
                    </div>

                    <span className="rounded-lg bg-slate-900 border border-slate-800 px-2.5 py-1.5 text-[11px] font-semibold text-slate-300">Rolling ATM options</span>
                  </div>
                )}
              </div>

              {/* Action Buttons: Search & Direct Download */}
              <div className="flex items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-slate-500" />
                  <input
                    type="text"
                    placeholder="Search Date / Price..."
                    value={inspectorSearch}
                    onChange={(e) => setInspectorSearch(e.target.value)}
                    className="pl-8 pr-3 py-1.5 bg-[#070A12] border border-slate-700 rounded-lg text-xs text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500 w-44 sm:w-56"
                  />
                </div>

                <button
                  type="button"
                  onClick={() => {
                    if (inspectorTab === 'underlying') {
                      handleDownloadPersistentFile(inspectorSymbol, inspectorInterval);
                    } else {
                      handleDownloadOptionsData(inspectorSymbol, inspectorInterval, '1y', inspectorOptionType);
                    }
                  }}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition-colors flex items-center gap-1.5 shadow-sm shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download CSV</span>
                </button>
              </div>
            </div>

            {/* Inspector Metadata & Greeks Bar */}
            <div className="px-5 py-2.5 bg-[#090D16] border-b border-slate-800 text-xs font-mono text-slate-400 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <span className="flex items-center gap-1 text-emerald-400">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Verified Single Persistent File</span>
                </span>
                <span>·</span>
                <span>
                  Feed: <strong className="text-indigo-300">Exchange Persistent Cache</strong>
                </span>
                <span>·</span>
                <span>Total Loaded: <strong className="text-white">{inspectorCandles.length}</strong> bars</span>
                {inspectorCandles.length > 0 && (
                  <>
                    <span>·</span>
                    <span>Span: {inspectorCandles[0]?.time} → {inspectorCandles[inspectorCandles.length - 1]?.time}</span>
                  </>
                )}
              </div>

              {inspectorTab === 'options' && inspectorCandles.length > 0 && (
                <div className="flex items-center gap-4 text-slate-300">
                  <span>Spot: <strong className="text-white">₹{inspectorCandles[inspectorCandles.length - 1]?.underlyingSpot || '-'}</strong></span>
                  <span>IV: <strong className="text-amber-400">{inspectorCandles[inspectorCandles.length - 1]?.iv || 16}%</strong></span>
                  <span>Delta: <strong className="text-indigo-400">{inspectorCandles[inspectorCandles.length - 1]?.delta || '-'}</strong></span>
                  <span>Theta: <strong className="text-rose-400">{inspectorCandles[inspectorCandles.length - 1]?.theta || '-'}</strong></span>
                  <span>Gamma: <strong className="text-cyan-400">{inspectorCandles[inspectorCandles.length - 1]?.gamma || '-'}</strong></span>
                </div>
              )}
            </div>

            {/* Raw Bars Table */}
            <div className="flex-1 overflow-auto max-h-[55vh] p-0">
              {isInspectorLoading ? (
                <div className="p-16 flex flex-col items-center justify-center gap-3 text-slate-400 text-xs">
                  <RefreshCw className="w-6 h-6 animate-spin text-indigo-400" />
                  <span>Reading and verifying persistent file from disk...</span>
                </div>
              ) : inspectorCandles.length === 0 ? (
                <div className="p-16 text-center text-slate-500 text-xs">
                  No candles found for {inspectorSymbol} {inspectorInterval}.
                </div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#070A12] text-slate-400 uppercase tracking-wider text-[10px] font-semibold sticky top-0 border-b border-slate-800 z-10">
                    <tr>
                      <th className="py-2.5 px-4">#</th>
                      <th className="py-2.5 px-4">Date / Time</th>
                      {inspectorTab === 'options' && (
                        <>
                          <th className="py-2.5 px-4 text-right">Spot Price</th>
                          <th className="py-2.5 px-4 text-right">Strike</th>
                          <th className="py-2.5 px-4 text-center">Type</th>
                          <th className="py-2.5 px-4">Contemporaneous Expiry</th>
                        </>
                      )}
                      <th className="py-2.5 px-4 text-right">Open</th>
                      <th className="py-2.5 px-4 text-right">High</th>
                      <th className="py-2.5 px-4 text-right">Low</th>
                      <th className="py-2.5 px-4 text-right">Close</th>
                      <th className="py-2.5 px-4 text-right">Volume</th>
                      {inspectorTab === 'options' ? (
                        <>
                          <th className="py-2.5 px-4 text-right text-amber-400">IV%</th>
                          <th className="py-2.5 px-4 text-right text-indigo-400">Delta</th>
                          <th className="py-2.5 px-4 text-right text-rose-400">Theta</th>
                        </>
                      ) : (
                        <th className="py-2.5 px-4 text-right">Bar Change%</th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80 font-mono tabular-nums text-slate-200">
                    {inspectorCandles
                      .filter((c) => !inspectorSearch || c.time?.toLowerCase().includes(inspectorSearch.toLowerCase()))
                      .slice(-500) // View most recent 500 rows for high performance
                      .map((c, idx) => {
                        const changePct = ((c.close - c.open) / (c.open || 1)) * 100;
                        return (
                          <tr key={c.timestamp || idx} className="hover:bg-slate-800/40 transition-colors">
                            <td className="py-2 px-4 text-slate-500 text-[11px]">{idx + 1}</td>
                            <td className="py-2 px-4 text-white font-medium">{c.time}</td>
                            {inspectorTab === 'options' && (
                              <>
                                <td className="py-2 px-4 text-right text-slate-300">₹{c.underlyingSpot?.toFixed(2)}</td>
                                <td className="py-2 px-4 text-right font-bold text-white">{c.strike}</td>
                                <td className="py-2 px-4 text-center">
                                  <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${c.optionType === 'CE' ? 'bg-emerald-950 text-emerald-400' : 'bg-rose-950 text-rose-400'}`}>
                                    {c.optionType}
                                  </span>
                                </td>
                                <td className="py-2 px-4 text-slate-400 text-[11px]">{c.expiryDate || '-'}</td>
                              </>
                            )}
                            <td className="py-2 px-4 text-right">₹{c.open?.toFixed(2)}</td>
                            <td className="py-2 px-4 text-right text-emerald-400">₹{c.high?.toFixed(2)}</td>
                            <td className="py-2 px-4 text-right text-rose-400">₹{c.low?.toFixed(2)}</td>
                            <td className="py-2 px-4 text-right font-bold text-white">₹{c.close?.toFixed(2)}</td>
                            <td className="py-2 px-4 text-right text-slate-400">{c.volume?.toLocaleString()}</td>
                            {inspectorTab === 'options' ? (
                              <>
                                <td className="py-2 px-4 text-right text-amber-400">{c.iv || 16}%</td>
                                <td className="py-2 px-4 text-right text-indigo-400">{c.delta || '-'}</td>
                                <td className="py-2 px-4 text-right text-rose-400">{c.theta || '-'}</td>
                              </>
                            ) : (
                              <td className={`py-2 px-4 text-right font-bold ${changePct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                                {changePct >= 0 ? '+' : ''}{changePct.toFixed(2)}%
                              </td>
                            )}
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              )}
            </div>

            {/* Modal Footer */}
            <div className="p-4 border-t border-slate-800 bg-[#090D16] flex items-center justify-between text-xs text-slate-400">
              <span>Showing up to 500 latest sequential bars directly from persistent JSON storage on disk.</span>
              <button
                type="button"
                onClick={() => setIsInspectorOpen(false)}
                className="px-4 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-semibold transition-colors"
              >
                Close Inspector
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
