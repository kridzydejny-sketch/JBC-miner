import { useEffect, useState, useCallback, type FormEvent } from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
  AreaChart,
  Area,
} from 'recharts';
import { AlertTriangle, ArrowRight, FileBarChart2, Lock, RefreshCw, RotateCcw, ShieldAlert, Unlock } from 'lucide-react';
import {
  apiFetch,
  type ClientUser,
  type LockEventItem,
  type OperationalLockInfo,
  type ReportRequestItem,
} from '../../lib/api.ts';
import {
  formatDateTimeTZ,
  formatDateTZ,
  formatNumber,
  formatTZS,
  REPORT_REQUEST_STATUS_LABEL,
  REPORT_TYPE_LABEL,
  TASK_STATUS_META,
  todayISOTZ,
  type ReportRequestStatus,
  type ReportType,
  type TaskStatus,
} from '../../lib/shared.ts';
import {
  BTN_PRIMARY,
  BTN_SECONDARY,
  ErrorBanner,
  INPUT_CLS,
  LoadingPanel,
  MetricCell,
  Modal,
  PageHeader,
  SuccessBanner,
  TaskStatusInline,
} from '../ui.tsx';

interface DashboardData {
  financial: {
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
    dailySummary: Array<{ date: string; expenses: number }>;
  };
  taskStats: {
    total: number;
    active: number;
    completed: number;
    almostCompleted: number;
    inProgress: number;
    pending: number;
    overdue: number;
    overallProgress: number;
  };
  goldSummary: {
    entriesCount: number;
    totalOreMinedKg: number;
    totalOreProcessedKg: number;
    totalRecoveredGoldGrams: number;
    totalGrossDoreGrams: number;
    totalFineGoldGrams: number;
    totalTargetGoldGrams: number;
    targetAchievementPercent: number;
  };
  reportStats: {
    total: number;
    awaitingReview: number;
    approved: number;
    correctionRequired: number;
    draft: number;
  };
  recentTasks: Array<{
    id: number;
    title: string;
    assignedTeam: string;
    assignedAt: string;
    deadline: string;
    lastUpdatedAt: string;
    progressPercent: number;
    status: TaskStatus;
  }>;
  recentActivity: Array<{
    id: number;
    actorEmail: string | null;
    summary: string;
    isBackdated: boolean;
    createdAt: string;
  }>;
  operationalLock?: OperationalLockInfo;
}

function defaultWeekStart(): string {
  const [y, m, day] = todayISOTZ().split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1, day));
  d.setUTCDate(d.getUTCDate() - 6);
  return d.toISOString().slice(0, 10);
}

