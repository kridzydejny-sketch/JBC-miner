import { useEffect, useState, useCallback, type ReactNode } from 'react';
import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { SplashScreen } from '@capacitor/splash-screen';
import { StatusBar, Style } from '@capacitor/status-bar';
import { onAuthStateChanged } from 'firebase/auth';
import {
  Bell,
  CheckSquare,
  ClipboardCheck,
  Clock,
  FileBarChart2,
  FolderClock,
  Gem,
  History,
  LayoutDashboard,
  Lock,
  LogOut,
  Menu,
  MessageSquareWarning,
  PlusSquare,
  Receipt,
  Settings,
  Shield,
  Wallet,
  X,
} from 'lucide-react';
import { auth, signOutFirebase } from './lib/firebase.ts';
import { apiFetch, hasSessionToken, setSessionToken, type ClientUser, type OperationalLockInfo } from './lib/api.ts';
import { formatDateTimeTZ, PROJECT_INFO } from './lib/shared.ts';
import { AuthPortal } from './components/AuthPortal.tsx';
import { FirstRunSetup } from './components/FirstRunSetupModal.tsx';
import { BrandLogoMark } from './components/ui.tsx';
import { DashboardView } from './components/views/DashboardView.tsx';
import { TasksView } from './components/views/TasksView.tsx';
import { ExpensesAndFinanceView } from './components/views/ExpensesView.tsx';
import { GoldProductionView } from './components/views/GoldProductionView.tsx';
import { WeeklyReportsView } from './components/views/WeeklyReportsView.tsx';
import { NotificationsView } from './components/views/NotificationsView.tsx';
import { AccountSettingsView } from './components/views/AccountSettingsView.tsx';
import { AuditLogsView } from './components/views/AuditLogsView.tsx';

interface NavEntry {
  id: string;
  label: string;
  icon: ReactNode;
  badge?: number;
}

