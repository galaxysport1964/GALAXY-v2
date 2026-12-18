import React, { useEffect, useState } from 'react';
import { Plus, RotateCcw, Wallet } from 'lucide-react';
import { apiFetch, formatDateTime, formatMoney } from '../lib/api.ts';
import type { AuthUser, ExpenseRecord } from '../types/pos.ts';
import { OwnerTag } from './OwnerTag.tsx';

interface ExpensesViewProps {
  user: AuthUser;
  currency: string;
}

const EXPENSE_CATEGORIES = [
  'Stock Delivery / Transport',
  'Utilities & Power',
  'Rent & Premises',
  'Staff Wages & Tips',
  'Ice, Mixers & Garnishes',
  'Repairs & Maintenance',
  'Licenses & Compliance',
  'Other Operating Expense',
];

export const ExpensesView: React.FC<ExpensesViewProps> = ({ user, currency }) => {
  const myOwner = user.ownerScope ?? 'ADMIN_1';
  const [expenses, setExpenses] = useState<ExpenseRecord[]>([]);
  const [ownerFilter, setOwnerFilter] = useState<'ALL' | 'ADMIN_1' | 'ADMIN_2' | 'SHARED'>('ALL');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [category, setCategory] = useState(EXPENSE_CATEGORIES[0]);
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [expenseDate, setExpenseDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [expenseOwner, setExpenseOwner] = useState<'ADMIN_1' | 'ADMIN_2' | 'SHARED'>(myOwner);
  const [saving, setSaving] = useState(false);

  // Reversal modal
  const [reverseTarget, setReverseTarget] = useState<ExpenseRecord | null>(null);
  const [reverseReason, setReverseReason] = useState('');

  const loadExpenses = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ expenses: ExpenseRecord[] }>(`/api/finance/expenses?owner=${ownerFilter}`);
      setExpenses(res.expenses);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load expenses.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadExpenses();
  }, [ownerFilter]);

  const handleAddExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await apiFetch('/api/finance/expenses', {
        method: 'POST',
        body: JSON.stringify({
          ownerId: expenseOwner,
          category,
          description: description.trim(),
          amount: Number(amount),
          expenseDate,
          isShared: expenseOwner === 'SHARED',
        }),
      });
      setDescription('');
      setAmount('');
      await loadExpenses();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save expense.');
    } finally {
      setSaving(false);
    }
  };

  const handleReverse = async () => {
    if (!reverseTarget || !reverseReason.trim()) return;
    setError(null);
    try {
      await apiFetch(`/api/finance/expenses/${reverseTarget.id}/reverse`, {
        method: 'POST',
        body: JSON.stringify({ reason: reverseReason.trim() }),
      });
      setReverseTarget(null);
      setReverseReason('');
      await loadExpenses();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reverse expense.');
    }
  };

  const activeTotal = expenses
    .filter((e) => e.status === 'ACTIVE')
    .reduce((acc, e) => acc + e.amount, 0);

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-4 pb-24 sm:p-6 lg:pb-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Expenses Management</h1>
          <p className="text-xs text-slate-600">
            Assign operating expenses to Admin 1, Admin 2, or Shared business overhead.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 rounded-xl bg-slate-200/70 p-1">
          {(['ALL', 'ADMIN_1', 'ADMIN_2', 'SHARED'] as const).map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => setOwnerFilter(f)}
              className={`min-h-[36px] rounded-lg px-2.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                ownerFilter === f ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              {f === 'ALL' ? 'All' : f === 'ADMIN_1' ? 'Admin 1' : f === 'ADMIN_2' ? 'Admin 2' : 'Shared'}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-[380px_1fr]">
        <form onSubmit={handleAddExpense} className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5">
          <div className="flex items-center gap-2">
            <Plus className="h-4 w-4 text-teal-700" />
            <h2 className="text-sm font-bold text-slate-900">Record Expense</h2>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700">Category</label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
            >
              {EXPENSE_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700">Description</label>
            <input
              type="text"
              required
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="e.g. Bottle courier fee / electricity token"
              className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold text-slate-700">Amount ({currency})</label>
              <input
                type="number"
                min="1"
                step="0.01"
                required
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700">Date</label>
              <input
                type="date"
                required
                value={expenseDate}
                onChange={(e) => setExpenseDate(e.target.value)}
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700">Attribute Expense To</label>
            <div className="mt-1 grid grid-cols-3 gap-1.5 rounded-xl bg-slate-100 p-1">
              {([
                { id: 'ADMIN_1', label: 'Admin 1' },
                { id: 'ADMIN_2', label: 'Admin 2' },
                { id: 'SHARED', label: 'Shared' },
              ] as const).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setExpenseOwner(opt.id)}
                  className={`min-h-[38px] rounded-lg px-2 text-xs font-semibold transition-colors ${
                    expenseOwner === opt.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <button
            type="submit"
            disabled={saving}
            className="min-h-[48px] w-full rounded-xl bg-teal-700 px-4 py-3 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
          >
            {saving ? 'Saving...' : 'Save Expense'}
          </button>
        </form>

        <div className="space-y-3">
          <div className="flex items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3.5">
            <span className="text-xs font-semibold text-slate-600">Active Expenses in View</span>
            <span className="font-mono-num text-base font-bold text-slate-900">
              {formatMoney(activeTotal, currency)}
            </span>
          </div>

          {loading ? (
            <div className="h-36 animate-pulse rounded-2xl border border-slate-200 bg-white" />
          ) : expenses.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center">
              <Wallet className="mx-auto h-9 w-9 text-slate-300" />
              <p className="mt-2 text-sm font-semibold text-slate-800">No expenses recorded</p>
              <p className="mt-1 text-xs text-slate-500">Logged operating expenses will appear here.</p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {expenses.map((exp) => {
                const canReverse = exp.status === 'ACTIVE';

                return (
                  <div
                    key={exp.id}
                    className={`flex flex-col justify-between gap-3 rounded-2xl border bg-white p-4 sm:flex-row sm:items-center ${
                      exp.status === 'REVERSED' ? 'border-slate-200 opacity-65' : 'border-slate-200'
                    }`}
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-slate-900">{exp.description}</span>
                        <OwnerTag ownerId={exp.owner_id} />
                        {exp.status === 'REVERSED' && (
                          <span className="rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-800">
                            REVERSED
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-xs text-slate-500">
                        {exp.category} · {exp.expense_date} · Logged by {exp.created_by_name || 'Admin'} ·{' '}
                        {formatDateTime(exp.created_at)}
                      </p>
                      {exp.reversal_reason && (
                        <p className="mt-1 text-xs text-rose-700">Reversal note: {exp.reversal_reason}</p>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-3 sm:justify-end">
                      <span className="font-mono-num text-sm font-bold text-slate-900">
                        {formatMoney(exp.amount, currency)}
                      </span>
                      {canReverse && (
                        <button
                          type="button"
                          onClick={() => {
                            setReverseTarget(exp);
                            setReverseReason('');
                          }}
                          className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-rose-200 px-3 text-xs font-semibold text-rose-700 hover:bg-rose-50"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          <span>Reverse</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {reverseTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-xl">
            <h3 className="text-base font-bold text-slate-900">Reverse Expense Entry</h3>
            <p className="mt-1 text-xs text-slate-600">
              Reversing &ldquo;{reverseTarget.description}&rdquo; ({formatMoney(reverseTarget.amount, currency)}) keeps an
              immutable audit record.
            </p>
            <input
              type="text"
              required
              value={reverseReason}
              onChange={(e) => setReverseReason(e.target.value)}
              placeholder="Mandatory reversal reason"
              className="mt-3 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
            />
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => setReverseTarget(null)}
                className="min-h-[44px] flex-1 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!reverseReason.trim()}
                onClick={handleReverse}
                className="min-h-[44px] flex-1 rounded-xl bg-rose-700 text-xs font-semibold text-white disabled:opacity-50"
              >
                Confirm Reversal
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
