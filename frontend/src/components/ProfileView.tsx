import React, { useState } from 'react';
import { useTrading } from '../context/TradingContext';
import { getTierCapabilities } from '../core/calculations';
import {
  CheckCircle2,
  Crown,
  KeyRound,
  Mail,
  Phone,
  Plug,
  Save,
  Settings,
  Shield,
  User,
  Wallet,
} from 'lucide-react';
import { Rupee } from './Currency';

interface ProfileViewProps {
  onNavigateToSettings: () => void;
}

export const ProfileView: React.FC<ProfileViewProps> = ({ onNavigateToSettings }) => {
  const {
    currentUser,
    updateUserProfile,
    changeAccountPassword,
    setIsUpgradeModalOpen,
    paperBots,
    tradeHistory,
  } = useTrading();

  const caps = getTierCapabilities(currentUser.tier);
  const [name, setName] = useState(currentUser.name);
  const [email, setEmail] = useState(currentUser.email);
  const [phone, setPhone] = useState(currentUser.phone || '+91 98000 00000');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const availableVirtual = Math.max(0, currentUser.virtualBalance - currentUser.utilizedMargin);
  const activeBotsCount = paperBots.filter(
    (b) => b.userId === currentUser.id && b.status === 'active'
  ).length;
  const conn = currentUser.brokerConnection;

  const handleSaveProfile = (e: React.FormEvent) => {
    e.preventDefault();
    const res = updateUserProfile({ name, email, phone });
    setToast({ type: res.success ? 'success' : 'error', text: res.message });
    setTimeout(() => setToast(null), 3500);
  };

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 12) {
      setToast({ type: 'error', text: 'Use at least 12 characters for your password.' });
      return;
    }
    if (newPassword !== confirmPassword) {
      setToast({ type: 'error', text: 'New password and confirmation do not match.' });
      return;
    }
    const res = await changeAccountPassword(currentPassword, newPassword);
    if (res.success) {
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    }
    setToast({ type: res.success ? 'success' : 'error', text: res.message });
    setTimeout(() => setToast(null), 3500);
  };

  return (
    <div className="space-y-6 pb-10">
      {/* Page Title & Quick Settings Shortcut */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-[#0C111E] border border-slate-800 rounded-xl p-5">
        <div className="flex items-center gap-3.5">
          <div className="w-12 h-12 rounded-xl bg-indigo-600/20 border border-indigo-500/40 flex items-center justify-center shrink-0">
            {currentUser.role === 'admin' ? (
              <Shield className="w-6 h-6 text-amber-400" />
            ) : currentUser.tier === 'elite' ? (
              <Crown className="w-6 h-6 text-amber-400" />
            ) : (
              <User className="w-6 h-6 text-indigo-400" />
            )}
          </div>
          <div>
            <h1 className="text-lg font-bold text-white tracking-tight">
              Account Profile &amp; Margin Ledger
            </h1>
            <p className="text-xs text-slate-400">
              Manage account details, your sign-in password, subscription tier, and margin allocation
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={onNavigateToSettings}
            className="px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-semibold text-slate-200 flex items-center gap-1.5"
          >
            <Settings className="w-3.5 h-3.5 text-indigo-400" />
            <span>Open /settings</span>
          </button>
          <button
            type="button"
            onClick={() => setIsUpgradeModalOpen(true)}
            className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center gap-1.5"
          >
            <Crown className="w-3.5 h-3.5 text-amber-300" />
            <span>{caps.label} Plan</span>
          </button>
        </div>
      </div>

      {toast && (
        <div
          className={`p-3 rounded-xl border text-xs flex items-center gap-2 ${
            toast.type === 'success'
              ? 'bg-emerald-950/70 border-emerald-700 text-emerald-200'
              : 'bg-rose-950/70 border-rose-700 text-rose-200'
          }`}
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{toast.text}</span>
        </div>
      )}

      {/* Margin & Account Telemetry Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-[#121A2D] border border-slate-800 rounded-xl p-4">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
            <span>Virtual Margin Available</span>
            <Wallet className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="text-xl font-bold font-mono text-white tabular-nums mt-1.5">
            <Rupee amount={availableVirtual} iconClassName="w-4 h-4 inline -mt-0.5 mr-0.5" />
          </div>
          <div className="text-[11px] text-slate-400 mt-1 font-mono tabular-nums">
            Utilized: <Rupee amount={currentUser.utilizedMargin} /> / <Rupee amount={currentUser.virtualBalance} />
          </div>
        </div>

        <div className="bg-[#121A2D] border border-slate-800 rounded-xl p-4">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
            <span>Live Broker Margin</span>
            <Plug className="w-4 h-4 text-indigo-400" />
          </div>
          <div className="text-xl font-bold font-mono text-indigo-300 tabular-nums mt-1.5">
            <Rupee amount={conn?.availableLiveMargin || 0} iconClassName="w-4 h-4 inline -mt-0.5 mr-0.5" />
          </div>
          <div className="text-[11px] text-slate-400 mt-1">
            Broker: <strong className="text-slate-200">{conn?.broker?.toUpperCase() || 'NOT SET'}</strong> ·{' '}
            <span className={conn?.isConnected ? 'text-emerald-400' : 'text-rose-400'}>
              {conn?.isConnected ? 'ON' : 'OFF'}
            </span>
          </div>
        </div>

        <div className="bg-[#121A2D] border border-slate-800 rounded-xl p-4">
          <div className="text-xs font-semibold text-slate-400">Membership Package</div>
          <div className="text-xl font-bold text-amber-300 mt-1.5">{caps.label}</div>
          <div className="text-[11px] text-slate-400 mt-1">
            Live Broker Deploy: {caps.allowLiveBrokerDeploy ? 'Unlocked' : 'Requires Quant Elite'}
          </div>
        </div>

        <div className="bg-[#121A2D] border border-slate-800 rounded-xl p-4">
          <div className="text-xs font-semibold text-slate-400">Execution Telemetry</div>
          <div className="text-xl font-bold font-mono text-white tabular-nums mt-1.5">
            {activeBotsCount} Active · {tradeHistory.length} Fills
          </div>
          <div className="text-[11px] text-slate-400 mt-1">
            SL Jump Market Exit: {currentUser.settings?.squareOffOnSlJump ? 'ON' : 'OFF'}
          </div>
        </div>
      </div>

      {/* Main Forms */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Identity Form */}
        <form
          onSubmit={handleSaveProfile}
          className="bg-[#0F172A] border border-slate-800 rounded-xl p-5 space-y-4"
        >
          <div className="pb-3 border-b border-slate-800">
            <h2 className="text-sm font-bold text-white flex items-center gap-2">
              <User className="w-4 h-4 text-indigo-400" />
              <span>Personal Identity &amp; Contact</span>
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Used on execution audit trails and broker compliance notifications
            </p>
          </div>

          <div>
            <label htmlFor="profile-name" className="block text-xs font-semibold text-slate-300 mb-1">
              Full Name
            </label>
            <input
              id="profile-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-500"
            />
          </div>

          <div>
            <label htmlFor="profile-email" className="block text-xs font-semibold text-slate-300 mb-1">
              <Mail className="w-3.5 h-3.5 inline mr-1 text-slate-400" />
              Email Address
            </label>
            <input
              id="profile-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-500"
            />
          </div>

          <div>
            <label htmlFor="profile-phone" className="block text-xs font-semibold text-slate-300 mb-1">
              <Phone className="w-3.5 h-3.5 inline mr-1 text-slate-400" />
              Mobile Number (Risk Alerts)
            </label>
            <input
              id="profile-phone"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-indigo-500"
            />
          </div>

          <div className="flex justify-end pt-2">
            <button
              type="submit"
              className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center gap-1.5"
            >
              <Save className="w-3.5 h-3.5" />
              <span>Save Profile Changes</span>
            </button>
          </div>
        </form>

        {/* Execution & Kill Switch Password Security */}
        <form
          onSubmit={handleUpdatePassword}
          className="bg-[#0F172A] border border-slate-800 rounded-xl p-5 space-y-4"
        >
          <div className="pb-3 border-b border-slate-800">
            <h2 className="text-sm font-bold text-white flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-amber-400" />
              <span>Account Password</span>
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Your password is required again for sensitive actions such as the emergency stop.
            </p>
          </div>

          <div className="p-3 rounded-lg bg-[#090D16] border border-slate-800 text-xs text-slate-300">
            Passwords are stored as salted server-side hashes. They are never saved in this browser.
          </div>

          <div>
            <label htmlFor="profile-current-password" className="block text-xs font-semibold text-slate-300 mb-1">Current password</label>
            <input id="profile-current-password" type="password" autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-3 py-2 text-sm text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400" />
          </div>

          <div>
            <label htmlFor="profile-new-password" className="block text-xs font-semibold text-slate-300 mb-1">
              New password (12 characters minimum)
            </label>
            <input
              id="profile-new-password"
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              autoComplete="new-password"
              minLength={12}
              placeholder="At least 12 characters"
              className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-500"
            />
          </div>

          <div>
            <label htmlFor="profile-confirm-password" className="block text-xs font-semibold text-slate-300 mb-1">
              Confirm New Password
            </label>
            <input
              id="profile-confirm-password"
              type="password"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Re-enter password"
              className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-500"
            />
          </div>

          <div className="flex justify-end pt-2">
            <button
              type="submit"
              className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold flex items-center gap-1.5"
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>Update Security Password</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
