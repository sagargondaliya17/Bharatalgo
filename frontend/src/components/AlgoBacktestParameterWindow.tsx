import React, { useState, useRef } from 'react';
import {
  AlgoBacktestParams,
  BreakEvenScope,
  ExecutionProductMode,
  ExpiryType,
  IndicatorConfig,
  MarketSegment,
  OrbBreakoutConfig,
  OverallMomentumType,
  OverallRiskType,
  ReentryModeType,
  RuleCondition,
  SegmentCategory,
  SquareOffMode,
  Strategy,
  StrategyOptionLeg,
  StrategyType,
  StrikeSelectionType,
  TrailingOptionMode,
  UnderlyingSource,
} from '../types/trading';
import { TierCapabilities, getOfficialNseLotSize } from '../core/calculations';
import {
  DatePresetKey,
  INDEX_SYMBOLS,
  STOCK_SYMBOLS,
  computeDateRangeFromPreset,
} from '../core/algoBacktestConfig';
import {
  ChevronDown,
  ChevronUp,
  Crown,
  Download,
  Eye,
  EyeOff,
  HardDrive,
  Lock,
  Play,
  Plus,
  Save,
  Sliders,
  Trash2,
  Upload,
  Zap,
  RefreshCw,
} from 'lucide-react';

interface StoredFileMeta {
  fileName: string;
  symbol: string;
  interval: string;
  totalStoredBars: number;
  newlyAppendedBars: number;
  earliestBarTime: string;
  latestBarTime: string;
  lastUpdatedIso: string;
}

interface AlgoBacktestParameterWindowProps {
  strategyName: string;
  onStrategyNameChange: (name: string) => void;
  strategyType: StrategyType;
  symbol: string;
  backtestInterval: string;
  onBacktestIntervalChange: (interval:string)=>void;
  onSymbolChange: (symbol: string) => void;
  segment: MarketSegment;
  onSegmentChange: (segment: MarketSegment) => void;
  params: AlgoBacktestParams;
  onParamsChange: (next: AlgoBacktestParams) => void;
  legs: StrategyOptionLeg[];
  onLegsChange: (legs: StrategyOptionLeg[]) => void;
  orbConfig?: OrbBreakoutConfig;
  onOrbConfigChange: (next: OrbBreakoutConfig | undefined) => void;
  indicators: IndicatorConfig[];
  entryRules: RuleCondition[];
  equityShares: number;
  onEquitySharesChange: (shares: number) => void;
  caps: TierCapabilities;
  onOpenUpgradeModal: () => void;
  onDeployLive?: () => void;
  activeFileMeta: StoredFileMeta | null;
  candleCount: number;
  isLoadingData: boolean;
  onRunWalkForward: () => void;
  onRunInstantOutput: () => void;
  onSaveStrategy: () => void;
  onHideWindow: () => void;
  onOpenInspector: () => void;
  onDownloadCsv: () => void;
  onExportConfig: () => void;
  onImportConfig: (file: File) => void;
  promptSourceBadge?: string | null;
}

