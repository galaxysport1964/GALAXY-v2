import React, { useEffect, useState } from 'react';
import {
  BarChart3,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  ClipboardList,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  Settings,
  ShoppingCart,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { apiFetch, setMemorySessionToken } from './lib/api.ts';
import type { AuthUser, BusinessSettings, CartItem, DeviceInfo } from './types/pos.ts';
import { AuthGate } from './components/AuthGate.tsx';
import { PosTerminal } from './components/PosTerminal.tsx';
import { OrdersAndCashupView } from './components/OrdersAndCashupView.tsx';
import { AdminDashboardView } from './components/AdminDashboardView.tsx';
import { InventoryManagerView } from './components/InventoryManagerView.tsx';
import { ExpensesView } from './components/ExpensesView.tsx';
import { ReportsView } from './components/ReportsView.tsx';
import { AdminSettingsView } from './components/AdminSettingsView.tsx';
import { WaiterAccountabilityView } from './components/WaiterAccountabilityView.tsx';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton.tsx';

type NavSection =
  | 'POS'
  | 'WAITERS'
  | 'ORDERS'
  | 'DASHBOARD'
  | 'INVENTORY'
  | 'EXPENSES'
  | 'REPORTS'
  | 'CASHIERS'
  | 'SETTINGS';

export default function App() {
  const [bootLoading, setBootLoading] = useState(true);
  const [businessName, setBusinessName] = useState('POS-GALAXY');
  const [device, setDevice] = useState<DeviceInfo>({
    status: 'UNREGISTERED',
    deviceId: null,
    deviceName: null,
    pairingCode: null,
  });

  const [user, setUser] = useState<AuthUser | null>(null);
  const [settings, setSettings] = useState<BusinessSettings | null>(null);
  const [activeNav, setActiveNav] = useState<NavSection>('POS');
  const [ordersSubTab, setOrdersSubTab] = useState<'SUSPENDED' | 'HISTORY' | 'CASHUP'>('HISTORY');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [resumedCart, setResumedCart] = useState<{
    suspendedOrderId: number;
    items: CartItem[];
    discountType: 'NONE' | 'FIXED' | 'PERCENT';
    discountValue: number;
  } | null>(null);

  const fetchBootstrapStatus = async () => {
    try {
      const res = await apiFetch<{
        businessName: string;
        device: DeviceInfo;
      }>('/api/auth/bootstrap-status');
      setBusinessName(res.businessName || 'POS-GALAXY');
      setDevice(res.device);
    } finally {
      setBootLoading(false);
    }
  };

  const fetchSettings = async () => {
    try {
      const res = await apiFetch<{ settings: BusinessSettings }>('/api/auth/me');
      setSettings(res.settings);
      if (res.settings?.business_name) {
        setBusinessName(res.settings.business_name);
      }
    } catch {
      // Ignore if unauthenticated
    }
  };

  useEffect(() => {
    void fetchBootstrapStatus();
  }, []);

  const handleAuthenticated = (authUser: AuthUser, authDevice: DeviceInfo) => {
    setUser(authUser);
    setDevice(authDevice);
    setActiveNav(authUser.roleCode === 'CASHIER' ? 'POS' : 'DASHBOARD');
    void fetchSettings();
  };

  const handleLogout = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Ignore network errors on logout
    }
    setMemorySessionToken(null);
    setUser(null);
    setMobileMenuOpen(false);
    void fetchBootstrapStatus();
  };

  if (bootLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F6F7F9]">
        <div className="text-sm font-semibold text-slate-600">Loading POS-GALAXY...</div>
      </div>
    );
  }

  if (!user) {
    return (
      <>
        <OfflineIndicator />
        <AuthGate
          businessName={businessName}
          device={device}
          onAuthenticated={handleAuthenticated}
          onDeviceUpdated={fetchBootstrapStatus}
        />
      </>
    );
  }

  const isAdmin = user.roleCode === 'ADMIN_1' || user.roleCode === 'ADMIN_2';
  const currency = settings?.currency_code || 'KSh';

  const navItems: Array<{ id: NavSection; label: string; icon: React.ComponentType<{ className?: string }> }> = isAdmin
    ? [
        { id: 'DASHBOARD', label: 'Dashboard', icon: LayoutDashboard },
        { id: 'INVENTORY', label: 'Inventory', icon: Package },
        { id: 'POS', label: 'POS Register', icon: ShoppingCart },
        { id: 'WAITERS', label: 'Waiters & Drinks', icon: ClipboardCheck },
        { id: 'ORDERS', label: 'Orders & Cash-Up', icon: ClipboardList },
        { id: 'EXPENSES', label: 'Expenses', icon: Wallet },
        { id: 'REPORTS', label: 'Reports', icon: BarChart3 },
        { id: 'CASHIERS', label: 'Cashiers', icon: Users },
        { id: 'SETTINGS', label: 'Admin & Devices', icon: Settings },
      ]
    : [
        { id: 'POS', label: 'POS Register', icon: ShoppingCart },
        { id: 'WAITERS', label: 'Waiters & Drinks', icon: ClipboardCheck },
        { id: 'ORDERS', label: 'Orders & Cash-Up', icon: ClipboardList },
      ];

  // Mobile bottom navigation tabs (4 items max for comfortable thumb targets)
  const mobileBottomItems = isAdmin
    ? [
        { id: 'DASHBOARD' as const, label: 'Dashboard', icon: LayoutDashboard },
        { id: 'INVENTORY' as const, label: 'Stock', icon: Package },
        { id: 'WAITERS' as const, label: 'Waiters', icon: ClipboardCheck },
        { id: 'POS' as const, label: 'POS', icon: ShoppingCart },
      ]
    : [
        { id: 'POS' as const, label: 'POS', icon: ShoppingCart },
        { id: 'WAITERS' as const, label: 'Waiters', icon: ClipboardCheck },
        { id: 'ORDERS_HISTORY' as const, label: 'Receipts', icon: ClipboardList },
        { id: 'ORDERS_CASHUP' as const, label: 'Cash-Up', icon: Wallet },
      ];

  const roleLabel =
    user.roleCode === 'ADMIN_1' ? 'Admin 1' : user.roleCode === 'ADMIN_2' ? 'Admin 2' : 'Cashier';

  return (
    <div className="flex min-h-screen bg-[#F6F7F9] text-slate-900">
      <OfflineIndicator />

      {/* Desktop Collapsible Sidebar */}
      <aside
        className={`no-print hidden border-r border-slate-800 bg-slate-900 text-slate-100 transition-all lg:flex lg:flex-col ${
          sidebarCollapsed ? 'w-[74px]' : 'w-[244px]'
        }`}
      >
        <div className="flex h-14 items-center justify-between border-b border-slate-800 px-4">
          {!sidebarCollapsed && (
            <span className="truncate font-display text-sm font-bold tracking-tight text-white">
              {businessName}
            </span>
          )}
          <button
            type="button"
            onClick={() => setSidebarCollapsed((c) => !c)}
            className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white"
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {sidebarCollapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
          </button>
        </div>

        <nav className="flex-1 space-y-1 p-2.5">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeNav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveNav(item.id)}
                className={`flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 text-xs font-semibold transition-colors ${
                  active ? 'bg-teal-700 text-white' : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
                title={item.label}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-slate-800 p-3">
          {!sidebarCollapsed && (
            <div className="mb-2.5 px-1">
              <p className="truncate text-xs font-bold text-white">{user.fullName}</p>
              <p className="text-[11px] text-slate-400">{roleLabel}</p>
            </div>
          )}
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl border border-slate-700 px-3 text-xs font-semibold text-slate-200 hover:bg-slate-800"
          >
            <LogOut className="h-4 w-4 shrink-0" />
            {!sidebarCollapsed && <span>Sign Out</span>}
          </button>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Bar (Compact 56px) */}
        <header className="no-print sticky top-0 z-30 flex h-14 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 text-slate-700 lg:hidden"
              aria-label="Open menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            <span className="truncate font-display text-sm font-bold text-slate-900 lg:hidden">
              {businessName}
            </span>
            <span className="hidden text-xs font-semibold text-slate-500 lg:inline">
              {user.fullName} · {roleLabel}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton compact />
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-300 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 lg:hidden"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Exit</span>
            </button>
          </div>
        </header>

        {/* Active View Content */}
        <main className="flex-1 overflow-y-auto">
          {activeNav === 'POS' && (
            <PosTerminal
              currency={currency}
              resumedCart={resumedCart}
              onClearResumed={() => setResumedCart(null)}
            />
          )}
          {activeNav === 'WAITERS' && <WaiterAccountabilityView user={user} currency={currency} />}
          {activeNav === 'ORDERS' && (
            <OrdersAndCashupView
              user={user}
              currency={currency}
              initialSubTab={ordersSubTab}
              onResumeSuspended={(order) => {
                setResumedCart(order);
                setActiveNav('POS');
              }}
            />
          )}
          {activeNav === 'DASHBOARD' && isAdmin && <AdminDashboardView user={user} currency={currency} />}
          {activeNav === 'INVENTORY' && isAdmin && <InventoryManagerView user={user} currency={currency} />}
          {activeNav === 'EXPENSES' && isAdmin && <ExpensesView user={user} currency={currency} />}
          {activeNav === 'REPORTS' && isAdmin && <ReportsView currency={currency} />}
          {(activeNav === 'CASHIERS' || activeNav === 'SETTINGS') && isAdmin && (
            <AdminSettingsView
              user={user}
              device={device}
              initialTab={activeNav === 'CASHIERS' ? 'STAFF' : 'DEVICES'}
              onSettingsUpdated={fetchSettings}
              onDeviceUpdated={fetchBootstrapStatus}
            />
          )}
        </main>
      </div>

      {/* Mobile Fixed Bottom Navigation Bar (<= 64px height) */}
      <nav
        aria-label="Mobile Navigation"
        className="no-print fixed right-0 bottom-0 left-0 z-40 border-t border-slate-200 bg-white/95 pb-safe backdrop-blur-md lg:hidden"
      >
        <div
          className={`grid h-16 items-center ${
            mobileBottomItems.length === 4 ? 'grid-cols-4' : 'grid-cols-3'
          }`}
        >
          {mobileBottomItems.map((item) => {
            const Icon = item.icon;
            const isOrdersItem = item.id === 'ORDERS_HISTORY' || item.id === 'ORDERS_CASHUP';
            const isActive = isOrdersItem
              ? activeNav === 'ORDERS' &&
                ((item.id === 'ORDERS_HISTORY' && ordersSubTab !== 'CASHUP') ||
                  (item.id === 'ORDERS_CASHUP' && ordersSubTab === 'CASHUP'))
              : activeNav === item.id;

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  if (item.id === 'ORDERS_HISTORY') {
                    setOrdersSubTab('HISTORY');
                    setActiveNav('ORDERS');
                  } else if (item.id === 'ORDERS_CASHUP') {
                    setOrdersSubTab('CASHUP');
                    setActiveNav('ORDERS');
                  } else {
                    setActiveNav(item.id);
                  }
                }}
                className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 text-[11px] font-semibold ${
                  isActive ? 'text-teal-700' : 'text-slate-500'
                }`}
              >
                <Icon className="h-5 w-5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Mobile Navigation Drawer for Secondary Modules */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex bg-slate-950/60 backdrop-blur-xs lg:hidden">
          <div className="flex w-72 flex-col bg-slate-900 text-slate-100 shadow-2xl">
            <div className="flex h-14 items-center justify-between border-b border-slate-800 px-4">
              <span className="font-display text-sm font-bold text-white">{businessName}</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800"
                aria-label="Close menu"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="border-b border-slate-800 px-4 py-3">
              <p className="text-xs font-bold text-white">{user.fullName}</p>
              <p className="text-[11px] text-slate-400">{roleLabel}</p>
            </div>

            <nav className="flex-1 space-y-1 overflow-y-auto p-3">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activeNav === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveNav(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 text-xs font-semibold ${
                      active ? 'bg-teal-700 text-white' : 'text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>

            <div className="border-t border-slate-800 p-3">
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-slate-700 text-xs font-semibold text-white"
              >
                <LogOut className="h-4 w-4" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>
          <div className="flex-1" onClick={() => setMobileMenuOpen(false)} />
        </div>
      )}
    </div>
  );
}
