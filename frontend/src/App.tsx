import React, { lazy, Suspense, useState, useEffect, useCallback } from 'react';
import { TradingProvider, useTrading } from './context/TradingContext';
import { Header } from './components/Header';
import { MarketTicker } from './components/MarketTicker';
import { AdminApplicationActivity } from './components/AdminApplicationActivity';
const LandingPageView = lazy(() => import('./components/LandingPageView').then((m) => ({ default: m.LandingPageView })));
const DashboardView = lazy(() => import('./components/DashboardView').then((m) => ({ default: m.DashboardView })));
const StrategyBuilderView = lazy(() => import('./components/StrategyBuilderView').then((m) => ({ default: m.StrategyBuilderView })));
const BacktestView = lazy(() => import('./components/BacktestView').then((m) => ({ default: m.BacktestView })));
const AISuggestionBoxView = lazy(() => import('./components/AISuggestionBoxView').then((m) => ({ default: m.AISuggestionBoxView })));
const InteractiveChartView = lazy(() => import('./components/InteractiveChartView').then((m) => ({ default: m.InteractiveChartView })));
const QuantAnalyticsView = lazy(() => import('./components/QuantAnalyticsView').then((m) => ({ default: m.QuantAnalyticsView })));
const InstitutionalOptionsPortal = lazy(() => import('./components/InstitutionalOptionsPortal').then((m) => ({ default: m.InstitutionalOptionsPortal })));
const AdminView = lazy(() => import('./components/AdminView').then((m) => ({ default: m.AdminView })));
const AdminMarketWorkspace = lazy(() => import('./components/AdminMarketWorkspace').then((m) => ({ default: m.AdminMarketWorkspace })));
const AdminOptionsDatabase = lazy(() => import('./components/AdminOptionsDatabase').then((m) => ({ default: m.AdminOptionsDatabase })));
const ProfileView = lazy(() => import('./components/ProfileView').then((m) => ({ default: m.ProfileView })));
const SettingsView = lazy(() => import('./components/SettingsView').then((m) => ({ default: m.SettingsView })));
import { SubscriptionModal } from './components/SubscriptionModal';
import { DataManagerModal } from './components/DataManagerModal';
import { AuthModal } from './components/AuthModal';
import { KillSwitchModal } from './components/KillSwitchModal';
import { LiveDeployModal } from './components/LiveDeployModal';
import { Strategy, AISuggestion } from './types/trading';
import { createStrategyFromSuggestion } from './core/calculations';
import type { LucideIcon } from 'lucide-react';
import { Activity, BarChart3, ChartCandlestick, Database, LayoutDashboard, Lightbulb, LineChart, LogOut, Settings2, Shield, Lock, SlidersHorizontal, UserRound, Zap } from 'lucide-react';

function resolveInitialTab(isAuth: boolean): string {
  const path = window.location.pathname.toLowerCase().replace(/\/+$/, '');
  if (path === '/profile') return 'profile';
  if (path === '/settings') return 'settings';
  const params = new URLSearchParams(window.location.search);
  if (params.get('tab')) return params.get('tab')!;
  if (params.get('autostart') === '1') return 'dashboard';
  return isAuth ? 'dashboard' : 'landing';
}