export const AlgoBacktestParameterWindow: React.FC<AlgoBacktestParameterWindowProps> = ({
  strategyName,
  onStrategyNameChange,
  strategyType,
  symbol,
  backtestInterval,
  onBacktestIntervalChange,
  onSymbolChange,
  segment,
  onSegmentChange,
  params,
  onParamsChange,
  legs,
  onLegsChange,
  orbConfig,
  onOrbConfigChange,
  indicators,
  entryRules,
  equityShares,
  onEquitySharesChange,
  caps,
  onOpenUpgradeModal,
  onDeployLive,
  activeFileMeta,
  candleCount,
  isLoadingData,
  onRunWalkForward,
  onRunInstantOutput,
  onSaveStrategy,
  onHideWindow,
  onOpenInspector,
  onDownloadCsv,
  onExportConfig,
  onImportConfig,
  promptSourceBadge,
}) => {
  const [isLegBuilderExpanded, setIsLegBuilderExpanded] = useState(true);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Draft state for "Add Leg" builder row (mirrors AlgoTest Leg Builder)
  const [draftSegmentType, setDraftSegmentType] = useState<'FUTURES' | 'OPTIONS'>(legs[0]?.optionType === 'FUT' ? 'FUTURES' : 'OPTIONS');
  const [draftLots, setDraftLots] = useState<number>(legs[0]?.lots || 1);
  const [draftAction, setDraftAction] = useState<'BUY' | 'SELL'>(legs[0]?.action || 'SELL');
  const [draftOptionType, setDraftOptionType] = useState<'CE' | 'PE'>(legs[0]?.optionType === 'PE' ? 'PE' : 'CE');
  const [draftExpiry, setDraftExpiry] = useState<ExpiryType>(legs[0]?.expiryType || 'CURRENT_WEEKLY');
  const [draftCriteria, setDraftCriteria] = useState<'STRIKE_TYPE' | 'PREMIUM_CLOSEST' | 'DELTA_CLOSEST' | 'POINTS_OFFSET'>(
    legs[0]?.strikeSelection === 'PREMIUM_CLOSEST' || legs[0]?.strikeSelection === 'DELTA_CLOSEST' || legs[0]?.strikeSelection === 'POINTS_OFFSET'
      ? legs[0].strikeSelection
      : 'STRIKE_TYPE'
  );
  const [draftStrikeType, setDraftStrikeType] = useState<StrikeSelectionType>(
    legs[0] && !['PREMIUM_CLOSEST', 'DELTA_CLOSEST', 'POINTS_OFFSET'].includes(legs[0].strikeSelection)
      ? legs[0].strikeSelection
      : 'ATM'
  );
  const [draftTargetPremium, setDraftTargetPremium] = useState<number>(legs[0]?.targetPremium || 25);
  const [draftTargetDelta, setDraftTargetDelta] = useState<number>(legs[0]?.targetDelta ?? (draftOptionType === 'PE' ? -0.25 : 0.25));
  const [draftStrikePrice, setDraftStrikePrice] = useState<number>(legs[0]?.strikePrice || 0);
  const [draftError, setDraftError] = useState('');

  const lotSize = getOfficialNseLotSize(symbol, segment);
  const availableSymbols = params.segmentTab === 'INDEX_FNO' ? INDEX_SYMBOLS : STOCK_SYMBOLS;

  const updateParams = (patch: Partial<AlgoBacktestParams>) => {
    onParamsChange({ ...params, ...patch });
  };

  const handleSegmentTabSwitch = (tab: SegmentCategory) => {
    if (tab === 'INDEX_FNO') {
      const nextSym = (INDEX_SYMBOLS as readonly string[]).includes(symbol) ? symbol : 'NIFTY';
      onSegmentChange('FNO');
      onSymbolChange(nextSym);
      updateParams({ segmentTab: 'INDEX_FNO' });
    } else {
      const nextSym = (STOCK_SYMBOLS as readonly string[]).includes(symbol) ? symbol : 'RELIANCE';
      onSegmentChange('EQUITY');
      onSymbolChange(nextSym);
      updateParams({ segmentTab: 'STOCKS_CASH_FNO' });
    }
  };

  const handleAddDraftLeg = () => {
    const cleanLots = Math.max(1, draftLots || 1);
    const isFut = draftSegmentType === 'FUTURES';
    if (!isFut && draftCriteria === 'POINTS_OFFSET' && (!Number.isFinite(draftStrikePrice) || draftStrikePrice <= 0)) {
      setDraftError('Enter a positive exact strike price before adding this leg.');
      return;
    }
    setDraftError('');
    const strikeSel: StrikeSelectionType = isFut
      ? 'ATM'
      : draftCriteria === 'PREMIUM_CLOSEST'
      ? 'PREMIUM_CLOSEST'
      : draftCriteria === 'DELTA_CLOSEST'
      ? 'DELTA_CLOSEST'
      : draftCriteria === 'POINTS_OFFSET'
      ? 'POINTS_OFFSET'
      : draftStrikeType;

    const newLeg: StrategyOptionLeg = {
      id: `leg-${Date.now()}`,
      name: isFut
        ? `${symbol} ${draftAction} FUT`
        : `${symbol} ${draftAction} ${strikeSel === 'PREMIUM_CLOSEST' ? `₹${draftTargetPremium}` : strikeSel === 'DELTA_CLOSEST' ? `Δ${draftTargetDelta}` : strikeSel === 'POINTS_OFFSET' ? `STRIKE ${draftStrikePrice}` : strikeSel} ${draftOptionType}`,
      action: draftAction,
      optionType: isFut ? 'FUT' : draftOptionType,
      expiryType: draftExpiry,
      strikeSelection: strikeSel,
      targetPremium: strikeSel === 'PREMIUM_CLOSEST' ? draftTargetPremium : undefined,
      targetDelta: strikeSel === 'DELTA_CLOSEST' ? draftTargetDelta : undefined,
      strikePrice: strikeSel === 'POINTS_OFFSET' ? draftStrikePrice : undefined,
      lots: cleanLots,
      lotSize,
      quantity: cleanLots * lotSize,
      stopLossType: strikeSel === 'PREMIUM_CLOSEST' ? 'PREMIUM_PRICE' : 'PERCENT',
      stopLossValue: strikeSel === 'PREMIUM_CLOSEST' ? Math.round(draftTargetPremium * 1.2) : 20,
      reEntryMode: params.overallReentryOnSl.enabled ? 'ASAP' : 'NONE',
      maxReEntries: params.overallReentryOnSl.maxCount || 1,
    };

    if (params.segmentTab === 'STOCKS_CASH_FNO' && !isFut) {
      onSegmentChange('FNO');
    }
    onLegsChange([...legs, newLeg]);
  };

  const handleUpdateLeg = (id: string, patch: Partial<StrategyOptionLeg>) => {
    onLegsChange(
      legs.map((l) => {
        if (l.id !== id) return l;
        const nextLots = patch.lots !== undefined ? Math.max(1, patch.lots) : l.lots;
        return {
          ...l,
          ...patch,
          lots: nextLots,
          lotSize,
          quantity: nextLots * lotSize,
        };
      })
    );
  };

  const handleRemoveLeg = (id: string) => {
    onLegsChange(legs.filter((l) => l.id !== id));
  };

  const handlePresetRangeClick = (preset: DatePresetKey) => {
    const rangeMap: Record<DatePresetKey, string> = {
      '1M': '1mo',
      '3M': '3mo',
      '6M': '6mo',
      '1Y': '1y',
      '2Y': '2y',
      '3Y': '3y',
      '5Y': '5y',
    };
    const token = rangeMap[preset];
    if ((preset === '2Y' || preset === '3Y' || preset === '5Y') && !caps.allowedDailyRanges.includes(token)) {
      onOpenUpgradeModal();
      return;
    }
    const { startDate, endDate } = computeDateRangeFromPreset(preset);
    updateParams({ startDate, endDate });
  };

  const timePresets: DatePresetKey[] = ['1M', '3M', '6M', '1Y', '2Y', '3Y', '5Y'];

  return (
    <section
      aria-label="Backtest Strategy Parameters Window"
      data-testid="algo-backtest-parameter-window"
      className="bg-[#0C111E] border border-slate-800 rounded-xl overflow-hidden"
    >
      {/* Top Bar: Parameter Window Title + Import/Export/Hide */}
      <div className="px-5 py-3.5 bg-[#090D16] border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 min-w-0 flex-1">
          <div className="flex items-center gap-2 shrink-0">
            <Sliders className="w-4 h-4 text-indigo-400" />
            <span className="text-sm font-bold text-white tracking-tight">
              Strategy Parameters
            </span>
          </div>
          <label htmlFor="algo-param-strategy-name" className="sr-only">
            Strategy Name
          </label>
          <input
            id="algo-param-strategy-name"
            type="text"
            value={strategyName}
            onChange={(e) => onStrategyNameChange(e.target.value)}
            className="bg-[#0F172A] border border-slate-700/80 rounded-lg px-3 py-1.5 text-xs font-semibold text-white focus:outline-none focus:border-indigo-500 min-w-[220px] max-w-md flex-1"
            placeholder="Strategy Title"
          />
          <span className="text-[11px] font-mono text-slate-400 whitespace-nowrap">
            {strategyType.replace(/_/g, ' ')}
            {promptSourceBadge ? ` · ${promptSourceBadge}` : ''}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.algtst"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onImportConfig(file);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-semibold text-slate-200 flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <Upload className="w-3.5 h-3.5 text-indigo-400" />
            <span>Import Config</span>
          </button>
          <button
            type="button"
            onClick={onExportConfig}
            className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-semibold text-slate-200 flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <Download className="w-3.5 h-3.5 text-indigo-400" />
            <span>Export JSON</span>
          </button>
          <button
            type="button"
            onClick={onHideWindow}
            className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-semibold text-slate-300 flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <EyeOff className="w-3.5 h-3.5 text-slate-400" />
            <span>Hide Window</span>
          </button>
        </div>
      </div>

      {/* Segment Tabs (AlgoTest Top Segment Strip) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 border-b border-slate-800 bg-[#0A0F1D]">
        <button
          type="button"
          onClick={() => handleSegmentTabSwitch('INDEX_FNO')}
          className={`px-5 py-3 text-left transition-colors border-b-2 ${
            params.segmentTab === 'INDEX_FNO'
              ? 'border-indigo-500 bg-[#0F172A] text-white'
              : 'border-transparent text-slate-400 hover:text-slate-200 hover:bg-slate-900/50'
          }`}
        >
          <div className="text-xs font-bold">Index F&amp;O</div>
          <div className="text-[11px] font-mono text-indigo-300/90 mt-0.5 truncate">
            NIFTY | BANKNIFTY | FINNIFTY | SENSEX | MIDCPNIFTY
          </div>
        </button>

        <button
          type="button"
          onClick={() => handleSegmentTabSwitch('STOCKS_CASH_FNO')}
          className={`px-5 py-3 text-left transition-colors border-b-2 sm:border-l sm:border-l-slate-800 ${
            params.segmentTab === 'STOCKS_CASH_FNO'
              ? 'border-indigo-500 bg-[#0F172A] text-white'
              : 'border-transparent text-slate-400 hover:text-slate-200 hover:bg-slate-900/50'
          }`}
        >
          <div className="text-xs font-bold">Stocks - Cash / F&amp;O</div>
          <div className="text-[11px] font-mono text-slate-400 mt-0.5 truncate">
            RELIANCE | TATAMOTORS | HDFCBANK | INFY | TCS | ICICIBANK | SBIN | ITC
          </div>
        </button>
      </div>

      {/* Main Parameter Grid */}
      <div className="p-5 space-y-5">
        {/* ROW 1: Instrument Settings + Entry Settings */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Left: Instrument Settings */}
          <div className="lg:col-span-5 bg-[#090D16] border border-slate-800 rounded-xl p-4 space-y-4">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
              Instrument settings
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
              <div>
                <label
                  htmlFor="algo-instrument-select"
                  className="block text-[11px] font-semibold text-slate-400 mb-1"
                >
                  {params.segmentTab === 'INDEX_FNO' ? 'Index' : 'Stock Symbol'}
                </label>
                <select
                  id="algo-instrument-select"
                  value={symbol}
                  onChange={(e) => onSymbolChange(e.target.value)}
                  className="w-full bg-[#0F172A] border border-slate-700 rounded-lg px-3 py-2 text-xs font-bold text-white focus:outline-none focus:border-indigo-500"
                >
                  {availableSymbols.map((sym) => (
                    <option key={sym} value={sym}>
                      {sym}
                    </option>
                  ))}
                  {!(availableSymbols as readonly string[]).includes(symbol) && (
                    <option value={symbol}>{symbol}</option>
                  )}
                </select>
              </div>

              <div>
                <span className="block text-[11px] font-semibold text-slate-400 mb-1">
                  Underlying from
                </span>
                <div className="grid grid-cols-2 rounded-lg bg-[#0F172A] p-0.5 border border-slate-700 text-xs">
                  {(['CASH', 'FUTURES'] as UnderlyingSource[]).map((src) => (
                    <button
                      key={src}
                      type="button"
                      onClick={() => updateParams({ underlyingFrom: src })}
                      className={`py-1.5 rounded-md font-semibold transition-colors whitespace-nowrap shrink-0 ${
                        params.underlyingFrom === src
                          ? 'bg-indigo-600 text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {src === 'CASH' ? 'Cash' : 'Futures'}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {params.segmentTab === 'STOCKS_CASH_FNO' && (
              <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between gap-3">
                <label htmlFor="algo-equity-shares" className="text-[11px] font-semibold text-slate-400">
                  Cash Quantity (Shares)
                </label>
                <input
                  id="algo-equity-shares"
                  type="number"
                  min={1}
                  value={equityShares}
                  onChange={(e) => onEquitySharesChange(Math.max(1, Number(e.target.value) || 1))}
                  className="w-28 bg-[#0F172A] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white text-right focus:outline-none focus:border-indigo-500 tabular-nums"
                />
              </div>
            )}
          </div>

          {/* Right: Entry Settings */}
          <div className="lg:col-span-7 bg-[#090D16] border border-slate-800 rounded-xl p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                Entry settings
              </h3>
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-semibold text-slate-400">Strategy Type:</span>
                <div className="inline-flex rounded-lg bg-[#0F172A] p-0.5 border border-slate-700 text-xs">
                  {(['Intraday', 'BTST', 'Positional'] as ExecutionProductMode[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => updateParams({ strategyMode: mode })}
                      className={`px-3 py-1 rounded-md font-semibold transition-colors whitespace-nowrap shrink-0 ${
                        params.strategyMode === mode
                          ? 'bg-indigo-600 text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {mode}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <label
                  htmlFor="algo-entry-time"
                  className="block text-[11px] font-semibold text-slate-400 mb-1"
                >
                  Entry Time (IST)
                </label>
                <input
                  id="algo-entry-time"
                  type="time"
                  value={params.entryTime}
                  onChange={(e) => updateParams({ entryTime: e.target.value })}
                  className="w-full bg-[#0F172A] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-indigo-500 tabular-nums"
                />
              </div>

              <div>
                <label
                  htmlFor="algo-exit-time"
                  className="block text-[11px] font-semibold text-slate-400 mb-1"
                >
                  Exit Time (IST)
                </label>
                <input
                  id="algo-exit-time"
                  type="time"
                  value={params.exitTime}
                  onChange={(e) => updateParams({ exitTime: e.target.value })}
                  className="w-full bg-[#0F172A] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-indigo-500 tabular-nums"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label
                    htmlFor="algo-no-reentry-toggle"
                    className="text-[11px] font-semibold text-slate-400 cursor-pointer"
                  >
                    No re-entry after
                  </label>
                  <input
                    id="algo-no-reentry-toggle"
                    type="checkbox"
                    checked={params.noReentryAfterEnabled}
                    onChange={(e) => updateParams({ noReentryAfterEnabled: e.target.checked })}
                    className="accent-indigo-500 h-3.5 w-3.5 cursor-pointer"
                  />
                </div>
                <input
                  aria-label="No re-entry after time"
                  type="time"
                  disabled={!params.noReentryAfterEnabled}
                  value={params.noReentryAfterTime}
                  onChange={(e) => updateParams({ noReentryAfterTime: e.target.value })}
                  className="w-full bg-[#0F172A] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white disabled:opacity-40 focus:outline-none focus:border-indigo-500 tabular-nums"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label
                    htmlFor="algo-stop-monitor-toggle"
                    className="text-[11px] font-semibold text-slate-400 cursor-pointer"
                  >
                    Stop monitoring
                  </label>
                  <input
                    id="algo-stop-monitor-toggle"
                    type="checkbox"
                    checked={params.stopMonitoringAfterEnabled}
                    onChange={(e) => updateParams({ stopMonitoringAfterEnabled: e.target.checked })}
                    className="accent-indigo-500 h-3.5 w-3.5 cursor-pointer"
                  />
                </div>
                <input
                  aria-label="Stop monitoring after time"
                  type="time"
                  disabled={!params.stopMonitoringAfterEnabled}
                  value={params.stopMonitoringAfterTime}
                  onChange={(e) => updateParams({ stopMonitoringAfterTime: e.target.value })}
                  className="w-full bg-[#0F172A] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white disabled:opacity-40 focus:outline-none focus:border-indigo-500 tabular-nums"
                />
              </div>
            </div>
          </div>
        </div>

        {/* ROW 2: Legwise Settings + Collapsible Leg Builder */}
        <div className="bg-[#090D16] border border-slate-800 rounded-xl p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4 pb-3 border-b border-slate-800/80">
            <div className="flex flex-wrap items-center gap-6">
              <div className="flex items-center gap-2.5">
                <span className="text-xs font-bold text-slate-300">Square Off:</span>
                <div className="inline-flex rounded-lg bg-[#0F172A] p-0.5 border border-slate-700 text-xs">
                  {(['PARTIAL', 'COMPLETE'] as SquareOffMode[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => updateParams({ squareOffMode: mode })}
                      className={`px-3 py-1 rounded-md font-semibold transition-colors whitespace-nowrap shrink-0 ${
                        params.squareOffMode === mode
                          ? 'bg-indigo-600 text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {mode === 'PARTIAL' ? 'Partial' : 'Complete'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2.5">
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={params.trailSlToBreakEven}
                    onChange={(e) => updateParams({ trailSlToBreakEven: e.target.checked })}
                    className="accent-indigo-500 h-4 w-4 cursor-pointer"
                  />
                  <span>Trail SL to Break-even price</span>
                </label>

                <div className="inline-flex rounded-lg bg-[#0F172A] p-0.5 border border-slate-700 text-[11px]">
                  {(['ALL_LEGS', 'SL_LEGS'] as BreakEvenScope[]).map((scope) => (
                    <button
                      key={scope}
                      type="button"
                      disabled={!params.trailSlToBreakEven}
                      onClick={() => updateParams({ breakEvenScope: scope })}
                      className={`px-2.5 py-1 rounded-md font-semibold transition-colors disabled:opacity-40 whitespace-nowrap shrink-0 ${
                        params.breakEvenScope === scope
                          ? 'bg-indigo-600 text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {scope === 'ALL_LEGS' ? 'All Legs' : 'SL Legs'}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setIsLegBuilderExpanded(!isLegBuilderExpanded)}
              className="text-xs font-semibold text-indigo-400 hover:text-indigo-300 flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              <span>Leg Builder ({legs.length} active)</span>
              {isLegBuilderExpanded ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>
          </div>

          {/* Collapsible Leg Builder Controls (Screenshot 2) */}
          {isLegBuilderExpanded && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3 items-end">
                <div>
                  <span className="block text-[11px] font-semibold text-slate-400 mb-1">
                    Select segments
                  </span>
                  <div className="grid grid-cols-2 rounded-lg bg-[#0F172A] p-0.5 border border-slate-700 text-xs">
                    {(['FUTURES', 'OPTIONS'] as const).map((seg) => (
                      <button
                        key={seg}
                        type="button"
                        onClick={() => setDraftSegmentType(seg)}
                        className={`py-1.5 rounded-md font-semibold transition-colors whitespace-nowrap shrink-0 ${
                          draftSegmentType === seg
                            ? 'bg-indigo-600 text-white'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        {seg === 'FUTURES' ? 'Futures' : 'Options'}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="leg-builder-lots"
                    className="block text-[11px] font-semibold text-slate-400 mb-1"
                  >
                    Total Lot (1L={lotSize})
                  </label>
                  <input
                    id="leg-builder-lots"
                    type="number"
                    min={1}
                    value={draftLots}
                    onChange={(e) => setDraftLots(Math.max(1, Number(e.target.value) || 1))}
                    className="w-full bg-[#0F172A] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-indigo-500 tabular-nums"
                  />
                </div>

                <div>
                  <span className="block text-[11px] font-semibold text-slate-400 mb-1">
                    Position
                  </span>
                  <div className="grid grid-cols-2 rounded-lg bg-[#0F172A] p-0.5 border border-slate-700 text-xs">
                    {(['BUY', 'SELL'] as const).map((pos) => (
                      <button
                        key={pos}
                        type="button"
                        onClick={() => setDraftAction(pos)}
                        className={`py-1.5 rounded-md font-semibold transition-colors whitespace-nowrap shrink-0 ${
                          draftAction === pos
                            ? pos === 'BUY'
                              ? 'bg-emerald-600 text-white'
                              : 'bg-rose-600 text-white'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        {pos === 'BUY' ? 'Buy' : 'Sell'}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <span className="block text-[11px] font-semibold text-slate-400 mb-1">
                    Option Type
                  </span>
                  <div className="grid grid-cols-2 rounded-lg bg-[#0F172A] p-0.5 border border-slate-700 text-xs">
                    {(['CE', 'PE'] as const).map((ot) => (
                      <button
                        key={ot}
                        type="button"
                        disabled={draftSegmentType === 'FUTURES'}
                        onClick={() => setDraftOptionType(ot)}
                        className={`py-1.5 rounded-md font-semibold transition-colors disabled:opacity-40 whitespace-nowrap shrink-0 ${
                          draftOptionType === ot
                            ? 'bg-indigo-600 text-white'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        {ot === 'CE' ? 'Call' : 'Put'}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="leg-builder-expiry"
                    className="block text-[11px] font-semibold text-slate-400 mb-1"
                  >
                    Expiry
                  </label>
                  <select
                    id="leg-builder-expiry"
                    value={draftExpiry}
                    onChange={(e) => setDraftExpiry(e.target.value as ExpiryType)}
                    className="w-full bg-[#0F172A] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                  >
                    <option value="CURRENT_WEEKLY">Weekly</option>
                    <option value="NEXT_WEEKLY">Next Weekly (+1)</option>
                    <option value="CURRENT_MONTHLY">Monthly</option>
                    <option value="NEXT_MONTHLY">Next Monthly</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="leg-builder-criteria"
                    className="block text-[11px] font-semibold text-slate-400 mb-1"
                  >
                    Strike Criteria
                  </label>
                  <select
                    id="leg-builder-criteria"
                    disabled={draftSegmentType === 'FUTURES'}
                    value={draftCriteria}
                    onChange={(e) => { setDraftCriteria(e.target.value as any); setDraftError(''); }}
                    className="w-full bg-[#0F172A] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white disabled:opacity-40 focus:outline-none focus:border-indigo-500"
                  >
                    <option value="STRIKE_TYPE">Strike Type</option>
                    <option value="PREMIUM_CLOSEST">Closest Premium</option>
                    <option value="DELTA_CLOSEST">Closest Delta</option>
                    <option value="POINTS_OFFSET">Exact Strike</option>
                  </select>
                </div>

                <div>
                  {draftCriteria === 'POINTS_OFFSET' ? (
                    <>
                      <label
                        htmlFor="leg-builder-strike-price"
                        className="block text-[11px] font-semibold text-slate-400 mb-1"
                      >
                        Exact Strike Price
                      </label>
                      <input
                        id="leg-builder-strike-price"
                        type="number"
                        min={1}
                        step={1}
                        value={draftStrikePrice || ''}
                        onChange={(e) => setDraftStrikePrice(Number(e.target.value) || 0)}
                        aria-invalid={Boolean(draftError)}
                        className="w-full bg-[#0F172A] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-indigo-500 tabular-nums"
                      />
                    </>
                  ) : draftCriteria === 'PREMIUM_CLOSEST' ? (
                    <>
                      <label
                        htmlFor="leg-builder-premium"
                        className="block text-[11px] font-semibold text-slate-400 mb-1"
                      >
                        Target Premium (INR)
                      </label>
                      <input
                        id="leg-builder-premium"
                        type="number"
                        min={1}
                        value={draftTargetPremium}
                        onChange={(e) => setDraftTargetPremium(Math.max(1, Number(e.target.value) || 25))}
                        className="w-full bg-[#0F172A] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-indigo-500 tabular-nums"
                      />
                    </>
                  ) : draftCriteria === 'DELTA_CLOSEST' ? (
                    <>
                      <label
                        htmlFor="leg-builder-delta"
                        className="block text-[11px] font-semibold text-slate-400 mb-1"
                      >
                        Target Delta
                      </label>
                      <input
                        id="leg-builder-delta"
                        type="number"
                        step="0.05"
                        min={-1}
                        max={1}
                        value={draftTargetDelta}
                        onChange={(e) => setDraftTargetDelta(e.target.value === '' ? 0 : Number(e.target.value))}
                        className="w-full bg-[#0F172A] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-indigo-500 tabular-nums"
                      />
                    </>
                  ) : (
                    <>
                      <label
                        htmlFor="leg-builder-strike"
                        className="block text-[11px] font-semibold text-slate-400 mb-1"
                      >
                        Strike Type
                      </label>
                      <select
                        id="leg-builder-strike"
                        disabled={draftSegmentType === 'FUTURES'}
                        value={draftStrikeType}
                        onChange={(e) => setDraftStrikeType(e.target.value as StrikeSelectionType)}
                        className="w-full bg-[#0F172A] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white disabled:opacity-40 focus:outline-none focus:border-indigo-500"
                      >
                        <option value="ATM">ATM</option>
                        <option value="ITM_1">ITM 1</option>
                        <option value="ITM_2">ITM 2</option>
                        <option value="ITM_3">ITM 3</option>
                        <option value="OTM_1">OTM 1</option>
                        <option value="OTM_2">OTM 2</option>
                        <option value="OTM_3">OTM 3</option>
                      </select>
                    </>
                  )}
                </div>

                <div>
                  <button
                    type="button"
                    onClick={handleAddDraftLeg}
                    className="w-full py-1.5 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Leg</span>
                  </button>
                </div>
              </div>
              {draftError && <p role="alert" className="mt-2 text-xs text-rose-300">{draftError}</p>}

              {/* Active Legs Table (Editable Rows Populated from Prompt or Leg Builder) */}
              {legs.length > 0 && (
                <div className="overflow-x-auto border border-slate-800 rounded-lg bg-[#0C111E]">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#070A12] text-[10px] font-semibold uppercase tracking-wider text-slate-400 border-b border-slate-800">
                      <tr>
                        <th className="py-2 px-3">Position</th>
                        <th className="py-2 px-3">Contract</th>
                        <th className="py-2 px-3">Expiry</th>
                        <th className="py-2 px-3">Strike / Target ₹</th>
                        <th className="py-2 px-3">Lots (Qty)</th>
                        <th className="py-2 px-3">Leg SL</th>
                        <th className="py-2 px-3">Re-entry</th>
                        <th className="py-2 px-3 text-right">Remove</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80 font-mono tabular-nums">
                      {legs.map((leg) => (
                        <tr key={leg.id} className="hover:bg-slate-900/40">
                          <td className="py-2 px-3">
                            <button
                              type="button"
                              onClick={() =>
                                handleUpdateLeg(leg.id, {
                                  action: leg.action === 'BUY' ? 'SELL' : 'BUY',
                                })
                              }
                              className={`px-2 py-0.5 rounded text-[11px] font-bold font-sans ${
                                leg.action === 'BUY'
                                  ? 'bg-emerald-600/20 text-emerald-300 border border-emerald-500/40'
                                  : 'bg-rose-600/20 text-rose-300 border border-rose-500/40'
                              }`}
                            >
                              {leg.action}
                            </button>
                          </td>
                          <td className="py-2 px-3 font-sans font-semibold text-white">
                            <select
                              aria-label={`Leg option type for ${leg.id}`}
                              value={leg.optionType}
                              onChange={(e) =>
                                handleUpdateLeg(leg.id, {
                                  optionType: e.target.value as 'CE' | 'PE' | 'FUT',
                                })
                              }
                              className="bg-[#0F172A] border border-slate-700 rounded px-2 py-1 text-xs text-white"
                            >
                              <option value="CE">{symbol} CE</option>
                              <option value="PE">{symbol} PE</option>
                              <option value="FUT">{symbol} FUT</option>
                            </select>
                          </td>
                          <td className="py-2 px-3 font-sans">
                            <select
                              aria-label={`Leg expiry for ${leg.id}`}
                              value={leg.expiryType}
                              onChange={(e) =>
                                handleUpdateLeg(leg.id, {
                                  expiryType: e.target.value as ExpiryType,
                                })
                              }
                              className="bg-[#0F172A] border border-slate-700 rounded px-2 py-1 text-xs text-slate-200"
                            >
                              <option value="CURRENT_WEEKLY">Weekly</option>
                              <option value="NEXT_WEEKLY">Next Weekly (+1)</option>
                              <option value="CURRENT_MONTHLY">Monthly</option>
                              <option value="NEXT_MONTHLY">Next Monthly</option>
                            </select>
                          </td>
                          <td className="py-2 px-3">
                            {leg.strikeSelection === 'PREMIUM_CLOSEST' ? (
                              <div className="flex items-center gap-1">
                                <span className="text-slate-400">₹</span>
                                <input
                                  aria-label={`Target premium for ${leg.id}`}
                                  type="number"
                                  min={1}
                                  value={leg.targetPremium || 25}
                                  onChange={(e) =>
                                    handleUpdateLeg(leg.id, {
                                      targetPremium: Math.max(1, Number(e.target.value) || 25),
                                    })
                                  }
                                  className="w-16 bg-[#0F172A] border border-slate-700 rounded px-2 py-1 text-xs text-white"
                                />
                              </div>
                            ) : leg.strikeSelection === 'DELTA_CLOSEST' ? (
                              <input
                                aria-label={`Target delta for ${leg.id}`}
                                type="number"
                                min={-1}
                                max={1}
                                step={0.05}
                                value={leg.targetDelta ?? (leg.optionType === 'PE' ? -0.25 : 0.25)}
                                onChange={(e) => handleUpdateLeg(leg.id, { targetDelta: Number(e.target.value) || 0 })}
                                className="w-16 bg-[#0F172A] border border-slate-700 rounded px-2 py-1 text-xs text-white"
                              />
                            ) : leg.strikeSelection === 'POINTS_OFFSET' ? (
                              <input
                                aria-label={`Exact strike for ${leg.id}`}
                                type="number"
                                min={1}
                                step={1}
                                value={leg.strikePrice ?? ''}
                                onChange={(e) => handleUpdateLeg(leg.id, { strikePrice: Number(e.target.value) || 0 })}
                                className="w-20 bg-[#0F172A] border border-slate-700 rounded px-2 py-1 text-xs text-white"
                              />
                            ) : (
                              <select
                                aria-label={`Strike offset for ${leg.id}`}
                                value={leg.strikeSelection}
                                onChange={(e) =>
                                  handleUpdateLeg(leg.id, {
                                    strikeSelection: e.target.value as StrikeSelectionType,
                                  })
                                }
                                className="bg-[#0F172A] border border-slate-700 rounded px-2 py-1 text-xs text-slate-200"
                              >
                                <option value="ATM">ATM</option>
                                <option value="ITM_1">ITM 1</option>
                                <option value="ITM_2">ITM 2</option>
                                <option value="ITM_3">ITM 3</option>
                                <option value="ITM_4">ITM 4</option>
                                <option value="ITM_5">ITM 5</option>
                                <option value="OTM_1">OTM 1</option>
                                <option value="OTM_2">OTM 2</option>
                                <option value="OTM_3">OTM 3</option>
                                <option value="OTM_4">OTM 4</option>
                                <option value="OTM_5">OTM 5</option>
                                <option value="PREMIUM_CLOSEST">Closest ₹</option>
                                <option value="DELTA_CLOSEST">Closest Delta</option>
                                <option value="POINTS_OFFSET">Exact Strike</option>
                              </select>
                            )}
                          </td>
                          <td className="py-2 px-3">
                            <div className="flex items-center gap-1.5">
                              <input
                                aria-label={`Lots for ${leg.id}`}
                                type="number"
                                min={1}
                                value={leg.lots}
                                onChange={(e) =>
                                  handleUpdateLeg(leg.id, {
                                    lots: Math.max(1, Number(e.target.value) || 1),
                                  })
                                }
                                className="w-14 bg-[#0F172A] border border-slate-700 rounded px-2 py-1 text-xs text-white"
                              />
                              <span className="text-[11px] text-slate-400">
                                ({leg.lots * lotSize})
                              </span>
                            </div>
                          </td>
                          <td className="py-2 px-3">
                            <div className="flex items-center gap-1">
                              <input
                                aria-label={`Stop loss value for ${leg.id}`}
                                type="number"
                                min={0}
                                value={leg.stopLossValue ?? 0}
                                onChange={(e) =>
                                  handleUpdateLeg(leg.id, {
                                    stopLossValue: Math.max(0, Number(e.target.value) || 0),
                                  })
                                }
                                className="w-16 bg-[#0F172A] border border-slate-700 rounded px-2 py-1 text-xs text-white"
                              />
                              <span className="text-[10px] text-slate-400 font-sans">
                                {leg.stopLossType === 'PREMIUM_PRICE'
                                  ? 'INR'
                                  : leg.stopLossType === 'POINTS'
                                  ? 'Pts'
                                  : '%'}
                              </span>
                            </div>
                          </td>
                          <td className="py-2 px-3 font-sans">
                            <select
                              aria-label={`Re-entry mode for ${leg.id}`}
                              value={leg.reEntryMode || 'NONE'}
                              onChange={(e) =>
                                handleUpdateLeg(leg.id, {
                                  reEntryMode: e.target.value as any,
                                })
                              }
                              className="bg-[#0F172A] border border-slate-700 rounded px-2 py-1 text-xs text-slate-200"
                            >
                              <option value="ASAP">RE ASAP</option>
                              <option value="RE_COST">RE COST</option>
                              <option value="RE_EXECUTE">RE EXEC</option>
                              <option value="NONE">None</option>
                            </select>
                          </td>
                          <td className="py-2 px-3 text-right">
                            <button
                              type="button"
                              aria-label={`Remove leg ${leg.id}`}
                              onClick={() => handleRemoveLeg(leg.id)}
                              className="p-1.5 rounded bg-slate-800 hover:bg-rose-900/60 text-slate-400 hover:text-rose-300 transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Contextual ORB or Indicator Summary Row when Prompt Specified ORB / Indicators */}
              {orbConfig?.enabled && (
                <div className="p-3 rounded-lg bg-[#0C111E] border border-slate-800 grid grid-cols-2 sm:grid-cols-5 gap-3 items-center text-xs">
                  <div>
                    <label htmlFor="orb-start" className="block text-[10px] uppercase text-slate-400 mb-1">
                      ORB Range Start
                    </label>
                    <input
                      id="orb-start"
                      type="time"
                      value={orbConfig.rangeStartTime}
                      onChange={(e) =>
                        onOrbConfigChange({ ...orbConfig, rangeStartTime: e.target.value })
                      }
                      className="w-full bg-[#0F172A] border border-slate-700 rounded px-2 py-1 font-mono text-white"
                    />
                  </div>
                  <div>
                    <label htmlFor="orb-end" className="block text-[10px] uppercase text-slate-400 mb-1">
                      ORB Range End
                    </label>
                    <input
                      id="orb-end"
                      type="time"
                      value={orbConfig.rangeEndTime}
                      onChange={(e) =>
                        onOrbConfigChange({ ...orbConfig, rangeEndTime: e.target.value })
                      }
                      className="w-full bg-[#0F172A] border border-slate-700 rounded px-2 py-1 font-mono text-white"
                    />
                  </div>
                  <div>
                    <label htmlFor="orb-up" className="block text-[10px] uppercase text-slate-400 mb-1">
                      High Breakout Action
                    </label>
                    <select
                      id="orb-up"
                      value={orbConfig.upperBreakoutAction}
                      onChange={(e) =>
                        onOrbConfigChange({
                          ...orbConfig,
                          upperBreakoutAction: e.target.value as any,
                        })
                      }
                      className="w-full bg-[#0F172A] border border-slate-700 rounded px-2 py-1 text-white"
                    >
                      <option value="BUY_CE">Buy Call (CE)</option>
                      <option value="BUY_FUT">Buy Futures</option>
                      <option value="SELL_PE">Sell Put (PE)</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="orb-down" className="block text-[10px] uppercase text-slate-400 mb-1">
                      Low Breakdown Action
                    </label>
                    <select
                      id="orb-down"
                      value={orbConfig.lowerBreakdownAction}
                      onChange={(e) =>
                        onOrbConfigChange({
                          ...orbConfig,
                          lowerBreakdownAction: e.target.value as any,
                        })
                      }
                      className="w-full bg-[#0F172A] border border-slate-700 rounded px-2 py-1 text-white"
                    >
                      <option value="BUY_PE">Buy Put (PE)</option>
                      <option value="SELL_FUT">Sell Futures</option>
                      <option value="SELL_CE">Sell Call (CE)</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="orb-lots" className="block text-[10px] uppercase text-slate-400 mb-1">
                      Breakout Lots
                    </label>
                    <input
                      id="orb-lots"
                      type="number"
                      min={1}
                      value={orbConfig.lots}
                      onChange={(e) =>
                        onOrbConfigChange({
                          ...orbConfig,
                          lots: Math.max(1, Number(e.target.value) || 1),
                        })
                      }
                      className="w-full bg-[#0F172A] border border-slate-700 rounded px-2 py-1 font-mono text-white"
                    />
                  </div>
                </div>
              )}

              {(indicators.length > 0 || entryRules.length > 0) && !orbConfig?.enabled && (
                <div className="px-3 py-2 rounded-lg bg-[#0C111E] border border-slate-800 flex flex-wrap items-center gap-3 text-xs text-slate-300">
                  <span className="font-bold text-slate-400 uppercase text-[10px] tracking-wider">
                    Active Indicators &amp; Signals:
                  </span>
                  {indicators.map((ind, idx) => (
                    <span
                      key={`${ind.type}-${idx}`}
                      className="font-mono text-[11px] text-indigo-300 bg-slate-900 border border-slate-800 px-2 py-0.5 rounded"
                    >
                      {ind.type}({ind.period}
                      {ind.multiplier ? `, ${ind.multiplier}` : ''})
                    </span>
                  ))}
                  {entryRules.map((rule) => (
                    <span
                      key={rule.id}
                      className="font-mono text-[11px] text-emerald-300 bg-slate-900 border border-slate-800 px-2 py-0.5 rounded"
                    >
                      {rule.indicatorA} {rule.operator.replace(/_/g, ' ')}{' '}
                      {rule.thresholdValue ?? rule.indicatorB}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* ROW 3: Overall Strategy Settings (3-Column Grid Matching Screenshot 2) */}
        <div className="space-y-2.5">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
            Overall strategy settings
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Column 1: Overall SL, Overall Target, Overall Momentum */}
            <div className="bg-[#090D16] border border-slate-800 rounded-xl p-4 space-y-3.5">
              {/* Overall Stop Loss */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label htmlFor="overall-sl-toggle" className="text-xs font-semibold text-slate-200 cursor-pointer">
                    Overall Stop Loss
                  </label>
                  <input
                    id="overall-sl-toggle"
                    type="checkbox"
                    checked={params.overallStopLoss.enabled}
                    onChange={(e) =>
                      updateParams({
                        overallStopLoss: { ...params.overallStopLoss, enabled: e.target.checked },
                      })
                    }
                    className="accent-indigo-500 h-4 w-4 cursor-pointer"
                  />
                </div>
                <div className="grid grid-cols-12 gap-2">
                  <select
                    aria-label="Overall Stop Loss Type"
                    disabled={!params.overallStopLoss.enabled}
                    value={params.overallStopLoss.type}
                    onChange={(e) =>
                      updateParams({
                        overallStopLoss: {
                          ...params.overallStopLoss,
                          type: e.target.value as OverallRiskType,
                        },
                      })
                    }
                    className="col-span-7 bg-[#0F172A] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white disabled:opacity-40 focus:outline-none"
                  >
                    <option value="MAX_AMOUNT">Max Loss (INR)</option>
                    <option value="PERCENT">Percent (%)</option>
                    <option value="POINTS">Points (Pts)</option>
                  </select>
                  <input
                    aria-label="Overall Stop Loss Value"
                    type="number"
                    disabled={!params.overallStopLoss.enabled}
                    value={params.overallStopLoss.value}
                    onChange={(e) =>
                      updateParams({
                        overallStopLoss: {
                          ...params.overallStopLoss,
                          value: Math.max(0, Number(e.target.value) || 0),
                        },
                      })
                    }
                    className="col-span-5 bg-[#0F172A] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white disabled:opacity-40 focus:outline-none tabular-nums"
                  />
                </div>
              </div>

              {/* Overall Target */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label htmlFor="overall-tgt-toggle" className="text-xs font-semibold text-slate-200 cursor-pointer">
                    Overall Target
                  </label>
                  <input
                    id="overall-tgt-toggle"
                    type="checkbox"
                    checked={params.overallTarget.enabled}
                    onChange={(e) =>
                      updateParams({
                        overallTarget: { ...params.overallTarget, enabled: e.target.checked },
                      })
                    }
                    className="accent-indigo-500 h-4 w-4 cursor-pointer"
                  />
                </div>
                <div className="grid grid-cols-12 gap-2">
                  <select
                    aria-label="Overall Target Type"
                    disabled={!params.overallTarget.enabled}
                    value={params.overallTarget.type}
                    onChange={(e) =>
                      updateParams({
                        overallTarget: {
                          ...params.overallTarget,
                          type: e.target.value as OverallRiskType,
                        },
                      })
                    }
                    className="col-span-7 bg-[#0F172A] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white disabled:opacity-40 focus:outline-none"
                  >
                    <option value="MAX_AMOUNT">Max Profit (INR)</option>
                    <option value="PERCENT">Percent (%)</option>
                    <option value="POINTS">Points (Pts)</option>
                  </select>
                  <input
                    aria-label="Overall Target Value"
                    type="number"
                    disabled={!params.overallTarget.enabled}
                    value={params.overallTarget.value}
                    onChange={(e) =>
                      updateParams({
                        overallTarget: {
                          ...params.overallTarget,
                          value: Math.max(0, Number(e.target.value) || 0),
                        },
                      })
                    }
                    className="col-span-5 bg-[#0F172A] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white disabled:opacity-40 focus:outline-none tabular-nums"
                  />
                </div>
              </div>

              {/* Overall Momentum / Leg Price Adjustment */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label htmlFor="overall-mom-toggle" className="text-xs font-semibold text-slate-200 cursor-pointer">
                    Overall Momentum
                  </label>
                  <input
                    id="overall-mom-toggle"
                    type="checkbox"
                    checked={params.overallMomentum.enabled}
                    onChange={(e) =>
                      updateParams({
                        overallMomentum: { ...params.overallMomentum, enabled: e.target.checked },
                      })
                    }
                    className="accent-indigo-500 h-4 w-4 cursor-pointer"
                  />
                </div>
                <div className="grid grid-cols-12 gap-2">
                  <select
                    aria-label="Overall Momentum Type"
                    disabled={!params.overallMomentum.enabled}
                    value={params.overallMomentum.type}
                    onChange={(e) =>
                      updateParams({
                        overallMomentum: {
                          ...params.overallMomentum,
                          type: e.target.value as OverallMomentumType,
                        },
                      })
                    }
                    className="col-span-7 bg-[#0F172A] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white disabled:opacity-40 focus:outline-none"
                  >
                    <option value="ANY_LEG_PRICE">Any Leg Price ₹</option>
                    <option value="POINTS_UP">Points (Pts) ↑</option>
                    <option value="POINTS_DOWN">Points (Pts) ↓</option>
                    <option value="PERCENT">Percent (%)</option>
                  </select>
                  <input
                    aria-label="Overall Momentum Value"
                    type="number"
                    disabled={!params.overallMomentum.enabled}
                    value={params.overallMomentum.value}
                    onChange={(e) =>
                      updateParams({
                        overallMomentum: {
                          ...params.overallMomentum,
                          value: Math.max(0, Number(e.target.value) || 0),
                        },
                      })
                    }
                    className="col-span-5 bg-[#0F172A] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white disabled:opacity-40 focus:outline-none tabular-nums"
                  />
                </div>
              </div>
            </div>

            {/* Column 2: Overall Re-entry on SL & Tgt */}
            <div className="bg-[#090D16] border border-slate-800 rounded-xl p-4 space-y-4">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label htmlFor="reentry-sl-toggle" className="text-xs font-semibold text-slate-200 cursor-pointer">
                    Overall Re-entry on SL
                  </label>
                  <input
                    id="reentry-sl-toggle"
                    type="checkbox"
                    checked={params.overallReentryOnSl.enabled}
                    onChange={(e) =>
                      updateParams({
                        overallReentryOnSl: {
                          ...params.overallReentryOnSl,
                          enabled: e.target.checked,
                        },
                      })
                    }
                    className="accent-indigo-500 h-4 w-4 cursor-pointer"
                  />
                </div>
                <div className="grid grid-cols-12 gap-2">
                  <select
                    aria-label="Re-entry on SL Mode"
                    disabled={!params.overallReentryOnSl.enabled}
                    value={params.overallReentryOnSl.mode}
                    onChange={(e) =>
                      updateParams({
                        overallReentryOnSl: {
                          ...params.overallReentryOnSl,
                          mode: e.target.value as ReentryModeType,
                        },
                      })
                    }
                    className="col-span-7 bg-[#0F172A] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white disabled:opacity-40 focus:outline-none"
                  >
                    <option value="RE_ASAP">RE ASAP</option>
                    <option value="RE_COST">RE COST</option>
                    <option value="RE_EXECUTE">RE EXECUTE</option>
                  </select>
                  <select
                    aria-label="Re-entry on SL Max Count"
                    disabled={!params.overallReentryOnSl.enabled}
                    value={params.overallReentryOnSl.maxCount}
                    onChange={(e) =>
                      updateParams({
                        overallReentryOnSl: {
                          ...params.overallReentryOnSl,
                          maxCount: Number(e.target.value) || 1,
                        },
                      })
                    }
                    className="col-span-5 bg-[#0F172A] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white disabled:opacity-40 focus:outline-none"
                  >
                    {[1, 2, 3, 5, 10, 99].map((c) => (
                      <option key={c} value={c}>
                        {c === 99 ? '99 (Loop)' : c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label htmlFor="reentry-tgt-toggle" className="text-xs font-semibold text-slate-200 cursor-pointer">
                    Overall Re-entry on Tgt
                  </label>
                  <input
                    id="reentry-tgt-toggle"
                    type="checkbox"
                    checked={params.overallReentryOnTarget.enabled}
                    onChange={(e) =>
                      updateParams({
                        overallReentryOnTarget: {
                          ...params.overallReentryOnTarget,
                          enabled: e.target.checked,
                        },
                      })
                    }
                    className="accent-indigo-500 h-4 w-4 cursor-pointer"
                  />
                </div>
                <div className="grid grid-cols-12 gap-2">
                  <select
                    aria-label="Re-entry on Target Mode"
                    disabled={!params.overallReentryOnTarget.enabled}
                    value={params.overallReentryOnTarget.mode}
                    onChange={(e) =>
                      updateParams({
                        overallReentryOnTarget: {
                          ...params.overallReentryOnTarget,
                          mode: e.target.value as ReentryModeType,
                        },
                      })
                    }
                    className="col-span-7 bg-[#0F172A] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white disabled:opacity-40 focus:outline-none"
                  >
                    <option value="RE_ASAP">RE ASAP</option>
                    <option value="RE_COST">RE COST</option>
                    <option value="RE_EXECUTE">RE EXECUTE</option>
                  </select>
                  <select
                    aria-label="Re-entry on Target Max Count"
                    disabled={!params.overallReentryOnTarget.enabled}
                    value={params.overallReentryOnTarget.maxCount}
                    onChange={(e) =>
                      updateParams({
                        overallReentryOnTarget: {
                          ...params.overallReentryOnTarget,
                          maxCount: Number(e.target.value) || 1,
                        },
                      })
                    }
                    className="col-span-5 bg-[#0F172A] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white disabled:opacity-40 focus:outline-none"
                  >
                    {[1, 2, 3, 5, 10, 99].map((c) => (
                      <option key={c} value={c}>
                        {c === 99 ? '99 (Loop)' : c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            {/* Column 3: Trailing Options (Lock / Lock & Trail / Trail SL) */}
            <div className="bg-[#090D16] border border-slate-800 rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <label htmlFor="trailing-options-toggle" className="text-xs font-semibold text-slate-200 cursor-pointer">
                  Trailing Options
                </label>
                <input
                  id="trailing-options-toggle"
                  type="checkbox"
                  checked={params.trailingOptions.enabled}
                  onChange={(e) =>
                    updateParams({
                      trailingOptions: { ...params.trailingOptions, enabled: e.target.checked },
                    })
                  }
                  className="accent-indigo-500 h-4 w-4 cursor-pointer"
                />
              </div>

              <select
                aria-label="Trailing Options Mode"
                disabled={!params.trailingOptions.enabled}
                value={params.trailingOptions.mode}
                onChange={(e) =>
                  updateParams({
                    trailingOptions: {
                      ...params.trailingOptions,
                      mode: e.target.value as TrailingOptionMode,
                    },
                  })
                }
                className="w-full bg-[#0F172A] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white disabled:opacity-40 focus:outline-none"
              >
                <option value="LOCK">Lock</option>
                <option value="LOCK_AND_TRAIL">Lock &amp; Trail</option>
                <option value="TRAIL_SL">Trail SL</option>
              </select>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label htmlFor="trail-if-reaches" className="block text-[11px] text-slate-400 mb-1">
                    If profit reaches (₹)
                  </label>
                  <input
                    id="trail-if-reaches"
                    type="number"
                    min={0}
                    disabled={!params.trailingOptions.enabled}
                    value={params.trailingOptions.ifProfitReaches}
                    onChange={(e) =>
                      updateParams({
                        trailingOptions: {
                          ...params.trailingOptions,
                          ifProfitReaches: Math.max(0, Number(e.target.value) || 0),
                        },
                      })
                    }
                    className="w-full bg-[#0F172A] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white disabled:opacity-40 tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="trail-lock-profit" className="block text-[11px] text-slate-400 mb-1">
                    Lock profit (₹)
                  </label>
                  <input
                    id="trail-lock-profit"
                    type="number"
                    min={0}
                    disabled={!params.trailingOptions.enabled}
                    value={params.trailingOptions.lockProfit}
                    onChange={(e) =>
                      updateParams({
                        trailingOptions: {
                          ...params.trailingOptions,
                          lockProfit: Math.max(0, Number(e.target.value) || 0),
                        },
                      })
                    }
                    className="w-full bg-[#0F172A] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white disabled:opacity-40 tabular-nums"
                  />
                </div>
              </div>

              {params.trailingOptions.mode === 'LOCK_AND_TRAIL' && (
                <div className="grid grid-cols-2 gap-2.5 pt-1">
                  <div>
                    <label htmlFor="trail-inc-by" className="block text-[11px] text-slate-400 mb-1">
                      Increase profit by
                    </label>
                    <input
                      id="trail-inc-by"
                      type="number"
                      min={1}
                      disabled={!params.trailingOptions.enabled}
                      value={params.trailingOptions.increaseProfitBy}
                      onChange={(e) =>
                        updateParams({
                          trailingOptions: {
                            ...params.trailingOptions,
                            increaseProfitBy: Math.max(1, Number(e.target.value) || 500),
                          },
                        })
                      }
                      className="w-full bg-[#0F172A] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white disabled:opacity-40 tabular-nums"
                    />
                  </div>
                  <div>
                    <label htmlFor="trail-step-by" className="block text-[11px] text-slate-400 mb-1">
                      Trail profit by
                    </label>
                    <input
                      id="trail-step-by"
                      type="number"
                      min={1}
                      disabled={!params.trailingOptions.enabled}
                      value={params.trailingOptions.trailBy}
                      onChange={(e) =>
                        updateParams({
                          trailingOptions: {
                            ...params.trailingOptions,
                            trailBy: Math.max(1, Number(e.target.value) || 250),
                          },
                        })
                      }
                      className="w-full bg-[#0F172A] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white disabled:opacity-40 tabular-nums"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* ROW 4: Enter the Duration of Your Backtest */}
        <div className="bg-[#090D16] border border-slate-800 rounded-xl p-4 space-y-3">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="text-xs font-bold text-white">
                Enter the duration of your backtest
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {timePresets.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => handlePresetRangeClick(preset)}
                    className="px-2 py-1 rounded bg-[#0F172A] hover:bg-slate-800 border border-slate-700 text-[11px] font-mono text-slate-300 hover:text-white transition-colors whitespace-nowrap shrink-0"
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-end gap-3">
              <div>
                <label htmlFor="backtest-interval" className="block text-[11px] font-semibold text-slate-400 mb-1">Backtest timeframe</label>
                <select id="backtest-interval" value={backtestInterval} onChange={e=>onBacktestIntervalChange(e.target.value)} className="bg-[#0F172A] border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-indigo-500">
                  {['1m','2m','3m','5m','10m','15m','20m','30m','45m','60m','90m','120m','240m','1d','1w'].map(interval=><option key={interval} value={interval}>{interval}</option>)}
                </select>
              </div>
              <div>
                <label
                  htmlFor="backtest-start-date"
                  className="block text-[11px] font-semibold text-slate-400 mb-1"
                >
                  Start Date
                </label>
                <input
                  id="backtest-start-date"
                  type="date"
                  value={params.startDate}
                  max={params.endDate}
                  onChange={(e) => updateParams({ startDate: e.target.value })}
                  className="bg-[#0F172A] border border-slate-700 rounded-lg px-3 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-indigo-500 tabular-nums"
                />
              </div>

              <div>
                <label
                  htmlFor="backtest-end-date"
                  className="block text-[11px] font-semibold text-slate-400 mb-1"
                >
                  End Date
                </label>
                <input
                  id="backtest-end-date"
                  type="date"
                  value={params.endDate}
                  min={params.startDate}
                  onChange={(e) => updateParams({ endDate: e.target.value })}
                  className="bg-[#0F172A] border border-slate-700 rounded-lg px-3 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-indigo-500 tabular-nums"
                />
              </div>

            </div>
          </div>

          {/* Data Availability Strip */}
          <div className="px-3.5 py-2 rounded-lg bg-amber-950/30 border border-amber-600/30 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 text-amber-200/90 font-mono tabular-nums">
              <HardDrive className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span>
                {activeFileMeta
                  ? `Persistent Disk Cache (${activeFileMeta.fileName}): ${activeFileMeta.earliestBarTime} → ${activeFileMeta.latestBarTime} (${activeFileMeta.totalStoredBars} stored bars)`
                  : `Selected Window: ${params.startDate} → ${params.endDate} · ${backtestInterval} bars will be built from one-minute SQLite candles`}
              </span>
              {candleCount > 0 && (
                <span className="text-emerald-300">· {candleCount} bars evaluated</span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onOpenInspector}
                className="text-[11px] font-semibold text-cyan-300 hover:text-cyan-200 flex items-center gap-1 whitespace-nowrap"
              >
                <Eye className="w-3 h-3" />
                <span>Inspect Data</span>
              </button>
              <button
                type="button"
                onClick={onDownloadCsv}
                className="text-[11px] font-semibold text-indigo-300 hover:text-indigo-200 flex items-center gap-1 whitespace-nowrap"
              >
                <Download className="w-3 h-3" />
                <span>Download CSV</span>
              </button>
            </div>
          </div>
        </div>

        {/* Bottom Execution Bar: Save Strategy, Deploy Live, Walk-Forward vs Instant Output */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={onSaveStrategy}
              className="px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-bold text-slate-200 flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
            >
              <Save className="w-3.5 h-3.5 text-indigo-400" />
              <span>Save Strategy</span>
            </button>

            {onDeployLive && (
              <button
                type="button"
                onClick={onDeployLive}
                className="px-4 py-2 rounded-lg bg-indigo-600/20 hover:bg-indigo-600/35 border border-indigo-500/50 text-xs font-bold text-indigo-200 flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
              >
                {caps.allowLiveBrokerDeploy ? (
                  <Crown className="w-3.5 h-3.5 text-amber-300" />
                ) : (
                  <Lock className="w-3.5 h-3.5 text-amber-300" />
                )}
                <span>
                  Deploy Live to Broker
                  {!caps.allowLiveBrokerDeploy ? ' (Elite)' : ''}
                </span>
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={isLoadingData}
              onClick={onRunWalkForward}
              className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
            >
              {isLoadingData ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : caps.allowTickByTickSimulation ? (
                <Play className="w-3.5 h-3.5" />
              ) : (
                <Lock className="w-3.5 h-3.5" />
              )}
              <span>
                Walk-Forward Simulation
                {!caps.allowTickByTickSimulation ? ' (Elite)' : ''}
              </span>
            </button>

            <button
              type="button"
              disabled={isLoadingData}
              onClick={onRunInstantOutput}
              className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
            >
              {isLoadingData ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Zap className="w-3.5 h-3.5" />
              )}
              <span>{isLoadingData ? 'Running Backtest...' : 'Instant Output'}</span>
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};
