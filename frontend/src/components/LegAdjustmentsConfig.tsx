import React from 'react';
import type { LegAdjustmentRule } from '../core/optionsAdjustmentEngine';
import { Sliders, Clock, ArrowRightLeft, ShieldAlert, X } from 'lucide-react';

interface LegAdjustmentsConfigProps {
  legName: string;
  isOpen: boolean;
  onClose: () => void;
  rule: LegAdjustmentRule;
  onChange: (updatedRule: LegAdjustmentRule) => void;
}

export const LegAdjustmentsConfig: React.FC<LegAdjustmentsConfigProps> = ({
  legName,
  isOpen,
  onClose,
  rule,
  onChange
}) => {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-2xl bg-neutral-900 border border-neutral-800 rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-neutral-800 bg-neutral-950/60">
          <div className="flex items-center gap-2">
            <div className="p-2 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-emerald-400">
              <Sliders className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-white">Institutional Adjustments</h2>
              <p className="text-xs text-neutral-400">Configuring execution rules for <span className="text-emerald-400 font-mono font-medium">{legName}</span></p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-neutral-400 hover:text-white rounded-lg hover:bg-neutral-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 space-y-6 overflow-y-auto">
          {/* 1. Wait-and-Trade Section */}
          <div className="border border-neutral-800 rounded-xl p-4 bg-neutral-950/40">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-sky-400" />
                <span className="text-sm font-semibold text-white">Wait-and-Trade (Momentum Breakout)</span>
              </div>
              <label className="relative inline-flex items-center cursor-pointer">
                <input
                  type="checkbox"
                  checked={rule.waitAndTradeEnabled}
                  onChange={(e) => onChange({ ...rule, waitAndTradeEnabled: e.target.checked })}
                  className="sr-only peer"
                />
                <div className="w-9 h-5 bg-neutral-800 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-neutral-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-sky-500"></div>
              </label>
            </div>
            <p className="text-xs text-neutral-400 mb-4 leading-relaxed">
              Samples market price at strategy start time and delays entry until premium breaks out by your defined threshold, avoiding false entries in flat sideways chop.
            </p>

            {rule.waitAndTradeEnabled && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-neutral-800/80">
                <div>
                  <label className="block text-[11px] font-medium text-neutral-400 uppercase tracking-wider mb-1">Trigger Condition</label>
                  <select
                    value={rule.waitAndTradeType}
                    onChange={(e) => onChange({ ...rule, waitAndTradeType: e.target.value as any })}
                    className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-2.5 py-1.5 text-xs text-neutral-200 focus:outline-none focus:border-sky-500 font-mono"
                  >
                    <option value="PERCENT_UP">Up by % (Breakout)</option>
                    <option value="PERCENT_DOWN">Down by % (Decay)</option>
                    <option value="POINTS_UP">Up by Points</option>
                    <option value="POINTS_DOWN">Down by Points</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-neutral-400 uppercase tracking-wider mb-1">Trigger Value</label>
                  <div className="relative">
                    <input
                      type="number"
                      value={rule.waitAndTradeValue}
                      onChange={(e) => onChange({ ...rule, waitAndTradeValue: Number(e.target.value) })}
                      className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-2.5 py-1.5 text-xs text-neutral-200 focus:outline-none focus:border-sky-500 font-mono tabular-nums"
                    />
                    <span className="absolute right-2.5 top-1.5 text-xs text-neutral-500 font-mono">
                      {rule.waitAndTradeType.startsWith('PERCENT') ? '%' : 'pts'}
                    </span>
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-neutral-400 uppercase tracking-wider mb-1">Wait Window</label>
                  <div className="relative">
                    <input
                      type="number"
                      value={rule.waitTimeoutMinutes}
                      onChange={(e) => onChange({ ...rule, waitTimeoutMinutes: Number(e.target.value) })}
                      className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-2.5 py-1.5 text-xs text-neutral-200 focus:outline-none focus:border-sky-500 font-mono tabular-nums"
                    />
                    <span className="absolute right-2.5 top-1.5 text-xs text-neutral-500">mins</span>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* 2. Trailing Stop Loss (Lock & Trail) Section */}
          <div className="border border-neutral-800 rounded-xl p-4 bg-neutral-950/40">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-emerald-400" />
                <span className="text-sm font-semibold text-white">Trailing Stop Loss (Lock & Trail)</span>
              </div>
              <label className="relative inline-flex items-center cursor-pointer">
                <input
                  type="checkbox"
                  checked={rule.trailingSlEnabled}
                  onChange={(e) => onChange({ ...rule, trailingSlEnabled: e.target.checked })}
                  className="sr-only peer"
                />
                <div className="w-9 h-5 bg-neutral-800 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-neutral-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-500"></div>
              </label>
            </div>
            <p className="text-xs text-neutral-400 mb-4 leading-relaxed">
              Once favorable movement reaches the trigger threshold, locks stop loss to cost or profit, and tightens dynamically with every step gain.
            </p>

            {rule.trailingSlEnabled && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-neutral-800/80">
                <div>
                  <label className="block text-[11px] font-medium text-neutral-400 uppercase tracking-wider mb-1">If Profit Reaches</label>
                  <div className="relative">
                    <input
                      type="number"
                      value={rule.trailingTrigger}
                      onChange={(e) => onChange({ ...rule, trailingTrigger: Number(e.target.value) })}
                      className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-2.5 py-1.5 text-xs text-neutral-200 focus:outline-none focus:border-emerald-500 font-mono tabular-nums"
                    />
                    <span className="absolute right-2.5 top-1.5 text-xs text-neutral-500">%</span>
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-neutral-400 uppercase tracking-wider mb-1">Lock SL At</label>
                  <div className="relative">
                    <input
                      type="number"
                      value={rule.trailingLockAt}
                      onChange={(e) => onChange({ ...rule, trailingLockAt: Number(e.target.value) })}
                      className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-2.5 py-1.5 text-xs text-neutral-200 focus:outline-none focus:border-emerald-500 font-mono tabular-nums"
                    />
                    <span className="absolute right-2.5 top-1.5 text-xs text-neutral-500">%</span>
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-neutral-400 uppercase tracking-wider mb-1">Every Step Gain</label>
                  <div className="relative">
                    <input
                      type="number"
                      value={rule.trailingStepGain}
                      onChange={(e) => onChange({ ...rule, trailingStepGain: Number(e.target.value) })}
                      className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-2.5 py-1.5 text-xs text-neutral-200 focus:outline-none focus:border-emerald-500 font-mono tabular-nums"
                    />
                    <span className="absolute right-2.5 top-1.5 text-xs text-neutral-500">%</span>
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-neutral-400 uppercase tracking-wider mb-1">Trail SL By</label>
                  <div className="relative">
                    <input
                      type="number"
                      value={rule.trailingStepTrail}
                      onChange={(e) => onChange({ ...rule, trailingStepTrail: Number(e.target.value) })}
                      className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-2.5 py-1.5 text-xs text-neutral-200 focus:outline-none focus:border-emerald-500 font-mono tabular-nums"
                    />
                    <span className="absolute right-2.5 top-1.5 text-xs text-neutral-500">%</span>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* 3. Re-entry & Re-execute Section */}
          <div className="border border-neutral-800 rounded-xl p-4 bg-neutral-950/40">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <ArrowRightLeft className="w-4 h-4 text-amber-400" />
                <span className="text-sm font-semibold text-white">Re-entry & Re-execution</span>
              </div>
              <label className="relative inline-flex items-center cursor-pointer">
                <input
                  type="checkbox"
                  checked={rule.reEntryEnabled}
                  onChange={(e) => onChange({ ...rule, reEntryEnabled: e.target.checked })}
                  className="sr-only peer"
                />
                <div className="w-9 h-5 bg-neutral-800 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-neutral-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-amber-500"></div>
              </label>
            </div>
            <p className="text-xs text-neutral-400 mb-4 leading-relaxed">
              When a leg hits Stop-Loss during high intraday volatility spikes, institutional re-entry re-executes position upon market stabilization.
            </p>

            {rule.reEntryEnabled && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-neutral-800/80">
                <div>
                  <label className="block text-[11px] font-medium text-neutral-400 uppercase tracking-wider mb-1">Re-entry Mode</label>
                  <select
                    value={rule.reEntryMode}
                    onChange={(e) => onChange({ ...rule, reEntryMode: e.target.value as any })}
                    className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-2.5 py-1.5 text-xs text-neutral-200 focus:outline-none focus:border-amber-500 font-mono"
                  >
                    <option value="ASAP">ASAP (Immediate Market Order)</option>
                    <option value="COST">COST (Re-cross Original Price)</option>
                    <option value="REVERSE">REVERSE (Flip Direction)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-neutral-400 uppercase tracking-wider mb-1">Max Re-entries Allowed</label>
                  <div className="relative">
                    <input
                      type="number"
                      min={1}
                      max={10}
                      value={rule.maxReEntries}
                      onChange={(e) => onChange({ ...rule, maxReEntries: Number(e.target.value) })}
                      className="w-full bg-neutral-900 border border-neutral-700 rounded-lg px-2.5 py-1.5 text-xs text-neutral-200 focus:outline-none focus:border-amber-500 font-mono tabular-nums"
                    />
                    <span className="absolute right-2.5 top-1.5 text-xs text-neutral-500">times</span>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 border-t border-neutral-800 bg-neutral-950/80 flex justify-end">
          <button
            onClick={onClose}
            className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium rounded-lg transition-colors shadow-sm"
          >
            Apply & Save Adjustments
          </button>
        </div>
      </div>
    </div>
  );
};
