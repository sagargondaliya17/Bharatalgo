import React from 'react';
import { useTrading } from '../context/TradingContext';
import { ArrowUpRight, ArrowDownRight } from 'lucide-react';
import { Rupee } from './Currency';

export const MarketTicker: React.FC = () => {
  const { instruments, selectedInstrument, setSelectedInstrument, isLiveFeedActive, marketSessionOpen, liveFeedError } = useTrading();
  const feedLabel = isLiveFeedActive ? 'MARKET LIVE' : marketSessionOpen === false ? 'MARKET CLOSED' : 'MARKET UNAVAILABLE';
  const feedColor = isLiveFeedActive ? 'text-emerald-400' : marketSessionOpen === false ? 'text-amber-300' : 'text-rose-300';

  return (
    <div className="bg-[#090D16] border-b border-slate-800/80 overflow-x-auto scrollbar-none py-2 px-4 sm:px-6">
      <div className="max-w-7xl mx-auto flex items-center gap-4 min-w-max">
        <div className={`text-[10px] font-semibold whitespace-nowrap ${feedColor}`} title={liveFeedError || (marketSessionOpen === false ? 'Showing Dhan’s last returned prices while the market is closed.' : 'Live market feed status')}>
          {feedLabel}
        </div>
        {instruments.map((inst) => {
          const isSelected = selectedInstrument.symbol === inst.symbol;
          const isPositive = inst.change >= 0;

          return (
            <button
              key={inst.symbol}
              onClick={() => setSelectedInstrument(inst)}
              className={`flex items-center gap-2 px-3 py-1.5 rounded transition-all text-left ${
                isSelected
                  ? 'bg-slate-800/90 border border-slate-700 shadow-sm'
                  : 'bg-slate-900/60 hover:bg-slate-800/60 border border-slate-800/50'
              }`}
            >
              <div className="flex flex-col">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-bold text-white tracking-wide">
                    {inst.symbol}
                  </span>
                  <span className="text-[10px] px-1 py-0.2 rounded text-slate-400 bg-slate-800">
                    {inst.segment}
                  </span>
                </div>
                {inst.lastPrice > 0 ? <Rupee
                  amount={inst.lastPrice}
                  className="text-xs font-semibold text-slate-200"
                  iconClassName="w-2.5 h-2.5 inline -mt-0.5 mr-0.5"
                /> : <span className="text-xs font-semibold text-amber-300">N/A</span>}
              </div>

              {inst.lastPrice > 0 ? <div
                className={`flex items-center text-[11px] font-mono font-medium tabular-nums ${
                  isPositive ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {isPositive ? (
                  <ArrowUpRight className="w-3.5 h-3.5" />
                ) : (
                  <ArrowDownRight className="w-3.5 h-3.5" />
                )}
                <span>
                  {isPositive ? '+' : ''}
                  {inst.changePercent.toFixed(2)}%
                </span>
              </div> : <span className="text-[10px] text-slate-500">No quote</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
};
