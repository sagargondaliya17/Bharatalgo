import React, { useState, useMemo, useEffect } from 'react';
import { useTrading } from '../context/TradingContext';
import { Candle } from '../types/trading';
import { Eye, TrendingUp, TrendingDown, Clock, Layers, Radio, RefreshCw } from 'lucide-react';
import { Rupee } from './Currency';

export type ChartTimeframe = '5m' | '15m' | '30m' | '1h' | '4h' | '1d' | '1w';

export const InteractiveChartView: React.FC = () => {
  const { selectedInstrument, instruments, setSelectedInstrument, fetchHistoricalData, isLiveFeedActive, marketSessionOpen, liveFeedError } = useTrading();
  const [timeframe, setTimeframe] = useState<ChartTimeframe>('5m');
  const [showEma, setShowEma] = useState(true);
  const [showVwap, setShowVwap] = useState(true);
  const [liveCandles, setLiveCandles] = useState<Candle[]>([]);
  const [isLoadingCandles, setIsLoadingCandles] = useState<boolean>(false);

  // Fetch real candles from backend whenever symbol or timeframe changes
  useEffect(() => {
    let isMounted = true;
    const loadCandles = async () => {
      setIsLoadingCandles(true);
      setLiveCandles([]);
      const rangeMap: Record<ChartTimeframe, { range: string; interval: string }> = {
        '5m': { range: '5d', interval: '5m' },
        '15m': { range: '1mo', interval: '15m' },
        '30m': { range: '1mo', interval: '30m' },
        '1h': { range: '3mo', interval: '1h' },
        '4h': { range: '6mo', interval: '4h' },
        '1d': { range: '1y', interval: '1d' },
        '1w': { range: '5y', interval: '1w' },
      };

      const cfg = rangeMap[timeframe] || { range: '1y', interval: '1d' };

      try {
        const fetched = await fetchHistoricalData(selectedInstrument.symbol, cfg.range, cfg.interval);
        if (isMounted && fetched && fetched.length > 0) {
          // Keep up to 60 candles for visual clarity on chart
          setLiveCandles(fetched.slice(-60));
        } else if (isMounted) {
          setLiveCandles([]);
        }
      } catch (err) {
        console.warn('Real candles fetch failed:', err);
        if (isMounted) setLiveCandles([]);
      } finally {
        if (isMounted) setIsLoadingCandles(false);
      }
    };

    loadCandles();
    return () => {
      isMounted = false;
    };
  }, [selectedInstrument.symbol, timeframe]);

  // Use real fetched candles exclusively (ZERO proxy/fake data)
  const candles: Candle[] = useMemo(() => {
    if (liveCandles.length > 0) return liveCandles;
    return [];
  }, [liveCandles]);

  // Compute EMA lines
  const ema9 = useMemo(() => {
    const k = 2 / (9 + 1);
    let prev = candles[0]?.close || 1;
    return candles.map((c) => {
      prev = c.close * k + prev * (1 - k);
      return prev;
    });
  }, [candles]);

  const ema21 = useMemo(() => {
    const k = 2 / (21 + 1);
    let prev = candles[0]?.close || 1;
    return candles.map((c) => {
      prev = c.close * k + prev * (1 - k);
      return prev;
    });
  }, [candles]);

  const vwapLine = useMemo(() => {
    let cumVolume = 0;
    let cumVolumePrice = 0;
    return candles.map((c) => {
      const typical = (c.high + c.low + c.close) / 3;
      cumVolume += c.volume;
      cumVolumePrice += typical * c.volume;
      return cumVolumePrice / (cumVolume || 1);
    });
  }, [candles]);

  // SVG Chart Dimensions
  const width = 900;
  const height = 360;
  const paddingX = 40;
  const paddingY = 25;

  const minPrice = candles.length > 0 ? Math.min(...candles.map((c) => c.low)) * 0.998 : 0;
  const maxPrice = candles.length > 0 ? Math.max(...candles.map((c) => c.high)) * 1.002 : 1;
  const priceRange = maxPrice - minPrice || 1;

  const getY = (val: number) => {
    return height - paddingY - ((val - minPrice) / priceRange) * (height - 2 * paddingY);
  };

  const getX = (idx: number) => {
    const step = (width - 2 * paddingX) / (Math.max(1, candles.length - 1));
    return paddingX + idx * step;
  };

  const candleWidth = Math.max(4, Math.floor((width - 2 * paddingX) / Math.max(1, candles.length)) - 3);

  return (
    <div className="space-y-5">
      {/* Chart Control Toolbar */}
      <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
        {/* Symbol Selector */}
        <div className="flex items-center gap-3">
          <select
            value={selectedInstrument.symbol}
            onChange={(e) => {
              const inst = instruments.find((i) => i.symbol === e.target.value);
              if (inst) setSelectedInstrument(inst);
            }}
            className="bg-[#090D16] border border-slate-700 rounded-lg px-3 py-1.5 text-xs font-bold text-white focus:outline-none focus:border-indigo-500"
          >
            {instruments.map((i) => (
              <option key={i.symbol} value={i.symbol}>
                {i.symbol} ({i.segment})
              </option>
            ))}
          </select>

          {selectedInstrument.lastPrice > 0 ? <Rupee
            amount={selectedInstrument.lastPrice}
            className="text-xs font-bold text-white"
            iconClassName="w-3 h-3 inline -mt-0.5 mr-0.5"
          /> : <span className="text-xs font-semibold text-amber-300">Price unavailable</span>}

          <span
            className={`text-xs font-mono font-semibold tabular-nums ${
              selectedInstrument.change >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            {selectedInstrument.change >= 0 ? '+' : ''}
            {selectedInstrument.change.toFixed(2)} ({selectedInstrument.changePercent}%)
          </span>

          <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
            <Radio className="w-2.5 h-2.5" />
            {isLoadingCandles ? 'Loading market candles…' : isLiveFeedActive ? 'Live market quote' : marketSessionOpen === false ? 'Market closed · last Dhan quote' : 'Live market feed unavailable'}
          </span>
          {liveFeedError && <span className="text-[10px] text-rose-300">{liveFeedError}</span>}
        </div>

        {/* Timeframe Controls (7 Timeframes: 5m, 15m, 30m, 1h, 4h, 1d, 1w) */}
        <div className="flex items-center gap-2">
          <span className="text-xs text-slate-400 font-semibold uppercase">TF:</span>
          <div className="inline-flex rounded-lg bg-slate-900 p-0.5 border border-slate-800">
            {(['5m', '15m', '30m', '1h', '4h', '1d', '1w'] as const).map((tf) => (
              <button
                key={tf}
                onClick={() => setTimeframe(tf)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                  timeframe === tf
                    ? 'bg-indigo-600 text-white font-semibold'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>
        </div>

        {/* Indicator Toggles */}
        <div className="flex items-center gap-3 text-xs">
          <label className="flex items-center gap-1.5 cursor-pointer text-slate-300">
            <input
              type="checkbox"
              checked={showEma}
              onChange={(e) => setShowEma(e.target.checked)}
              className="accent-indigo-500 rounded"
            />
            <span className="text-indigo-400 font-semibold">9/21 EMA</span>
          </label>

          <label className="flex items-center gap-1.5 cursor-pointer text-slate-300">
            <input
              type="checkbox"
              checked={showVwap}
              onChange={(e) => setShowVwap(e.target.checked)}
              className="accent-amber-500 rounded"
            />
            <span className="text-amber-400 font-semibold">VWAP</span>
          </label>
        </div>
      </div>

      {/* Main Chart Canvas Container */}
      <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-5">
        <div className="flex items-center justify-between mb-3 text-xs text-slate-400">
          <div className="flex flex-wrap items-center gap-3 font-mono">
            <span>O: {candles.length ? <Rupee amount={candles[candles.length - 1].open} iconClassName="w-2.5 h-2.5 inline -mt-0.5" /> : 'N/A'}</span>
            <span>H: {candles.length ? <Rupee amount={candles[candles.length - 1].high} iconClassName="w-2.5 h-2.5 inline -mt-0.5" /> : 'N/A'}</span>
            <span>L: {candles.length ? <Rupee amount={candles[candles.length - 1].low} iconClassName="w-2.5 h-2.5 inline -mt-0.5" /> : 'N/A'}</span>
            <span className="text-white font-semibold">
              C: {candles.length ? <Rupee amount={candles[candles.length - 1].close} iconClassName="w-2.5 h-2.5 inline -mt-0.5" /> : 'N/A'}
            </span>
          </div>

          <div className="flex items-center gap-2 text-[11px]">
            <span className="inline-block w-2.5 h-0.5 bg-indigo-400"></span>
            <span>EMA 9</span>
            <span className="inline-block w-2.5 h-0.5 bg-cyan-400 ml-1"></span>
            <span>EMA 21</span>
            <span className="inline-block w-2.5 h-0.5 bg-amber-400 ml-1"></span>
            <span>VWAP</span>
          </div>
        </div>

        {/* SVG Candlestick Rendering */}
        <div className="relative overflow-x-auto">
          {!candles.length && <div className="absolute inset-0 z-10 grid place-items-center text-sm text-slate-400">{isLoadingCandles ? 'Loading market history…' : 'No historical market candles are available for this symbol and interval.'}</div>}
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="w-full h-80 bg-[#090D16] rounded-lg border border-slate-800/80"
          >
            {/* Grid Lines */}
            {[0, 0.25, 0.5, 0.75, 1].map((pct, idx) => {
              if (!candles.length) return null;
              const y = paddingY + pct * (height - 2 * paddingY);
              const pVal = maxPrice - pct * priceRange;
              return (
                <g key={idx}>
                  <line
                    x1={paddingX}
                    y1={y}
                    x2={width - paddingX}
                    y2={y}
                    stroke="#1E293B"
                    strokeDasharray="4 4"
                  />
                  <text
                    x={width - paddingX + 5}
                    y={y + 4}
                    fill="#64748B"
                    fontSize="10"
                    fontFamily="monospace"
                  >
                    {pVal.toFixed(1)}
                  </text>
                </g>
              );
            })}

            {/* Candlesticks */}
            {candles.map((c, i) => {
              const x = getX(i);
              const isGreen = c.close >= c.open;
              const color = isGreen ? '#10B981' : '#EF4444';
              const yHigh = getY(c.high);
              const yLow = getY(c.low);
              const yOpen = getY(c.open);
              const yClose = getY(c.close);

              const top = Math.min(yOpen, yClose);
              const bodyHeight = Math.max(2, Math.abs(yClose - yOpen));

              return (
                <g key={i}>
                  {/* Wick */}
                  <line
                    x1={x}
                    y1={yHigh}
                    x2={x}
                    y2={yLow}
                    stroke={color}
                    strokeWidth="1.2"
                  />
                  {/* Body */}
                  <rect
                    x={x - candleWidth / 2}
                    y={top}
                    width={candleWidth}
                    height={bodyHeight}
                    fill={color}
                    rx="1"
                  />
                </g>
              );
            })}

            {/* EMA 9 Line */}
            {showEma && (
              <polyline
                fill="none"
                stroke="#818CF8"
                strokeWidth="1.8"
                points={ema9.map((val, idx) => `${getX(idx)},${getY(val)}`).join(' ')}
              />
            )}

            {/* EMA 21 Line */}
            {showEma && (
              <polyline
                fill="none"
                stroke="#22D3EE"
                strokeWidth="1.8"
                points={ema21.map((val, idx) => `${getX(idx)},${getY(val)}`).join(' ')}
              />
            )}

            {/* VWAP Line */}
            {showVwap && (
              <polyline
                fill="none"
                stroke="#F59E0B"
                strokeWidth="1.8"
                strokeDasharray="3 2"
                points={vwapLine.map((val, idx) => `${getX(idx)},${getY(val)}`).join(' ')}
              />
            )}

          </svg>
        </div>
      </div>
    </div>
  );
};
