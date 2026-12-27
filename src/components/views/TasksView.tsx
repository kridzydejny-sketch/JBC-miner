import { useEffect, useState, useCallback, type FormEvent } from 'react';
import { History, Lock, Pencil, Plus, RotateCcw, Search, TrendingUp } from 'lucide-react';
import { apiFetch, type ClientUser, type OperationalLockInfo } from '../../lib/api.ts';
import {
  calculateTaskProgress,
  DEFAULT_TASK_CATEGORIES,
  formatDateTimeTZ,
  formatDateTZ,
  formatNumber,
  formatTZS,
  generateTaskPerformanceReport,
  getMiningTaskSpec,
  MINING_TASK_CONFIG,
  TASK_STATUS_META,
  todayISOTZ,
  type TaskPerformanceReport,
  type TaskStatus,
} from '../../lib/shared.ts';
import {
  BTN_PRIMARY,
  BTN_SECONDARY,
  EmptyState,
  ErrorBanner,
  INPUT_CLS,
  LoadingPanel,
  Modal,
  PageHeader,
  SuccessBanner,
  TaskStatusInline,
} from '../ui.tsx';

export interface TaskItem {
  id: number;
  title: string;
  category: string;
  description: string;
  targetQuantity: number | null;
  measurementUnit: string;
  actualCompletedQuantity: number;
  useMilestoneMode: boolean;
  progressPercent: number;
  plannedBudgetTzs: number;
  actualSpentTzs: number;
  remainingBudgetTzs: number;
  deadline: string;
  status: TaskStatus;
  operationalNotes: string;
  assignedTeam: string;
  assignedAt: string;
  completedAt: string | null;
  reopenedCount: number;
  lastUpdatedAt: string;
  createdByName: string;
  performanceReport?: TaskPerformanceReport;
}

interface ProgressHistoryRow {
  id: number;
  previousQuantity: number | null;
  newQuantity: number | null;
  previousPercent: number;
  newPercent: number;
  previousStatus: string;
  newStatus: string;
  milestoneNote: string;
  action: string;
  isBackdated: boolean;
  eventDate: string | null;
  backdateReason: string | null;
  createdAt: string;
  updatedByName: string | null;
}

