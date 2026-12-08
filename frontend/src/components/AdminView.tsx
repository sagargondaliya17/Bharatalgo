import React, { useState, useEffect } from 'react';
import { useTrading } from '../context/TradingContext';
import { AISuggestion, MarketSegment, SubscriptionTier } from '../types/trading';
import { DataBrokerProvider } from '../core/calculations';
import { StrategyIntervalDiagnostic } from '../core/executionGuards';
import {
  Shield,
  Users,
  Cpu,
  AlertTriangle,
  Send,
  Sparkles,
  Database,
  Plug,
  CheckCircle2,
  XCircle,
  SearchCheck,
  RefreshCw,
} from 'lucide-react';
import { Rupee } from './Currency';

export const AdminView: React.FC = () => {
  const {
    allUsers,
    setUserTier,
    paperBots,
    setIsKillSwitchModalOpen,
    publishSuggestion,
    instruments,
    strategies,
    dataBroker,
    setDataBroker,
    dataSourceMode,
    setDataSourceMode,
    fyersStatus: dhanStatus,
    setIsDataManagerOpen,
    fetchHistoricalDataWithMeta,
  } = useTrading();

  const [searchQuery, setSearchQuery] = useState('');
  const [tierFilter, setTierFilter] = useState<'ALL' | SubscriptionTier>('ALL');
  const [isSavingTier, setIsSavingTier] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [brokerLinkRequests, setBrokerLinkRequests] = useState<Array<{ id: string; broker: string; status: string; createdAt: string; userName: string; userEmail: string }>>([]);

  // Admin Strategy Data Interval Error Analysis State (Rule 10)
  const [diagStrategyId, setDiagStrategyId] = useState<string>(strategies[0]?.id || '');
  const [diagInterval, setDiagInterval] = useState<'5m' | '15m' | '30m' | '1h' | '4h' | '1d' | '1w'>('15m');
  const [diagRange, setDiagRange] = useState<'1mo' | '3mo' | '6mo' | '1y' | '2y' | '5y'>('1y');
  const [isRunningDiag, setIsRunningDiag] = useState<boolean>(false);
  const [diagResult, setDiagResult] = useState<StrategyIntervalDiagnostic | null>(null);
  const [diagCacheMeta, setDiagCacheMeta] = useState<{
    fileName: string;
    totalStoredBars: number;
    earliestBarTime: string;
    latestBarTime: string;
  } | null>(null);

  // Suggestion dispatcher state
  const [dispatchSegment, setDispatchSegment] = useState<MarketSegment>('FNO');
  const [dispatchSymbol, setDispatchSymbol] = useState('NIFTY');
  const [contractDisplay, setContractDisplay] = useState('NIFTY 24900 CE (Weekly)');
  const [tradeType, setTradeType] = useState<'Swing' | 'Intraday'>('Intraday');
  const [direction, setDirection] = useState<'BUY' | 'SELL'>('BUY');
  const [confidenceScore, setConfidenceScore] = useState(88);
  const [entryRange, setEntryRange] = useState('135 - 142');
  const [target1, setTarget1] = useState(175);
  const [target2, setTarget2] = useState(210);
  const [stopLoss, setStopLoss] = useState(115);
  const [thesis, setThesis] = useState(
    '15m Bullish consolidation breakout with Put open interest building up at 24850 support.'
  );

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 4000);
  };

  const refreshBrokerLinkRequests = async () => {
    try {
      const response = await fetch('/api/admin/broker-link-requests', { credentials: 'same-origin' });
      const payload = await response.json();
      if (response.ok) setBrokerLinkRequests(payload.requests || []);
    } catch { showToast('Could not load broker-link support requests.'); }
  };

  useEffect(() => { void refreshBrokerLinkRequests(); }, []);

  const reviewBrokerLinkRequest = async (id: string) => {
    const response = await fetch(`/api/admin/broker-link-requests/${encodeURIComponent(id)}/review`, {
      method: 'POST', credentials: 'same-origin',
    });
    if (!response.ok) { showToast('Could not mark this support request reviewed.'); return; }
    showToast('Request marked reviewed. This does not link a broker or enable order routing.');
    await refreshBrokerLinkRequests();
  };

  const selectedDiagStrategy =
    strategies.find((s) => s.id === diagStrategyId) || strategies[0];

  const handleRunDiagnostics = async () => {
    if (!selectedDiagStrategy) return;
    setIsRunningDiag(true);
    try {
      const qs = new URLSearchParams({
        symbol: selectedDiagStrategy.symbol,
        interval: diagInterval,
        range: diagRange,
        strategyId: selectedDiagStrategy.id,
        strategyName: selectedDiagStrategy.name,
        segment: selectedDiagStrategy.segment,
      });
      const res = await fetch(`/api/admin/data-diagnostics?${qs.toString()}`);
      if (res.ok) {
        const data = await res.json();
        setDiagResult(data.diagnostic || null);
        setDiagCacheMeta(data.cacheMeta || null);
      }
    } catch {
      showToast('Failed to reach Admin data diagnostic endpoint.');
    } finally {
      setIsRunningDiag(false);
    }
  };

  const handleRepairIntervalCache = async () => {
    if (!selectedDiagStrategy) return;
    setIsRunningDiag(true);
    try {
      await fetchHistoricalDataWithMeta(
        selectedDiagStrategy.symbol,
        diagRange,
        diagInterval,
        true
      );
      await handleRunDiagnostics();
      showToast(
        `Synchronized ${selectedDiagStrategy.symbol} (${diagInterval}, ${diagRange}) persistent data cache.`
      );
    } finally {
      setIsRunningDiag(false);
    }
  };

  useEffect(() => {
    if (selectedDiagStrategy && !diagResult) {
      handleRunDiagnostics();
    }
  }, [selectedDiagStrategy?.id]);

  const filteredUsers = allUsers.filter((u) => {
    if (tierFilter !== 'ALL' && u.tier !== tierFilter) return false;
    if (
      searchQuery &&
      !u.name.toLowerCase().includes(searchQuery.toLowerCase()) &&
      !u.email.toLowerCase().includes(searchQuery.toLowerCase())
    ) {
      return false;
    }
    return true;
  });

  const totalBots = paperBots.length;
  const activeBots = paperBots.filter((b) => b.status === 'active').length;
  const proSubscribers = allUsers.filter((u) => u.tier === 'pro').length;
  const eliteSubscribers = allUsers.filter((u) => u.tier === 'elite').length;
  const freeUsersCount = allUsers.filter((u) => u.tier === 'free').length;
  const estimatedArr = proSubscribers * 1499 * 12 + eliteSubscribers * 3499 * 12;

  const handleBroadcastSuggestion = (e: React.FormEvent) => {
    e.preventDefault();
    const newSug: AISuggestion = {
      id: `sug-admin-${Date.now()}`,
      segment: dispatchSegment,
      symbol: dispatchSymbol,
      contractDisplay,
      direction,
      tradeType,
      timeHorizon: tradeType === 'Intraday' ? 'Session MIS' : '2-4 Days',
      confidenceScore,
      entryRange,
      target1,
      target2,
      stopLoss,
      riskRewardRatio: `1:${((target1 - parseFloat(entryRange.replace(/[^0-9.]/g, '') || '100')) / Math.max(1, (parseFloat(entryRange.replace(/[^0-9.]/g, '') || '100') - stopLoss))).toFixed(1)}`,
      technicalThesis: thesis,
      confluenceFactors: [
        'Admin institutional analyst consensus',
        'Multi-timeframe momentum alignment',
        'Volume breakout confirmed on tape',
      ],
      status: 'ACTIVE',
      publishedAt: new Date().toISOString(),
    };

    publishSuggestion(newSug);
    showToast(`Suggestion for ${contractDisplay} published to all users!`);
  };

  return (
    <div className="space-y-6 pb-10">
      {/* Toast Alert */}
      {toast && (
        <div className="p-3 bg-indigo-950/90 border border-indigo-700/60 text-indigo-200 text-xs rounded-lg flex items-center justify-between">
          <span>{toast}</span>
          <button type="button" onClick={() => setToast(null)}>âœ•</button>
        </div>
      )}

      {/* Admin Top KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-[#121A2D] border border-slate-800 rounded-xl p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-400">Total Users</span>
            <Users className="w-4 h-4 text-indigo-400" />
          </div>
          <div className="text-xl font-bold font-mono text-white tabular-nums mt-1">
            {allUsers.length}
          </div>
          <div className="text-[11px] text-slate-400 mt-1">
            {eliteSubscribers} Elite Â· {proSubscribers} Pro Â· {freeUsersCount} Free
          </div>
        </div>

        <div className="bg-[#121A2D] border border-slate-800 rounded-xl p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-400">Active Strategy Bots</span>
            <Cpu className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="text-xl font-bold font-mono text-emerald-400 tabular-nums mt-1">
            {activeBots} / {totalBots}
          </div>
          <div className="text-[11px] text-slate-400 mt-1">
            Paper + Governed Live Execution
          </div>
        </div>

        <div className="bg-[#121A2D] border border-slate-800 rounded-xl p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-400">3-Box Subscription ARR</span>
            <Sparkles className="w-4 h-4 text-amber-400" />
          </div>
          <div className="text-xl font-bold font-mono text-amber-300 tabular-nums mt-1">
            <Rupee amount={estimatedArr} iconClassName="w-4 h-4 inline -mt-0.5 mr-0.5" />
          </div>
          <div className="text-[11px] text-slate-400 mt-1">
            Pro (INR 1,499) + Quant Elite (INR 3,499)
          </div>
        </div>

        <div className="bg-[#121A2D] border border-slate-800 rounded-xl p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-rose-400">Account Paper Circuit Breaker</span>
            <AlertTriangle className="w-4 h-4 text-rose-400" />
          </div>
          <button
            type="button"
            onClick={() => setIsKillSwitchModalOpen(true)}
            className="mt-2 w-full px-3 py-1.5 text-xs font-bold text-white bg-rose-700 hover:bg-rose-600 rounded-lg transition-colors flex items-center justify-center gap-1 shadow-sm"
          >
            <span>Halt Account Paper Entries</span>
          </button>
        </div>
      </div>

      {/* Rule 3: Admin-Exclusive Market Data Broker Hub */}
      <div className="bg-[#0F172A] border border-indigo-800/60 rounded-xl p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-3 border-b border-slate-800">
          <div>
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Database className="w-4 h-4 text-indigo-400" />
              <span>Admin Data Broker &amp; Market Feed Routing Console</span>
              <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-indigo-950 text-indigo-300 border border-indigo-700">
                Admin Only
              </span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Configure Dhan Data APIs for live quotes, historical candles, and rolling expired options. Execution brokers remain separate. Hidden from trader accounts.
            </p>
          </div>

          <button
            type="button"
            onClick={() => setIsDataManagerOpen(true)}
            className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Database className="w-3.5 h-3.5" />
            <span>Open Full Data &amp; Token Hub</span>
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-center text-xs">
          <div>
            <span className="block text-[11px] font-semibold text-slate-400 mb-1.5">
              Market Data Provider
            </span>
            <div className="inline-flex flex-wrap rounded-lg bg-[#090D16] p-1 border border-slate-800">
              {(
                [
                  { id: 'dhan', label: 'Dhan Data APIs' },
                ] as { id: DataBrokerProvider; label: string }[]
              ).map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={async () => {
                    await setDataBroker(b.id);
                    showToast(`Switched global platform data feed to ${b.label}.`);
                  }}
                  className={`px-3 py-1.5 rounded-md font-bold transition-colors ${
                    dataBroker === b.id
                      ? 'bg-emerald-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {b.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <span className="block text-[11px] font-semibold text-slate-400 mb-1.5">
              Feed Mode &amp; Auth Health
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setDataSourceMode('live')}
                className={`px-3 py-1.5 rounded-lg font-semibold border ${
                  dataSourceMode === 'live'
                    ? 'bg-emerald-950/60 border-emerald-700 text-emerald-300'
                    : 'bg-amber-950/60 border-amber-700 text-amber-300'
                }`}
              >
                Feed Mode: LIVE ONLY
              </button>
              <span className="font-mono text-[11px] text-slate-300">Dhan Data API: {dhanStatus?.configured ? 'Credentials Configured' : 'Awaiting Subscription and Credentials'}</span>
            </div>
          </div>

          <div className="p-3 rounded-lg bg-[#090D16] border border-slate-800 text-[11px] text-slate-300">
            <strong>Policy:</strong> Traders consume normalized OHLCV &amp; live ticks without configuring data feeds; Quant Elite traders connect separate <em>execution</em> broker API keys in Settings.
          </div>
        </div>
      </div>

      {/* Rule 10: Admin-Only Strategy Data Interval Error Analysis */}
      <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-800">
          <div>
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <SearchCheck className="w-4 h-4 text-amber-400" />
              <span>Admin Strategy Data Interval Error Analysis</span>
              <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-amber-950 text-amber-300 border border-amber-700">
                Admin Diagnostics
              </span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Inspect root causes when historical data is missing, clamped, short, or unavailable for any specific strategy and candle interval
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
          <div>
            <label htmlFor="admin-diag-strategy" className="block text-[11px] font-semibold text-slate-400 mb-1">
              Target Strategy
            </label>
            <select
              id="admin-diag-strategy"
              value={diagStrategyId}
              onChange={(e) => setDiagStrategyId(e.target.value)}
              className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-white"
            >
              {strategies.map((s) => (
                <option key={s.id} value={s.id}>
                  [{s.symbol}] {s.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="admin-diag-interval" className="block text-[11px] font-semibold text-slate-400 mb-1">
              Data Interval
            </label>
            <select
              id="admin-diag-interval"
              value={diagInterval}
              onChange={(e) => setDiagInterval(e.target.value as any)}
              className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-2.5 py-2 text-xs font-mono text-white"
            >
              <option value="5m">5m (Intraday Base)</option>
              <option value="15m">15m (Aggregated)</option>
              <option value="30m">30m (Aggregated)</option>
              <option value="1h">1h (Hourly Base)</option>
              <option value="4h">4h (Aggregated)</option>
              <option value="1d">1d (Daily Base)</option>
              <option value="1w">1w (Weekly)</option>
            </select>
          </div>

          <div>
            <label htmlFor="admin-diag-range" className="block text-[11px] font-semibold text-slate-400 mb-1">
              Requested Horizon
            </label>
            <select
              id="admin-diag-range"
              value={diagRange}
              onChange={(e) => setDiagRange(e.target.value as any)}
              className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-2.5 py-2 text-xs font-mono text-white"
            >
              <option value="1mo">1 Month</option>
              <option value="3mo">3 Months</option>
              <option value="6mo">6 Months</option>
              <option value="1y">1 Year</option>
              <option value="2y">2 Years</option>
              <option value="5y">5 Years</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleRunDiagnostics}
              disabled={isRunningDiag}
              className="flex-1 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-bold flex items-center justify-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRunningDiag ? 'animate-spin' : ''}`} />
              <span>Analyze Interval</span>
            </button>
            <button
              type="button"
              onClick={handleRepairIntervalCache}
              disabled={isRunningDiag}
              className="px-3 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-600 disabled:opacity-50 text-white text-xs font-bold whitespace-nowrap"
              title="Fetch & cache interval candles on disk"
            >
              Sync Cache
            </button>
          </div>
        </div>

        {diagResult && (
          <div
            data-testid="admin-interval-diagnostic-result"
            className={`p-4 rounded-xl border space-y-3 text-xs ${
              diagResult.severity === 'ERROR'
                ? 'bg-rose-950/35 border-rose-700/70'
                : diagResult.severity === 'WARNING'
                ? 'bg-amber-950/35 border-amber-700/70'
                : 'bg-emerald-950/35 border-emerald-700/70'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span
                  className={`px-2 py-0.5 rounded font-mono text-[10px] font-extrabold ${
                    diagResult.severity === 'ERROR'
                      ? 'bg-rose-600 text-white'
                      : diagResult.severity === 'WARNING'
                      ? 'bg-amber-500 text-slate-950'
                      : 'bg-emerald-600 text-white'
                  }`}
                >
                  {diagResult.severity} Â· {diagResult.errorCode}
                </span>
                <strong className="text-white">
                  {diagResult.symbol} ({diagResult.requestedInterval}, {diagResult.requestedRange})
                </strong>
              </div>
              <span className="font-mono text-[11px] text-slate-300 tabular-nums">
                Stored: {diagResult.storedBars} bars Â· Expected Min: {diagResult.expectedMinBars} bars
              </span>
            </div>

            <p className="text-slate-200 leading-relaxed">{diagResult.summary}</p>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[11px]">
              <div className="p-3 rounded-lg bg-[#090D16]/80 border border-slate-800 space-y-1">
                <span className="font-bold text-slate-400 uppercase block">Technical Root Causes</span>
                <ul className="list-disc pl-4 space-y-1 text-slate-300">
                  {diagResult.rootCauses.map((cause: string, idx: number) => (
                    <li key={idx}>{cause}</li>
                  ))}
                </ul>
              </div>
              <div className="p-3 rounded-lg bg-[#090D16]/80 border border-slate-800 space-y-1">
                <span className="font-bold text-slate-400 uppercase block">Remediation &amp; Cache Telemetry</span>
                <p className="text-indigo-300 font-medium">{diagResult.remediation}</p>
                {diagCacheMeta && (
                  <p className="font-mono text-slate-400 pt-1">
                    File: {diagCacheMeta.fileName} ({diagCacheMeta.earliestBarTime} â†’ {diagCacheMeta.latestBarTime})
                  </p>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      <section className="mb-6 rounded-xl border border-slate-800 bg-[#0F172A] p-5" aria-labelledby="broker-support-requests">
        <div className="mb-3 flex items-center justify-between gap-3">
          <div>
            <h2 id="broker-support-requests" className="text-sm font-bold text-white">Broker link support requests</h2>
            <p className="mt-1 text-xs text-slate-400">Review requests here. Marking one reviewed does not establish a broker connection or enable real orders.</p>
          </div>
          <button type="button" onClick={() => void refreshBrokerLinkRequests()} className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-slate-700 px-3 text-xs font-semibold text-slate-200 hover:bg-slate-800"><RefreshCw className="h-3.5 w-3.5" />Refresh</button>
        </div>
        {brokerLinkRequests.length === 0 ? <p className="rounded-lg border border-slate-800 bg-slate-950/60 p-4 text-sm text-slate-400">No broker link requests.</p> : <ul className="divide-y divide-slate-800">
          {brokerLinkRequests.map((request) => <li key={request.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div><p className="text-sm font-semibold text-white">{request.userName} <span className="font-normal text-slate-400">({request.userEmail})</span></p><p className="mt-1 text-xs text-slate-400">{request.broker.toUpperCase()} Â· {new Date(request.createdAt).toLocaleString()} Â· <span className="uppercase">{request.status}</span></p></div>
            {request.status === 'pending' && <button type="button" onClick={() => void reviewBrokerLinkRequest(request.id)} className="min-h-10 rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-3 text-xs font-semibold text-indigo-200 hover:bg-indigo-500/20">Mark reviewed</button>}
          </li>)}
        </ul>}
      </section>

      {/* User Management & Live Broker Authorizations Console */}
      <div className="bg-[#0F172A] border border-slate-800 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Users className="w-4 h-4 text-indigo-400" />
              <span>User Accounts, Plan Access &amp; Broker Authorizations</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Assign or change any trader's plan here; access updates immediately. No payment checkout is connected.
            </p>
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            <div className="relative flex-1 sm:w-48">
              <input
                type="text"
                placeholder="Search user..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-2.5 py-1 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500"
              />
            </div>

            <select
              value={tierFilter}
              onChange={(e) => setTierFilter(e.target.value as any)}
              className="bg-[#090D16] border border-slate-700 rounded-lg px-2.5 py-1 text-xs text-slate-300"
            >
              <option value="ALL">All Packages</option>
              <option value="free">Starter (Free)</option>
              <option value="pro">Pro Trader</option>
              <option value="elite">Quant Elite</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-800/80 bg-slate-900/50 text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                <th className="py-3 px-4">User</th>
                <th className="py-3 px-4">Package</th>
                <th className="py-3 px-4 text-right">Virtual Balance</th>
                <th className="py-3 px-4 text-center">Bots</th>
                <th className="py-3 px-4">Personal Execution Broker</th>
                <th className="py-3 px-4 text-right">Plan Access</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 text-xs font-mono">
              {filteredUsers.map((u) => {
                const userBots = paperBots.filter((b) => b.userId === u.id && b.status === 'active');
                return (
                  <tr key={u.id} className="hover:bg-slate-800/30 transition-colors">
                    <td className="py-3 px-4 font-sans">
                      <div className="font-semibold text-white">{u.name}</div>
                      <div className="text-[11px] text-slate-400">
                        {u.email} Â· <span className="uppercase">{u.role}</span>
                      </div>
                    </td>

                    <td className="py-3 px-4 font-sans">
                      <span
                        className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded text-[10px] font-bold ${
                          u.tier === 'elite'
                            ? 'bg-amber-950 text-amber-300 border border-amber-700/60'
                            : u.tier === 'pro'
                            ? 'bg-indigo-950 text-indigo-300 border border-indigo-700/60'
                            : 'bg-slate-800 text-slate-400'
                        }`}
                      >
                        {u.tier.toUpperCase()}
                      </span>
                    </td>

                    <td className="py-3 px-4 text-right tabular-nums text-slate-300">
                      <Rupee amount={u.virtualBalance} iconClassName="w-3 h-3 inline -mt-0.5 mr-0.5 text-slate-400" />
                    </td>

                    <td className="py-3 px-4 text-center tabular-nums text-slate-300 font-bold">
                      {userBots.length}
                    </td>

                    <td className="py-3 px-4 font-sans">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[11px] text-slate-400">No verified personal broker connection</span>
                      </div>
                    </td>

                    <td className="py-3 px-4 text-right font-sans">
                      <select
                        aria-label={`Assign package for ${u.name}`}
                        value={u.tier}
                        onChange={async (e) => {
                          const nextTier = e.target.value as SubscriptionTier;
                          setIsSavingTier(true);
                          try {
                            const result = await setUserTier(u.id, nextTier);
                            showToast(result.success ? `Updated ${u.name} to ${nextTier.toUpperCase()} plan.` : result.message);
                          } finally {
                            setIsSavingTier(false);
                          }
                        }}
                        disabled={isSavingTier}
                        className="bg-[#090D16] border border-slate-700 rounded px-2.5 py-1 text-xs text-slate-200 font-semibold focus:outline-none focus:border-indigo-500"
                      >
                        <option value="free">Starter Free (INR 0)</option>
                        <option value="pro">Pro Trader (INR 1,499)</option>
                        <option value="elite">Quant Elite (INR 3,499)</option>
                      </select>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Suggestion Dispatcher for Administrators */}
      <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-5">
        <div className="mb-4 pb-3 border-b border-slate-800">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <Send className="w-4 h-4 text-indigo-400" />
            <span>Publish AI / Quant Trade Suggestion to Users</span>
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Broadcast vetted high-confidence trade ideas directly into traders' suggestion boxes
          </p>
        </div>

        <form onSubmit={handleBroadcastSuggestion} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
            <div>
              <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                Segment
              </label>
              <select
                value={dispatchSegment}
                onChange={(e) => {
                  const s = e.target.value as MarketSegment;
                  setDispatchSegment(s);
                  setDispatchSymbol(s === 'FNO' ? 'NIFTY' : 'RELIANCE');
                }}
                className="w-full bg-[#090D16] border border-slate-700 rounded px-2.5 py-1.5 text-xs text-white"
              >
                <option value="FNO">F&amp;O (Index &amp; Stock Options)</option>
                <option value="EQUITY">Equity (Cash Swing / MIS)</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                Underlying Symbol
              </label>
              <select
                value={dispatchSymbol}
                onChange={(e) => {
                  setDispatchSymbol(e.target.value);
                  setContractDisplay(`${e.target.value} Setup`);
                }}
                className="w-full bg-[#090D16] border border-slate-700 rounded px-2.5 py-1.5 text-xs text-white"
              >
                {instruments.map((i) => (
                  <option key={i.symbol} value={i.symbol}>
                    {i.symbol}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                Display Label
              </label>
              <input
                type="text"
                value={contractDisplay}
                onChange={(e) => setContractDisplay(e.target.value)}
                className="w-full bg-[#090D16] border border-slate-700 rounded px-2.5 py-1.5 text-xs text-white"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                Confidence Rating (%)
              </label>
              <input
                type="number"
                min={50}
                max={99}
                value={confidenceScore}
                onChange={(e) => setConfidenceScore(parseInt(e.target.value) || 80)}
                className="w-full bg-[#090D16] border border-slate-700 rounded px-2.5 py-1.5 text-xs text-emerald-400 font-mono font-bold"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
            <div>
              <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                Direction
              </label>
              <select
                value={direction}
                onChange={(e) => setDirection(e.target.value as any)}
                className="w-full bg-[#090D16] border border-slate-700 rounded px-2.5 py-1.5 text-xs text-white"
              >
                <option value="BUY">BUY / LONG</option>
                <option value="SELL">SELL / SHORT</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                Entry Range
              </label>
              <input
                type="text"
                value={entryRange}
                onChange={(e) => setEntryRange(e.target.value)}
                className="w-full bg-[#090D16] border border-slate-700 rounded px-2.5 py-1.5 text-xs text-white font-mono"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                Target 1 Price (â‚¹)
              </label>
              <input
                type="number"
                value={target1}
                onChange={(e) => setTarget1(parseFloat(e.target.value) || 0)}
                className="w-full bg-[#090D16] border border-slate-700 rounded px-2.5 py-1.5 text-xs text-emerald-400 font-mono"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                Stop Loss (â‚¹)
              </label>
              <input
                type="number"
                value={stopLoss}
                onChange={(e) => setStopLoss(parseFloat(e.target.value) || 0)}
                className="w-full bg-[#090D16] border border-slate-700 rounded px-2.5 py-1.5 text-xs text-rose-400 font-mono"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-400 mb-1">
              Technical Rationale / Confluence Thesis
            </label>
            <textarea
              rows={2}
              value={thesis}
              onChange={(e) => setThesis(e.target.value)}
              className="w-full bg-[#090D16] border border-slate-700 rounded p-2 text-xs text-white"
            />
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              className="px-5 py-2 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg transition-colors flex items-center gap-1.5 shadow-sm"
            >
              <Send className="w-3.5 h-3.5" />
              <span>Broadcast to All Traders</span>
            </button>
          </div>
        </form>
      </div>


    </div>
  );
};