export default function App() {
  const [booting, setBooting] = useState(true);
  const [hasAdmin, setHasAdmin] = useState(true);
  const [user, setUser] = useState<ClientUser | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);
  const [operationalLock, setOperationalLock] = useState<OperationalLockInfo>({
    isLocked: false,
    activeRequestCount: 0,
    activeRequests: [],
  });
  const [activeView, setActiveView] = useState('dashboard');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [nowClock, setNowClock] = useState(() => new Date());

  const refreshMe = useCallback(async () => {
    const me = await apiFetch<{
      user: ClientUser;
      unreadNotifications: number;
      operationalLock?: OperationalLockInfo;
    }>('/api/auth/me');
    setUser(me.user);
    setUnreadCount(me.unreadNotifications);
    if (me.operationalLock) setOperationalLock(me.operationalLock);
  }, []);

  // Boot: check system initialization status + listen for active Firebase Auth session
  useEffect(() => {
    let mounted = true;
    const init = async () => {
      try {
        const status = await apiFetch<{ hasAdmin: boolean }>('/api/auth/status', {
          requireAuth: false,
        });
        if (mounted) setHasAdmin(status.hasAdmin);
      } catch (err) {
        console.error('Status check failed:', err);
      }
    };
    void init();

    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      if (!mounted) return;
      if (hasSessionToken()) {
        setBooting(false);
        return;
      }
      if (fbUser) {
        try {
          const token = await fbUser.getIdToken();
          const data = await apiFetch<{ user: ClientUser }>('/api/auth/google-sync', {
            method: 'POST',
            overrideToken: token,
          });
          if (mounted) {
            setUser(data.user);
            const me = await apiFetch<{
              user: ClientUser;
              unreadNotifications: number;
              operationalLock?: OperationalLockInfo;
            }>('/api/auth/me', {
              overrideToken: token,
            });
            setUnreadCount(me.unreadNotifications);
            if (me.operationalLock) setOperationalLock(me.operationalLock);
          }
        } catch {
          if (mounted) setUser(null);
        }
      } else {
        // Attempt restoring an active HttpOnly credential session cookie across reloads (important on Android)
        try {
          const me = await apiFetch<{
            user: ClientUser;
            unreadNotifications: number;
            operationalLock?: OperationalLockInfo;
          }>('/api/auth/me');
          if (mounted) {
            setUser(me.user);
            setUnreadCount(me.unreadNotifications);
            if (me.operationalLock) setOperationalLock(me.operationalLock);
          }
        } catch {
          if (mounted) setUser(null);
        }
      }
      if (mounted) setBooting(false);
    });

    return () => {
      mounted = false;
      unsub();
    };
  }, []);

  // Live Africa/Dar_es_Salaam clock tick every 30s
  useEffect(() => {
    const timer = setInterval(() => setNowClock(new Date()), 30000);
    return () => clearInterval(timer);
  }, []);

  // Native Android integration: status bar styling, splash hide, and hardware back button
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    void StatusBar.setBackgroundColor({ color: '#0E3B2E' }).catch(() => {});
    void StatusBar.setStyle({ style: Style.Dark }).catch(() => {});
    if (!booting) {
      void SplashScreen.hide().catch(() => {});
    }
  }, [booting]);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    const handle = CapApp.addListener('backButton', ({ canGoBack }) => {
      if (drawerOpen) {
        setDrawerOpen(false);
        return;
      }
      if (activeView !== 'dashboard') {
        setActiveView('dashboard');
        return;
      }
      if (canGoBack) {
        window.history.back();
      } else {
        void CapApp.minimizeApp();
      }
    });
    return () => {
      void handle.then((h) => h.remove());
    };
  }, [drawerOpen, activeView]);

  const handleAuthenticated = async (authenticatedUser: ClientUser) => {
    setUser(authenticatedUser);
    setHasAdmin(true);
    setActiveView('dashboard');
    try {
      await refreshMe();
    } catch {
      // Keep authenticated user state
    }
  };

  const handleSignOut = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST', requireAuth: false });
    } catch {
      // Ignore network errors during sign-out
    }
    setSessionToken(null);
    try {
      await signOutFirebase();
    } catch {
      // Ignore if signed in via credentials
    }
    setUser(null);
    setUnreadCount(0);
    setOperationalLock({ isLocked: false, activeRequestCount: 0, activeRequests: [] });
    setActiveView('dashboard');
  };

  if (booting) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#0E3B2E] text-white">
        <div className="text-center space-y-3">
          <BrandLogoMark dark />
          <p className="text-xs text-[#DCE5E0]">Loading JBC Miner workspace…</p>
        </div>
      </div>
    );
  }

  if (!user) {
    return <AuthPortal hasAdmin={hasAdmin} onAuthenticated={(u) => void handleAuthenticated(u)} />;
  }

  if (!user.setupCompleted) {
    return <FirstRunSetup user={user} onCompleted={(u) => setUser(u)} />;
  }

  // Exact 12 navigation items for Manager + Admin extras (Capital & Audit Logs)
  const navItems: NavEntry[] = [
    { id: 'dashboard', label: 'Dashboard', icon: <LayoutDashboard className="w-4 h-4" /> },
    ...(user.role === 'admin'
      ? [{ id: 'capital', label: 'Capital', icon: <Wallet className="w-4 h-4" /> }]
      : []),
    { id: 'tasks_assign', label: 'Assign Tasks', icon: <PlusSquare className="w-4 h-4" /> },
    { id: 'tasks_pending', label: 'Pending Tasks', icon: <FolderClock className="w-4 h-4" /> },
    { id: 'tasks_completed', label: 'Completed Tasks', icon: <CheckSquare className="w-4 h-4" /> },
    { id: 'expenses_record', label: 'Record Expenses', icon: <Receipt className="w-4 h-4" /> },
    { id: 'ledger', label: 'Financial Records', icon: <ClipboardCheck className="w-4 h-4" /> },
    { id: 'gold', label: 'Gold Production', icon: <Gem className="w-4 h-4" /> },
    { id: 'reports_generate', label: 'Generate Reports', icon: <FileBarChart2 className="w-4 h-4" /> },
    { id: 'reports_history', label: 'Report History', icon: <History className="w-4 h-4" /> },
    { id: 'feedback', label: 'Admin Feedback', icon: <MessageSquareWarning className="w-4 h-4" /> },
    {
      id: 'notifications',
      label: 'Notifications',
      icon: <Bell className="w-4 h-4" />,
      badge: unreadCount > 0 ? unreadCount : undefined,
    },
    ...(user.role === 'admin'
      ? [{ id: 'audit_logs', label: 'Audit Logs', icon: <Shield className="w-4 h-4" /> }]
      : []),
    { id: 'settings', label: 'Account Settings', icon: <Settings className="w-4 h-4" /> },
  ];

  const navigate = (id: string) => {
    setActiveView(id);
    setDrawerOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    void refreshMe().catch(() => {
      // Ignore transient refresh failure during navigation
    });
  };

  const renderContent = () => {
    switch (activeView) {
      case 'dashboard':
        return (
          <DashboardView
            user={user}
            onNavigate={navigate}
            operationalLock={operationalLock}
            onLockChange={setOperationalLock}
          />
        );
      case 'capital':
        return <ExpensesAndFinanceView user={user} mode="capital" operationalLock={operationalLock} />;
      case 'tasks_assign':
        return <TasksView user={user} mode="assign" operationalLock={operationalLock} />;
      case 'tasks_pending':
        return <TasksView user={user} mode="pending" operationalLock={operationalLock} />;
      case 'tasks_completed':
        return <TasksView user={user} mode="completed" operationalLock={operationalLock} />;
      case 'expenses_record':
        return <ExpensesAndFinanceView user={user} mode="record" operationalLock={operationalLock} />;
      case 'ledger':
        return <ExpensesAndFinanceView user={user} mode="ledger" operationalLock={operationalLock} />;
      case 'gold':
        return <GoldProductionView user={user} operationalLock={operationalLock} />;
      case 'reports_generate':
        return (
          <WeeklyReportsView
            user={user}
            mode="generate"
            onNavigate={navigate}
            operationalLock={operationalLock}
            onLockChange={setOperationalLock}
          />
        );
      case 'reports_history':
        return (
          <WeeklyReportsView
            user={user}
            mode="history"
            onNavigate={navigate}
            operationalLock={operationalLock}
            onLockChange={setOperationalLock}
          />
        );
      case 'feedback':
        return (
          <WeeklyReportsView
            user={user}
            mode="feedback"
            onNavigate={navigate}
            operationalLock={operationalLock}
            onLockChange={setOperationalLock}
          />
        );
      case 'notifications':
        return (
          <NotificationsView
            user={user}
            onUnreadChange={setUnreadCount}
            onNavigate={navigate}
          />
        );
      case 'audit_logs':
        return <AuditLogsView user={user} />;
      case 'settings':
        return <AccountSettingsView user={user} onUserUpdated={setUser} />;
      default:
        return (
          <DashboardView
            user={user}
            onNavigate={navigate}
            operationalLock={operationalLock}
            onLockChange={setOperationalLock}
          />
        );
    }
  };

  const sidebarContent = (
    <div className="flex flex-col h-full bg-[#0E3B2E] text-white">
      <div className="h-16 px-5 flex items-center justify-between border-b border-white/10 shrink-0">
        <BrandLogoMark dark />
        <button
          type="button"
          onClick={() => setDrawerOpen(false)}
          className="lg:hidden p-1.5 rounded-md text-[#DCE5E0] hover:bg-white/10"
          aria-label="Close navigation menu"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
        {navItems.map((item) => {
          const active = activeView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => navigate(item.id)}
              className={`w-full flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                active
                  ? 'bg-[#C89B2E] text-[#08231B] font-semibold'
                  : 'text-[#DCE5E0] hover:bg-white/10 hover:text-white'
              }`}
            >
              <span className="inline-flex items-center gap-2.5 truncate">
                {item.icon}
                <span className="truncate">{item.label}</span>
              </span>
              {item.badge !== undefined && (
                <span
                  className={`font-mono text-[11px] font-bold px-1.5 py-0.5 rounded ${
                    active ? 'bg-[#08231B] text-[#DFB74E]' : 'bg-[#C89B2E] text-[#08231B]'
                  }`}
                >
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="p-4 border-t border-white/10 space-y-3 shrink-0">
        <div className="text-xs">
          <p className="font-semibold text-white truncate">{user.fullName || user.email}</p>
          <p className="text-[#B9CEC3] capitalize">
            {user.role === 'admin' ? 'Owner Administrator' : 'Business Manager'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleSignOut()}
          className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-white/20 px-3 py-2 text-xs font-medium text-white hover:bg-white/10 transition-colors"
        >
          <LogOut className="w-3.5 h-3.5" />
          Sign Out
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[#F6F7F5]">
      {/* Desktop Fixed Sidebar */}
      <aside className="hidden lg:block lg:w-64 lg:fixed lg:inset-y-0 lg:left-0 z-30">
        {sidebarContent}
      </aside>

      {/* Mobile Slide-Out Drawer */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-64 max-w-[82vw] h-full shadow-2xl">{sidebarContent}</div>
          <div className="flex-1 bg-[#08231B]/50" onClick={() => setDrawerOpen(false)} />
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        <header className="sticky top-0 z-20 h-16 bg-white border-b border-[#E2E7E3] px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              className="lg:hidden p-2 -ml-2 rounded-lg text-[#13221C] hover:bg-[#EEF1EE]"
              aria-label="Open navigation menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-[#13221C] truncate">
                {PROJECT_INFO.name}
              </p>
              <p className="hidden sm:block text-xs text-[#54665E] truncate">
                {PROJECT_INFO.location}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <span className="hidden md:inline-flex items-center gap-1.5 font-mono text-xs text-[#54665E] whitespace-nowrap">
              <Clock className="w-3.5 h-3.5 text-[#C89B2E]" />
              {formatDateTimeTZ(nowClock, user.timeFormat)} EAT
            </span>
            <button
              type="button"
              onClick={() => navigate('notifications')}
              className="relative p-2 rounded-lg text-[#34453E] hover:bg-[#EEF1EE] transition-colors"
              aria-label="Open notifications"
            >
              <Bell className="w-5 h-5" />
              {unreadCount > 0 && (
                <span className="absolute top-1 right-1 min-w-[16px] h-4 px-1 rounded-full bg-[#C89B2E] text-[#08231B] text-[10px] font-bold font-mono flex items-center justify-center">
                  {unreadCount > 9 ? '9+' : unreadCount}
                </span>
              )}
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1360px] w-full mx-auto space-y-5">
          {user.role === 'manager' && operationalLock.isLocked && (
            <div className="rounded-xl border border-[#E6B86A] bg-[#FFF8E8] px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm text-[#7A4F01]">
              <div className="flex items-start gap-2.5">
                <Lock className="w-4 h-4 mt-0.5 shrink-0 text-[#9B6800]" />
                <div>
                  <p className="font-semibold">
                    Operational Lock Active — {operationalLock.activeRequestCount} Requested Report
                    {operationalLock.activeRequestCount === 1 ? '' : 's'} Pending
                  </p>
                  <p className="text-xs mt-0.5 text-[#7A4F01]/90">
                    New tasks, expenses, and production entries are paused in read-only mode until you submit all requested reports. Normal access unlocks automatically immediately after submission.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => navigate('reports_generate')}
                className="shrink-0 inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#0E3B2E] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#0B2F25] transition-colors"
              >
                Open Reports
              </button>
            </div>
          )}
          {renderContent()}
        </main>
      </div>
    </div>
  );
}