export function TasksView({
  user,
  mode,
  operationalLock,
}: {
  user: ClientUser;
  mode: 'assign' | 'pending' | 'completed';
  operationalLock?: OperationalLockInfo;
}) {
  const isManagerLocked = user.role === 'manager' && Boolean(operationalLock?.isLocked);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');

  // Create form state
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<string>(DEFAULT_TASK_CATEGORIES[0]);
  const [customCategory, setCustomCategory] = useState('');
  const [assignedTeam, setAssignedTeam] = useState('');
  const [useMilestone, setUseMilestone] = useState(false);
  const [targetQty, setTargetQty] = useState('');
  const [unit, setUnit] = useState('');
  const [budget, setBudget] = useState('');
  const [deadlineDate, setDeadlineDate] = useState(todayISOTZ());
  const [notes, setNotes] = useState('');
  const [creating, setCreating] = useState(false);
  const [availableCapital, setAvailableCapital] = useState<number | null>(null);

  // Progress update modal
  const [selectedTask, setSelectedTask] = useState<TaskItem | null>(null);
  const [updQty, setUpdQty] = useState('');
  const [updPercent, setUpdPercent] = useState('');
  const [updNote, setUpdNote] = useState('');
  const [updBackdate, setUpdBackdate] = useState('');
  const [updReason, setUpdReason] = useState('');
  const [updating, setUpdating] = useState(false);

  // History modal
  const [historyTask, setHistoryTask] = useState<TaskItem | null>(null);
  const [historyRows, setHistoryRows] = useState<ProgressHistoryRow[]>([]);

  // Reopen modal
  const [reopenTask, setReopenTask] = useState<TaskItem | null>(null);
  const [reopenReason, setReopenReason] = useState('');
  const [reopenPct, setReopenPct] = useState('75');

  // Edit Cost modal (Manager only — posts auditable difference adjustment)
  const [costTask, setCostTask] = useState<TaskItem | null>(null);
  const [newCostValue, setNewCostValue] = useState('');
  const [costReason, setCostReason] = useState('');
  const [savingCost, setSavingCost] = useState(false);

  // Edit Target modal (Manager only — immediately syncs with Gold Production)
  const [targetTask, setTargetTask] = useState<TaskItem | null>(null);
  const [newTargetValue, setNewTargetValue] = useState('');
  const [newTargetUnit, setNewTargetUnit] = useState('');
  const [targetReason, setTargetReason] = useState('');
  const [savingTarget, setSavingTarget] = useState(false);

  const selectedMiningSpec = category === '__custom__' ? null : getMiningTaskSpec(category);

  const handleCategoryChange = (nextCategory: string) => {
    setCategory(nextCategory);
    if (nextCategory === '__custom__') {
      setUnit('');
      return;
    }
    const spec = getMiningTaskSpec(nextCategory);
    if (!spec) {
      setUnit('');
    } else if (spec.requiresUnitChoice) {
      setUnit('');
    } else {
      setUnit(spec.defaultUnit);
    }
  };

  const loadTasks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (mode === 'completed') qs.set('status', 'completed');
      else if (mode === 'pending' && statusFilter !== 'all') qs.set('status', statusFilter);
      else if (mode === 'pending') qs.set('status', 'active');
      if (search.trim()) qs.set('search', search.trim());

      const [res, finRes] = await Promise.all([
        apiFetch<{ tasks: TaskItem[] }>(`/api/tasks?${qs.toString()}`),
        apiFetch<{ unallocatedFunds: number }>('/api/finance/summary'),
      ]);
      setTasks(res.tasks);
      setAvailableCapital(finRes.unallocatedFunds);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load tasks.');
    } finally {
      setLoading(false);
    }
  }, [mode, statusFilter, search]);

  useEffect(() => {
    void loadTasks();
  }, [loadTasks]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const chosenCat = category === '__custom__' ? customCategory.trim() : category;
    if (!chosenCat) {
      setError('Enter a custom task category.');
      return;
    }
    const spec = category === '__custom__' ? null : getMiningTaskSpec(category);
    const effectiveUnit = spec
      ? spec.requiresUnitChoice
        ? unit
        : spec.defaultUnit
      : unit.trim();
    if (!useMilestone && spec?.requiresUnitChoice && !effectiveUnit) {
      setError(`Select VIROBA or VINDOO for ${spec.taskType} before assigning this task.`);
      return;
    }
    const budgetNum = Number(budget || 0);
    setCreating(true);
    try {
      const res = await apiFetch<{
        availableCapitalAfter: number | null;
        taskCostExpenseId: number | null;
      }>('/api/tasks', {
        method: 'POST',
        body: JSON.stringify({
          title,
          category: chosenCat,
          isCustomCategory: category === '__custom__',
          assignedTeam,
          useMilestoneMode: useMilestone,
          targetQuantity: useMilestone ? null : Number(targetQty || 0),
          measurementUnit: useMilestone ? '' : effectiveUnit,
          plannedBudgetTzs: budgetNum,
          deadlineDate,
          operationalNotes: notes,
        }),
      });
      setTitle('');
      setCustomCategory('');
      setAssignedTeam('');
      setTargetQty('');
      setUnit(spec?.requiresUnitChoice ? '' : spec?.defaultUnit ?? '');
      setBudget('');
      setNotes('');
      setNotice(
        budgetNum > 0
          ? `Task "${chosenCat}" assigned. ${formatTZS(budgetNum)} recorded as Actual Expense (EXP-${res.taskCostExpenseId}) and deducted from available capital.`
          : `Task "${chosenCat}" created and assigned with automatic Tanzania timestamp.`,
      );
      await loadTasks();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create task.');
    } finally {
      setCreating(false);
    }
  };

  const openProgressModal = (t: TaskItem) => {
    setSelectedTask(t);
    setUpdQty(String(t.actualCompletedQuantity));
    setUpdPercent(String(t.progressPercent));
    setUpdNote('');
    setUpdBackdate('');
    setUpdReason('');
  };

  const handleSaveProgress = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedTask) return;
    setUpdating(true);
    setError(null);
    try {
      await apiFetch(`/api/tasks/${selectedTask.id}/progress`, {
        method: 'POST',
        body: JSON.stringify({
          actualCompletedQuantity: selectedTask.useMilestoneMode ? undefined : Number(updQty),
          milestonePercent: selectedTask.useMilestoneMode ? Number(updPercent) : undefined,
          milestoneNote: updNote,
          eventDate: updBackdate || undefined,
          backdateReason: updReason || undefined,
        }),
      });
      setSelectedTask(null);
      setNotice('Task progress updated and preserved in history.');
      await loadTasks();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update task progress.');
    } finally {
      setUpdating(false);
    }
  };

  const openHistory = async (t: TaskItem) => {
    setHistoryTask(t);
    setHistoryRows([]);
    try {
      const data = await apiFetch<{ progressHistory: ProgressHistoryRow[] }>(`/api/tasks/${t.id}`);
      setHistoryRows(data.progressHistory);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load history.');
    }
  };

  const handleReopen = async (e: FormEvent) => {
    e.preventDefault();
    if (!reopenTask) return;
    try {
      await apiFetch(`/api/tasks/${reopenTask.id}/reopen`, {
        method: 'POST',
        body: JSON.stringify({ reason: reopenReason, newPercent: Number(reopenPct) }),
      });
      setReopenTask(null);
      setReopenReason('');
      setNotice('Task reopened. Previous completion timestamp remains preserved in history.');
      await loadTasks();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reopen task.');
    }
  };

  const handleSaveTaskCost = async (e: FormEvent) => {
    e.preventDefault();
    if (!costTask) return;
    setSavingCost(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ adjustmentExpenseId: number; deltaTzs: number }>(
        `/api/tasks/${costTask.id}/cost`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            newCostTzs: Number(newCostValue),
            reason: costReason.trim(),
          }),
        },
      );
      const actionText =
        res.deltaTzs > 0
          ? `deducted an additional ${formatTZS(res.deltaTzs)}`
          : `refunded ${formatTZS(Math.abs(res.deltaTzs))}`;
      setNotice(
        `Task cost updated via auditable adjustment (EXP-${res.adjustmentExpenseId}): ${actionText}.`,
      );
      setCostTask(null);
      setCostReason('');
      await loadTasks();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update task cost.');
    } finally {
      setSavingCost(false);
    }
  };

  const handleSaveTaskTarget = async (e: FormEvent) => {
    e.preventDefault();
    if (!targetTask) return;
    const spec = getMiningTaskSpec(targetTask.category);
    const unitToSend = spec
      ? spec.requiresUnitChoice
        ? newTargetUnit
        : spec.defaultUnit
      : newTargetUnit.trim();
    if (spec?.requiresUnitChoice && !unitToSend) {
      setError(`Select VIROBA or VINDOO for ${spec.taskType}.`);
      return;
    }
    setSavingTarget(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/tasks/${targetTask.id}/target`, {
        method: 'PATCH',
        body: JSON.stringify({
          targetQuantity: Number(newTargetValue),
          measurementUnit: unitToSend,
          reason: targetReason.trim(),
        }),
      });
      setNotice(
        `Target updated for TASK-${targetTask.id} (${targetTask.category}) and synchronized with Gold Production.`,
      );
      setTargetTask(null);
      setTargetReason('');
      await loadTasks();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update task target.');
    } finally {
      setSavingTarget(false);
    }
  };

  const previewPct = selectedTask
    ? calculateTaskProgress(
        Number(updQty || 0),
        selectedTask.targetQuantity,
        selectedTask.useMilestoneMode,
        Number(updPercent || 0),
      )
    : 0;

  return (
    <div className="space-y-6">
      <PageHeader
        title={
          mode === 'assign'
            ? 'Assign Tasks'
            : mode === 'completed'
              ? 'Completed Tasks'
              : 'Pending & Active Tasks'
        }
        description="Automatic creation timestamps, target-to-actual progress calculation, and overdue priority tracking."
      />

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
      {notice && <SuccessBanner message={notice} onDismiss={() => setNotice(null)} />}

      {mode === 'assign' && user.role === 'admin' && (
        <div className="rounded-xl border border-[#DCE6DF] bg-[#F2F7F4] p-4 text-sm text-[#13221C]">
          <p className="font-semibold text-[#0E3B2E]">View-Only Mode for Administrator</p>
          <p className="text-xs text-[#54665E] mt-0.5">
            Only the Business Manager can create tasks, allocate task budgets, or update operational task progress. You can inspect all assigned tasks, budgets, and history below.
          </p>
        </div>
      )}

      {mode === 'assign' && isManagerLocked && (
        <div className="rounded-xl border border-[#E6B86A] bg-[#FFF8E8] p-4 flex items-start gap-2.5 text-sm text-[#7A4F01]">
          <Lock className="w-4 h-4 mt-0.5 shrink-0" />
          <div>
            <p className="font-semibold">Read-Only Mode While Report Submission Is Pending</p>
            <p className="text-xs mt-0.5">
              Task creation, progress updates, and task cost edits are locked until all requested reports are submitted.
            </p>
          </div>
        </div>
      )}

      {mode === 'assign' && user.role === 'manager' && !isManagerLocked && (
        <form onSubmit={handleCreate} className="rounded-xl border border-[#E2E7E3] bg-white p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-base font-bold text-[#13221C]">Create & Assign Operational Task</h2>
            <span className="text-xs text-[#54665E]">
              {availableCapital !== null
                ? `Available Capital: ${formatTZS(Math.max(0, availableCapital))}`
                : 'Creation & assignment timestamps set automatically'}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#34453E] mb-1">
                Task Title <span className="text-[#54665E] font-normal">(Optional — defaults to Category)</span>
              </label>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Leave blank to use Task Category"
                className={INPUT_CLS}
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#34453E] mb-1">Task Category</label>
              <select
                value={category}
                onChange={(e) => handleCategoryChange(e.target.value)}
                className={INPUT_CLS}
              >
                {DEFAULT_TASK_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {MINING_TASK_CONFIG[c]?.label ?? c}
                  </option>
                ))}
                <option value="__custom__">+ Custom Category…</option>
              </select>
            </div>

            {category === '__custom__' && (
              <div>
                <label className="block text-xs font-medium text-[#34453E] mb-1">Custom Category Name</label>
                <input
                  required
                  value={customCategory}
                  onChange={(e) => setCustomCategory(e.target.value)}
                  placeholder="Enter custom category"
                  className={INPUT_CLS}
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-[#34453E] mb-1">Assigned Workers / Team</label>
              <input
                required
                value={assignedTeam}
                onChange={(e) => setAssignedTeam(e.target.value)}
                placeholder="e.g. Crushing Team A (6 workers)"
                className={INPUT_CLS}
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#34453E] mb-1">
                Task Cost (TZS) — Recorded as Actual Expense
              </label>
              <input
                type="number"
                min="0"
                step="any"
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
                placeholder="e.g. 2500000"
                className={`${INPUT_CLS} font-mono`}
              />
              {availableCapital !== null && Number(budget || 0) > availableCapital && (
                <p className="mt-1 text-[11px] font-medium text-[#B42318]">
                  Exceeds available capital ({formatTZS(Math.max(0, availableCapital))}).
                </p>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-[#34453E] mb-1">Deadline</label>
              <input
                type="date"
                required
                value={deadlineDate}
                onChange={(e) => setDeadlineDate(e.target.value)}
                className={INPUT_CLS}
              />
            </div>
          </div>

          <div className="pt-1 flex items-center gap-3 flex-wrap">
            <label className="inline-flex items-center gap-2 text-xs font-medium text-[#34453E] cursor-pointer">
              <input
                type="checkbox"
                checked={useMilestone}
                onChange={(e) => setUseMilestone(e.target.checked)}
                className="rounded border-[#CFD7D2] accent-[#0E3B2E]"
              />
              Use milestone percentage mode (no measurable quantity)
            </label>
          </div>

          {!useMilestone && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 max-w-md">
              <div>
                <label className="block text-xs font-medium text-[#34453E] mb-1">Measurement Unit</label>
                {selectedMiningSpec?.requiresUnitChoice ? (
                  <select
                    required
                    value={unit}
                    onChange={(e) => setUnit(e.target.value)}
                    className={INPUT_CLS}
                  >
                    <option value="">Select unit (required)…</option>
                    {selectedMiningSpec.allowedUnits.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                ) : selectedMiningSpec ? (
                  <input
                    readOnly
                    value={selectedMiningSpec.defaultUnit === 'GRAMS' ? 'GRAMS (g)' : selectedMiningSpec.defaultUnit}
                    className={`${INPUT_CLS} bg-[#F6F8F6] text-[#0E3B2E] font-semibold`}
                  />
                ) : (
                  <input
                    required={!useMilestone}
                    value={unit}
                    onChange={(e) => setUnit(e.target.value)}
                    placeholder="tonnes, sacks, loads"
                    className={INPUT_CLS}
                  />
                )}
              </div>
              <div>
                <label className="block text-xs font-medium text-[#34453E] mb-1">Target Quantity</label>
                <input
                  type="number"
                  min="0.001"
                  step="any"
                  required={!useMilestone}
                  disabled={Boolean(selectedMiningSpec?.requiresUnitChoice && !unit)}
                  value={targetQty}
                  onChange={(e) => setTargetQty(e.target.value)}
                  placeholder={selectedMiningSpec?.requiresUnitChoice && !unit ? 'Select unit first' : 'e.g. 100'}
                  className={`${INPUT_CLS} font-mono`}
                />
              </div>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-[#34453E] mb-1">Operational Notes (Optional)</label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Equipment, safety instructions, or shift notes"
              className={INPUT_CLS}
            />
          </div>

          <div className="flex justify-end">
            <button type="submit" disabled={creating} className={BTN_PRIMARY}>
              <Plus className="w-4 h-4" />
              {creating ? 'Assigning Task…' : 'Assign Task'}
            </button>
          </div>
        </form>
      )}

      {/* Search & Filters */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative max-w-sm w-full">
          <Search className="w-4 h-4 text-[#7B8B83] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search task title, category, or team…"
            className={`${INPUT_CLS} pl-9`}
          />
        </div>
        {mode === 'pending' && (
          <div className="inline-flex items-center gap-1 p-1 bg-[#E8ECE9] rounded-lg overflow-x-auto">
            {[
              { id: 'all', label: 'All Active' },
              { id: 'overdue', label: '⚠️ Overdue' },
              { id: 'pending', label: '⏳ Pending' },
              { id: 'in_progress', label: '🚧 In Progress' },
              { id: 'almost_completed', label: '😊 Almost Done' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  statusFilter === tab.id ? 'bg-white text-[#0E3B2E] shadow-xs' : 'text-[#54665E]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Tasks List */}
      {loading ? (
        <LoadingPanel />
      ) : tasks.length === 0 ? (
        <EmptyState
          title={mode === 'completed' ? 'No completed tasks yet' : 'No matching tasks found'}
          description="Tasks assigned in JBC Miner appear here with real-time progress calculations and immutable audit history."
        />
      ) : (
        <div className="grid grid-cols-1 gap-3.5">
          {tasks.map((t) => {
            const meta = TASK_STATUS_META[t.status] ?? TASK_STATUS_META.pending;
            const overrun = t.plannedBudgetTzs > 0 && t.actualSpentTzs > t.plannedBudgetTzs;
            return (
              <div
                key={t.id}
                className="rounded-xl border border-[#E2E7E3] bg-white p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
              >
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <h3 className="font-display text-base font-bold text-[#13221C]">{t.category}</h3>
                    {t.title && t.title.toUpperCase() !== t.category.toUpperCase() && (
                      <span className="text-xs text-[#54665E]">· {t.title}</span>
                    )}
                    <TaskStatusInline status={t.status} />
                  </div>

                  <p className="text-xs text-[#54665E]">
                    Team: <span className="text-[#13221C] font-medium">{t.assignedTeam}</span> ·
                    Assigned {formatDateTimeTZ(t.assignedAt, user.timeFormat)} · Deadline{' '}
                    <span className={t.status === 'overdue' ? 'text-[#B42318] font-semibold' : 'text-[#13221C]'}>
                      {formatDateTZ(t.deadline)}
                    </span>{' '}
                    · Updated {formatDateTimeTZ(t.lastUpdatedAt, user.timeFormat)}
                  </p>

                  <div className="flex items-center gap-3 max-w-xl">
                    <div className="flex-1 h-2.5 rounded-full bg-[#ECEFED] overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${meta.barClass}`}
                        style={{ width: `${Math.min(100, t.progressPercent)}%` }}
                      />
                    </div>
                    <span className="font-mono text-xs font-semibold tabular-nums w-12 text-right">
                      {formatNumber(t.progressPercent, 1)}%
                    </span>
                    <span className="text-xs font-mono text-[#54665E] whitespace-nowrap">
                      {t.useMilestoneMode
                        ? 'Milestone'
                        : `${formatNumber(t.actualCompletedQuantity, 1)} / ${formatNumber(t.targetQuantity ?? 0, 1)} ${t.measurementUnit}`}
                    </span>
                  </div>

                  <p className="text-xs font-mono text-[#54665E] tabular-nums">
                    Task Cost: {formatTZS(t.plannedBudgetTzs)} · Total Recorded Expenses:{' '}
                    {formatTZS(t.actualSpentTzs)}
                    {overrun && <span className="text-[#B42318] font-semibold"> (Over Task Cost)</span>}
                    {t.completedAt && ` · Completed ${formatDateTimeTZ(t.completedAt, user.timeFormat)}`}
                    {t.reopenedCount > 0 && ` · Reopened ${t.reopenedCount}×`}
                  </p>

                  {(() => {
                    const pr = t.performanceReport ?? generateTaskPerformanceReport(t);
                    const badgeCls =
                      pr.targetStatus === 'exceeded'
                        ? 'text-[#0E5A3D] bg-[#E9F5EF]'
                        : pr.targetStatus === 'achieved'
                          ? 'text-[#0E5A3D] bg-[#E9F5EF]'
                          : pr.targetStatus === 'no_target'
                            ? 'text-[#54665E] bg-[#EEF1EF]'
                            : 'text-[#8B6510] bg-[#FBF4E0]';
                    return (
                      <div className="rounded-lg border border-[#DCE6DF] bg-[#F7FAF8] p-3 text-xs space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-[#0E3B2E]">
                            Target Achievement Report — TASK-{t.id}
                          </span>
                          <span className={`px-2 py-0.5 rounded font-medium ${badgeCls}`}>
                            {pr.targetStatusLabel}
                            {pr.achievementPercent !== null ? ` · ${formatNumber(pr.achievementPercent, 1)}%` : ''}
                          </span>
                        </div>
                        {pr.targetQuantity !== null && (
                          <p className="font-mono text-[11px] text-[#54665E] tabular-nums">
                            Target: {formatNumber(pr.targetQuantity, 3)} {pr.unitDisplay} · Achieved:{' '}
                            {formatNumber(pr.actualAchievedQuantity, 3)} {pr.unitDisplay} ·{' '}
                            {pr.exceededQuantity > 0
                              ? `Exceeded by: ${formatNumber(pr.exceededQuantity, 3)} ${pr.unitDisplay}`
                              : `Remaining: ${formatNumber(pr.remainingQuantity ?? 0, 3)} ${pr.unitDisplay}`}
                          </p>
                        )}
                        <p className="text-[#13221C] leading-relaxed">{pr.writtenReport}</p>
                      </div>
                    );
                  })()}
                </div>

                <div className="flex items-center gap-2 shrink-0 flex-wrap">
                  {user.role === 'manager' && !isManagerLocked && (
                    <>
                      {t.status !== 'completed' ? (
                        <button
                          type="button"
                          onClick={() => openProgressModal(t)}
                          className={`${BTN_PRIMARY} py-1.5 px-3 text-xs`}
                        >
                          <TrendingUp className="w-3.5 h-3.5" />
                          Update Progress
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setReopenTask(t);
                            setReopenReason('');
                            setReopenPct('75');
                          }}
                          className={`${BTN_SECONDARY} py-1.5 px-3 text-xs`}
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          Reopen
                        </button>
                      )}
                      {!t.useMilestoneMode && (
                        <button
                          type="button"
                          onClick={() => {
                            setTargetTask(t);
                            setNewTargetValue(t.targetQuantity !== null ? String(t.targetQuantity) : '');
                            setNewTargetUnit(t.measurementUnit || '');
                            setTargetReason('');
                          }}
                          className={`${BTN_SECONDARY} py-1.5 px-3 text-xs`}
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          Edit Target
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setCostTask(t);
                          setNewCostValue(String(t.plannedBudgetTzs));
                          setCostReason('');
                        }}
                        className={`${BTN_SECONDARY} py-1.5 px-3 text-xs`}
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        Edit Cost
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => void openHistory(t)}
                    className={`${BTN_SECONDARY} py-1.5 px-3 text-xs`}
                  >
                    <History className="w-3.5 h-3.5" />
                    History
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Update Progress Modal */}
      <Modal
        open={Boolean(selectedTask)}
        title="Update Task Progress"
        subtitle={selectedTask ? `${selectedTask.title} · Assigned to ${selectedTask.assignedTeam}` : undefined}
        onClose={() => setSelectedTask(null)}
      >
        {selectedTask && (
          <form onSubmit={handleSaveProgress} className="space-y-4">
            {selectedTask.useMilestoneMode ? (
              <div>
                <label className="block text-xs font-medium text-[#34453E] mb-1">
                  Confirmed Milestone Completion (%)
                </label>
                <input
                  type="number"
                  min="0"
                  max="100"
                  step="1"
                  required
                  value={updPercent}
                  onChange={(e) => setUpdPercent(e.target.value)}
                  className={`${INPUT_CLS} font-mono`}
                />
              </div>
            ) : (
              <div>
                <label className="block text-xs font-medium text-[#34453E] mb-1">
                  Actual Completed Quantity (Target: {formatNumber(selectedTask.targetQuantity ?? 0, 2)}{' '}
                  {selectedTask.measurementUnit})
                </label>
                <input
                  type="number"
                  min="0"
                  step="any"
                  required
                  value={updQty}
                  onChange={(e) => setUpdQty(e.target.value)}
                  className={`${INPUT_CLS} font-mono`}
                />
              </div>
            )}

            <div className="rounded-lg bg-[#F2F7F4] border border-[#DCE6DF] p-3 text-xs flex items-center justify-between">
              <span className="text-[#54665E]">Automatically Calculated Progress</span>
              <span className="font-mono font-bold text-[#0E3B2E] text-sm">
                {previewPct}% {previewPct >= 100 ? '🎉 (Will mark Completed)' : ''}
              </span>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#34453E] mb-1">Progress / Milestone Note</label>
              <textarea
                rows={2}
                value={updNote}
                onChange={(e) => setUpdNote(e.target.value)}
                placeholder="Shift notes, equipment performance, or volume confirmation"
                className={INPUT_CLS}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-[#ECEFED]">
              <div>
                <label className="block text-xs font-medium text-[#54665E] mb-1">
                  Actual Event Date (only if backdated)
                </label>
                <input
                  type="date"
                  max={todayISOTZ()}
                  value={updBackdate}
                  onChange={(e) => setUpdBackdate(e.target.value)}
                  className={INPUT_CLS}
                />
              </div>
              {updBackdate && updBackdate < todayISOTZ() && (
                <div>
                  <label className="block text-xs font-medium text-[#B42318] mb-1">
                    Reason for Backdating (Required)
                  </label>
                  <input
                    required
                    value={updReason}
                    onChange={(e) => setUpdReason(e.target.value)}
                    placeholder="Why entry is recorded retroactively"
                    className={INPUT_CLS}
                  />
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setSelectedTask(null)} className={BTN_SECONDARY}>
                Cancel
              </button>
              <button type="submit" disabled={updating} className={BTN_PRIMARY}>
                {updating ? 'Saving…' : 'Save Progress Update'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Progress History Modal */}
      <Modal
        open={Boolean(historyTask)}
        title="Task Progress History"
        subtitle={historyTask ? `${historyTask.title} · Immutable timestamped audit trail` : undefined}
        onClose={() => setHistoryTask(null)}
        wide
      >
        {historyRows.length === 0 ? (
          <p className="text-sm text-[#54665E] py-4">Loading history…</p>
        ) : (
          <div className="divide-y divide-[#ECEFED]">
            {historyRows.map((h) => (
              <div key={h.id} className="py-3 space-y-1 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#13221C] capitalize">
                    {h.action.replace(/_/g, ' ')} · {h.previousPercent}% → {h.newPercent}%
                  </span>
                  <span className="font-mono text-[#54665E]">
                    {formatDateTimeTZ(h.createdAt, user.timeFormat)}
                  </span>
                </div>
                {h.milestoneNote && <p className="text-[#34453E]">{h.milestoneNote}</p>}
                <p className="text-[#54665E]">
                  By {h.updatedByName || 'Staff'}
                  {h.newQuantity !== null && ` · Qty: ${h.previousQuantity ?? 0} → ${h.newQuantity}`}
                  {h.isBackdated && ` · Backdated event (${formatDateTZ(h.eventDate)}): ${h.backdateReason}`}
                </p>
              </div>
            ))}
          </div>
        )}
      </Modal>

      {/* Reopen Modal */}
      <Modal
        open={Boolean(reopenTask)}
        title="Reopen Completed Task"
        subtitle="Prior completion timestamp will remain preserved in history."
        onClose={() => setReopenTask(null)}
      >
        <form onSubmit={handleReopen} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-[#34453E] mb-1">Reset Progress (%)</label>
            <input
              type="number"
              min="0"
              max="99"
              required
              value={reopenPct}
              onChange={(e) => setReopenPct(e.target.value)}
              className={`${INPUT_CLS} font-mono`}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#34453E] mb-1">Reason for Reopening</label>
            <textarea
              rows={2}
              required
              value={reopenReason}
              onChange={(e) => setReopenReason(e.target.value)}
              className={INPUT_CLS}
            />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setReopenTask(null)} className={BTN_SECONDARY}>
              Cancel
            </button>
            <button type="submit" className={BTN_PRIMARY}>
              Confirm Reopen
            </button>
          </div>
        </form>
      </Modal>

      {/* Edit Task Cost Modal (Auditable difference adjustment) */}
      <Modal
        open={Boolean(costTask)}
        title="Edit Task Cost"
        subtitle={
          costTask
            ? `TASK-${costTask.id}: ${costTask.title} · Only the difference will be deducted or refunded.`
            : undefined
        }
        onClose={() => setCostTask(null)}
      >
        {costTask && (
          <form onSubmit={handleSaveTaskCost} className="space-y-4">
            <div className="rounded-lg bg-[#F6F8F6] border border-[#E2E7E3] p-3 text-xs space-y-1">
              <p className="text-[#54665E]">
                Current Recorded Cost:{' '}
                <span className="font-mono font-bold text-[#13221C]">
                  {formatTZS(costTask.plannedBudgetTzs)}
                </span>
              </p>
              {availableCapital !== null && (
                <p className="text-[#54665E]">
                  Available Capital:{' '}
                  <span className="font-mono font-semibold text-[#0E3B2E]">
                    {formatTZS(Math.max(0, availableCapital))}
                  </span>
                </p>
              )}
            </div>
            <div>
              <label className="block text-xs font-medium text-[#34453E] mb-1">
                New Task Cost (TZS)
              </label>
              <input
                type="number"
                min="0"
                step="any"
                required
                value={newCostValue}
                onChange={(e) => setNewCostValue(e.target.value)}
                className={`${INPUT_CLS} font-mono`}
              />
              {Number.isFinite(Number(newCostValue)) && newCostValue !== '' && (
                <p className="mt-1 text-xs font-mono">
                  {(() => {
                    const diff = Number(newCostValue) - costTask.plannedBudgetTzs;
                    if (Math.abs(diff) < 0.01) return <span className="text-[#54665E]">No change</span>;
                    if (diff > 0)
                      return (
                        <span className="text-[#B42318]">
                          Additional deduction: {formatTZS(diff)}
                        </span>
                      );
                    return (
                      <span className="text-[#0E5A3D]">
                        Refund to capital: {formatTZS(Math.abs(diff))}
                      </span>
                    );
                  })()}
                </p>
              )}
            </div>
            <div>
              <label className="block text-xs font-medium text-[#34453E] mb-1">
                Reason for Cost Change (Required)
              </label>
              <textarea
                rows={2}
                required
                minLength={3}
                value={costReason}
                onChange={(e) => setCostReason(e.target.value)}
                placeholder="e.g. Updated labour quotation or reduced transport scope"
                className={INPUT_CLS}
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setCostTask(null)} className={BTN_SECONDARY}>
                Cancel
              </button>
              <button type="submit" disabled={savingCost} className={BTN_PRIMARY}>
                {savingCost ? 'Saving…' : 'Post Cost Adjustment'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Edit Task Target Modal (Immediately syncs with Gold Production) */}
      <Modal
        open={Boolean(targetTask)}
        title="Edit Task Target"
        subtitle={
          targetTask
            ? `TASK-${targetTask.id}: ${targetTask.category} · Updates Gold Production automatically.`
            : undefined
        }
        onClose={() => setTargetTask(null)}
      >
        {targetTask && (() => {
          const spec = getMiningTaskSpec(targetTask.category);
          return (
            <form onSubmit={handleSaveTaskTarget} className="space-y-4">
              <div className="rounded-lg bg-[#F2F7F4] border border-[#DCE6DF] p-3 text-xs space-y-1">
                <p className="text-[#54665E]">
                  Current Target:{' '}
                  <span className="font-mono font-bold text-[#13221C]">
                    {formatNumber(targetTask.targetQuantity ?? 0, 3)} {targetTask.measurementUnit}
                  </span>
                </p>
                <p className="text-[#54665E]">
                  Actual Completed:{' '}
                  <span className="font-mono font-semibold text-[#0E3B2E]">
                    {formatNumber(targetTask.actualCompletedQuantity, 3)} {targetTask.measurementUnit}
                  </span>
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#34453E] mb-1">
                    Measurement Unit
                  </label>
                  {spec?.requiresUnitChoice ? (
                    <select
                      required
                      value={newTargetUnit}
                      onChange={(e) => setNewTargetUnit(e.target.value)}
                      className={INPUT_CLS}
                    >
                      <option value="">Select unit…</option>
                      {spec.allowedUnits.map((u) => (
                        <option key={u} value={u}>
                          {u}
                        </option>
                      ))}
                    </select>
                  ) : spec ? (
                    <input
                      readOnly
                      value={spec.defaultUnit === 'GRAMS' ? 'GRAMS (g)' : spec.defaultUnit}
                      className={`${INPUT_CLS} bg-[#F6F8F6] text-[#0E3B2E] font-semibold`}
                    />
                  ) : (
                    <input
                      required
                      value={newTargetUnit}
                      onChange={(e) => setNewTargetUnit(e.target.value)}
                      className={INPUT_CLS}
                    />
                  )}
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#34453E] mb-1">
                    New Target Quantity
                  </label>
                  <input
                    type="number"
                    min="0.001"
                    step="any"
                    required
                    value={newTargetValue}
                    onChange={(e) => setNewTargetValue(e.target.value)}
                    className={`${INPUT_CLS} font-mono`}
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#34453E] mb-1">
                  Reason for Target Change (Required)
                </label>
                <textarea
                  rows={2}
                  required
                  minLength={3}
                  value={targetReason}
                  onChange={(e) => setTargetReason(e.target.value)}
                  placeholder="e.g. Updated daily site production target"
                  className={INPUT_CLS}
                />
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setTargetTask(null)} className={BTN_SECONDARY}>
                  Cancel
                </button>
                <button type="submit" disabled={savingTarget} className={BTN_PRIMARY}>
                  {savingTarget ? 'Saving…' : 'Update Target'}
                </button>
              </div>
            </form>
          );
        })()}
      </Modal>
    </div>
  );
}
