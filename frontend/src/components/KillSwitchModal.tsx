import React, { useState } from 'react';
import { useTrading } from '../context/TradingContext';
import { AlertOctagon, Lock, ShieldAlert, X, CheckCircle2 } from 'lucide-react';

export const KillSwitchModal: React.FC = () => {
  const {
    isKillSwitchModalOpen,
    setIsKillSwitchModalOpen,
    executeGlobalKillSwitch,
    paperBots,
    currentUser,
  } = useTrading();

  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isExecuting, setIsExecuting] = useState(false);

  if (!isKillSwitchModalOpen) return null;

  const activeCount = paperBots.filter((b) => b.status === 'active' || b.activePosition).length;

  const handleConfirmKill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password.trim()) {
      setError('Password is required to authorize Emergency Kill Switch.');
      return;
    }

    setError(null);
    setIsExecuting(true);
    try {
      const result = await executeGlobalKillSwitch(password);
      if (!result.success) {
        setError(result.message);
      } else {
        setPassword('');
        setIsKillSwitchModalOpen(false);
      }
    } finally {
      setIsExecuting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="kill-switch-title"
      className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div className="bg-[#0C111E] border-2 border-rose-600/80 rounded-2xl w-full max-w-md p-6 shadow-2xl relative">
        <button
          type="button"
          onClick={() => {
            setPassword('');
            setError(null);
            setIsKillSwitchModalOpen(false);
          }}
          aria-label="Close Kill Switch Modal"
          className="absolute top-4 right-4 text-slate-400 hover:text-white p-1.5 rounded-lg bg-slate-800/80"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-3 mb-4">
          <div className="w-11 h-11 rounded-xl bg-rose-950 border border-rose-500/60 flex items-center justify-center shrink-0">
            <AlertOctagon className="w-6 h-6 text-rose-400" />
          </div>
          <div>
            <h2 id="kill-switch-title" className="text-base font-extrabold text-white">
              Stop Paper Trading
            </h2>
            <p className="text-xs text-rose-300 font-medium">
              Halts paper strategy entries for this account
            </p>
          </div>
        </div>

        <div className="bg-rose-950/30 border border-rose-800/60 rounded-xl p-3.5 space-y-2 text-xs text-slate-200 mb-4">
          <div className="font-semibold text-rose-300 flex items-center gap-1.5">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            <span>This server-side control only affects this account's paper strategies:</span>
          </div>
          <ul className="space-y-1.5 text-slate-300 pl-5 list-disc">
            <li>
              Halts new entries for <strong className="text-white font-mono">{activeCount}</strong> active/open paper bot{activeCount === 1 ? '' : 's'}.
            </li>
            <li>Open equity paper positions are virtually squared off only when a fresh quote is available; otherwise they stay paused under exit monitoring. Positions without supported exit pricing remain paused for review.</li>
            <li>No broker orders are sent and broker positions or settings are not changed. The account halt is saved on the server until resumed.</li>
          </ul>
        </div>

        <form onSubmit={handleConfirmKill} className="space-y-4">
          <div>
            <label
              htmlFor="kill-switch-password"
              className="block text-xs font-semibold text-slate-300 mb-1.5"
            >
              Confirm Account Password to Halt Paper Trading
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="kill-switch-password"
                type="password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (error) setError(null);
                }}
                placeholder="Enter your account password"
                autoFocus
                className="w-full bg-[#070A12] border border-slate-700 focus:border-rose-500 rounded-xl pl-9 pr-3 py-2.5 text-xs text-white focus:outline-none"
              />
            </div>
            <p className="text-[11px] text-slate-500 mt-1">
              Account: <span className="text-slate-300">{currentUser.email}</span> · Manage password in <span className="text-indigo-400">/profile</span>
            </p>
          </div>

          {error && (
            <div className="p-2.5 rounded-lg bg-rose-950/70 border border-rose-700/70 text-xs text-rose-200 font-medium">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => {
                setPassword('');
                setError(null);
                setIsKillSwitchModalOpen(false);
              }}
              className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-300 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isExecuting}
              className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-xs font-extrabold text-white transition-colors flex items-center gap-1.5 shadow-lg"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{isExecuting ? 'Halting paper entries...' : 'Halt Paper Entries'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
