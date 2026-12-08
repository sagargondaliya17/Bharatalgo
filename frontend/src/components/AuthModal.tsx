import React, { useState } from 'react';
import { useTrading } from '../context/TradingContext';
import { KeyRound, Lock, Mail, CheckCircle, AlertCircle, X, ArrowRight, Eye, EyeOff } from 'lucide-react';

interface AuthModalProps {
  onSuccessRedirect?: (role: 'admin' | 'trader') => void;
}

export const AuthModal: React.FC<AuthModalProps> = ({ onSuccessRedirect }) => {
  const { isAuthModalOpen, setIsAuthModalOpen, login } = useTrading();

  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState('');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  if (!isAuthModalOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setSuccessMsg('');
    if (mode === 'register' && name.trim().length < 2) { setErrorMsg('Enter your name.'); return; }
    if (!identifier.trim()) { setErrorMsg('Enter your account email.'); return; }
    if (!password) { setErrorMsg('Enter your password.'); return; }
    setIsSubmitting(true);
    const result = await login(identifier.trim(), password, mode, name.trim());
    setIsSubmitting(false);
    if (!result.success) { setErrorMsg(result.message); return; }
    setSuccessMsg(result.message);
    setTimeout(() => {
      setIsAuthModalOpen(false);
      setSuccessMsg('');
      onSuccessRedirect?.(result.role);
    }, 250);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm"
    >
      <div className="relative w-full max-w-md bg-[#0D1322] border border-slate-700/80 rounded-2xl shadow-2xl overflow-hidden">
        <button
          type="button"
          onClick={() => setIsAuthModalOpen(false)}
          aria-label="Close Sign In Modal"
          className="absolute top-4 right-4 text-slate-400 hover:text-white p-1.5 rounded-lg hover:bg-slate-800/60 transition-colors"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="p-6 sm:p-8">
          <div className="text-center mb-5">
            <div className="inline-flex items-center justify-center w-11 h-11 rounded-xl bg-indigo-500/15 border border-indigo-500/30 text-indigo-400 mb-3">
              <Lock className="w-5 h-5" />
            </div>
            <h2 id="auth-modal-title" className="text-xl font-bold text-white tracking-tight">
              {mode === 'register' ? 'Create your AlgoTrade account' : 'Sign in to AlgoTrade IN'}
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              Your account is stored securely and stays yours across sessions.
            </p>
          </div>

          {errorMsg && (
            <div className="mb-4 p-3 rounded-lg bg-red-950/60 border border-red-500/40 flex items-start gap-2.5 text-xs text-red-300">
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {successMsg && (
            <div className="mb-4 p-3 rounded-lg bg-emerald-950/60 border border-emerald-500/40 flex items-start gap-2.5 text-xs text-emerald-300">
              <CheckCircle className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <span>{successMsg}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'register' && <div>
              <label htmlFor="auth-name" className="mb-1 block text-sm font-medium text-slate-300">Full name</label>
              <input id="auth-name" type="text" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} className="min-h-11 w-full rounded-lg border border-slate-700 bg-[#070A12] px-3 py-2 text-sm text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400" />
            </div>}
            <div>
              <label htmlFor="auth-identifier" className="block text-xs font-medium text-slate-300 mb-1">
                Email
              </label>
              <div className="relative">
                <Mail className="absolute left-3 top-2.5 w-4 h-4 text-slate-500" />
                <input
                  id="auth-identifier"
                  type="email"
                  autoComplete="email"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder="you@example.com"
                  className="w-full bg-[#070A12] border border-slate-700/80 rounded-lg pl-9 pr-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500 transition-colors"
                />
              </div>
            </div>

            <div>
              <label htmlFor="auth-password" className="block text-xs font-medium text-slate-300 mb-1">
                Password
              </label>
              <div className="relative">
                <KeyRound className="absolute left-3 top-2.5 w-4 h-4 text-slate-500" />
                <input
                  id="auth-password"
                  autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                  minLength={mode === 'register' ? 12 : undefined}
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === 'register' ? 'At least 12 characters' : 'Enter your password'}
                  className="w-full bg-[#070A12] border border-slate-700/80 rounded-lg pl-9 pr-9 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500 transition-colors font-mono"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2.5 top-2.5 text-slate-500 hover:text-slate-300 transition-colors"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <p className="text-center text-sm text-slate-400">
              {mode === 'register' ? 'Already have an account?' : 'New to AlgoTrade?'}{' '}
              <button type="button" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setErrorMsg(''); }} className="font-semibold text-indigo-300 underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400">
                {mode === 'register' ? 'Sign in' : 'Create an account'}
              </button>
            </p>

            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-sm flex items-center justify-center gap-2 transition-all disabled:opacity-50"
            >
              <span>{isSubmitting ? 'Please wait?' : mode === 'register' ? 'Create account' : 'Sign in'}</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