const AppContent: React.FC = () => {
  const {
    deployBot,
    addStrategy,
    currentUser,
    isAuthenticated,
    setIsAuthModalOpen,
    setIsUpgradeModalOpen,
    isLiveFeedActive,
    marketSessionOpen,
    logout,
  } = useTrading();

  const [currentTab, setCurrentTabState] = useState<string>(() => resolveInitialTab(isAuthenticated));
  const [visitedTabs, setVisitedTabs] = useState<string[]>(() => [resolveInitialTab(isAuthenticated)]);
  const [backtestStrategy, setBacktestStrategy] = useState<Strategy | undefined>(undefined);
  const [liveDeployStrategy, setLiveDeployStrategy] = useState<Strategy | null>(null);

  const navigateToTab = useCallback((tab: string) => {
    setCurrentTabState(tab);
    try {
      if (tab === 'profile') {
        window.history.pushState({}, '', '/profile');
      } else if (tab === 'settings') {
        window.history.pushState({}, '', '/settings');
      } else if (tab === 'landing') {
        window.history.pushState({}, '', '/');
      } else {
        window.history.pushState({}, '', `/?tab=${encodeURIComponent(tab)}`);
      }
    } catch {
      // ignore iframe history restriction
    }
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setCurrentTabState(resolveInitialTab(isAuthenticated));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [isAuthenticated]);

  useEffect(() => {
    setVisitedTabs((visited) => visited.includes(currentTab) ? visited : [...visited, currentTab]);
  }, [currentTab]);

  // Enforce strict authentication & tab routing:
  // 1. If not authenticated, force 'landing'
  // 2. If authenticated, never stay on 'landing' (route to 'admin' or 'dashboard')
  useEffect(() => {
    if (!isAuthenticated && currentTab !== 'landing') {
      setCurrentTabState('landing');
    } else if (isAuthenticated && currentTab === 'landing') {
      setCurrentTabState(currentUser.role === 'admin' ? 'admin' : 'dashboard');
    }
  }, [isAuthenticated, currentTab, currentUser.role]);

  const handleNavigateToBacktest = (strat?: Strategy) => {
    if (!isAuthenticated) {
      setIsAuthModalOpen(true);
      return;
    }
    if (strat) {
      setBacktestStrategy(strat);
    }
    navigateToTab('backtest');
  };

  const handleDeployBotFromStudio = (stratId: string) => {
    const result = deployBot(stratId);
    if (result.success) {
      navigateToTab('dashboard');
    }
  };

  const handleOpenLiveDeploy = (strat: Strategy) => {
    if (!isAuthenticated) {
      setIsAuthModalOpen(true);
      return;
    }
    if (currentUser.tier !== 'elite' && currentUser.role !== 'admin') {
      setIsUpgradeModalOpen(true);
      return;
    }
    addStrategy(strat);
    setLiveDeployStrategy(strat);
  };

  const handleDeploySuggestedBot = (suggestion: AISuggestion) => {
    const newStrat = createStrategyFromSuggestion(suggestion);
    addStrategy(newStrat);
    const result = deployBot(newStrat.id, 50000);
    if (result.success) {
      navigateToTab('dashboard');
    }
  };

  const isAdminAuthorized = isAuthenticated && currentUser.role === 'admin';
  const workspaceNav: Array<{ tab: string; label: string; Icon: LucideIcon }> = currentUser.role === 'admin'
    ? [{ tab: 'admin', label: 'Overview', Icon: LayoutDashboard }, { tab: 'admin-data', label: 'Options database', Icon: Database }, { tab: 'admin-backtest', label: 'Backtest', Icon: BarChart3 }, { tab: 'settings', label: 'Data & settings', Icon: Settings2 }]
    : [
      { tab: 'dashboard', label: 'Trading desk', Icon: LayoutDashboard }, { tab: 'studio', label: 'Strategy builder', Icon: SlidersHorizontal },
      { tab: 'backtest', label: 'Backtests', Icon: BarChart3 }, { tab: 'options', label: 'Options chain', Icon: ChartCandlestick },
      { tab: 'chart', label: 'Charts', Icon: LineChart }, { tab: 'suggestions', label: 'Ideas', Icon: Lightbulb },
      { tab: 'analytics', label: 'Analytics', Icon: Activity }, { tab: 'profile', label: 'Account', Icon: UserRound }, { tab: 'settings', label: 'Settings', Icon: Settings2 },
    ];

  return (
    <div className="min-h-screen bg-[#080D17] text-slate-100 font-sans">
      {!isAuthenticated ? <Header currentTab={currentTab} setCurrentTab={navigateToTab} /> : null}
      <div className={isAuthenticated ? 'min-h-screen lg:grid lg:grid-cols-[248px_minmax(0,1fr)]' : 'min-h-screen'}>
        {isAuthenticated && <aside className="z-30 border-b border-slate-800 bg-[#0B1220] lg:sticky lg:top-0 lg:h-screen lg:border-b-0 lg:border-r">
          <div className="flex h-full flex-col px-4 py-4 lg:px-5">
            <button type="button" onClick={() => navigateToTab(currentUser.role === 'admin' ? 'admin' : 'dashboard')} className="flex items-center gap-3 px-2 py-2 text-left">
              <span className="grid h-9 w-9 place-items-center rounded-xl bg-emerald-400 text-slate-950"><ChartCandlestick className="h-5 w-5" /></span>
              <span><span className="block text-sm font-bold tracking-tight text-white">AlgoTrade <span className="text-emerald-300">IN</span></span><span className="block text-[11px] text-slate-400">Research terminal</span></span>
            </button>
            <div className="mt-6 hidden border-y border-slate-800 py-3 lg:block">
              <p className="text-[10px] font-bold uppercase tracking-[.18em] text-slate-500">Workspace</p>
            </div>
            <nav aria-label="Workspace" className="mt-4 flex gap-1 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible">
              {workspaceNav.map(({ tab, label, Icon }) => <button key={tab} type="button" aria-current={currentTab === tab ? 'page' : undefined} onClick={() => navigateToTab(tab)} className={`flex min-h-11 shrink-0 items-center gap-3 rounded-lg px-3 text-left text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 lg:w-full ${currentTab === tab ? 'bg-emerald-400/10 text-emerald-200 ring-1 ring-inset ring-emerald-300/20' : 'text-slate-400 hover:bg-slate-800/70 hover:text-white'}`}><Icon className="h-4 w-4" aria-hidden="true"/><span>{label}</span>{tab === 'backtest' && <span className="ml-auto hidden rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400 lg:inline">LAB</span>}</button>)}
            </nav>
            <div className="mt-auto hidden border-t border-slate-800 pt-4 lg:block">
              <div className="mb-3 rounded-lg border border-slate-800 bg-slate-950/60 p-3"><div className="flex items-center gap-2 text-xs font-semibold text-white"><span className={`h-2 w-2 rounded-full ${isLiveFeedActive ? 'bg-emerald-400' : marketSessionOpen === false ? 'bg-amber-300' : 'bg-rose-400'}`}/>{isLiveFeedActive ? 'Market data live' : marketSessionOpen === false ? 'Market closed' : 'Market data offline'}</div><p className="mt-1 text-[11px] leading-4 text-slate-400">Virtual mode · No broker orders</p></div>
              <div className="flex items-center gap-2 px-1"><div className="min-w-0 flex-1"><p className="truncate text-xs font-semibold text-slate-200">{currentUser.name}</p><p className="truncate text-[11px] text-slate-500">{currentUser.tier.toUpperCase()} plan</p></div><button type="button" onClick={logout} aria-label="Sign out" title="Sign out" className="grid h-10 w-10 place-items-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white"><LogOut className="h-4 w-4"/></button></div>
            </div>
          </div>
        </aside>}
        <div className="min-w-0">
          {isAuthenticated && <div className="sticky top-0 z-20 flex h-14 items-center justify-between border-b border-slate-800 bg-[#080D17]/95 px-4 backdrop-blur sm:px-7"><div><p className="text-[10px] font-semibold uppercase tracking-[.16em] text-slate-500">Workspace / {currentTab}</p><p className="text-sm font-semibold capitalize text-white">{currentTab === 'dashboard' ? 'Trading desk' : currentTab}</p></div><div className="flex items-center gap-2 text-xs text-slate-400"><span className={`h-2 w-2 rounded-full ${isLiveFeedActive ? 'bg-emerald-400' : marketSessionOpen === false ? 'bg-amber-300' : 'bg-rose-400'}`}/>{isLiveFeedActive ? 'Live data' : marketSessionOpen === false ? 'Market closed' : 'Feed unavailable'}<span className="hidden sm:inline">· virtual only</span></div></div>}
          {isAuthenticated && <MarketTicker />}
          <main className="min-w-0 px-4 py-5 sm:px-6 lg:px-8 lg:py-7">
        <Suspense fallback={<div role="status" className="mx-auto max-w-xl rounded-xl border border-slate-800 bg-slate-950/70 p-8 text-center text-sm text-slate-300">Loading workspace…</div>}>
        {!isAuthenticated ? (
          <LandingPageView
            onLaunchTerminal={() => setIsAuthModalOpen(true)}
            onNavigateToBacktest={handleNavigateToBacktest}
          />
        ) : (
          <>
            {currentTab === 'dashboard' && (
              <DashboardView
                onNavigateToStudio={() => navigateToTab('studio')}
                onNavigateToSuggestions={() => navigateToTab('suggestions')}
                onNavigateToAnalytics={() => navigateToTab('analytics')}
                onNavigateToOptions={() => navigateToTab('options')}
                onNavigateToSettings={() => navigateToTab('settings')}
              />
            )}

            {currentTab === 'options' && <InstitutionalOptionsPortal />}

            {currentTab === 'analytics' && <QuantAnalyticsView />}

            {currentTab === 'studio' && (
              <StrategyBuilderView
                onRunBacktest={handleNavigateToBacktest}
                onDeployBot={handleDeployBotFromStudio}
                onDeployLive={handleOpenLiveDeploy}
              />
            )}

            {currentTab === 'suggestions' && (
              <AISuggestionBoxView onDeploySuggestedBot={handleDeploySuggestedBot} />
            )}

            {(currentTab === 'backtest' || visitedTabs.includes('backtest')) && (
              <div className={currentTab === 'backtest' ? '' : 'hidden'}>
                <BacktestView
                key={`backtest:${currentUser.id}:${backtestStrategy?.id || 'draft'}`}
                initialStrategy={backtestStrategy}
                onDeployLive={handleOpenLiveDeploy}
              />
              </div>
            )}

            {currentTab === 'chart' && <InteractiveChartView />}

            {currentTab === 'profile' && (
              <ProfileView onNavigateToSettings={() => navigateToTab('settings')} />
            )}

            {currentTab === 'settings' && (
              <SettingsView onNavigateToProfile={() => navigateToTab('profile')} />
            )}

            {(currentTab === 'admin' || visitedTabs.includes('admin')) && (
              <div className={currentTab === 'admin' ? '' : 'hidden'}>
                {isAdminAuthorized ? <AdminView key={`admin:${currentUser.id}`} /> : (
                <div className="bg-[#0F172A] border border-slate-800 rounded-2xl p-8 max-w-lg mx-auto my-12 text-center space-y-4">
                  <div className="w-12 h-12 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-400 flex items-center justify-center mx-auto">
                    <Shield className="w-6 h-6" />
                  </div>
                  <h2 className="text-lg font-bold text-white">
                    Administrator Credentials Required
                  </h2>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Access to the Admin Control Center is restricted to authorized administrators. Please sign in using your administrator username and password.
                  </p>
                  <button
                    type="button"
                    onClick={() => setIsAuthModalOpen(true)}
                    className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition-colors inline-flex items-center gap-2"
                  >
                    <Lock className="w-4 h-4" />
                    <span>Sign In as Administrator</span>
                  </button>
                </div>
                )}
              </div>
            )}

            {(currentTab === 'admin-data' || visitedTabs.includes('admin-data')) && (
              <div className={currentTab === 'admin-data' ? '' : 'hidden'}>
                {isAdminAuthorized ? <AdminOptionsDatabase key={`admin-data:${currentUser.id}`} ownerId={currentUser.id} active={currentTab === 'admin-data'} /> : <div role="alert" className="mx-auto max-w-lg rounded-xl border border-amber-700/50 bg-amber-950/30 p-6 text-sm text-amber-100">Administrator credentials are required to access the options database.</div>}
              </div>
            )}
            {(currentTab === 'admin-backtest' || visitedTabs.includes('admin-backtest')) && (
              <div className={currentTab === 'admin-backtest' ? '' : 'hidden'}>
                {isAdminAuthorized ? <AdminMarketWorkspace key={`admin-backtest:${currentUser.id}`} ownerId={currentUser.id} mode="backtest" active={currentTab === 'admin-backtest'} /> : <div role="alert" className="mx-auto max-w-lg rounded-xl border border-amber-700/50 bg-amber-950/30 p-6 text-sm text-amber-100">Administrator credentials are required to access historical data downloads and admin backtests.</div>}
              </div>
            )}
          </>
        )}
        </Suspense>
          </main>
        </div>
      </div>

      {/* Unified Sign In / Login Modal (Trader & Admin) */}
      {isAdminAuthorized && <AdminApplicationActivity key={`activity:${currentUser.id}`} />}
      <AuthModal
        onSuccessRedirect={(role) => {
          if (role === 'admin') {
            navigateToTab('admin');
          } else {
            navigateToTab('dashboard');
          }
        }}
      />

      {/* 3-Box Subscription Tier Upgrade Modal */}
      <SubscriptionModal />

      {/* Admin-Only Market Data Broker Connect Modal */}
      {isAdminAuthorized && <DataManagerModal />}

      {/* Password-Protected local paper-trading stop */}
      <KillSwitchModal />

      {/* Quant Elite Live Broker Deploy Conditions & Password Modal */}
      <LiveDeployModal
        strategy={liveDeployStrategy}
        onClose={() => setLiveDeployStrategy(null)}
        onNavigateToSettings={() => navigateToTab('settings')}
        onDeployedSuccess={() => navigateToTab('dashboard')}
      />

      {/* Editorial Regulatory Footer */}
      <footer className="border-t border-slate-800/80 bg-[#0A0E1A] py-6 px-4 sm:px-6 text-xs text-slate-500">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-slate-400">AlgoTrade IN</span>
            <span aria-hidden="true">·</span>
            <span>Indian Equities &amp; F&amp;O Algorithmic Sandboxing Platform</span>
          </div>
          <div className="text-[11px] text-slate-500 text-center sm:text-right">
            <span>Paper trading and strategy research only. This app does not place live broker orders. Virtual INR balances carry no real financial obligation.</span>
          </div>
        </div>
      </footer>
    </div>
  );
};

export default function App() {
  return (
    <TradingProvider>
      <AppContent />
    </TradingProvider>
  );
}