export function DashboardView({
  user,
  onNavigate,
  onLockChange,
}: {
  user: ClientUser;
  onNavigate: (view: string) => void;
  operationalLock?: OperationalLockInfo;
  onLockChange?: (lock: OperationalLockInfo) => void;
}) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [requests, setRequests] = useState<ReportRequestItem[]>([]);
  const [lockEvents, setLockEvents] = useState<LockEventItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  // Admin: Request Report modal
  const [reqModalOpen, setReqModalOpen] = useState(false);
  const [reqType, setReqType] = useState<ReportType>('weekly');
  const [reqStart, setReqStart] = useState(defaultWeekStart());
  const [reqEnd, setReqEnd] = useState(todayISOTZ());
  const [reqInstructions, setReqInstructions] = useState('');
  const [submittingReq, setSubmittingReq] = useState(false);

  // Admin: Request Revision modal
  const [revTarget, setRevTarget] = useState<ReportRequestItem | null>(null);
  const [revInstructions, setRevInstructions] = useState('');

  // Admin: Reset System Data modal
  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [resetPreviewLoading, setResetPreviewLoading] = useState(false);
  const [resetPreview, setResetPreview] = useState<{
    toDelete: Record<string, number>;
    totalToDelete: number;
    preserved: {
      users: number;
      userProfiles: number;
      managerSignatures: number;
      expenseCategories: number;
    };
    requiredPhrase: string;
  } | null>(null);
  const [resetPhrase, setResetPhrase] = useState('');
  const [resetAcknowledged, setResetAcknowledged] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (startDate && endDate) {
        params.set('startDate', startDate);
        params.set('endDate', endDate);
      }
      const [res, rrRes] = await Promise.all([
        apiFetch<DashboardData>(`/api/dashboard?${params.toString()}`),
        apiFetch<{
          requests: ReportRequestItem[];
          lockStatus: OperationalLockInfo;
          lockEvents: LockEventItem[];
        }>('/api/report-requests'),
      ]);
      setData(res);
      setRequests(rrRes.requests);
      setLockEvents(rrRes.lockEvents);
      if (onLockChange && rrRes.lockStatus) onLockChange(rrRes.lockStatus);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load dashboard.');
    } finally {
      setLoading(false);
    }
  }, [startDate, endDate, onLockChange]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRequestReport = async (e: FormEvent) => {
    e.preventDefault();
    setSubmittingReq(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetch('/api/report-requests', {
        method: 'POST',
        body: JSON.stringify({
          reportType: reqType,
          periodStart: reqStart,
          periodEnd: reqEnd,
          instructions: reqInstructions.trim(),
        }),
      });
      setReqModalOpen(false);
      setReqInstructions('');
      setNotice(
        'Report requested from Business Manager. Manager has been notified and operational lock is now active until submission.',
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit report request.');
    } finally {
      setSubmittingReq(false);
    }
  };

  const handleRequestRevision = async (e: FormEvent) => {
    e.preventDefault();
    if (!revTarget) return;
    setSubmittingReq(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/report-requests/${revTarget.id}/request-revision`, {
        method: 'POST',
        body: JSON.stringify({ instructions: revInstructions.trim() }),
      });
      setRevTarget(null);
      setRevInstructions('');
      setNotice('Revision requested. Manager has been notified and operational lock reactivated.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to request revision.');
    } finally {
      setSubmittingReq(false);
    }
  };

  const openResetModal = async () => {
    setResetModalOpen(true);
    setResetPhrase('');
    setResetAcknowledged(false);
    setResetError(null);
    setResetPreview(null);
    setResetPreviewLoading(true);
    try {
      const preview = await apiFetch<{
        toDelete: Record<string, number>;
        totalToDelete: number;
        preserved: {
          users: number;
          userProfiles: number;
          managerSignatures: number;
          expenseCategories: number;
        };
        requiredPhrase: string;
      }>('/api/admin/system-reset/preview');
      setResetPreview(preview);
    } catch (err) {
      setResetError(err instanceof Error ? err.message : 'Unable to load reset preview.');
    } finally {
      setResetPreviewLoading(false);
    }
  };

  const closeResetModal = () => {
    if (resetting) return;
    setResetModalOpen(false);
    setResetPhrase('');
    setResetAcknowledged(false);
    setResetError(null);
  };

  const handleConfirmReset = async (e: FormEvent) => {
    e.preventDefault();
    if (resetPhrase !== 'RESET JBC MINER' || !resetAcknowledged) return;
    setResetting(true);
    setResetError(null);
    try {
      const result = await apiFetch<{
        ok: boolean;
        totalDeleted: number;
        resetAt: string;
      }>('/api/admin/system-reset', {
        method: 'POST',
        body: JSON.stringify({
          confirmation: resetPhrase,
          acknowledged: resetAcknowledged,
        }),
      });
      setResetModalOpen(false);
      setResetPhrase('');
      setResetAcknowledged(false);
      setNotice(
        `System operational data has been reset (${result.totalDeleted} record${result.totalDeleted === 1 ? '' : 's'} cleared). User accounts, authentication, roles, signatures, and system settings were preserved.`,
      );
      await load();
    } catch (err) {
      setResetError(err instanceof Error ? err.message : 'System reset failed. All data was kept intact.');
    } finally {
      setResetting(false);
    }
  };

  if (loading) return <LoadingPanel />;
  if (error) return <ErrorBanner message={error} />;
  if (!data) return null;

  const { financial: fin, taskStats, goldSummary, reportStats } = data;

  return (
    <div className="space-y-6">
      <PageHeader
        title={user.role === 'admin' ? 'Executive Overview' : 'Operations Dashboard'}
        description="Real-time capital, task performance, expenditure, and gold production from Tunguli, Handeni."
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              aria-label="Filter start date"
              className="rounded-lg border border-[#CFD7D2] bg-white px-2.5 py-1.5 text-xs text-[#13221C]"
            />
            <span className="text-xs text-[#54665E]">to</span>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              aria-label="Filter end date"
              className="rounded-lg border border-[#CFD7D2] bg-white px-2.5 py-1.5 text-xs text-[#13221C]"
            />
            {(startDate || endDate) && (
              <button
                type="button"
                onClick={() => {
                  setStartDate('');
                  setEndDate('');
                }}
                className="text-xs text-[#0E3B2E] font-medium hover:underline px-1"
              >
                Clear
              </button>
            )}
            <button type="button" onClick={() => void load()} className={`${BTN_SECONDARY} py-1.5 px-3 text-xs`}>
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
          </div>
        }
      />

      {notice && <SuccessBanner message={notice} onDismiss={() => setNotice(null)} />}

      {/* Role-Tailored Quick Actions */}
      <div className="flex flex-wrap gap-2">
        {user.role === 'admin' && (
          <button
            type="button"
            onClick={() => setReqModalOpen(true)}
            className={`${BTN_PRIMARY} py-1.5 px-3 text-xs`}
          >
            <FileBarChart2 className="w-3.5 h-3.5" />
            Request Report from Manager
          </button>
        )}
        {(user.role === 'admin'
          ? [
              { label: 'Add Capital', nav: 'capital' },
              { label: 'View Tasks', nav: 'tasks_pending' },
              { label: 'Review Reports', nav: 'reports_history' },
              { label: 'Audit Logs', nav: 'audit_logs' },
            ]
          : [
              { label: 'Assigned Tasks', nav: 'tasks_pending' },
              { label: 'Record Expense', nav: 'expenses_record' },
              { label: 'Log Gold Production', nav: 'gold' },
              { label: 'Weekly / Monthly Reports', nav: 'reports_generate' },
            ]
        ).map((qa) => (
          <button
            key={qa.nav}
            type="button"
            onClick={() => onNavigate(qa.nav)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#CFD7D2] bg-white px-3 py-1.5 text-xs font-semibold text-[#0E3B2E] hover:bg-[#F2F7F4] hover:border-[#0E3B2E]/40 transition-colors"
          >
            {qa.label}
            <ArrowRight className="w-3 h-3" />
          </button>
        ))}
      </div>

      {/* Report Requests & Operational Lock Panel */}
      {(requests.length > 0 || user.role === 'admin') && (
        <div className="rounded-xl border border-[#E2E7E3] bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {requests.some((r) => r.status === 'pending_submission' || r.status === 'revision_requested') ? (
                <Lock className="w-4 h-4 text-[#9B6800]" />
              ) : (
                <Unlock className="w-4 h-4 text-[#0E5A3D]" />
              )}
              <h2 className="font-display text-base font-bold text-[#13221C]">
                Report Requests & Operational Lock
              </h2>
            </div>
            <span className="text-xs font-medium text-[#54665E]">
              {requests.some((r) => r.status === 'pending_submission' || r.status === 'revision_requested')
                ? 'Manager Lock: Active (Pending Report)'
                : 'Manager Lock: Unlocked'}
            </span>
          </div>

          {requests.length === 0 ? (
            <p className="text-xs text-[#54665E]">
              No report requests yet. Use &ldquo;Request Report from Manager&rdquo; to request a weekly, monthly, or custom-period report.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-[#F6F8F6] text-[#54665E] border-b border-[#E2E7E3]">
                  <tr>
                    <th className="text-left px-3 py-2 font-medium">Requested</th>
                    <th className="text-left px-3 py-2 font-medium">Report Type & Period</th>
                    <th className="text-left px-3 py-2 font-medium">Instructions</th>
                    <th className="text-left px-3 py-2 font-medium">Status</th>
                    <th className="text-right px-3 py-2 font-medium">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#ECEFED]">
                  {requests.slice(0, 6).map((rr) => {
                    const isActive = rr.status === 'pending_submission' || rr.status === 'revision_requested';
                    return (
                      <tr key={rr.id}>
                        <td className="px-3 py-2.5 font-mono text-[#54665E] whitespace-nowrap">
                          {formatDateTimeTZ(rr.requestedAt, user.timeFormat)}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span className="font-semibold text-[#13221C]">
                            {REPORT_TYPE_LABEL[rr.reportType as ReportType] ?? rr.reportType}
                          </span>
                          <span className="block font-mono text-[11px] text-[#54665E]">
                            {formatDateTZ(rr.periodStart)} – {formatDateTZ(rr.periodEnd)}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-[#34453E] max-w-xs">
                          {rr.instructions || 'Standard operational report'}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span
                            className={`font-semibold ${
                              isActive
                                ? 'text-[#9B6800]'
                                : rr.status === 'approved'
                                  ? 'text-[#0E5A3D]'
                                  : 'text-[#0E3B2E]'
                            }`}
                          >
                            {REPORT_REQUEST_STATUS_LABEL[rr.status as ReportRequestStatus] ?? rr.status}
                          </span>
                          {rr.reportRef && (
                            <span className="block font-mono text-[11px] text-[#54665E]">{rr.reportRef}</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap space-x-2">
                          {user.role === 'manager' && isActive && (
                            <button
                              type="button"
                              onClick={() => onNavigate('reports_generate')}
                              className="font-semibold text-[#0E3B2E] hover:underline"
                            >
                              Prepare & Submit
                            </button>
                          )}
                          {rr.reportId && (
                            <button
                              type="button"
                              onClick={() => onNavigate('reports_history')}
                              className="font-medium text-[#0E3B2E] hover:underline"
                            >
                              View Report
                            </button>
                          )}
                          {user.role === 'admin' && rr.status === 'submitted_pending_review' && (
                            <button
                              type="button"
                              onClick={() => {
                                setRevTarget(rr);
                                setRevInstructions('');
                              }}
                              className="font-medium text-[#B42318] hover:underline"
                            >
                              Request Revision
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

          {lockEvents.length > 0 && (
            <div className="pt-2 border-t border-[#ECEFED] space-y-1.5">
              <p className="text-[11px] font-semibold text-[#54665E] uppercase tracking-wider">
                Recent Lock & Unlock History
              </p>
              <div className="space-y-1 max-h-28 overflow-y-auto">
                {lockEvents.slice(0, 5).map((ev) => (
                  <p key={ev.id} className="text-[11px] text-[#34453E]">
                    <span className="font-mono text-[#54665E]">{formatDateTimeTZ(ev.createdAt, user.timeFormat)}</span>{' '}
                    · <strong className="capitalize">{ev.eventType}</strong> — {ev.reason}
                  </p>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {(fin.negativeCashFlag || fin.budgetOverrunFlag || taskStats.overdue > 0) && (
        <div className="rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-4 py-3.5 flex items-start gap-3 text-sm text-[#B42318]">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <div className="space-y-1">
            {fin.negativeCashFlag && (
              <p>
                <strong>Balance Alert:</strong> Cash balance ({formatTZS(fin.cashBalance)}) or
                unallocated funds ({formatTZS(fin.unallocatedFunds)}) is negative.
              </p>
            )}
            {fin.budgetOverrunFlag && (
              <p>
                <strong>Budget Overrun:</strong> Actual spending exceeds allocated task budgets.
                Review Financial Records.
              </p>
            )}
            {taskStats.overdue > 0 && (
              <p>
                <strong>Overdue Tasks:</strong> {taskStats.overdue} task
                {taskStats.overdue === 1 ? '' : 's'} passed deadline and require immediate attention.
              </p>
            )}
          </div>
        </div>
      )}

      {/* Primary Financial KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricCell
          accent
          label="Total Capital Introduced"
          value={formatTZS(fin.totalCapital)}
          hint={`Cash Balance: ${formatTZS(fin.cashBalance)}`}
        />
        <MetricCell
          label="Total Actual Expenses"
          value={formatTZS(fin.totalActualExpenses)}
          hint={`Utilization: ${formatNumber(fin.budgetUtilizationPercent, 1)}% of allocated`}
          alert={fin.budgetOverrunFlag}
        />
        <MetricCell
          label="Unallocated Funds"
          value={formatTZS(fin.unallocatedFunds)}
          hint={`Committed: ${formatTZS(fin.remainingActiveBudgetCommitments)}`}
          alert={fin.unallocatedFunds < 0}
        />
        <MetricCell
          label="Fine Gold Produced"
          value={`${formatNumber(goldSummary.totalFineGoldGrams, 3)} g`}
          hint={
            goldSummary.totalTargetGoldGrams > 0
              ? `Target: ${formatNumber(goldSummary.totalTargetGoldGrams, 2)} g · ${formatNumber(goldSummary.targetAchievementPercent, 1)}% achieved`
              : `Doré: ${formatNumber(goldSummary.totalGrossDoreGrams, 2)} g · Ore: ${formatNumber(goldSummary.totalOreProcessedKg, 0)} kg`
          }
        />
      </div>

      {/* Operational Counters Row */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {[
          { label: 'Active Tasks', val: String(taskStats.active), nav: 'tasks_pending' },
          { label: '🎉 Completed', val: String(taskStats.completed), nav: 'tasks_completed' },
          { label: '⏳ Pending', val: String(taskStats.pending), nav: 'tasks_pending' },
          { label: '⚠️ Overdue', val: String(taskStats.overdue), nav: 'tasks_pending', warn: taskStats.overdue > 0 },
          { label: 'Avg. Task Progress', val: `${formatNumber(taskStats.overallProgress, 0)}%`, nav: 'tasks_pending' },
          {
            label: user.role === 'admin' ? 'Reports Awaiting Review' : 'Corrections Requested',
            val: String(user.role === 'admin' ? reportStats.awaitingReview : reportStats.correctionRequired),
            nav: user.role === 'admin' ? 'reports_history' : 'feedback',
            warn: user.role === 'admin' ? reportStats.awaitingReview > 0 : reportStats.correctionRequired > 0,
          },
        ].map((item) => (
          <button
            key={item.label}
            type="button"
            onClick={() => onNavigate(item.nav)}
            className={`text-left p-3.5 rounded-xl border transition-colors ${
              item.warn
                ? 'bg-[#FEF3F2] border-[#FECDCA] hover:bg-[#FEE4E2]'
                : 'bg-white border-[#E2E7E3] hover:border-[#0E3B2E]/40'
            }`}
          >
            <p className="text-xs text-[#54665E]">{item.label}</p>
            <p className={`mt-1 font-mono text-xl font-semibold tabular-nums ${item.warn ? 'text-[#B42318]' : 'text-[#13221C]'}`}>
              {item.val}
            </p>
          </button>
        ))}
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-xl border border-[#E2E7E3] bg-white p-5">
          <div className="flex items-center justify-between gap-2 mb-4">
            <h2 className="font-display text-base font-bold text-[#13221C]">Expenses by Category</h2>
            <span className="text-xs text-[#54665E]">TZS</span>
          </div>
          {fin.expensesByCategory.length === 0 ? (
            <div className="h-56 flex items-center justify-center text-sm text-[#54665E]">
              No expenses recorded yet for this period.
            </div>
          ) : (
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={fin.expensesByCategory.slice(0, 7)}
                  layout="vertical"
                  margin={{ top: 4, right: 20, left: 8, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#E8ECE9" horizontal={false} />
                  <XAxis type="number" tick={{ fontSize: 11, fill: '#54665E' }} tickFormatter={(v) => `${Math.round(v / 1000)}k`} />
                  <YAxis type="category" dataKey="categoryName" width={130} tick={{ fontSize: 11, fill: '#13221C' }} />
                  <Tooltip formatter={(value) => formatTZS(Number(value))} />
                  <Bar dataKey="amount" fill="#0E3B2E" radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="rounded-xl border border-[#E2E7E3] bg-white p-5">
          <div className="flex items-center justify-between gap-2 mb-4">
            <h2 className="font-display text-base font-bold text-[#13221C]">Daily Expense Trend</h2>
            <span className="text-xs text-[#54665E]">TZS</span>
          </div>
          {fin.dailySummary.length === 0 ? (
            <div className="h-56 flex items-center justify-center text-sm text-[#54665E]">
              Daily spend trend will appear once expenses are recorded.
            </div>
          ) : (
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={fin.dailySummary} margin={{ top: 8, right: 16, left: 0, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E8ECE9" />
                  <XAxis dataKey="date" tickFormatter={(v) => formatDateTZ(String(v)).slice(0, 5)} tick={{ fontSize: 11, fill: '#54665E' }} />
                  <YAxis tick={{ fontSize: 11, fill: '#54665E' }} tickFormatter={(v) => `${Math.round(v / 1000)}k`} />
                  <Tooltip labelFormatter={(l) => formatDateTZ(String(l))} formatter={(value) => formatTZS(Number(value))} />
                  <Area type="monotone" dataKey="expenses" stroke="#C89B2E" strokeWidth={2} fill="#F6ECCE" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* Bottom 2-column operational feed */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 rounded-xl border border-[#E2E7E3] bg-white p-5">
          <div className="flex items-center justify-between gap-2 mb-4">
            <h2 className="font-display text-base font-bold text-[#13221C]">Recent Operational Tasks</h2>
            <button
              type="button"
              onClick={() => onNavigate('tasks_pending')}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#0E3B2E] hover:underline"
            >
              View all <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
          {data.recentTasks.length === 0 ? (
            <p className="py-8 text-center text-sm text-[#54665E]">No tasks assigned yet.</p>
          ) : (
            <div className="divide-y divide-[#ECEFED]">
              {data.recentTasks.map((t) => {
                const meta = TASK_STATUS_META[t.status] ?? TASK_STATUS_META.pending;
                return (
                  <div key={t.id} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-medium text-sm text-[#13221C] truncate">{t.title}</p>
                      <p className="mt-0.5 text-xs text-[#54665E]">
                        {t.assignedTeam} · Assigned {formatDateTimeTZ(t.assignedAt, user.timeFormat)} · Due {formatDateTZ(t.deadline)}
                      </p>
                    </div>
                    <div className="flex items-center gap-3 shrink-0 sm:w-52">
                      <div className="flex-1 h-2 rounded-full bg-[#ECEFED] overflow-hidden">
                        <div
                          className={`h-full rounded-full ${meta.barClass}`}
                          style={{ width: `${Math.min(100, t.progressPercent)}%` }}
                        />
                      </div>
                      <span className="font-mono text-xs font-semibold tabular-nums w-11 text-right">
                        {Math.round(t.progressPercent)}%
                      </span>
                      <TaskStatusInline status={t.status} />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="lg:col-span-5 rounded-xl border border-[#E2E7E3] bg-white p-5">
          <div className="flex items-center justify-between gap-2 mb-4">
            <h2 className="font-display text-base font-bold text-[#13221C]">Latest Activity</h2>
            {user.role === 'admin' && (
              <button
                type="button"
                onClick={() => onNavigate('audit_logs')}
                className="inline-flex items-center gap-1 text-xs font-medium text-[#0E3B2E] hover:underline"
              >
                Audit log <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          {data.recentActivity.length === 0 ? (
            <p className="py-8 text-center text-sm text-[#54665E]">No system activity logged yet.</p>
          ) : (
            <div className="divide-y divide-[#ECEFED]">
              {data.recentActivity.slice(0, 7).map((a) => (
                <div key={a.id} className="py-2.5 space-y-0.5">
                  <p className="text-xs text-[#13221C] leading-snug">{a.summary}</p>
                  <p className="text-[11px] font-mono text-[#54665E]">
                    {formatDateTimeTZ(a.createdAt, user.timeFormat)}
                    {a.isBackdated ? ' · Backdated' : ''}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Admin: Request Report from Manager Modal */}
      <Modal
        open={reqModalOpen}
        title="Request Report from Manager"
        subtitle="Activating a request notifies the Business Manager and locks new operational entries until the report is submitted."
        onClose={() => setReqModalOpen(false)}
      >
        <form onSubmit={handleRequestReport} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-[#34453E] mb-1">Report Type</label>
            <select
              value={reqType}
              onChange={(e) => {
                const next = e.target.value as ReportType;
                setReqType(next);
                const today = todayISOTZ();
                if (next === 'weekly') {
                  setReqStart(defaultWeekStart());
                  setReqEnd(today);
                } else if (next === 'monthly') {
                  setReqStart(`${today.slice(0, 7)}-01`);
                  setReqEnd(today);
                }
              }}
              className={INPUT_CLS}
            >
              <option value="weekly">Weekly Report</option>
              <option value="monthly">Monthly Report</option>
              <option value="custom">Custom Period Report</option>
            </select>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#34453E] mb-1">Period Start</label>
              <input type="date" required value={reqStart} onChange={(e) => setReqStart(e.target.value)} className={INPUT_CLS} />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#34453E] mb-1">Period End</label>
              <input type="date" required value={reqEnd} onChange={(e) => setReqEnd(e.target.value)} className={INPUT_CLS} />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#34453E] mb-1">
              Instructions / Comments for Manager (Optional)
            </label>
            <textarea
              rows={3}
              value={reqInstructions}
              onChange={(e) => setReqInstructions(e.target.value)}
              placeholder="Specify any details, receipts, or task explanations needed in this report"
              className={INPUT_CLS}
            />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setReqModalOpen(false)} className={BTN_SECONDARY}>
              Cancel
            </button>
            <button type="submit" disabled={submittingReq} className={BTN_PRIMARY}>
              {submittingReq ? 'Requesting…' : 'Send Request & Lock Operations'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Admin: Request Revision Modal */}
      <Modal
        open={Boolean(revTarget)}
        title="Request Report Revision"
        subtitle="Creates a revision request, notifies the Business Manager, and reactivates the operational lock until the revised report is submitted."
        onClose={() => setRevTarget(null)}
      >
        <form onSubmit={handleRequestRevision} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-[#34453E] mb-1">
              Revision Instructions (Required)
            </label>
            <textarea
              rows={3}
              required
              minLength={3}
              value={revInstructions}
              onChange={(e) => setRevInstructions(e.target.value)}
              placeholder="Explain what must be corrected or clarified before resubmission"
              className={INPUT_CLS}
            />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setRevTarget(null)} className={BTN_SECONDARY}>
              Cancel
            </button>
            <button type="submit" disabled={submittingReq} className={BTN_PRIMARY}>
              {submittingReq ? 'Sending…' : 'Request Revision & Re-Lock'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Admin Only: Reset System Data Control Panel */}
      {user.role === 'admin' && (
        <div className="rounded-xl border border-[#FECDCA] bg-white p-5 sm:p-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-[#FEF3F2] border border-[#FECDCA] text-[#B42318] flex items-center justify-center shrink-0">
                <ShieldAlert className="w-4 h-4" />
              </div>
              <div className="space-y-1">
                <h2 className="font-display text-base font-bold text-[#13221C]">
                  Reset System Data (Admin Only)
                </h2>
                <p className="text-xs text-[#54665E] max-w-2xl">
                  Permanently clear all operational mining records (tasks, assignments, progress history, gold production, expenses, capital contributions, reports, and notifications) to start operations afresh. Admin and Manager accounts, passwords, roles, digital signatures, and system settings remain completely untouched.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void openResetModal()}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-[#B42318] bg-[#B42318] px-4 py-2 text-xs font-semibold text-white hover:bg-[#912018] transition-colors whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset System Data
            </button>
          </div>
        </div>
      )}

      {/* Admin Only: Reset System Data Final Confirmation Modal */}
      {user.role === 'admin' && (
        <Modal
          open={resetModalOpen}
          title="Reset Operational System Data"
          subtitle="This action runs inside a single database transaction and cannot be undone."
          onClose={closeResetModal}
          wide
        >
          <form onSubmit={handleConfirmReset} className="space-y-4">
            {resetError && <ErrorBanner message={resetError} onDismiss={() => setResetError(null)} />}

            <div className="rounded-lg border border-[#FECDCA] bg-[#FEF3F2] px-4 py-3 text-xs text-[#B42318] space-y-1.5">
              <p className="font-semibold flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                Warning: Permanent Operational Data Deletion
              </p>
              <p>
                Executing this reset immediately clears all mining operations data and unlocks any active report lock. Only an audit log entry recording this reset will remain for accountability.
              </p>
            </div>

            {resetPreviewLoading ? (
              <div className="py-6 text-center text-xs text-[#54665E]">
                Checking current operational record counts…
              </div>
            ) : resetPreview ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="rounded-lg border border-[#FECDCA] bg-[#FFFBFB] p-3.5 space-y-2">
                  <p className="text-xs font-semibold text-[#B42318]">
                    Will Be Deleted ({resetPreview.totalToDelete} records)
                  </p>
                  <ul className="text-xs text-[#34453E] space-y-1 font-mono">
                    <li className="flex justify-between">
                      <span>Tasks &amp; assignments</span>
                      <span>{resetPreview.toDelete.tasks + resetPreview.toDelete.taskAssignments}</span>
                    </li>
                    <li className="flex justify-between">
                      <span>Progress updates</span>
                      <span>{resetPreview.toDelete.taskProgressUpdates}</span>
                    </li>
                    <li className="flex justify-between">
                      <span>Gold &amp; mining logs</span>
                      <span>{resetPreview.toDelete.goldProduction + resetPreview.toDelete.miningActivityRecords}</span>
                    </li>
                    <li className="flex justify-between">
                      <span>Expenses &amp; receipts</span>
                      <span>{resetPreview.toDelete.expenseRecords + resetPreview.toDelete.expenseReceipts}</span>
                    </li>
                    <li className="flex justify-between">
                      <span>Capital contributions</span>
                      <span>{resetPreview.toDelete.capitalContributions}</span>
                    </li>
                    <li className="flex justify-between">
                      <span>Reports, comments &amp; approvals</span>
                      <span>
                        {resetPreview.toDelete.weeklyReports +
                          resetPreview.toDelete.reportVersions +
                          resetPreview.toDelete.adminComments +
                          resetPreview.toDelete.reportApprovals +
                          resetPreview.toDelete.reportRequests +
                          resetPreview.toDelete.operationalLockEvents}
                      </span>
                    </li>
                    <li className="flex justify-between">
                      <span>Notifications &amp; op. logs</span>
                      <span>{resetPreview.toDelete.notifications + resetPreview.toDelete.operationalAuditLogs}</span>
                    </li>
                  </ul>
                </div>

                <div className="rounded-lg border border-[#ABEFC6] bg-[#ECFDF3] p-3.5 space-y-2">
                  <p className="text-xs font-semibold text-[#067647]">
                    Will Be Preserved
                  </p>
                  <ul className="text-xs text-[#13221C] space-y-1">
                    <li className="flex justify-between">
                      <span>Admin &amp; Manager accounts</span>
                      <span className="font-mono font-semibold">{resetPreview.preserved.users}</span>
                    </li>
                    <li className="flex justify-between">
                      <span>Profiles, passwords &amp; roles</span>
                      <span className="font-mono font-semibold">{resetPreview.preserved.userProfiles}</span>
                    </li>
                    <li className="flex justify-between">
                      <span>Digital signatures</span>
                      <span className="font-mono font-semibold">{resetPreview.preserved.managerSignatures}</span>
                    </li>
                    <li className="flex justify-between">
                      <span>System expense categories</span>
                      <span className="font-mono font-semibold">{resetPreview.preserved.expenseCategories}</span>
                    </li>
                    <li className="pt-1 text-[11px] text-[#067647]">
                      Database tables, schema, settings, and reset audit log remain intact.
                    </li>
                  </ul>
                </div>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <label htmlFor="reset-phrase-input" className="block text-xs font-medium text-[#34453E]">
                Type <span className="font-mono font-bold text-[#B42318]">RESET JBC MINER</span> exactly to confirm
              </label>
              <input
                id="reset-phrase-input"
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={resetPhrase}
                onChange={(e) => setResetPhrase(e.target.value)}
                placeholder="RESET JBC MINER"
                className={`${INPUT_CLS} font-mono`}
                disabled={resetting}
              />
            </div>

            <label className="flex items-start gap-2.5 text-xs text-[#34453E] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={resetAcknowledged}
                onChange={(e) => setResetAcknowledged(e.target.checked)}
                disabled={resetting}
                className="mt-0.5 h-4 w-4 rounded border-[#CFD7D2] text-[#B42318] focus:ring-[#B42318]"
              />
              <span>
                Final confirmation: I understand that all operational mining records will be permanently cleared, while accounts, passwords, roles, signatures, and system settings will be kept.
              </span>
            </label>

            <div className="flex justify-end gap-2 pt-2 border-t border-[#ECEFED]">
              <button type="button" onClick={closeResetModal} disabled={resetting} className={BTN_SECONDARY}>
                Cancel
              </button>
              <button
                type="submit"
                disabled={
                  resetting ||
                  resetPreviewLoading ||
                  resetPhrase !== 'RESET JBC MINER' ||
                  !resetAcknowledged
                }
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#B42318] px-4 py-2 text-sm font-semibold text-white hover:bg-[#912018] disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
              >
                <RotateCcw className="w-4 h-4" />
                {resetting ? 'Resetting Data…' : 'Confirm & Reset System Data'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
