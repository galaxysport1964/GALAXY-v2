import React, { useEffect, useState } from 'react';
import { Check, Eye, EyeOff, KeyRound, Laptop, ShieldAlert, Upload, UserPlus, Users } from 'lucide-react';
import { apiFetch, formatDateTime, storeDeviceToken } from '../lib/api.ts';
import type {
  AuditLogRecord,
  AuthUser,
  BusinessSettings,
  DeviceInfo,
  DeviceRecord,
  EmployeeRecord,
} from '../types/pos.ts';

interface AdminSettingsViewProps {
  user: AuthUser;
  device: DeviceInfo;
  initialTab?: 'STAFF' | 'DEVICES' | 'AUDIT' | 'SETTINGS' | 'MIGRATION';
  onSettingsUpdated: () => Promise<void>;
  onDeviceUpdated: () => Promise<void>;
}

export const AdminSettingsView: React.FC<AdminSettingsViewProps> = ({
  user,
  device,
  initialTab = 'STAFF',
  onSettingsUpdated,
  onDeviceUpdated,
}) => {
  const [tab, setTab] = useState<'STAFF' | 'DEVICES' | 'AUDIT' | 'SETTINGS' | 'MIGRATION'>(initialTab);
  const [employees, setEmployees] = useState<EmployeeRecord[]>([]);
  const [devices, setDevices] = useState<DeviceRecord[]>([]);
  const [logs, setLogs] = useState<AuditLogRecord[]>([]);
  const [settings, setSettings] = useState<BusinessSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Add cashier form
  const [cFullName, setCFullName] = useState('');
  const [cUsername, setCUsername] = useState('');
  const [cEmail, setCEmail] = useState('');
  const [cPassword, setCPassword] = useState('');
  const [showCPassword, setShowCPassword] = useState(false);

  // Reset cashier password
  const [resetTarget, setResetTarget] = useState<EmployeeRecord | null>(null);
  const [resetPassword, setResetPassword] = useState('');

  // Authorise current browser
  const [thisDeviceName, setThisDeviceName] = useState('POS Counter Terminal');

  // Migration JSON
  const [legacyJson, setLegacyJson] = useState('');

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  const loadTab = async () => {
    setError(null);
    try {
      const [empRes, devRes, logRes, setRes] = await Promise.all([
        apiFetch<{ employees: EmployeeRecord[] }>('/api/admin/employees'),
        apiFetch<{ devices: DeviceRecord[] }>('/api/admin/devices'),
        apiFetch<{ logs: AuditLogRecord[] }>('/api/admin/audit-logs?limit=100'),
        apiFetch<{ settings: BusinessSettings }>('/api/admin/settings'),
      ]);
      setEmployees(empRes.employees);
      setDevices(devRes.devices);
      setLogs(logRes.logs);
      setSettings(setRes.settings);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load administration settings.');
    }
  };

  useEffect(() => {
    void loadTab();
  }, []);

  const handleAddCashier = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiFetch('/api/admin/employees', {
        method: 'POST',
        body: JSON.stringify({
          fullName: cFullName,
          username: cUsername,
          email: cEmail.trim() || undefined,
          password: cPassword,
        }),
      });
      setCFullName('');
      setCUsername('');
      setCEmail('');
      setCPassword('');
      setNotice('New cashier account created. They can sign in on any approved terminal.');
      await loadTab();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create cashier.');
    }
  };

  const handleResetCashierPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget || resetPassword.length < 6) return;
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/admin/employees/${resetTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ newPassword: resetPassword }),
      });
      setNotice(`Password updated for ${resetTarget.full_name}.`);
      setResetTarget(null);
      setResetPassword('');
      await loadTab();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reset password.');
    }
  };

  const toggleEmployeeActive = async (emp: EmployeeRecord) => {
    setError(null);
    try {
      await apiFetch(`/api/admin/employees/${emp.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: emp.is_active === 0 }),
      });
      await loadTab();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update account status.');
    }
  };

  const handleDeviceAction = async (id: number, action: 'approve' | 'revoke') => {
    setError(null);
    try {
      await apiFetch(`/api/admin/devices/${id}/${action}`, { method: 'POST' });
      await loadTab();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update device.');
    }
  };

  const handleAuthoriseThisBrowser = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ deviceToken: string }>('/api/admin/devices/register-self', {
        method: 'POST',
        body: JSON.stringify({
          deviceName: thisDeviceName.trim() || 'POS Counter Terminal',
          deviceType: /mobile|android|iphone|ipad/i.test(navigator.userAgent) ? 'Mobile' : 'Desktop',
        }),
      });
      storeDeviceToken(res.deviceToken);
      setNotice('This browser is now authorised for cashier POS sales.');
      await onDeviceUpdated();
      await loadTab();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not authorise this terminal.');
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setError(null);
    setNotice(null);
    try {
      await apiFetch('/api/admin/settings', {
        method: 'PUT',
        body: JSON.stringify({
          businessName: settings.business_name,
          currencyCode: settings.currency_code,
          taxRatePercent: settings.tax_rate_percent,
          taxEnabled: settings.tax_enabled === 1,
          receiptFooter: settings.receipt_footer,
          defaultShotMl: settings.default_shot_ml,
          waiterAllowMultipleOpenIssuances: (settings.waiter_allow_multiple_open_issuances ?? 1) === 1,
          waiterMaxOutstandingLimit: settings.waiter_max_outstanding_limit ?? 0,
          waiterAllocationPolicy: settings.waiter_allocation_policy ?? 'OLDEST_FIRST',
          waiterOverdueHours: settings.waiter_overdue_hours ?? 24,
        }),
      });
      setNotice('Business settings saved.');
      await onSettingsUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update settings.');
    }
  };

  const handleImportLegacy = async () => {
    setError(null);
    setNotice(null);
    try {
      const parsed = JSON.parse(legacyJson);
      const list = Array.isArray(parsed) ? parsed : parsed.legacySales;
      const res = await apiFetch<{ imported: number }>('/api/admin/migration/import', {
        method: 'POST',
        body: JSON.stringify({ legacySales: list }),
      });
      setLegacyJson('');
      setNotice(`Imported ${res.imported} legacy record(s). Unattributed records remain tagged LEGACY_UNALLOCATED.`);
      await loadTab();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid JSON or import error.');
    }
  };

  const cashiers = employees.filter((e) => e.role_code === 'CASHIER');
  const admins = employees.filter((e) => e.role_code === 'ADMIN_1' || e.role_code === 'ADMIN_2');

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-4 pb-24 sm:p-6 lg:pb-8">
      <div>
        <h1 className="text-xl font-bold text-slate-900">Cashiers, Devices &amp; Administration</h1>
        <p className="text-xs text-slate-600">
          Create and manage cashier accounts, approve POS terminals, review audit logs, and configure settings.
        </p>
      </div>

      <div className="flex items-center gap-1 overflow-x-auto rounded-xl bg-slate-200/70 p-1">
        {([
          { id: 'STAFF', label: `Cashiers & Staff (${cashiers.length})` },
          { id: 'DEVICES', label: `Devices (${devices.filter((d) => d.status === 'PENDING').length} pending)` },
          { id: 'AUDIT', label: 'Audit Trail' },
          { id: 'SETTINGS', label: 'Business Settings' },
          { id: 'MIGRATION', label: 'Data Migration' },
        ] as const).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`min-h-[38px] rounded-lg px-3 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              tab === t.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-800">
          {notice}
        </div>
      )}

      {tab === 'STAFF' && (
        <div className="grid gap-5 lg:grid-cols-[380px_1fr]">
          <form onSubmit={handleAddCashier} className="space-y-3.5 rounded-2xl border border-slate-200 bg-white p-5">
            <div className="flex items-center gap-2">
              <UserPlus className="h-4 w-4 text-teal-700" />
              <h2 className="text-sm font-bold text-slate-900">Create New Cashier Account</h2>
            </div>
            <p className="text-xs text-slate-500">
              Cashiers get access to the combined POS terminal, suspended orders, and cash-up without seeing purchase costs or admin profit margins.
            </p>
            <div>
              <label className="block text-xs font-semibold text-slate-700">Full Name</label>
              <input
                type="text"
                required
                value={cFullName}
                onChange={(e) => setCFullName(e.target.value)}
                placeholder="e.g. Brian Kiprop"
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700">Login Username or Email</label>
              <input
                type="text"
                required
                value={cUsername}
                onChange={(e) => setCUsername(e.target.value)}
                placeholder="e.g. cashier1 or cashier@bar.co.ke"
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700">Contact Email (Optional)</label>
              <input
                type="email"
                value={cEmail}
                onChange={(e) => setCEmail(e.target.value)}
                placeholder="Optional email address"
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700">Password (min 6 characters)</label>
              <div className="relative mt-1">
                <input
                  type={showCPassword ? 'text' : 'password'}
                  required
                  minLength={6}
                  value={cPassword}
                  onChange={(e) => setCPassword(e.target.value)}
                  placeholder="Set cashier login password"
                  className="min-h-[44px] w-full rounded-xl border border-slate-300 pr-11 pl-3 text-sm"
                />
                <button
                  type="button"
                  onClick={() => setShowCPassword((s) => !s)}
                  className="absolute top-1/2 right-1.5 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
                  aria-label={showCPassword ? 'Hide password' : 'Show password'}
                >
                  {showCPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>
            <button
              type="submit"
              className="min-h-[46px] w-full rounded-xl bg-teal-700 text-xs font-semibold text-white hover:bg-teal-800"
            >
              Create Cashier Account
            </button>
          </form>

          <div className="space-y-4">
            <div className="space-y-2.5">
              <h2 className="text-sm font-bold text-slate-900">Cashier Accounts ({cashiers.length})</h2>
              {cashiers.length === 0 ? (
                <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-xs text-slate-500">
                  <Users className="mx-auto mb-2 h-8 w-8 text-slate-300" />
                  No cashier accounts created yet. Use the form to add your first cashier.
                </div>
              ) : (
                cashiers.map((emp) => (
                  <div key={emp.id} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4">
                    <div>
                      <p className="text-sm font-bold text-slate-900">
                        {emp.full_name}{' '}
                        <span className="font-mono-num text-xs font-normal text-slate-500">({emp.username})</span>
                      </p>
                      <p className="text-xs text-slate-500">
                        Cashier · {emp.is_active ? 'Active' : 'Disabled'}
                        {emp.email && emp.email !== emp.username ? ` · ${emp.email}` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setResetTarget(emp);
                          setResetPassword('');
                        }}
                        className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-slate-300 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        <KeyRound className="h-3.5 w-3.5" />
                        <span>Reset Password</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void toggleEmployeeActive(emp)}
                        className={`min-h-[38px] rounded-xl border px-3 text-xs font-semibold ${
                          emp.is_active
                            ? 'border-rose-200 text-rose-700 hover:bg-rose-50'
                            : 'border-teal-200 text-teal-800 hover:bg-teal-50'
                        }`}
                      >
                        {emp.is_active ? 'Disable' : 'Activate'}
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="space-y-2.5 border-t border-slate-200 pt-4">
              <h2 className="text-sm font-bold text-slate-900">Administrator Accounts</h2>
              {admins.map((emp) => (
                <div key={emp.id} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4">
                  <div>
                    <p className="text-sm font-bold text-slate-900">
                      {emp.full_name}{' '}
                      <span className="font-mono-num text-xs font-normal text-slate-500">({emp.username})</span>
                    </p>
                    <p className="text-xs text-slate-500">
                      {emp.role_code === 'ADMIN_1' ? 'Administrator 1 (Owner A1)' : 'Administrator 2 (Owner A2)'} ·{' '}
                      {emp.is_active ? 'Active' : 'Disabled'}
                    </p>
                  </div>
                  {emp.id === user.id && (
                    <span className="text-xs font-semibold text-teal-700">Current Session</span>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === 'DEVICES' && (
        <div className="space-y-4">
          {device.status !== 'APPROVED' && (
            <form
              onSubmit={handleAuthoriseThisBrowser}
              className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-teal-200 bg-teal-50 p-4"
            >
              <div className="space-y-0.5">
                <p className="text-sm font-bold text-teal-950">Authorise This Browser as a POS Terminal</p>
                <p className="text-xs text-teal-800">
                  Cashiers signing in on this browser require terminal approval. Authorise it now in one click.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  required
                  value={thisDeviceName}
                  onChange={(e) => setThisDeviceName(e.target.value)}
                  placeholder="Terminal label"
                  className="min-h-[40px] rounded-xl border border-teal-300 bg-white px-3 text-xs"
                />
                <button
                  type="submit"
                  className="min-h-[40px] rounded-xl bg-teal-700 px-4 text-xs font-semibold text-white hover:bg-teal-800"
                >
                  Authorise This Terminal
                </button>
              </div>
            </form>
          )}

          {devices.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
              No POS terminals registered yet.
            </div>
          ) : (
            devices.map((dev) => (
              <div key={dev.id} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4">
                <div className="flex items-start gap-3">
                  <Laptop className="mt-0.5 h-5 w-5 text-slate-600" />
                  <div>
                    <p className="text-sm font-bold text-slate-900">{dev.device_name}</p>
                    <p className="text-xs text-slate-500">
                      {dev.device_type} · Code: <strong className="font-mono-num text-slate-900">{dev.pairing_code}</strong> ·
                      Status: <strong>{dev.status}</strong> · Last seen {formatDateTime(dev.last_seen_at)}
                    </p>
                  </div>
                </div>
                <div className="flex gap-2">
                  {dev.status !== 'APPROVED' && (
                    <button
                      type="button"
                      onClick={() => void handleDeviceAction(dev.id, 'approve')}
                      className="inline-flex min-h-[38px] items-center gap-1 rounded-xl bg-teal-700 px-3 text-xs font-semibold text-white hover:bg-teal-800"
                    >
                      <Check className="h-3.5 w-3.5" />
                      <span>Approve</span>
                    </button>
                  )}
                  {dev.status !== 'REVOKED' && (
                    <button
                      type="button"
                      onClick={() => void handleDeviceAction(dev.id, 'revoke')}
                      className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-rose-200 px-3 text-xs font-semibold text-rose-700 hover:bg-rose-50"
                    >
                      <ShieldAlert className="h-3.5 w-3.5" />
                      <span>Revoke</span>
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {tab === 'AUDIT' && (
        <div className="divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-white">
          {logs.map((l) => (
            <div key={l.id} className="flex flex-col justify-between gap-1 px-4 py-3 text-xs sm:flex-row sm:items-center">
              <div>
                <p className="font-bold text-slate-900">
                  {l.action} <span className="font-normal text-slate-500">on {l.entity_type}{l.record_id ? ` #${l.record_id}` : ''}</span>
                </p>
                <p className="text-slate-500">
                  User: {l.username_snapshot || 'System'} ({l.role_snapshot || 'SYSTEM'})
                </p>
              </div>
              <span className="font-mono-num text-[11px] text-slate-500">{formatDateTime(l.created_at)}</span>
            </div>
          ))}
        </div>
      )}

      {tab === 'SETTINGS' && settings && (
        <form onSubmit={handleSaveSettings} className="max-w-xl space-y-4 rounded-2xl border border-slate-200 bg-white p-6">
          <div>
            <label className="block text-xs font-semibold text-slate-700">Business Name</label>
            <input
              type="text"
              required
              value={settings.business_name}
              onChange={(e) => setSettings({ ...settings, business_name: e.target.value })}
              className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700">Currency</label>
              <input
                type="text"
                required
                value={settings.currency_code}
                onChange={(e) => setSettings({ ...settings, currency_code: e.target.value })}
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700">Tax Rate (%)</label>
              <input
                type="number"
                min="0"
                max="50"
                step="0.1"
                value={settings.tax_rate_percent}
                onChange={(e) => setSettings({ ...settings, tax_rate_percent: Number(e.target.value) })}
                className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700">Default Shot (ml)</label>
              <input
                type="number"
                min="10"
                value={settings.default_shot_ml}
                onChange={(e) => setSettings({ ...settings, default_shot_ml: Number(e.target.value) })}
                className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
              />
            </div>
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-800">
            <input
              type="checkbox"
              checked={settings.tax_enabled === 1}
              onChange={(e) => setSettings({ ...settings, tax_enabled: e.target.checked ? 1 : 0 })}
              className="h-4 w-4"
            />
            <span>Apply VAT / Sales Tax on POS checkout</span>
          </label>
          <div>
            <label className="block text-xs font-semibold text-slate-700">Receipt Footer Message</label>
            <input
              type="text"
              value={settings.receipt_footer}
              onChange={(e) => setSettings({ ...settings, receipt_footer: e.target.value })}
              className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
            />
          </div>

          <div className="space-y-3 border-t border-slate-200 pt-4">
            <h3 className="text-xs font-bold text-slate-900">Waiter Accountability Rules</h3>
            <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-800">
              <input
                type="checkbox"
                checked={(settings.waiter_allow_multiple_open_issuances ?? 1) === 1}
                onChange={(e) =>
                  setSettings({ ...settings, waiter_allow_multiple_open_issuances: e.target.checked ? 1 : 0 })
                }
                className="h-4 w-4"
              />
              <span>Allow waiters to collect additional drinks while previous balances remain outstanding</span>
            </label>
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700">Max Balance Limit (0 = None)</label>
                <input
                  type="number"
                  min="0"
                  step="50"
                  value={settings.waiter_max_outstanding_limit ?? 0}
                  onChange={(e) =>
                    setSettings({ ...settings, waiter_max_outstanding_limit: Number(e.target.value) })
                  }
                  className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Payment Allocation Policy</label>
                <select
                  value={settings.waiter_allocation_policy ?? 'OLDEST_FIRST'}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      waiter_allocation_policy: e.target.value as 'OLDEST_FIRST' | 'PROPORTIONAL',
                    })
                  }
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold"
                >
                  <option value="OLDEST_FIRST">Oldest Issuance First</option>
                  <option value="PROPORTIONAL">Proportional Across Admins</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Overdue Threshold (Hours)</label>
                <input
                  type="number"
                  min="1"
                  max="720"
                  value={settings.waiter_overdue_hours ?? 24}
                  onChange={(e) => setSettings({ ...settings, waiter_overdue_hours: Number(e.target.value) })}
                  className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
                />
              </div>
            </div>
          </div>

          <button
            type="submit"
            className="min-h-[44px] rounded-xl bg-teal-700 px-5 text-xs font-semibold text-white hover:bg-teal-800"
          >
            Save Business Settings
          </button>
        </form>
      )}

      {tab === 'MIGRATION' && (
        <div className="max-w-2xl space-y-4 rounded-2xl border border-slate-200 bg-white p-6">
          <div className="flex items-center gap-2">
            <Upload className="h-4 w-4 text-teal-700" />
            <h2 className="text-sm font-bold text-slate-900">Import Historical GALAXY INN Records</h2>
          </div>
          <p className="text-xs text-slate-600">
            Paste exported legacy sales JSON below. Records lacking explicit Admin 1 or Admin 2 ownership are preserved as{' '}
            <strong>LEGACY_UNALLOCATED</strong> rather than being arbitrarily assigned.
          </p>
          <textarea
            rows={6}
            value={legacyJson}
            onChange={(e) => setLegacyJson(e.target.value)}
            placeholder='[{"receiptNumber":"OLD-101","totalAmount":2400,"paymentMethod":"CASH","items":[{"name":"Tusker","quantity":8,"price":300}]}]'
            className="font-mono-num w-full rounded-xl border border-slate-300 p-3 text-xs"
          />
          <button
            type="button"
            disabled={!legacyJson.trim()}
            onClick={handleImportLegacy}
            className="min-h-[44px] rounded-xl bg-slate-900 px-5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            Import Legacy Sales
          </button>
        </div>
      )}

      {resetTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <form
            onSubmit={handleResetCashierPassword}
            className="w-full max-w-md space-y-4 rounded-2xl bg-white p-6 shadow-2xl"
          >
            <div>
              <h2 className="text-base font-bold text-slate-900">Reset Cashier Password</h2>
              <p className="mt-1 text-xs text-slate-600">
                Set a new login password for <strong>{resetTarget.full_name}</strong> ({resetTarget.username}).
              </p>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700">New Password (min 6 characters)</label>
              <input
                type="password"
                required
                minLength={6}
                autoFocus
                value={resetPassword}
                onChange={(e) => setResetPassword(e.target.value)}
                placeholder="Enter new password"
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
              />
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setResetTarget(null);
                  setResetPassword('');
                }}
                className="min-h-[44px] flex-1 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="min-h-[44px] flex-1 rounded-xl bg-teal-700 text-xs font-semibold text-white hover:bg-teal-800"
              >
                Save New Password
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
