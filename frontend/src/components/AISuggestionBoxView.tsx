import React, { useState } from 'react';
import { useTrading } from '../context/TradingContext';
import { MarketSegment, AISuggestion } from '../types/trading';
import { getTierCapabilities } from '../core/calculations';
import {
  Sparkles,
  ArrowRight,
  CheckCircle2,
  Lock,
  Layers,
  Zap,
  Crown,
} from 'lucide-react';
import { Rupee } from './Currency';

interface AISuggestionBoxProps {
  onDeploySuggestedBot: (suggestion: AISuggestion) => void;
}

export const AISuggestionBoxView: React.FC<AISuggestionBoxProps> = ({
  onDeploySuggestedBot,
}) => {
  const {
    aiSuggestions,
    publishSuggestion,
    currentUser,
    setIsUpgradeModalOpen,
    instruments,
  } = useTrading();

  const caps = getTierCapabilities(currentUser.tier);

  const [segmentFilter, setSegmentFilter] = useState<'ALL' | MarketSegment>('ALL');
  const [minConfidence, setMinConfidence] = useState(70);
  const [scanningSymbol, setScanningSymbol] = useState('NIFTY');
  const [isScanning, setIsScanning] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const filteredSuggestions = aiSuggestions.filter((sug) => {
    if (segmentFilter !== 'ALL' && sug.segment !== segmentFilter) return false;
    if (sug.confidenceScore < minConfidence) return false;
    return true;
  });

  const handleScanNewSetup = async () => {
    if (!caps.allowHighConfidenceSignals) {
      setIsUpgradeModalOpen(true);
      return;
    }
    setIsScanning(true);
    try {
      const inst = instruments.find((i) => i.symbol === scanningSymbol);
      const seg = inst?.segment || 'FNO';

      const res = await fetch('/api/ai/generate-suggestion', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: scanningSymbol,
          segment: seg,
          tradeType: seg === 'EQUITY' ? 'Swing' : 'Intraday',
        }),
      });

      const data = await res.json();
      if (data.suggestion) {
        publishSuggestion(data.suggestion);
        setToastMessage(
          `AI Quant Scanner discovered a ${data.suggestion.confidenceScore}% confidence setup on ${data.suggestion.symbol}!`
        );
        setTimeout(() => setToastMessage(null), 4000);
      }
    } catch (err) {
      console.error('Scan error:', err);
    } finally {
      setIsScanning(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Toast Alert */}
      {toastMessage && (
        <div className="p-3 bg-emerald-950/90 border border-emerald-700/60 text-emerald-200 text-xs rounded-lg flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            <span>{toastMessage}</span>
          </div>
          <button
            onClick={() => setToastMessage(null)}
            className="text-slate-400 hover:text-white"
          >
            ✕
          </button>
        </div>
      )}

      {/* Header and Live Quant Scanner */}
      <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-5">
        <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 pb-4 border-b border-slate-800">
          <div>
            <h2 className="text-base font-bold text-white flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-amber-400" />
              <span>AI Quantitative Suggestion Box</span>
              <span className="text-[10px] px-2 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/30">
                Sample Setups
              </span>
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Sample ideas are illustrative. Live market analysis and verified AI suggestions are not configured on this server.
            </p>
          </div>

          {/* Quick On-Demand Stock Scanner */}
          <div className="flex items-center gap-2 w-full md:w-auto">
            <select
              value={scanningSymbol}
              onChange={(e) => setScanningSymbol(e.target.value)}
              className="bg-[#090D16] border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
            >
              {instruments.map((i) => (
                <option key={i.symbol} value={i.symbol}>
                  {i.symbol} ({i.segment})
                </option>
              ))}
            </select>
            <button
              onClick={handleScanNewSetup}
              disabled={isScanning}
              className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg flex items-center gap-1.5 transition-all text-white shadow-sm whitespace-nowrap ${
                isScanning
                  ? 'bg-indigo-900/60 text-slate-400 cursor-not-allowed'
                  : 'bg-indigo-600 hover:bg-indigo-500'
              }`}
            >
              {!caps.allowHighConfidenceSignals ? (
                <Lock className="w-3.5 h-3.5 text-amber-300" />
              ) : (
                <Zap className="w-3.5 h-3.5 text-amber-300" />
              )}
              <span>
                {isScanning
                  ? 'Analyzing Matrix...'
                  : !caps.allowHighConfidenceSignals
                  ? 'Run AI Scan (Pro)'
                  : 'Run AI Scan'}
              </span>
            </button>
          </div>
        </div>

        {/* Filter Controls Bar */}
        <div className="flex flex-wrap items-center justify-between gap-4 pt-4">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
              Segment:
            </span>
            <div className="inline-flex rounded-lg bg-slate-900 p-0.5 border border-slate-800">
              <button
                onClick={() => setSegmentFilter('ALL')}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                  segmentFilter === 'ALL'
                    ? 'bg-slate-700 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                All Setups
              </button>
              <button
                onClick={() => setSegmentFilter('EQUITY')}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                  segmentFilter === 'EQUITY'
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Equity Swing
              </button>
              <button
                onClick={() => setSegmentFilter('FNO')}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                  segmentFilter === 'FNO'
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                F&O (Derivatives)
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs text-slate-400">
            <span>Minimum Confidence:</span>
            <div className="flex items-center gap-1">
              {[75, 80, 85].map((val) => (
                <button
                  key={val}
                  onClick={() => setMinConfidence(val)}
                  className={`px-2 py-0.5 rounded font-mono text-[11px] ${
                    minConfidence === val
                      ? 'bg-indigo-600 text-white font-bold'
                      : 'bg-slate-800 text-slate-400 hover:text-white'
                  }`}
                >
                  {val}%+
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Suggestion Cards Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {filteredSuggestions.map((sug) => {
          const isHighConfidence = sug.confidenceScore >= 82;
          const isLockedSignal = isHighConfidence && !caps.allowHighConfidenceSignals;
          const isFno = sug.segment === 'FNO';

          return (
            <div
              key={sug.id}
              className="bg-[#0F172A] border border-slate-800 rounded-xl p-5 flex flex-col justify-between hover:border-slate-700 transition-all shadow-sm"
            >
              <div>
                {/* Top Badge & Confidence Header */}
                <div className="flex items-start justify-between gap-3 mb-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-base font-bold text-white tracking-tight">
                        {sug.contractDisplay}
                      </span>
                      <span
                        className={`text-[10px] px-2 py-0.5 rounded font-bold uppercase ${
                          sug.direction === 'BUY'
                            ? 'bg-emerald-950 text-emerald-400 border border-emerald-800'
                            : 'bg-rose-950 text-rose-400 border border-rose-800'
                        }`}
                      >
                        {sug.direction}
                      </span>
                      {isLockedSignal && (
                        <span className="text-[10px] px-2 py-0.5 rounded font-mono font-bold bg-indigo-950 text-indigo-300 border border-indigo-700/60 flex items-center gap-1">
                          <Lock className="w-2.5 h-2.5" />
                          <span>PRO SIGNAL</span>
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-2 text-xs text-slate-400 mt-1">
                      <span
                        className={`font-semibold ${
                          isFno ? 'text-indigo-400' : 'text-emerald-400'
                        }`}
                      >
                        {isFno ? 'F&O Derivatives' : 'Equity Cash'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{sug.tradeType}</span>
                      <span aria-hidden="true">·</span>
                      <span>{sug.timeHorizon}</span>
                    </div>
                  </div>

                  {/* Quantitative Confidence Gauge */}
                  <div className="flex flex-col items-end">
                    <div className="flex items-center gap-1.5">
                      <div
                        className={`w-2.5 h-2.5 rounded-full ${
                          isHighConfidence ? 'bg-emerald-500' : 'bg-amber-500'
                        }`}
                      />
                      <span className="font-mono text-base font-bold text-white tabular-nums">
                        {sug.confidenceScore}%
                      </span>
                    </div>
                    <span className="text-[10px] uppercase tracking-wider text-slate-400 font-medium">
                      Confidence Score
                    </span>
                  </div>
                </div>

                {/* Key Price Levels Strip */}
                {isLockedSignal ? (
                  <div className="bg-indigo-950/30 border border-indigo-500/30 rounded-lg p-3.5 my-3 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <Lock className="w-4 h-4 text-indigo-400 shrink-0" />
                      <div>
                        <div className="text-xs font-bold text-white">
                          High-Conviction Entry, Stop-Loss &amp; Target Levels Locked
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Setups with &ge;82% AI confidence require Pro Trader or Quant Elite package.
                        </div>
                      </div>
                    </div>
                    <span className="font-mono text-xs font-bold text-indigo-300 shrink-0">
                      R:R {sug.riskRewardRatio}
                    </span>
                  </div>
                ) : (
                  <div className="grid grid-cols-4 gap-2 bg-[#090D16] border border-slate-800/80 rounded-lg p-3 my-3 text-center">
                    <div>
                      <span className="block text-[10px] text-slate-400 font-semibold uppercase">
                        Entry Zone
                      </span>
                      <span className="font-mono text-xs font-bold text-slate-200 tabular-nums inline-flex items-center justify-center">
                        <Rupee iconClassName="w-2.5 h-2.5 inline -mt-0.5 mr-0.5 text-slate-300" />
                        <span>{sug.entryRange.replace(/[^\d\s\-\.]/g, '').trim()}</span>
                      </span>
                    </div>
                    <div>
                      <span className="block text-[10px] text-rose-400 font-semibold uppercase">
                        Stop Loss
                      </span>
                      <Rupee
                        amount={sug.stopLoss}
                        className="text-xs font-bold text-rose-300 justify-center"
                        iconClassName="w-2.5 h-2.5 inline -mt-0.5 mr-0.5 text-rose-400"
                      />
                    </div>
                    <div>
                      <span className="block text-[10px] text-emerald-400 font-semibold uppercase">
                        Target 1
                      </span>
                      <Rupee
                        amount={sug.target1}
                        className="text-xs font-bold text-emerald-300 justify-center"
                        iconClassName="w-2.5 h-2.5 inline -mt-0.5 mr-0.5 text-emerald-400"
                      />
                    </div>
                    <div>
                      <span className="block text-[10px] text-indigo-400 font-semibold uppercase">
                        Risk / Reward
                      </span>
                      <span className="font-mono text-xs font-bold text-indigo-300 tabular-nums">
                        {sug.riskRewardRatio}
                      </span>
                    </div>
                  </div>
                )}

                {/* Technical Thesis */}
                <div className="mt-3">
                  <p className="text-xs text-slate-300 leading-relaxed font-sans">
                    {sug.technicalThesis}
                  </p>
                </div>

                {/* Confluence Factors */}
                <div className="mt-3 space-y-1">
                  <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                    Confluence Checkpoints:
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 mt-1">
                    {sug.confluenceFactors.map((factor, idx) => (
                      <div
                        key={idx}
                        className="text-[11px] text-slate-300 flex items-center gap-1.5"
                      >
                        <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
                        <span className="truncate">{factor}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Action Area */}
              <div className="pt-4 mt-4 border-t border-slate-800 flex items-center justify-between gap-3">
                <span className="text-[11px] font-mono text-slate-500">
                  Published: {new Date(sug.publishedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} IST
                </span>

                {isLockedSignal ? (
                  <button
                    onClick={() => setIsUpgradeModalOpen(true)}
                    className="px-4 py-2 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg transition-colors flex items-center gap-1.5 shadow-sm"
                  >
                    <Crown className="w-3.5 h-3.5 text-amber-300" />
                    <span>Unlock Pro Signal</span>
                  </button>
                ) : (
                  <button
                    onClick={() => onDeploySuggestedBot(sug)}
                    className="px-4 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-500 rounded-lg transition-colors flex items-center gap-1.5 shadow-sm"
                  >
                    <ArrowRight className="w-3.5 h-3.5" />
                    <span>One-Click Deploy Paper Bot</span>
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {filteredSuggestions.length === 0 && (
        <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-8 text-center">
          <Layers className="w-10 h-10 text-slate-600 mx-auto mb-2" />
          <p className="text-sm font-semibold text-slate-300">
            No suggestions match the selected segment or confidence filter
          </p>
          <p className="text-xs text-slate-500 mt-1">
            Try adjusting the minimum confidence threshold or trigger an on-demand AI scan.
          </p>
        </div>
      )}
    </div>
  );
};
