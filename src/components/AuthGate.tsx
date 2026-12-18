import React, { useState } from 'react';
import { Eye, EyeOff, KeyRound, Laptop, ShieldCheck, Smartphone } from 'lucide-react';
import { apiFetch, setMemorySessionToken, storeDeviceToken } from '../lib/api.ts';
import type { AuthUser, DeviceInfo } from '../types/pos.ts';
import { PWAInstallButton } from './PWAInstallButton.tsx';

interface AuthGateProps {
  businessName: string;
  device: DeviceInfo;
  onAuthenticated: (user: AuthUser, device: DeviceInfo) => void;
  onDeviceUpdated: () => Promise<void>;
}

export const AuthGate: React.FC<AuthGateProps> = ({
  businessName,
  device,
  onAuthenticated,
  onDeviceUpdated,
}) => {
  // Login state
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Device registration state
  const [deviceName, setDeviceName] = useState(() =>
    typeof navigator !== 'undefined' && /mobile|android|iphone|ipad/i.test(navigator.userAgent)
      ? 'Mobile POS Handheld'
      : 'Counter Terminal'
  );
  const [registeringDevice, setRegisteringDevice] = useState(false);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await apiFetch<{
        token: string;
        user: AuthUser;
        device: DeviceInfo;
      }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      setMemorySessionToken(res.token);
      onAuthenticated(res.user, res.device);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleRegisterDevice = async () => {
    setRegisteringDevice(true);
    setError(null);
    try {
      const res = await apiFetch<{ deviceToken: string }>('/api/admin/devices/register', {
        method: 'POST',
        body: JSON.stringify({
          deviceName: deviceName.trim() || 'POS Terminal',
          deviceType: /mobile|android|iphone|ipad/i.test(navigator.userAgent) ? 'Mobile' : 'Desktop',
        }),
      });
      storeDeviceToken(res.deviceToken);
      await onDeviceUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not register device.');
    } finally {
      setRegisteringDevice(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col justify-center bg-[#F6F7F9] px-4 py-8">
      <div className="mx-auto w-full max-w-md space-y-5">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">{businessName}</h1>
            <p className="mt-1 text-sm text-slate-600">Sign in with your individual Admin or Cashier credentials</p>
          </div>
          <PWAInstallButton compact />
        </div>

        <form onSubmit={handleLogin} className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6">
          {error && (
            <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
              {error}
            </div>
          )}

          <div>
            <label htmlFor="login-username" className="block text-xs font-semibold text-slate-700">
              Username or Email
            </label>
            <input
              id="login-username"
              type="text"
              required
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Enter your email or username"
              className="mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-300 px-3.5 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="login-password" className="block text-xs font-semibold text-slate-700">
              Password
            </label>
            <div className="relative mt-1.5">
              <input
                id="login-password"
                type={showPassword ? 'text' : 'password'}
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
                className="min-h-[44px] w-full rounded-xl border border-slate-300 pr-11 pl-3.5 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                className="absolute top-1/2 right-1.5 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-teal-700 px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-teal-800 disabled:opacity-60"
          >
            <KeyRound className="h-4 w-4" />
            <span>{loading ? 'Signing in...' : 'Sign In'}</span>
          </button>
        </form>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 text-sm">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold text-slate-900">
              {device.status === 'APPROVED' ? (
                <ShieldCheck className="h-4 w-4 text-teal-700" />
              ) : (
                <Smartphone className="h-4 w-4 text-slate-600" />
              )}
              <span>Terminal Authorisation</span>
            </div>
            <span
              className={`text-xs font-semibold ${
                device.status === 'APPROVED'
                  ? 'text-teal-700'
                  : device.status === 'PENDING'
                    ? 'text-amber-700'
                    : device.status === 'REVOKED'
                      ? 'text-rose-700'
                      : 'text-slate-600'
              }`}
            >
              {device.status === 'APPROVED'
                ? 'Approved'
                : device.status === 'PENDING'
                  ? 'Pending Approval'
                  : device.status === 'REVOKED'
                    ? 'Revoked'
                    : 'Not Registered'}
            </span>
          </div>

          {device.status === 'APPROVED' && (
            <p className="mt-1.5 text-xs text-slate-600">
              Authorised terminal: <span className="font-semibold text-slate-800">{device.deviceName}</span>
            </p>
          )}

          {device.status === 'PENDING' && (
            <div className="mt-2 space-y-2 text-xs text-slate-600">
              <p>
                Device <strong>{device.deviceName}</strong> is awaiting administrator approval. Share pairing code{' '}
                <span className="font-mono-num font-bold text-slate-900">{device.pairingCode}</span> with Admin 1 or Admin 2, or sign in as an Administrator to approve it.
              </p>
              <button
                type="button"
                onClick={() => void onDeviceUpdated()}
                className="min-h-[38px] rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Check Approval Status
              </button>
            </div>
          )}

          {(device.status === 'UNREGISTERED' || device.status === 'REVOKED') && (
            <div className="mt-3 space-y-2">
              <p className="text-xs text-slate-600">
                Cashiers must sign in from an administrator-approved device. Administrators can sign in on any browser to approve terminals.
              </p>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={deviceName}
                  onChange={(e) => setDeviceName(e.target.value)}
                  placeholder="Terminal label"
                  className="min-h-[40px] flex-1 rounded-lg border border-slate-300 px-3 text-xs focus:border-teal-700 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={registeringDevice}
                  onClick={handleRegisterDevice}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap shrink-0"
                >
                  <Laptop className="h-3.5 w-3.5" />
                  <span>{registeringDevice ? 'Registering...' : 'Request Approval'}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
