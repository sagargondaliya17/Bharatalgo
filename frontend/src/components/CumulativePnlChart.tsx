import React, { useState, useMemo } from 'react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  Cell,
} from 'recharts';
import { useTrading } from '../context/TradingContext';
import { Rupee } from './Currency';
import {
  TrendingUp,
  TrendingDown,
  Activity,
  Layers,
  Percent,
  Calendar,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';

type ChartViewType = 'cumulative' | 'drawdown' | 'strategyBreakdown';
type TimeframeType = '1D' | '1W' | '1M' | 'ALL';

interface ChartPoint {
  time: string;
  cumulativePnl: number;
  drawdown: number;
  drawdownPct: number;
  tradePnl?: number;
  strategy?: string;
  equity: number;
}

interface CumulativePnlChartProps {
  onNavigateToAnalytics?: () => void;
}

export const CumulativePnlChart: React.FC<CumulativePnlChartProps> = ({
  onNavigateToAnalytics,
}) => {
  const {
    currentUser,
    tradeHistory,
    paperBots,
    activeSegment,
  } = useTrading();

  const [viewType, setChartViewType] = useState<ChartViewType>('cumulative');
  const [timeframe, setTimeframe] = useState<TimeframeType>('1W');
  const showDetailedStats = false;

  // Filter trades by activeSegment
  const relevantTrades = useMemo(() => {
    return tradeHistory.filter((t) => {
      if (activeSegment === 'ALL') return true;
      return t.segment === activeSegment;
    });
  }, [tradeHistory, activeSegment]);

  // Aggregate active bots unrealized PnL
  const activeUnrealizedPnl = useMemo(() => {
    return paperBots
      .filter((b) => b.status === 'active' && (activeSegment === 'ALL' || b.segment === activeSegment))
      .reduce((sum, b) => sum + (b.currentPnl || 0), 0);
  }, [paperBots, activeSegment]);

  // Build the chart only from the actual local trade ledger and live marked positions.
  const chartData: ChartPoint[] = useMemo(() => {
    const now = Date.now();
    const windowMs = timeframe === '1D' ? 86400000 : timeframe === '1W' ? 7 * 86400000 : timeframe === '1M' ? 30 * 86400000 : Infinity;
    const cutoff = now - windowMs;
    const parseTradeTime = (value: string): number => {
      const match = value.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})/);
      if (match) return new Date(Number(match[3]), Number(match[2]) - 1, Number(match[1]), Number(match[4]), Number(match[5])).getTime();
      const parsed = Date.parse(value);
      return Number.isFinite(parsed) ? parsed : 0;
    };
    const actualTrades = relevantTrades
      .map((trade) => ({ trade, timestamp: parseTradeTime(trade.exitTime || trade.entryTime) }))
      .filter((item) => item.timestamp >= cutoff && item.timestamp <= now)
      .sort((a, b) => a.timestamp - b.timestamp);
    let runningPnl = 0;
    let peakEquity = currentUser.virtualBalance;
    const points: ChartPoint[] = [];
    actualTrades.forEach(({ trade, timestamp }) => {
      runningPnl += trade.netPnl;
      const currentEquity = currentUser.virtualBalance + runningPnl;
      if (currentEquity > peakEquity) {
        peakEquity = currentEquity;
      }

      const drawdown = peakEquity - currentEquity;
      const drawdownPct = peakEquity > 0 ? (drawdown / peakEquity) * 100 : 0;

      points.push({
        time: new Date(timestamp).toLocaleString(),
        cumulativePnl: Math.round(runningPnl),
        drawdown: -Math.round(drawdown),
        drawdownPct: -Number(drawdownPct.toFixed(2)),
        equity: Math.round(currentEquity),
      });
    });

    if (activeUnrealizedPnl !== 0) {
      runningPnl += activeUnrealizedPnl;
      const currentEquity = currentUser.virtualBalance + runningPnl;
      if (currentEquity > peakEquity) peakEquity = currentEquity;
      const drawdown = peakEquity - currentEquity;
      points.push({
        time: new Date(now).toLocaleTimeString(),
        cumulativePnl: Math.round(runningPnl),
        drawdown: -Math.round(drawdown),
        drawdownPct: peakEquity > 0 ? -Number(((drawdown / peakEquity) * 100).toFixed(2)) : 0,
        equity: Math.round(currentEquity),
      });
    }

    return points;
  }, [relevantTrades, activeUnrealizedPnl, currentUser.virtualBalance, timeframe]);

  // Strategy breakdown data for Bar Chart
  const strategyData = useMemo(() => {
    const map = new Map<string, { pnl: number; trades: number; segment: string }>();

    relevantTrades.forEach((t) => {
      const existing = map.get(t.strategyName) || { pnl: 0, trades: 0, segment: t.segment };
      existing.pnl += t.netPnl;
      existing.trades += 1;
      map.set(t.strategyName, existing);
    });

    // Also include active paper bots
    paperBots.forEach((b) => {
      if (b.status === 'active' && (activeSegment === 'ALL' || b.segment === activeSegment)) {
        const existing = map.get(b.strategyName) || { pnl: 0, trades: 0, segment: b.segment };
        existing.pnl += b.currentPnl;
        existing.trades += b.tradesCount || 1;
        map.set(b.strategyName, existing);
      }
    });

    return Array.from(map.entries()).map(([strategyName, stat]) => ({
      name: strategyName.length > 22 ? strategyName.slice(0, 20) + '...' : strategyName,
      fullName: strategyName,
      pnl: Math.round(stat.pnl),
      trades: stat.trades,
      segment: stat.segment,
    }));
  }, [relevantTrades, paperBots, activeSegment]);

  // Key quantitative analytics
  const latestPoint = chartData[chartData.length - 1] || { cumulativePnl: 0, drawdownPct: 0, equity: currentUser.virtualBalance };
  const isPositiveOverall = latestPoint.cumulativePnl >= 0;

  const maxDrawdownVal = Math.min(...chartData.map((d) => d.drawdownPct));
  const peakPnl = Math.max(...chartData.map((d) => d.cumulativePnl));

  // Indian regulatory drag calculations
  const totalGrossPnl = relevantTrades.reduce((sum, t) => sum + t.grossPnl, 0);
  const totalTaxesSTT = relevantTrades.reduce((sum, t) => sum + t.brokerageAndTaxes, 0);
  const regulatoryDragPercent = totalGrossPnl > 0 ? ((totalTaxesSTT / totalGrossPnl) * 100).toFixed(1) : 'N/A';

  return (
    <div className="bg-[#0F172A] border border-slate-800 rounded-xl overflow-hidden shadow-lg">
      {/* Header Toolbar */}
      <div className="px-5 py-4 border-b border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-4 bg-slate-900/60">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-bold text-white flex items-center gap-1.5">
              <Activity className="w-4 h-4 text-indigo-400" />
              <span>Cumulative Strategy P&L Curve</span>
            </h3>
            <span
              className={`text-[11px] font-mono px-2 py-0.5 rounded font-bold ${
                isPositiveOverall
                  ? 'bg-emerald-950/80 text-emerald-400 border border-emerald-800/60'
                  : 'bg-rose-950/80 text-rose-400 border border-rose-800/60'
              }`}
            >
              {isPositiveOverall ? '+' : ''}
              <Rupee amount={latestPoint.cumulativePnl} showPlusSign={false} />
            </span>
          </div>
          <p className="text-xs text-slate-400 mt-0.5">
            Realized trade ledger combined with live mark-to-market bot movements
          </p>
        </div>

        {/* View Switches & Timeframe Selectors */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Chart View Toggle */}
          <div className="flex items-center bg-slate-950 border border-slate-800 rounded-lg p-0.5 text-xs font-semibold">
            <button
              onClick={() => setChartViewType('cumulative')}
              className={`px-2.5 py-1 rounded transition-colors ${
                viewType === 'cumulative'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              P&L Curve
            </button>
            <button
              onClick={() => setChartViewType('drawdown')}
              className={`px-2.5 py-1 rounded transition-colors ${
                viewType === 'drawdown'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Drawdown
            </button>
            <button
              onClick={() => setChartViewType('strategyBreakdown')}
              className={`px-2.5 py-1 rounded transition-colors ${
                viewType === 'strategyBreakdown'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              By Strategy
            </button>
          </div>

          {/* Timeframe Toggle */}
          <div className="flex items-center bg-slate-950 border border-slate-800 rounded-lg p-0.5 text-xs font-mono">
            {(['1D', '1W', '1M', 'ALL'] as TimeframeType[]).map((tf) => (
              <button
                key={tf}
                onClick={() => setTimeframe(tf)}
                className={`px-2 py-1 rounded transition-colors ${
                  timeframe === tf
                    ? 'bg-slate-800 text-indigo-300 font-bold'
                    : 'text-slate-500 hover:text-slate-300'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>

          {/* Deep-Dive Quant Suite Button */}
          {onNavigateToAnalytics && (
            <button
              onClick={onNavigateToAnalytics}
              className="p-1.5 text-indigo-300 hover:text-white bg-indigo-950/70 hover:bg-indigo-900/80 border border-indigo-700/60 rounded-lg transition-all flex items-center gap-1.5 text-xs font-semibold px-2.5 shadow-sm"
              title="Open Institutional Quant Analytics Lab"
            >
              <Sparkles className="w-3.5 h-3.5 text-amber-300" />
              <span className="hidden sm:inline">Quant Lab</span>
            </button>
          )}
        </div>
      </div>

      {/* Main Chart Canvas */}
      <div className="p-5">
        <div className="h-64 sm:h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            {viewType === 'cumulative' ? (
              <AreaChart data={chartData} margin={{ top: 10, right: 10, left: -10, bottom: 0 }}>
                <defs>
                  <linearGradient id="pnlGradient" x1="0" y1="0" x2="0" y2="1">
                    <stop
                      offset="5%"
                      stopColor={isPositiveOverall ? '#10B981' : '#F43F5E'}
                      stopOpacity={0.35}
                    />
                    <stop
                      offset="95%"
                      stopColor={isPositiveOverall ? '#10B981' : '#F43F5E'}
                      stopOpacity={0.0}
                    />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" vertical={false} />
                <XAxis
                  dataKey="time"
                  stroke="#64748B"
                  fontSize={11}
                  tickLine={false}
                  axisLine={{ stroke: '#334155' }}
                />
                <YAxis
                  stroke="#64748B"
                  fontSize={11}
                  tickLine={false}
                  axisLine={{ stroke: '#334155' }}
                  tickFormatter={(val) => `${val >= 1000 ? `${(val / 1000).toFixed(0)}k` : val}`}
                />
                <Tooltip
                  content={({ active, payload }) => {
                    if (active && payload && payload.length) {
                      const data = payload[0].payload as ChartPoint;
                      const isProfit = data.cumulativePnl >= 0;
                      return (
                        <div className="bg-[#0B1120] border border-slate-700/80 rounded-lg p-3 shadow-xl text-xs font-mono">
                          <div className="text-slate-400 font-sans font-medium mb-1 flex items-center justify-between gap-4">
                            <span>Timeline Marker</span>
                            <span className="text-white font-semibold">{data.time}</span>
                          </div>
                          <div className="space-y-1">
                            <div className="flex items-center justify-between gap-4">
                              <span className="text-slate-400">Cumulative P&L:</span>
                              <span
                                className={`font-bold ${
                                  isProfit ? 'text-emerald-400' : 'text-rose-400'
                                }`}
                              >
                                {isProfit ? '+' : ''}
                                <Rupee amount={data.cumulativePnl} showPlusSign={false} />
                              </span>
                            </div>
                            <div className="flex items-center justify-between gap-4">
                              <span className="text-slate-400">Portfolio Value:</span>
                              <span className="text-slate-200 font-semibold">
                                <Rupee amount={data.equity} />
                              </span>
                            </div>
                            <div className="flex items-center justify-between gap-4">
                              <span className="text-slate-400">Drawdown from Peak:</span>
                              <span className="text-amber-400">{data.drawdownPct}%</span>
                            </div>
                          </div>
                        </div>
                      );
                    }
                    return null;
                  }}
                />
                <ReferenceLine y={0} stroke="#475569" strokeDasharray="3 3" />
                <Area
                  type="monotone"
                  dataKey="cumulativePnl"
                  stroke={isPositiveOverall ? '#10B981' : '#F43F5E'}
                  strokeWidth={2.5}
                  fillOpacity={1}
                  fill="url(#pnlGradient)"
                />
              </AreaChart>
            ) : viewType === 'drawdown' ? (
              <AreaChart data={chartData} margin={{ top: 10, right: 10, left: -10, bottom: 0 }}>
                <defs>
                  <linearGradient id="drawdownGradient" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#F43F5E" stopOpacity={0.0} />
                    <stop offset="95%" stopColor="#F43F5E" stopOpacity={0.35} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" vertical={false} />
                <XAxis
                  dataKey="time"
                  stroke="#64748B"
                  fontSize={11}
                  tickLine={false}
                  axisLine={{ stroke: '#334155' }}
                />
                <YAxis
                  stroke="#64748B"
                  fontSize={11}
                  tickLine={false}
                  axisLine={{ stroke: '#334155' }}
                  tickFormatter={(val) => `${val}%`}
                />
                <Tooltip
                  content={({ active, payload }) => {
                    if (active && payload && payload.length) {
                      const data = payload[0].payload as ChartPoint;
                      return (
                        <div className="bg-[#0B1120] border border-slate-700/80 rounded-lg p-3 shadow-xl text-xs font-mono">
                          <div className="text-slate-400 font-sans font-medium mb-1">
                            {data.time}
                          </div>
                          <div className="flex items-center justify-between gap-4">
                            <span className="text-slate-400">Underwater Depth:</span>
                            <span className="font-bold text-rose-400">
                              {data.drawdownPct}%
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-4 mt-1">
                            <span className="text-slate-400">Drawdown (INR):</span>
                            <span className="text-rose-300">
                              <Rupee amount={data.drawdown} />
                            </span>
                          </div>
                        </div>
                      );
                    }
                    return null;
                  }}
                />
                <ReferenceLine y={0} stroke="#475569" />
                <Area
                  type="monotone"
                  dataKey="drawdownPct"
                  stroke="#F43F5E"
                  strokeWidth={2}
                  fillOpacity={1}
                  fill="url(#drawdownGradient)"
                />
              </AreaChart>
            ) : (
              <BarChart data={strategyData} margin={{ top: 10, right: 10, left: -10, bottom: 20 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" vertical={false} />
                <XAxis
                  dataKey="name"
                  stroke="#64748B"
                  fontSize={10}
                  tickLine={false}
                  interval={0}
                  angle={-15}
                  textAnchor="end"
                />
                <YAxis
                  stroke="#64748B"
                  fontSize={11}
                  tickLine={false}
                  tickFormatter={(val) => `${val >= 1000 ? `${(val / 1000).toFixed(0)}k` : val}`}
                />
                <Tooltip
                  content={({ active, payload }) => {
                    if (active && payload && payload.length) {
                      const item = payload[0].payload;
                      const isProfit = item.pnl >= 0;
                      return (
                        <div className="bg-[#0B1120] border border-slate-700/80 rounded-lg p-3 shadow-xl text-xs font-mono">
                          <div className="text-white font-sans font-semibold mb-1">
                            {item.fullName}
                          </div>
                          <div className="text-slate-400 text-[11px] mb-2">
                            Segment: {item.segment} · Trades: {item.trades}
                          </div>
                          <div className="flex items-center justify-between gap-4">
                            <span className="text-slate-400">Net Contribution:</span>
                            <span
                              className={`font-bold ${
                                isProfit ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {isProfit ? '+' : ''}
                              <Rupee amount={item.pnl} showPlusSign={false} />
                            </span>
                          </div>
                        </div>
                      );
                    }
                    return null;
                  }}
                />
                <ReferenceLine y={0} stroke="#475569" />
                <Bar dataKey="pnl" radius={[4, 4, 0, 0]}>
                  {strategyData.map((entry, index) => (
                    <Cell
                      key={`cell-${index}`}
                      fill={entry.pnl >= 0 ? '#10B981' : '#F43F5E'}
                    />
                  ))}
                </Bar>
              </BarChart>
            )}
          </ResponsiveContainer>
        </div>

        {/* Micro-Metrics Ribbon under Chart */}
        <div className="mt-4 pt-3 border-t border-slate-800/80 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <div className="bg-slate-900/40 p-2 rounded-lg border border-slate-800/50">
            <span className="text-[11px] text-slate-400 block">Peak Net Profit</span>
            <span className="font-mono font-bold text-emerald-400">
              +<Rupee amount={peakPnl} showPlusSign={false} />
            </span>
          </div>

          <div className="bg-slate-900/40 p-2 rounded-lg border border-slate-800/50">
            <span className="text-[11px] text-slate-400 block">Max Underwater Drawdown</span>
            <span className="font-mono font-bold text-rose-400">
              {maxDrawdownVal}%
            </span>
          </div>

          <div className="bg-slate-900/40 p-2 rounded-lg border border-slate-800/50">
            <span className="text-[11px] text-slate-400 block">Current Portfolio Equity</span>
            <span className="font-mono font-bold text-white">
              <Rupee amount={latestPoint.equity} />
            </span>
          </div>

          <div className="bg-slate-900/40 p-2 rounded-lg border border-slate-800/50">
            <span className="text-[11px] text-slate-400 block">Taxes & STT Drag</span>
            <span className="font-mono font-bold text-amber-400">
              {regulatoryDragPercent}% <span className="text-[10px] text-slate-400 font-sans">of gross</span>
            </span>
          </div>
        </div>
      </div>

      {/* Expandable Advanced Quantitative Analytics Deck */}
      {false && showDetailedStats && (
        <div className="px-5 py-4 border-t border-slate-800 bg-[#090D18]">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-indigo-400" />
              <span className="text-xs font-bold text-white uppercase tracking-wider">
                Quantitative Performance & Indian Market Risk Deck
              </span>
            </div>
            <span className="text-[11px] text-slate-400">SEBI Sandbox Metrics</span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            {/* Risk-Adjusted Returns */}
            <div className="bg-[#0F172A] border border-slate-800 rounded-lg p-3">
              <div className="text-[11px] font-semibold text-indigo-300 mb-2 flex items-center justify-between">
                <span>Risk-Adjusted Alpha</span>
                <span className="text-slate-500 font-mono">Rf = 6.5% (RBI Repo)</span>
              </div>
              <div className="space-y-1.5 font-mono">
                <div className="flex justify-between text-slate-300">
                  <span className="font-sans text-slate-400">Annualized Sharpe Ratio:</span>
                  <span className="font-bold text-emerald-400">2.18</span>
                </div>
                <div className="flex justify-between text-slate-300">
                  <span className="font-sans text-slate-400">Sortino Ratio (Downside):</span>
                  <span className="font-bold text-emerald-400">2.94</span>
                </div>
                <div className="flex justify-between text-slate-300">
                  <span className="font-sans text-slate-400">Calmar Ratio (Ret/MaxDD):</span>
                  <span className="font-bold text-indigo-300">3.12</span>
                </div>
                <div className="flex justify-between text-slate-300">
                  <span className="font-sans text-slate-400">Profit Factor (Gross W/L):</span>
                  <span className="font-bold text-emerald-400">2.42</span>
                </div>
              </div>
            </div>

            {/* Indian Regulatory Cost Deconstruction */}
            <div className="bg-[#0F172A] border border-slate-800 rounded-lg p-3">
              <div className="text-[11px] font-semibold text-amber-300 mb-2 flex items-center justify-between">
                <span>Statutory Friction & STT Drag</span>
                <span className="text-slate-500 font-mono">NSE / Zerodha Tariff</span>
              </div>
              <div className="space-y-1.5 font-mono">
                <div className="flex justify-between text-slate-300">
                  <span className="font-sans text-slate-400">STT (Securities Tax):</span>
                  <span className="text-rose-400">-₹78.40</span>
                </div>
                <div className="flex justify-between text-slate-300">
                  <span className="font-sans text-slate-400">Exchange Turnover & SEBI:</span>
                  <span className="text-rose-400">-₹18.60</span>
                </div>
                <div className="flex justify-between text-slate-300">
                  <span className="font-sans text-slate-400">Brokerage & 18% GST:</span>
                  <span className="text-rose-400">-₹44.50</span>
                </div>
                <div className="flex justify-between border-t border-slate-800/80 pt-1 text-slate-300">
                  <span className="font-sans text-slate-400">Total Alpha Erosion:</span>
                  <span className="font-bold text-amber-400">
                    <Rupee amount={totalTaxesSTT || 141.5} />
                  </span>
                </div>
              </div>
            </div>

            {/* Indian F&O Expiry & Volatility Gauge */}
            <div className="bg-[#0F172A] border border-slate-800 rounded-lg p-3">
              <div className="text-[11px] font-semibold text-cyan-300 mb-2 flex items-center justify-between">
                <span>Derivatives Market Pulse</span>
                <span className="text-slate-500 font-mono">Live NSE Index Sentiments</span>
              </div>
              <div className="space-y-1.5 font-mono">
                <div className="flex justify-between text-slate-300">
                  <span className="font-sans text-slate-400">NIFTY Put-Call Ratio (PCR):</span>
                  <span className="font-bold text-emerald-400">1.28 (Bullish Base)</span>
                </div>
                <div className="flex justify-between text-slate-300">
                  <span className="font-sans text-slate-400">India VIX Volatility:</span>
                  <span className="font-bold text-cyan-300">13.84 (-1.4%)</span>
                </div>
                <div className="flex justify-between text-slate-300">
                  <span className="font-sans text-slate-400">Max Pain Level (NIFTY):</span>
                  <span className="font-bold text-white">24,800 Strike</span>
                </div>
                <div className="flex justify-between text-slate-300">
                  <span className="font-sans text-slate-400">Theta Burn / Session:</span>
                  <span className="text-amber-400 font-semibold">~₹420 / Lot</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
