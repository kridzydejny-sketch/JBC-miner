import { useEffect, useState, useCallback, type ChangeEvent, type FormEvent } from 'react';
import { Download, Lock, Plus, Receipt, Search } from 'lucide-react';
import { apiFetch, openProtectedFile, type ClientUser, type OperationalLockInfo } from '../../lib/api.ts';
import {
  formatDateTimeTZ,
  formatDateTZ,
  formatNumber,
  formatTZS,
  SYSTEM_BUDGET_ALLOCATION_CATEGORY,
  SYSTEM_TASK_COST_CATEGORY,
  todayISOTZ,
} from '../../lib/shared.ts';
import {
  BTN_PRIMARY,
  BTN_SECONDARY,
  EmptyState,
  ErrorBanner,
  INPUT_CLS,
  LoadingPanel,
  MetricCell,
  Modal,
  PageHeader,
  SuccessBanner,
} from '../ui.tsx';

interface ExpenseCategory {
  id: number;
  name: string;
  isDefault: boolean;
}

interface ExpenseRow {
  id: number;
  categoryId: number;
  categoryName: string;
  amountTzs: number;
  description: string;
  payee: string;
  taskId: number | null;
  taskTitle: string | null;
  taskCategory?: string | null;
  reviewStatus: string;
  reviewNote: string | null;
  entryType: string;
  parentExpenseId: number | null;
  isBackdated: boolean;
  eventDate: string | null;
  backdateReason: string | null;
  recordedByName: string | null;
  createdAt: string;
  receipts: Array<{ id: number; fileName: string; mimeType: string; fileSize: number }>;
}

interface CapitalEntry {
  id: number;
  amountTzs: number;
  contributionDate: string;
  description: string;
  source: string;
  referenceNumber: string;
  isBackdated: boolean;
  backdateReason: string | null;
  recordedByName: string | null;
  createdAt: string;
}

interface FinanceSummary {
  totalCapital: number;
  totalActualExpenses: number;
  cashBalance: number;
  totalAllocatedBudget: number;
  remainingActiveBudgetCommitments: number;
  unallocatedFunds: number;
  budgetUtilizationPercent: number;
  negativeCashFlag: boolean;
  budgetOverrunFlag: boolean;
  expensesByCategory: Array<{ categoryName: string; amount: number; count: number }>;
  expensesByTask: Array<{
    taskId: number | null;
    taskTitle: string;
    plannedBudget: number;
    actualSpent: number;
    remainingBudget: number;
    overrun: boolean;
  }>;
  dailySummary: Array<{ date: string; expenses: number }>;
  weeklySummary: Array<{ weekStart: string; expenses: number }>;
  monthlySummary: Array<{ month: string; expenses: number }>;
}

