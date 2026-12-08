import React from 'react';
import { useTrading } from '../context/TradingContext';
import {
  Shield,
  Sparkles,
  User,
  LayoutDashboard,
  Sliders,
  Lightbulb,
  BarChart2,
  LineChart,
  Activity,
  LogOut,
  LogIn,
  Database,
  Crown,
  Lock,
  Layers,
  Settings,
  Power,
  AlertOctagon,
} from 'lucide-react';

interface HeaderProps {
  currentTab: string;
  setCurrentTab: (tab: string) => void;
}

export const Header: React.FC<HeaderProps> = ({ currentTab, setCurrentTab }) => {
  const {
    currentUser,
    isAuthenticated,
    setIsAuthModalOpen,
    logout,
    activeSegment,
    setActiveSegment,
    setIsUpgradeModalOpen,
    isLiveFeedActive,
    marketSessionOpen,
    liveFeedLatency,
    setIsDataManagerOpen,
    setIsKillSwitchModalOpen,
    algoEngineHalted,
  } = useTrading();

  const isAdminAuthenticated = isAuthenticated && currentUser.role === 'admin';

  // Authenticated Workspace Tabs (Never shows Overview/Landing once logged in!)
  const traderNavLinks = [
    { id: 'dashboard', label: 'Trading Desk', icon: LayoutDashboard, minTier: 'free' },
    { id: 'options', label: 'Options & Heatmap', icon: Layers, minTier: 'free' },
    { id: 'backtest', label: 'Backtest & Tick Sim', icon: BarChart2, minTier: 'free' },
    { id: 'studio', label: 'Strategy Studio', icon: Sliders, minTier: 'pro' },
    { id: 'suggestions', label: 'AI Signals', icon: Lightbulb, minTier: 'free' },
    { id: 'analytics', label: 'Quant Lab', icon: Activity, minTier: 'elite' },
    { id: 'chart', label: 'Live Chart', icon: LineChart, minTier: 'free' },
  ];

  // Unauthenticated Public Funnel Links (scrolls to sections on Landing Page)
  const scrollToSection = (sectionId: string) => {
    const el = document.getElementById(sectionId);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth' });
    }
  };

  const tierLabel =
    currentUser.tier === 'elite'
      ? 'QUANT ELITE'
      : currentUser.tier === 'pro'
      ? 'PRO TRADER'
      : 'STARTER FREE';

  const isFeatureLockedForUser = (minTier: string) => {
    if (currentUser.role === 'admin') return false;
    if (minTier === 'elite') return currentUser.tier !== 'elite';
    if (minTier === 'pro') return currentUser.tier === 'free';
    return false;
  };

  return (
    <header className="border-b border-slate-800 bg-[#0A0F1D] sticky top-0 z-40">
      {/* Strict 3-Zone Top Bar */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 flex items-center justify-between gap-8 h-16">
        {/* Zone 1: Single text wordmark */}
        <button
          type="button"
          onClick={() => {
            if (!isAuthenticated) {
              setCurrentTab('landing');
            } else if (isAdminAuthenticated) {
              setCurrentTab('admin');
            } else {
              setCurrentTab('dashboard');
            }
          }}
          className="text-lg font-extrabold tracking-tight text-white whitespace-nowrap shrink-0 hover:opacity-90 transition-opacity"
        >
          AlgoTrade IN
        </button>

        {/* Zone 2: Navigation Links (Public Funnel when logged out vs. Authenticated Workspace when logged in) */}
        {!isAuthenticated ? (
          <nav
            aria-label="Public Funnel Navigation"
            className="hidden lg:flex items-center gap-6 text-sm font-medium text-slate-300"
          >
            <button
              type="button"
              onClick={() => scrollToSection('funnel-ai-sandbox')}
              className="py-1 text-xs font-semibold text-slate-400 hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              AI Strategy Teaser
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('funnel-value-matrix')}
              className="py-1 text-xs font-semibold text-slate-400 hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              What You Unlock
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('funnel-pricing-boxes')}
              className="py-1 text-xs font-semibold text-slate-400 hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              3-Tier Pricing Plans
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('funnel-capabilities')}
              className="py-1 text-xs font-semibold text-slate-400 hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Platform Architecture
            </button>
          </nav>
        ) : (
          <nav
            aria-label="Authenticated Workspace Navigation"
            className="hidden lg:flex items-center gap-5 text-sm font-medium text-slate-300"
          >
            {traderNavLinks.map((link) => {
              const isActive = currentTab === link.id;
              const isLocked = isFeatureLockedForUser(link.minTier);
              return (
                <button
                  key={link.id}
                  type="button"
                  onClick={() => setCurrentTab(link.id)}
                  className={`py-1 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1 ${
                    isActive
                      ? 'text-white border-b-2 border-indigo-500'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <span>{link.label}</span>
                  {isLocked && <Lock className="w-3 h-3 text-amber-400/80" />}
                </button>
              );
            })}

            {isAdminAuthenticated && (
              <button
                type="button"
                onClick={() => setCurrentTab('admin')}
                className={`py-1 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
                  currentTab === 'admin'
                    ? 'text-amber-400 border-b-2 border-amber-400'
                    : 'text-amber-400/80 hover:text-amber-300'
                }`}
              >
                <Shield className="w-3.5 h-3.5 text-amber-400" />
                <span>Admin Governance</span>
              </button>
            )}
          </nav>
        )}

        {/* Zone 3: Single Primary Action */}
        <div className="flex items-center gap-3 shrink-0">
          {isAuthenticated ? (
            <div className="flex items-center gap-2 bg-slate-900/90 border border-slate-700/80 rounded-lg px-2.5 py-1.5 text-xs">
              {currentUser.role === 'admin' ? (
                <Shield className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              ) : currentUser.tier === 'elite' ? (
                <Crown className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              ) : (
                <User className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              )}
              <span className="font-semibold text-slate-200 whitespace-nowrap">
                {currentUser.name.split(' ')[0]}
              </span>
              <span className="text-slate-500">·</span>
              <button
                type="button"
                onClick={() => setIsUpgradeModalOpen(true)}
                title="View or Upgrade Active Subscription Package"
                className={`font-mono text-[11px] font-bold uppercase hover:underline ${
                  currentUser.role === 'admin'
                    ? 'text-amber-400'
                    : currentUser.tier === 'elite'
                    ? 'text-amber-400'
                    : currentUser.tier === 'pro'
                    ? 'text-indigo-400'
                    : 'text-slate-400'
                }`}
              >
                {currentUser.role === 'admin' ? 'ADMIN' : tierLabel}
              </button>
              <button
                type="button"
                onClick={() => {
                  logout();
                  setCurrentTab('landing');
                }}
                aria-label="Sign Out"
                title="Sign Out"
                className="ml-1 pl-2 border-l border-slate-700 text-slate-400 hover:text-white transition-colors inline-flex items-center gap-1"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Sign Out</span>
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setIsAuthModalOpen(true)}
              className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <LogIn className="w-3.5 h-3.5" />
              <span>Sign In / Login</span>
            </button>
          )}
        </div>
      </div>

      {/* Mobile Navigation Bar (Only shown when authenticated) */}
      {isAuthenticated && (
        <div className="lg:hidden border-t border-slate-800/80 bg-[#0B1020] px-3 py-1.5 overflow-x-auto scrollbar-none flex items-center gap-2">
          {traderNavLinks.map((link) => {
            const isActive = currentTab === link.id;
            const Icon = link.icon;
            const isLocked = isFeatureLockedForUser(link.minTier);
            return (
              <button
                key={link.id}
                type="button"
                onClick={() => setCurrentTab(link.id)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap shrink-0 flex items-center gap-1.5 transition-colors ${
                  isActive
                    ? 'bg-indigo-600 text-white font-semibold'
                    : 'text-slate-400 hover:text-white bg-slate-900/60'
                }`}
              >
                <Icon className="w-3 h-3" />
                <span>{link.label}</span>
                {isLocked && <Lock className="w-2.5 h-2.5 text-amber-400" />}
              </button>
            );
          })}
          {isAdminAuthenticated && (
            <button
              type="button"
              onClick={() => setCurrentTab('admin')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap shrink-0 flex items-center gap-1.5 transition-colors ${
                currentTab === 'admin'
                  ? 'bg-amber-600 text-white font-semibold'
                  : 'text-amber-400 hover:text-amber-300 bg-slate-900/60'
              }`}
            >
              <Shield className="w-3 h-3" />
              <span>Admin Governance</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setCurrentTab('profile')}
            className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap shrink-0 flex items-center gap-1.5 transition-colors ${
              currentTab === 'profile'
                ? 'bg-indigo-600 text-white font-semibold'
                : 'text-slate-300 hover:text-white bg-slate-900/60'
            }`}
          >
            <User className="w-3 h-3" />
            <span>Profile</span>
          </button>
          <button
            type="button"
            onClick={() => setCurrentTab('settings')}
            className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap shrink-0 flex items-center gap-1.5 transition-colors ${
              currentTab === 'settings'
                ? 'bg-indigo-600 text-white font-semibold'
                : 'text-slate-300 hover:text-white bg-slate-900/60'
            }`}
          >
            <Settings className="w-3 h-3" />
            <span>Settings</span>
          </button>
        </div>
      )}

      {/* Secondary Workspace Toolbar (Only visible when authenticated) */}
      {isAuthenticated && (
        <div className="bg-[#0D1424] border-t border-slate-800/80 px-4 sm:px-6 py-2">
          <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-2 max-w-full">
              <span className="text-xs font-semibold text-slate-400 mr-1">
                Segment:
              </span>
              <div className="inline-flex flex-wrap rounded-md bg-slate-900 p-0.5 border border-slate-800 max-w-full">
                <button
                  type="button"
                  onClick={() => setActiveSegment('ALL')}
                  className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    activeSegment === 'ALL'
                      ? 'bg-slate-700 text-white font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  All Markets
                </button>
                <button
                  type="button"
                  onClick={() => setActiveSegment('EQUITY')}
                  className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    activeSegment === 'EQUITY'
                      ? 'bg-emerald-600 text-white font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Equity (Cash)
                </button>
                <button
                  type="button"
                  onClick={() => setActiveSegment('FNO')}
                  className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    activeSegment === 'FNO'
                      ? 'bg-indigo-600 text-white font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  F&O (Futures &amp; Options)
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 max-w-full">
              {/* /profile button */}
              <button
                type="button"
                onClick={() => setCurrentTab('profile')}
                className={`px-2.5 py-1 rounded border font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                  currentTab === 'profile'
                    ? 'bg-indigo-600 border-indigo-500 text-white font-semibold'
                    : 'bg-slate-900 hover:bg-slate-800 border-slate-700 text-slate-200'
                }`}
              >
                <User className="w-3.5 h-3.5 text-indigo-400" />
                <span>Profile</span>
              </button>

              {/* /settings button */}
              <button
                type="button"
                onClick={() => setCurrentTab('settings')}
                className={`px-2.5 py-1 rounded border font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                  currentTab === 'settings'
                    ? 'bg-indigo-600 border-indigo-500 text-white font-semibold'
                    : 'bg-slate-900 hover:bg-slate-800 border-slate-700 text-slate-200'
                }`}
              >
                <Settings className="w-3.5 h-3.5 text-indigo-400" />
                <span>Settings</span>
              </button>

              <span role="status" className="px-2.5 py-1 rounded border border-slate-700 bg-slate-900 text-slate-300 font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0" title="Real-money broker execution is unavailable">
                <Power className="w-3.5 h-3.5 text-slate-400" />
                <span>Virtual only</span>
              </span>

              {/* Rule 6: Password-Protected Global Kill Switch */}
              <button
                type="button"
                onClick={() => setIsKillSwitchModalOpen(true)}
                className={`px-2.5 py-1 rounded border font-bold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                  algoEngineHalted
                    ? 'bg-rose-700 border-rose-500 text-white'
                    : 'bg-rose-950/70 hover:bg-rose-900 border-rose-700/60 text-rose-300'
                }`}
              >
                <AlertOctagon className="w-3.5 h-3.5 text-rose-400" />
                <span>{algoEngineHalted ? 'ENGINE HALTED' : 'Kill Switch'}</span>
              </button>

              {/* Rule 3: Market Data Broker connection strictly in Admin view */}
              {isAdminAuthenticated && (
                <button
                  type="button"
                  onClick={() => setIsDataManagerOpen(true)}
                  className="px-2.5 py-1 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
                >
                  <Database className="w-3.5 h-3.5 text-indigo-400" />
                  <span>
                    Data:{' '}
                    DhanHQ{' '}
                    (
                    {isLiveFeedActive ? `${liveFeedLatency}ms` : marketSessionOpen === false ? 'Market closed' : 'Unavailable'}
                    )
                  </span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setIsUpgradeModalOpen(true)}
                className={`px-3 py-1 rounded font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                  currentUser.tier === 'elite'
                    ? 'bg-amber-950/60 border border-amber-500/40 text-amber-300 hover:bg-amber-900/60'
                    : 'bg-indigo-600 hover:bg-indigo-500 text-white'
                }`}
              >
                {currentUser.tier === 'elite' ? (
                  <>
                    <Crown className="w-3.5 h-3.5 text-amber-400" />
                    <span>Quant Elite Active</span>
                  </>
                ) : currentUser.tier === 'pro' ? (
                  <>
                    <Crown className="w-3.5 h-3.5 text-amber-300" />
                    <span>Upgrade to Quant Elite</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                    <span>Upgrade Package</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </header>
  );
};