export function ExpensesAndFinanceView({
  user,
  mode,
  operationalLock,
}: {
  user: ClientUser;
  mode: 'record' | 'ledger' | 'capital';
  operationalLock?: OperationalLockInfo;
}) {
  const isManagerLocked = user.role === 'manager' && Boolean(operationalLock?.isLocked);
  const [categories, setCategories] = useState<ExpenseCategory[]>([]);
  const [tasks, setTasks] = useState<Array<{ id: number; title: string }>>([]);
  const [expenses, setExpenses] = useState<ExpenseRow[]>([]);
  const [summary, setSummary] = useState<FinanceSummary | null>(null);
  const [capitalEntries, setCapitalEntries] = useState<CapitalEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Filters
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');

  // Record Expense form
  const [categoryId, setCategoryId] = useState('');
  const [newCategoryName, setNewCategoryName] = useState('');
  const [amount, setAmount] = useState('');
  const [payee, setPayee] = useState('');
  const [taskId, setTaskId] = useState('');
  const [description, setDescription] = useState('');
  const [eventDate, setEventDate] = useState('');
  const [backdateReason, setBackdateReason] = useState('');
  const [receipt, setReceipt] = useState<{ fileName: string; dataUrl: string } | null>(null);
  const [saving, setSaving] = useState(false);

  // Capital form (Admin only)
  const [capAmount, setCapAmount] = useState('');
  const [capDate, setCapDate] = useState(todayISOTZ());
  const [capDesc, setCapDesc] = useState('');
  const [capSource, setCapSource] = useState('');
  const [capRef, setCapRef] = useState('');
  const [capBackdateReason, setCapBackdateReason] = useState('');

  // Adjustment & Review modals
  const [adjustTarget, setAdjustTarget] = useState<ExpenseRow | null>(null);
  const [adjustDelta, setAdjustDelta] = useState('');
  const [adjustReason, setAdjustReason] = useState('');
  const [reviewTarget, setReviewTarget] = useState<ExpenseRow | null>(null);
  const [reviewAction, setReviewAction] = useState<'approved' | 'flagged' | 'disputed'>('approved');
  const [reviewNote, setReviewNote] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('search', search.trim());
      if (statusFilter !== 'all') qs.set('reviewStatus', statusFilter);

      const [catsRes, tasksRes, expRes, sumRes, capRes] = await Promise.all([
        apiFetch<{ categories: ExpenseCategory[] }>('/api/expense-categories'),
        apiFetch<{ tasks: Array<{ id: number; title: string }> }>('/api/tasks'),
        apiFetch<{ expenses: ExpenseRow[] }>(`/api/expenses?${qs.toString()}`),
        apiFetch<FinanceSummary>('/api/finance/summary'),
        apiFetch<{ contributions: CapitalEntry[] }>('/api/capital'),
      ]);
      const manualCategories = catsRes.categories.filter(
        (c) =>
          c.name !== SYSTEM_TASK_COST_CATEGORY &&
          c.name !== SYSTEM_BUDGET_ALLOCATION_CATEGORY,
      );
      setCategories(manualCategories);
      if (manualCategories.length > 0) {
        setCategoryId((prev) => prev || String(manualCategories[0].id));
      }
      setTasks(tasksRes.tasks);
      setExpenses(expRes.expenses);
      setSummary(sumRes);
      setCapitalEntries(capRes.contributions);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load financial records.');
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleReceiptSelect = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/jpg', 'application/pdf'].includes(file.type)) {
      setError('Receipts must be PNG, JPG, or PDF files.');
      return;
    }
    if (file.size > 4.8 * 1024 * 1024) {
      setError('Receipt file must be smaller than 4.8 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setReceipt({ fileName: file.name, dataUrl: String(reader.result || '') });
    };
    reader.onerror = () => {
      setError('Unable to read the selected receipt file.');
    };
    reader.readAsDataURL(file);
  };

  const handleAddCategory = async () => {
    if (!newCategoryName.trim()) return;
    setError(null);
    try {
      const res = await apiFetch<{ category: ExpenseCategory }>('/api/expense-categories', {
        method: 'POST',
        body: JSON.stringify({ name: newCategoryName.trim() }),
      });
      setNewCategoryName('');
      setCategories((prev) => [...prev, res.category]);
      setCategoryId(String(res.category.id));
      setNotice(`Category "${res.category.name}" added.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to add category.');
    }
  };

  const handleRecordExpense = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const parsedCat = Number(categoryId);
    const parsedAmt = Number(amount);
    if (!Number.isInteger(parsedCat) || parsedCat <= 0) {
      setError('Please select a valid expense category.');
      return;
    }
    if (!Number.isFinite(parsedAmt) || parsedAmt <= 0) {
      setError('Enter an expense amount greater than 0 TZS.');
      return;
    }
    if (!payee.trim() || !description.trim()) {
      setError('Enter both payee/vendor and expense description.');
      return;
    }
    setSaving(true);
    try {
      const res = await apiFetch<{ negativeCashWarning?: boolean; cashBalance?: number }>('/api/expenses', {
        method: 'POST',
        body: JSON.stringify({
          categoryId: parsedCat,
          amountTzs: parsedAmt,
          description: description.trim(),
          payee: payee.trim(),
          taskId: taskId ? Number(taskId) : null,
          eventDate: eventDate || undefined,
          backdateReason: backdateReason.trim() || undefined,
          receipt: receipt ?? undefined,
        }),
      });
      setAmount('');
      setDescription('');
      setPayee('');
      setTaskId('');
      setEventDate('');
      setBackdateReason('');
      setReceipt(null);
      setNotice(
        res.negativeCashWarning
          ? `Expense recorded. Note: current cash balance is negative (${formatTZS(res.cashBalance ?? 0)}) and flagged for Admin review.`
          : 'Expense recorded with automatic timestamp and audit trail.',
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to record expense.');
    } finally {
      setSaving(false);
    }
  };

  const handleAddCapital = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetch('/api/capital', {
        method: 'POST',
        body: JSON.stringify({
          amountTzs: Number(capAmount),
          contributionDate: capDate,
          description: capDesc,
          source: capSource,
          referenceNumber: capRef,
          backdateReason: capBackdateReason || undefined,
        }),
      });
      setCapAmount('');
      setCapDesc('');
      setCapSource('');
      setCapRef('');
      setCapBackdateReason('');
      setNotice('Capital contribution recorded and cash balance recalculated.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to add capital.');
    } finally {
      setSaving(false);
    }
  };

  const handlePostAdjustment = async (e: FormEvent) => {
    e.preventDefault();
    if (!adjustTarget) return;
    try {
      await apiFetch(`/api/expenses/${adjustTarget.id}/correct`, {
        method: 'POST',
        body: JSON.stringify({ deltaAmountTzs: Number(adjustDelta), reason: adjustReason }),
      });
      setAdjustTarget(null);
      setAdjustDelta('');
      setAdjustReason('');
      setNotice('Auditable adjustment posted. Original record remains preserved.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to post adjustment.');
    }
  };

  const handleReviewExpense = async (e: FormEvent) => {
    e.preventDefault();
    if (!reviewTarget) return;
    try {
      await apiFetch(`/api/expenses/${reviewTarget.id}/review`, {
        method: 'POST',
        body: JSON.stringify({ reviewStatus: reviewAction, reviewNote }),
      });
      setReviewTarget(null);
      setReviewNote('');
      setNotice(`Expense marked ${reviewAction}.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to review expense.');
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={
          mode === 'capital'
            ? 'Capital Management'
            : mode === 'record'
              ? 'Record Expenses'
              : 'Financial Records'
        }
        description="Auditable ledger in TZS with automatic cash balance, budget commitment, and receipt management."
      />

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
      {notice && <SuccessBanner message={notice} onDismiss={() => setNotice(null)} />}

      {summary && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <MetricCell accent label="Total Capital" value={formatTZS(summary.totalCapital)} hint={`${capitalEntries.length} contributions`} />
          <MetricCell label="Total Actual Expenses" value={formatTZS(summary.totalActualExpenses)} hint={`Utilization: ${formatNumber(summary.budgetUtilizationPercent, 1)}%`} alert={summary.budgetOverrunFlag} />
          <MetricCell label="Cash Balance" value={formatTZS(summary.cashBalance)} hint="Capital − Actual Expenses" alert={summary.cashBalance < 0} />
          <MetricCell
            label="Unallocated Funds"
            value={formatTZS(summary.unallocatedFunds)}
            hint={`Active Commitments: ${formatTZS(summary.remainingActiveBudgetCommitments)}`}
            alert={summary.unallocatedFunds < 0}
          />
        </div>
      )}

      {/* CAPITAL TAB */}
      {mode === 'capital' && (
        <div className="space-y-6">
          {user.role === 'admin' && (
            <form onSubmit={handleAddCapital} className="rounded-xl border border-[#E2E7E3] bg-white p-5 sm:p-6 space-y-4">
              <h2 className="font-display text-base font-bold text-[#13221C]">Add Capital Contribution</h2>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-medium text-[#34453E] mb-1">Amount (TZS)</label>
                  <input type="number" min="1" step="any" required value={capAmount} onChange={(e) => setCapAmount(e.target.value)} className={`${INPUT_CLS} font-mono`} />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#34453E] mb-1">Contribution Date</label>
                  <input type="date" required value={capDate} max={todayISOTZ()} onChange={(e) => setCapDate(e.target.value)} className={INPUT_CLS} />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#34453E] mb-1">Source</label>
                  <input value={capSource} onChange={(e) => setCapSource(e.target.value)} placeholder="Owner Equity / Bank Transfer" className={INPUT_CLS} />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#34453E] mb-1">Reference Number (Optional)</label>
                  <input value={capRef} onChange={(e) => setCapRef(e.target.value)} placeholder="TXN / Receipt Ref" className={`${INPUT_CLS} font-mono`} />
                </div>
                <div className="md:col-span-2">
                  <label className="block text-xs font-medium text-[#34453E] mb-1">Description</label>
                  <input required value={capDesc} onChange={(e) => setCapDesc(e.target.value)} placeholder="Purpose or tranche note" className={INPUT_CLS} />
                </div>
              </div>
              {capDate < todayISOTZ() && (
                <div>
                  <label className="block text-xs font-medium text-[#B42318] mb-1">Reason for Backdating (Required)</label>
                  <input required value={capBackdateReason} onChange={(e) => setCapBackdateReason(e.target.value)} className={INPUT_CLS} />
                </div>
              )}
              <div className="flex justify-end">
                <button type="submit" disabled={saving} className={BTN_PRIMARY}>
                  <Plus className="w-4 h-4" />
                  {saving ? 'Recording…' : 'Record Capital'}
                </button>
              </div>
            </form>
          )}

          <div className="rounded-xl border border-[#E2E7E3] bg-white overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-[#F6F8F6] text-xs text-[#54665E] border-b border-[#E2E7E3]">
                <tr>
                  <th className="text-left px-4 py-3 font-medium">Contribution Date</th>
                  <th className="text-left px-4 py-3 font-medium">Description</th>
                  <th className="text-left px-4 py-3 font-medium">Source / Ref</th>
                  <th className="text-left px-4 py-3 font-medium">Admin Account</th>
                  <th className="text-left px-4 py-3 font-medium">Recorded Timestamp</th>
                  <th className="text-right px-4 py-3 font-medium">Amount (TZS)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#ECEFED]">
                {capitalEntries.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-[#54665E]">
                      No capital contributions recorded yet.
                    </td>
                  </tr>
                ) : (
                  capitalEntries.map((c) => (
                    <tr key={c.id} className="hover:bg-[#FAFBF9]">
                      <td className="px-4 py-3 font-mono text-xs whitespace-nowrap">{formatDateTZ(c.contributionDate)}</td>
                      <td className="px-4 py-3 text-[#13221C]">
                        {c.description}
                        {c.isBackdated && (
                          <span className="block text-[11px] text-[#B42318]">Backdated: {c.backdateReason}</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-[#54665E]">
                        {[c.source, c.referenceNumber].filter(Boolean).join(' · ') || '—'}
                      </td>
                      <td className="px-4 py-3 text-xs text-[#13221C] font-medium whitespace-nowrap">
                        {c.recordedByName || 'Admin'}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-[#54665E] whitespace-nowrap">
                        {formatDateTimeTZ(c.createdAt, user.timeFormat)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold text-[#0E3B2E] tabular-nums whitespace-nowrap">
                        {formatTZS(c.amountTzs)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* RECORD EXPENSE FORM */}
      {mode === 'record' && user.role === 'admin' && (
        <div className="rounded-xl border border-[#DCE6DF] bg-[#F2F7F4] p-4 text-sm text-[#13221C]">
          <p className="font-semibold text-[#0E3B2E]">View-Only Mode for Administrator</p>
          <p className="text-xs text-[#54665E] mt-0.5">
            Admin&apos;s only financial write permission is adding new capital under Capital Management. Only the Business Manager can record expenses or create custom expense categories.
          </p>
        </div>
      )}

      {mode === 'record' && isManagerLocked && (
        <div className="rounded-xl border border-[#E6B86A] bg-[#FFF8E8] p-4 flex items-start gap-2.5 text-sm text-[#7A4F01]">
          <Lock className="w-4 h-4 mt-0.5 shrink-0" />
          <div>
            <p className="font-semibold">Read-Only Mode While Report Submission Is Pending</p>
            <p className="text-xs mt-0.5">
              Recording new expenses, adding custom expense categories, and posting adjustments are locked until all requested reports are submitted.
            </p>
          </div>
        </div>
      )}

      {mode === 'record' && user.role === 'manager' && !isManagerLocked && (
        <form onSubmit={handleRecordExpense} className="rounded-xl border border-[#E2E7E3] bg-white p-5 sm:p-6 space-y-4">
          <h2 className="font-display text-base font-bold text-[#13221C]">Log New Expense</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#34453E] mb-1">Expense Category</label>
              <select required value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className={INPUT_CLS}>
                {categories.map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[#34453E] mb-1">Amount (TZS)</label>
              <input type="number" min="1" step="any" required value={amount} onChange={(e) => setAmount(e.target.value)} className={`${INPUT_CLS} font-mono`} />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#34453E] mb-1">Payee / Recipient</label>
              <input required value={payee} onChange={(e) => setPayee(e.target.value)} placeholder="Vendor, worker, or supplier" className={INPUT_CLS} />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#34453E] mb-1">Related Task (Optional)</label>
              <select value={taskId} onChange={(e) => setTaskId(e.target.value)} className={INPUT_CLS}>
                <option value="">General / Non-task Expense</option>
                {tasks.map((t) => (
                  <option key={t.id} value={String(t.id)}>
                    {t.title}
                  </option>
                ))}
              </select>
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-[#34453E] mb-1">Description</label>
              <input required value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Clear operational purpose" className={INPUT_CLS} />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#34453E] mb-1">Receipt / Supporting File (PNG, JPG, PDF)</label>
              <input type="file" accept="image/png,image/jpeg,application/pdf" onChange={handleReceiptSelect} className="block w-full text-xs text-[#54665E] file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border-0 file:bg-[#EEF1EE] file:text-[#0E3B2E] file:font-medium hover:file:bg-[#E2E7E3]" />
              {receipt && <p className="mt-1 text-xs text-[#0E5A3D]">Attached: {receipt.fileName}</p>}
            </div>
            <div>
              <label className="block text-xs font-medium text-[#54665E] mb-1">Event Date (only if backdated)</label>
              <input type="date" max={todayISOTZ()} value={eventDate} onChange={(e) => setEventDate(e.target.value)} className={INPUT_CLS} />
            </div>
            {eventDate && eventDate < todayISOTZ() && (
              <div>
                <label className="block text-xs font-medium text-[#B42318] mb-1">Backdate Reason (Required)</label>
                <input required value={backdateReason} onChange={(e) => setBackdateReason(e.target.value)} className={INPUT_CLS} />
              </div>
            )}
          </div>

          <div className="pt-3 border-t border-[#ECEFED] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2 max-w-sm w-full">
              <input
                value={newCategoryName}
                onChange={(e) => setNewCategoryName(e.target.value)}
                placeholder="Add custom expense category…"
                className={`${INPUT_CLS} py-1.5 text-xs`}
              />
              <button type="button" onClick={() => void handleAddCategory()} className={`${BTN_SECONDARY} py-1.5 px-3 text-xs`}>
                Add
              </button>
            </div>
            <button type="submit" disabled={saving} className={BTN_PRIMARY}>
              <Receipt className="w-4 h-4" />
              {saving ? 'Saving…' : 'Record Expense'}
            </button>
          </div>
        </form>
      )}

      {/* FINANCIAL RECORDS TABLE & TASK BUDGETS */}
      {mode !== 'capital' && (
        <div className="space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative max-w-sm w-full">
              <Search className="w-4 h-4 text-[#7B8B83] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search category, payee, description…"
                className={`${INPUT_CLS} pl-9`}
              />
            </div>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-lg border border-[#CFD7D2] bg-white px-3 py-2 text-xs text-[#13221C]"
            >
              <option value="all">All Statuses</option>
              <option value="pending_review">Pending Review</option>
              <option value="approved">Approved</option>
              <option value="flagged">Flagged</option>
              <option value="disputed">Disputed</option>
              <option value="corrected">Corrected</option>
            </select>
          </div>

          {loading ? (
            <LoadingPanel />
          ) : expenses.length === 0 ? (
            <EmptyState title="No expenses recorded" description="Recorded expenses and receipts appear in this immutable financial ledger." />
          ) : (
            <div className="rounded-xl border border-[#E2E7E3] bg-white overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-[#F6F8F6] text-xs text-[#54665E] border-b border-[#E2E7E3]">
                  <tr>
                    <th className="text-left px-4 py-3 font-medium">Timestamp (EAT)</th>
                    <th className="text-left px-4 py-3 font-medium">Category & Details</th>
                    <th className="text-left px-4 py-3 font-medium">Payee / Task</th>
                    <th className="text-left px-4 py-3 font-medium">Review</th>
                    <th className="text-right px-4 py-3 font-medium">Amount (TZS)</th>
                    <th className="text-right px-4 py-3 font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#ECEFED]">
                  {expenses.map((e) => {
                    const isTaskCost = e.categoryName === SYSTEM_TASK_COST_CATEGORY;
                    const entryLabel =
                      e.entryType === 'reversal'
                        ? 'Cost Refund / Reversal'
                        : e.entryType === 'adjustment'
                          ? 'Cost Adjustment'
                          : 'Actual Expense';
                    return (
                      <tr key={e.id} className="hover:bg-[#FAFBF9]">
                        <td className="px-4 py-3 font-mono text-xs text-[#54665E] whitespace-nowrap">
                          {formatDateTimeTZ(e.createdAt, user.timeFormat)}
                          <span className="block text-[11px] text-[#7B8B83]">EXP-{e.id}</span>
                          {e.isBackdated && (
                            <span className="block text-[11px] text-[#B42318]">
                              Event: {formatDateTZ(e.eventDate)}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 min-w-[200px]">
                          <p className="font-medium text-[#13221C]">
                            {e.categoryName}{' '}
                            <span className="text-[11px] font-semibold text-[#0E5A3D]">
                              · {entryLabel}
                            </span>
                          </p>
                          <p className="text-xs text-[#34453E] font-medium">
                            {isTaskCost && e.taskCategory ? e.taskCategory : e.description}
                          </p>
                          {isTaskCost && e.taskTitle && e.taskCategory && e.taskTitle.toUpperCase() !== e.taskCategory.toUpperCase() && (
                            <p className="text-[11px] text-[#54665E]">Note: {e.taskTitle}</p>
                          )}
                          <p className="text-[11px] text-[#7B8B83] mt-0.5">
                            Recorded by: {e.recordedByName || 'Manager'}
                          </p>
                          {e.receipts.map((rc) => (
                            <button
                              key={rc.id}
                              type="button"
                              onClick={() => void openProtectedFile(`/api/receipts/${rc.id}`, rc.fileName)}
                              className="mt-1 inline-flex items-center gap-1 text-xs text-[#0E3B2E] font-medium hover:underline mr-2"
                            >
                              <Download className="w-3 h-3" /> {rc.fileName}
                            </button>
                          ))}
                        </td>
                        <td className="px-4 py-3 text-xs text-[#54665E]">
                          <span className="text-[#13221C] font-medium block">{e.payee}</span>
                          <span className="font-mono">
                            {e.taskId ? `TASK-${e.taskId}${e.taskTitle ? `: ${e.taskTitle}` : ''}` : 'General'}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-xs">
                          <span
                            className={
                              e.reviewStatus === 'approved'
                                ? 'text-[#0E5A3D] font-medium'
                                : e.reviewStatus === 'flagged' || e.reviewStatus === 'disputed'
                                  ? 'text-[#B42318] font-semibold'
                                  : 'text-[#54665E]'
                            }
                          >
                            {e.reviewStatus.replace(/_/g, ' ')}
                          </span>
                          {e.reviewNote && <span className="block text-[11px] text-[#54665E]">{e.reviewNote}</span>}
                        </td>
                        <td
                          className={`px-4 py-3 text-right font-mono font-semibold tabular-nums whitespace-nowrap ${
                            e.amountTzs < 0 ? 'text-[#0E5A3D]' : 'text-[#13221C]'
                          }`}
                        >
                          {formatTZS(e.amountTzs)}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                          {user.role === 'manager' && !isTaskCost && !isManagerLocked && (
                            <button
                              type="button"
                              onClick={() => {
                                setAdjustTarget(e);
                                setAdjustDelta('');
                                setAdjustReason('');
                              }}
                              className="text-xs font-medium text-[#54665E] hover:text-[#0E3B2E]"
                            >
                              Adjust
                            </button>
                          )}
                          {user.role === 'manager' && isTaskCost && (
                            <span className="text-[11px] text-[#7B8B83]">Edit in Tasks</span>
                          )}
                          {user.role === 'admin' && (
                            <button
                              type="button"
                              onClick={() => {
                                setReviewTarget(e);
                                setReviewAction('approved');
                                setReviewNote('');
                              }}
                              className="text-xs font-semibold text-[#0E3B2E] hover:underline"
                            >
                              Review
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {mode === 'ledger' && (
            <div className="rounded-xl border border-[#E2E7E3] bg-white p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-base font-bold text-[#13221C]">Capital Additions History</h2>
                <span className="text-xs text-[#54665E]">{capitalEntries.length} records</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-xs text-[#54665E] border-b border-[#E2E7E3]">
                    <tr>
                      <th className="text-left py-2 pr-4 font-medium">Date & Time (EAT)</th>
                      <th className="text-left py-2 px-3 font-medium">Description</th>
                      <th className="text-left py-2 px-3 font-medium">Admin Account</th>
                      <th className="text-right py-2 pl-3 font-medium">Amount (TZS)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#ECEFED]">
                    {capitalEntries.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="py-6 text-center text-[#54665E] text-xs">
                          No capital additions recorded yet.
                        </td>
                      </tr>
                    ) : (
                      capitalEntries.map((c) => (
                        <tr key={c.id}>
                          <td className="py-2.5 pr-4 font-mono text-xs text-[#54665E] whitespace-nowrap">
                            {formatDateTimeTZ(c.createdAt, user.timeFormat)}
                          </td>
                          <td className="py-2.5 px-3 text-[#13221C]">
                            {c.description}
                            {c.referenceNumber && (
                              <span className="ml-2 text-xs font-mono text-[#54665E]">({c.referenceNumber})</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-xs text-[#34453E] whitespace-nowrap">
                            {c.recordedByName || 'Admin'}
                          </td>
                          <td className="py-2.5 pl-3 text-right font-mono font-semibold text-[#0E3B2E] tabular-nums whitespace-nowrap">
                            {formatTZS(c.amountTzs)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {summary && mode === 'ledger' && (
            <div className="rounded-xl border border-[#E2E7E3] bg-white p-5 space-y-4">
              <h2 className="font-display text-base font-bold text-[#13221C]">Task Budget vs Actual Expenditure</h2>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-xs text-[#54665E] border-b border-[#E2E7E3]">
                    <tr>
                      <th className="text-left py-2 pr-4 font-medium">Task</th>
                      <th className="text-right py-2 px-3 font-medium">Allocated (TZS)</th>
                      <th className="text-right py-2 px-3 font-medium">Actual Spent (TZS)</th>
                      <th className="text-right py-2 pl-3 font-medium">Remaining (TZS)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#ECEFED]">
                    {summary.expensesByTask.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="py-6 text-center text-[#54665E] text-xs">
                          No task budgets or linked spending recorded yet.
                        </td>
                      </tr>
                    ) : (
                      summary.expensesByTask.map((tb) => (
                        <tr key={String(tb.taskId ?? 'general')}>
                          <td className="py-2.5 pr-4 font-medium text-[#13221C]">
                            {tb.taskId ? `TASK-${tb.taskId}: ` : ''}
                            {tb.taskTitle}
                            {tb.overrun && <span className="ml-2 text-xs text-[#B42318] font-semibold">Overrun</span>}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums">{formatTZS(tb.plannedBudget)}</td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums">{formatTZS(tb.actualSpent)}</td>
                          <td className={`py-2.5 pl-3 text-right font-mono font-semibold tabular-nums ${tb.remainingBudget < 0 ? 'text-[#B42318]' : 'text-[#0E3B2E]'}`}>
                            {formatTZS(tb.remainingBudget)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Auditable Expense Adjustment Modal */}
      <Modal
        open={Boolean(adjustTarget)}
        title="Post Auditable Adjustment"
        subtitle="Original record is preserved. Enter positive or negative TZS adjustment."
        onClose={() => setAdjustTarget(null)}
      >
        <form onSubmit={handlePostAdjustment} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-[#34453E] mb-1">
              Adjustment Amount (TZS, use negative to reverse)
            </label>
            <input type="number" step="any" required value={adjustDelta} onChange={(e) => setAdjustDelta(e.target.value)} className={`${INPUT_CLS} font-mono`} />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#34453E] mb-1">Correction Reason</label>
            <textarea rows={2} required value={adjustReason} onChange={(e) => setAdjustReason(e.target.value)} className={INPUT_CLS} />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setAdjustTarget(null)} className={BTN_SECONDARY}>Cancel</button>
            <button type="submit" className={BTN_PRIMARY}>Post Adjustment</button>
          </div>
        </form>
      </Modal>

      {/* Admin Expense Review Modal */}
      <Modal
        open={Boolean(reviewTarget)}
        title="Admin Expense Review"
        subtitle={reviewTarget ? `${reviewTarget.categoryName} · ${formatTZS(reviewTarget.amountTzs)}` : undefined}
        onClose={() => setReviewTarget(null)}
      >
        <form onSubmit={handleReviewExpense} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-[#34453E] mb-1">Review Decision</label>
            <select value={reviewAction} onChange={(e) => setReviewAction(e.target.value as 'approved' | 'flagged' | 'disputed')} className={INPUT_CLS}>
              <option value="approved">Approve Entry</option>
              <option value="flagged">Flag for Clarification</option>
              <option value="disputed">Dispute Entry</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#34453E] mb-1">Written Note</label>
            <textarea rows={3} value={reviewNote} onChange={(e) => setReviewNote(e.target.value)} className={INPUT_CLS} />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setReviewTarget(null)} className={BTN_SECONDARY}>Cancel</button>
            <button type="submit" className={BTN_PRIMARY}>Save Review</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
