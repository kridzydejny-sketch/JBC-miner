import { useEffect, useState, useCallback, type FormEvent } from 'react';
import {
  CheckCircle2,
  Download,
  Eye,
  FilePlus2,
  FileText,
  Lock,
  MessageSquare,
  Send,
  AlertTriangle,
} from 'lucide-react';
import { apiFetch, type ClientUser, type OperationalLockInfo } from '../../lib/api.ts';
import { downloadWeeklyReportPdf } from '../../lib/pdfReport.ts';
import {
  formatDateTimeTZ,
  formatDateTZ,
  formatNumber,
  formatTZS,
  REPORT_TYPE_LABEL,
  todayISOTZ,
  type ReportType,
} from '../../lib/shared.ts';
import {
  BTN_GOLD,
  BTN_PRIMARY,
  BTN_SECONDARY,
  EmptyState,
  ErrorBanner,
  INPUT_CLS,
  LoadingPanel,
  Modal,
  PageHeader,
  ReportStatusText,
  SuccessBanner,
} from '../ui.tsx';

interface ReportListItem {
  id: number;
  referenceNumber: string;
  reportType?: string;
  periodStart: string;
  periodEnd: string;
  currentVersion: number;
  status: string;
  isLocked: boolean;
  lastSubmittedAt: string | null;
  approvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  createdByName: string | null;
}

interface ReportDetailResponse {
  report: ReportListItem;
  versions: Array<{
    id: number;
    versionNumber: number;
    status: string;
    managerComments: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    snapshotJson: any;
    signatureId: number | null;
    signerFullName: string | null;
    signedAt: string | null;
    createdAt: string;
    signatureDataUrl: string | null;
  }>;
  comments: Array<{
    id: number;
    comment: string;
    commentType: string;
    createdAt: string;
    authorName: string | null;
    authorRole: string | null;
  }>;
  approvals: Array<{
    id: number;
    action: string;
    note: string | null;
    createdAt: string;
    actorName: string | null;
    actorRole: string | null;
  }>;
}

function defaultWeekStart(): string {
  const [y, m, day] = todayISOTZ().split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1, day));
  d.setUTCDate(d.getUTCDate() - 6);
  return d.toISOString().slice(0, 10);
}

function defaultMonthStart(): string {
  const today = todayISOTZ();
  return `${today.slice(0, 7)}-01`;
}

export function WeeklyReportsView({
  user,
  mode,
  onNavigate,
  operationalLock,
  onLockChange,
}: {
  user: ClientUser;
  mode: 'generate' | 'history' | 'feedback';
  onNavigate: (view: string) => void;
  operationalLock?: OperationalLockInfo;
  onLockChange?: (lock: OperationalLockInfo) => void;
}) {
  const [reports, setReports] = useState<ReportListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Generator state
  const [reportType, setReportType] = useState<ReportType>('weekly');
  const [periodStart, setPeriodStart] = useState(defaultWeekStart());
  const [periodEnd, setPeriodEnd] = useState(todayISOTZ());
  const [activeRequestId, setActiveRequestId] = useState<number | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [previewSnapshot, setPreviewSnapshot] = useState<any | null>(null);
  const [dupReports, setDupReports] = useState<Array<{ id: number; referenceNumber: string; status: string }>>([]);
  const [managerComments, setManagerComments] = useState('');
  const [previewBusy, setPreviewBusy] = useState(false);

  // Detail modal
  const [detail, setDetail] = useState<ReportDetailResponse | null>(null);
  const [selectedVerNum, setSelectedVerNum] = useState<number>(1);
  const [confirmAttestation, setConfirmAttestation] = useState(false);
  const [submitComments, setSubmitComments] = useState('');
  const [reviewAction, setReviewAction] = useState<'under_review' | 'correction_required' | 'approved'>('approved');
  const [reviewComment, setReviewComment] = useState('');
  const [threadComment, setThreadComment] = useState('');
  const [reviseReason, setReviseReason] = useState('');
  const [showRevise, setShowRevise] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadReports = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ reports: ReportListItem[] }>('/api/reports');
      setReports(res.reports);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load reports.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadReports();
  }, [loadReports]);

  const handlePreview = async () => {
    setError(null);
    if (!periodStart || !periodEnd || periodStart > periodEnd) {
      setError('Select a valid reporting period (start date must be on or before end date).');
      return;
    }
    setPreviewBusy(true);
    try {
      const res = await apiFetch<{
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        snapshot: any;
        existingReportsForPeriod: Array<{ id: number; referenceNumber: string; status: string }>;
      }>('/api/reports/preview', {
        method: 'POST',
        body: JSON.stringify({ periodStart, periodEnd }),
      });
      setPreviewSnapshot(res.snapshot);
      setDupReports(res.existingReportsForPeriod);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to generate preview.');
    } finally {
      setPreviewBusy(false);
    }
  };

  const handleCreateDraft = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!periodStart || !periodEnd || periodStart > periodEnd) {
      setError('Select a valid reporting period (start date must be on or before end date).');
      return;
    }
    setBusy(true);
    try {
      const res = await apiFetch<{ report: { id: number; referenceNumber: string } }>('/api/reports', {
        method: 'POST',
        body: JSON.stringify({
          reportType,
          periodStart,
          periodEnd,
          managerComments,
          reportRequestId: activeRequestId ?? undefined,
        }),
      });
      setNotice(`Draft report ${res.report.referenceNumber} saved. Review, sign, and submit below.`);
      setManagerComments('');
      setPreviewSnapshot(null);
      await loadReports();
      await openDetail(res.report.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save draft report.');
    } finally {
      setBusy(false);
    }
  };

  const openDetail = async (reportId: number) => {
    setError(null);
    try {
      const res = await apiFetch<ReportDetailResponse>(`/api/reports/${reportId}`);
      setDetail(res);
      const latest = res.versions[0];
      setSelectedVerNum(latest?.versionNumber ?? 1);
      setSubmitComments(
        latest?.managerComments && latest.managerComments !== 'Manager Comment: Null'
          ? latest.managerComments
          : '',
      );
      setConfirmAttestation(false);
      setShowRevise(false);
      setReviseReason('');
      setReviewComment('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load report details.');
    }
  };

  const activeVersion = detail?.versions.find((v) => v.versionNumber === selectedVerNum) ?? detail?.versions[0];

  const handleDownloadPdf = () => {
    if (!detail || !activeVersion) return;
    downloadWeeklyReportPdf({
      referenceNumber: detail.report.referenceNumber,
      reportType: detail.report.reportType,
      periodStart: detail.report.periodStart,
      periodEnd: detail.report.periodEnd,
      versionNumber: activeVersion.versionNumber,
      status: activeVersion.status,
      generatedAt: activeVersion.createdAt,
      managerComments: activeVersion.managerComments,
      signerFullName: activeVersion.signerFullName,
      signedAt: activeVersion.signedAt,
      signatureDataUrl: activeVersion.signatureDataUrl,
      timeFormat: user.timeFormat,
      snapshot: activeVersion.snapshotJson,
      approvals: detail.approvals,
      adminComments: detail.comments,
    });
  };

  const handleSubmitSigned = async () => {
    if (!detail) return;
    setError(null);
    setBusy(true);
    try {
      const res = await apiFetch<{
        unlockedNow?: boolean;
        remainingPendingRequests?: number;
        operationalLock?: OperationalLockInfo;
      }>(`/api/reports/${detail.report.id}/submit`, {
        method: 'POST',
        body: JSON.stringify({
          managerComments: submitComments,
          confirmAttestation,
          reportRequestId: activeRequestId ?? undefined,
        }),
      });
      if (onLockChange && res.operationalLock) onLockChange(res.operationalLock);
      setActiveRequestId(null);
      setNotice(
        res.unlockedNow
          ? 'Report submitted (Submitted – Pending Review). Your operational lock has been automatically released.'
          : res.remainingPendingRequests && res.remainingPendingRequests > 0
            ? `Report submitted (Submitted – Pending Review). ${res.remainingPendingRequests} requested report(s) still remain pending.`
            : 'Report digitally signed and submitted (Submitted – Pending Review).',
      );
      await loadReports();
      await openDetail(detail.report.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit report.');
    } finally {
      setBusy(false);
    }
  };

  const handleAdminReview = async () => {
    if (!detail) return;
    setError(null);
    setBusy(true);
    try {
      const res = await apiFetch<{ operationalLock?: OperationalLockInfo }>(
        `/api/reports/${detail.report.id}/review`,
        {
          method: 'POST',
          body: JSON.stringify({ action: reviewAction, comment: reviewComment }),
        },
      );
      if (onLockChange && res.operationalLock) onLockChange(res.operationalLock);
      setNotice(
        reviewAction === 'correction_required'
          ? 'Correction requested. Manager has been notified and operational lock reactivated.'
          : `Report status updated to ${reviewAction.replace(/_/g, ' ')}.`,
      );
      setReviewComment('');
      await loadReports();
      await openDetail(detail.report.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to review report.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateRevision = async (e: FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    setError(null);
    setBusy(true);
    try {
      await apiFetch(`/api/reports/${detail.report.id}/revise`, {
        method: 'POST',
        body: JSON.stringify({ reason: reviseReason }),
      });
      setNotice('Authorized revision created. All prior signed versions remain preserved.');
      setShowRevise(false);
      await loadReports();
      await openDetail(detail.report.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create revision.');
    } finally {
      setBusy(false);
    }
  };

  const handlePostComment = async (e: FormEvent) => {
    e.preventDefault();
    if (!detail || !threadComment.trim()) return;
    try {
      await apiFetch(`/api/reports/${detail.report.id}/comments`, {
        method: 'POST',
        body: JSON.stringify({ comment: threadComment.trim() }),
      });
      setThreadComment('');
      await openDetail(detail.report.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to post comment.');
    }
  };

  const filteredReports =
    mode === 'feedback'
      ? reports.filter(
          (r) =>
            r.status === 'correction_required' ||
            r.status === 'under_review' ||
            r.status === 'submitted' ||
            r.status === 'resubmitted',
        )
      : reports;

  return (
    <div className="space-y-6">
      <PageHeader
        title={
          mode === 'generate'
            ? 'Automated Operational Reports'
            : mode === 'feedback'
              ? 'Admin Feedback & Corrections'
              : 'Report History'
        }
        description="Generate weekly, monthly, or custom-period executive PDF reports directly from saved PostgreSQL records with automatic digital signature insertion."
      />

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
      {notice && <SuccessBanner message={notice} onDismiss={() => setNotice(null)} />}

      {!user.hasActiveSignature && user.role === 'manager' && (
        <div className="rounded-xl border border-[#FECDCA] bg-[#FEF3F2] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm text-[#B42318]">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
            <span>
              You must configure your digital signature before submitting reports to Admin.
            </span>
          </div>
          <button type="button" onClick={() => onNavigate('settings')} className={`${BTN_SECONDARY} py-1.5 text-xs`}>
            Configure Signature
          </button>
        </div>
      )}

      {mode === 'generate' && operationalLock && operationalLock.activeRequests.length > 0 && (
        <div className="rounded-xl border border-[#E6B86A] bg-[#FFF8E8] p-4 space-y-2.5">
          <p className="text-sm font-bold text-[#7A4F01]">
            Pending Report Requests from Admin ({operationalLock.activeRequests.length})
          </p>
          <div className="space-y-2">
            {operationalLock.activeRequests.map((reqItem) => (
              <div
                key={reqItem.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-white border border-[#E6D6A6] rounded-lg p-3 text-xs"
              >
                <div>
                  <p className="font-semibold text-[#13221C]">
                    {REPORT_TYPE_LABEL[reqItem.reportType as ReportType] ?? reqItem.reportType} ·{' '}
                    {formatDateTZ(reqItem.periodStart)} – {formatDateTZ(reqItem.periodEnd)}
                  </p>
                  {reqItem.instructions && (
                    <p className="text-[#54665E] mt-0.5">{reqItem.instructions}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (reqItem.reportId) {
                      setActiveRequestId(reqItem.id);
                      void openDetail(reqItem.reportId);
                    } else {
                      setActiveRequestId(reqItem.id);
                      setReportType(
                        reqItem.reportType === 'monthly' || reqItem.reportType === 'custom'
                          ? reqItem.reportType
                          : 'weekly',
                      );
                      setPeriodStart(reqItem.periodStart);
                      setPeriodEnd(reqItem.periodEnd);
                      setPreviewSnapshot(null);
                      setNotice('Report period loaded. Click "Preview Period Data", save draft, sign, and submit.');
                    }
                  }}
                  className={`${BTN_PRIMARY} py-1.5 px-3 text-xs shrink-0`}
                >
                  {reqItem.reportId ? 'Open & Resubmit Report' : 'Prepare Requested Report'}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* REPORT GENERATOR */}
      {mode === 'generate' && (
        <div className="rounded-xl border border-[#E2E7E3] bg-white p-5 sm:p-6 space-y-5">
          <div>
            <h2 className="font-display text-base font-bold text-[#13221C]">Select Reporting Type & Period</h2>
            <p className="text-xs text-[#54665E] mt-0.5">
              Choose weekly, monthly, or custom dates. Retrieves opening capital, additional capital, expenses, task progress, and gold target achievement in Tanzania time (UTC+3).
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            {(
              [
                { id: 'weekly', label: 'Weekly (7 Days)' },
                { id: 'monthly', label: 'Monthly' },
                { id: 'custom', label: 'Custom Period' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setReportType(opt.id);
                  setPreviewSnapshot(null);
                  const today = todayISOTZ();
                  if (opt.id === 'weekly') {
                    setPeriodStart(defaultWeekStart());
                    setPeriodEnd(today);
                  } else if (opt.id === 'monthly') {
                    setPeriodStart(defaultMonthStart());
                    setPeriodEnd(today);
                  }
                }}
                className={`px-3.5 py-2 rounded-lg text-xs font-semibold border transition-colors ${
                  reportType === opt.id
                    ? 'bg-[#0E3B2E] text-white border-[#0E3B2E]'
                    : 'bg-white text-[#34453E] border-[#CFD7D2] hover:border-[#0E3B2E]/50'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
            <div>
              <label className="block text-xs font-medium text-[#34453E] mb-1">Report Start Date</label>
              <input type="date" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} className={INPUT_CLS} />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#34453E] mb-1">Report End Date</label>
              <input type="date" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} className={INPUT_CLS} />
            </div>
            <button type="button" disabled={previewBusy} onClick={() => void handlePreview()} className={BTN_SECONDARY}>
              <Eye className="w-4 h-4" />
              {previewBusy ? 'Loading Data…' : 'Preview Period Data'}
            </button>
          </div>

          {dupReports.length > 0 && (
            <div className="rounded-lg border border-[#E6D6A6] bg-[#FBF7EB] p-3 text-xs text-[#7D5D0F]">
              Existing report found for this exact period:{' '}
              {dupReports.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => void openDetail(d.id)}
                  className="font-semibold underline mr-2"
                >
                  {d.referenceNumber} ({d.status})
                </button>
              ))}
              — open it to create an authorized revision instead of duplicating.
            </div>
          )}

          {previewSnapshot && (
            <form onSubmit={handleCreateDraft} className="space-y-4 pt-3 border-t border-[#ECEFED]">
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 text-xs">
                <div className="p-3 rounded-lg bg-[#F6F8F6] border border-[#E2E7E3]">
                  <span className="text-[#54665E] block">Opening Capital</span>
                  <span className="font-mono font-bold text-[#0E3B2E] mt-1 block">{formatTZS(previewSnapshot.financial.openingCapital)}</span>
                </div>
                <div className="p-3 rounded-lg bg-[#F6F8F6] border border-[#E2E7E3]">
                  <span className="text-[#54665E] block">Additional Capital</span>
                  <span className="font-mono font-bold text-[#0E3B2E] mt-1 block">{formatTZS(previewSnapshot.financial.additionalCapital ?? previewSnapshot.financial.periodCapital)}</span>
                </div>
                <div className="p-3 rounded-lg bg-[#F6F8F6] border border-[#E2E7E3]">
                  <span className="text-[#54665E] block">Period Expenses</span>
                  <span className="font-mono font-bold text-[#13221C] mt-1 block">{formatTZS(previewSnapshot.financial.periodActualExpenses)}</span>
                </div>
                <div className="p-3 rounded-lg bg-[#F6F8F6] border border-[#E2E7E3]">
                  <span className="text-[#54665E] block">Remaining Balance</span>
                  <span className="font-mono font-bold text-[#13221C] mt-1 block">{formatTZS(previewSnapshot.financial.cashBalance)}</span>
                </div>
                <div className="p-3 rounded-lg bg-[#F6F8F6] border border-[#E2E7E3]">
                  <span className="text-[#54665E] block">Tasks in Scope</span>
                  <span className="font-mono font-bold text-[#13221C] mt-1 block">
                    {previewSnapshot.tasks.counts.total} ({previewSnapshot.tasks.counts.carryOver} carry-over)
                  </span>
                </div>
                <div className="p-3 rounded-lg bg-[#F6F8F6] border border-[#E2E7E3]">
                  <span className="text-[#54665E] block">Task Achievement</span>
                  <span className="font-mono font-bold text-[#0E3B2E] mt-1 block">
                    {formatNumber(previewSnapshot.tasks.overallAchievementPercent, 1)}%
                  </span>
                </div>
                <div className="p-3 rounded-lg bg-[#F6F8F6] border border-[#E2E7E3]">
                  <span className="text-[#54665E] block">Fine Gold (Period)</span>
                  <span className="font-mono font-bold text-[#7D5D0F] mt-1 block">
                    {formatNumber(previewSnapshot.goldProduction.currentPeriod.fineGoldGrams, 3)} g
                  </span>
                </div>
                <div className="p-3 rounded-lg bg-[#F6F8F6] border border-[#E2E7E3]">
                  <span className="text-[#54665E] block">Gold Target Achieved</span>
                  <span className="font-mono font-bold text-[#0E3B2E] mt-1 block">
                    {previewSnapshot.goldProduction.currentPeriod.targetGoldGrams > 0
                      ? `${formatNumber(previewSnapshot.goldProduction.currentPeriod.targetAchievementPercent, 1)}%`
                      : 'No target'}
                  </span>
                </div>
              </div>

              {Array.isArray(previewSnapshot.taskProductionSync?.categorySummaries) && (
                <div className="rounded-lg border border-[#DCE6DF] bg-[#F7FAF8] p-3.5 text-xs space-y-2 overflow-x-auto">
                  <p className="font-semibold text-[#0E3B2E]">
                    Synchronized Task Production (Targets vs Actual — Separate Units)
                  </p>
                  <table className="w-full text-xs">
                    <thead className="text-[#54665E] border-b border-[#DCE6DF]">
                      <tr>
                        <th className="text-left py-1.5 pr-3 font-medium">Task Category</th>
                        <th className="text-left py-1.5 pr-3 font-medium">Unit</th>
                        <th className="text-right py-1.5 px-2 font-medium">Assigned Target</th>
                        <th className="text-right py-1.5 px-2 font-medium">Actual Completed</th>
                        <th className="text-right py-1.5 px-2 font-medium">Achievement %</th>
                        <th className="text-right py-1.5 pl-2 font-medium">Remaining</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E7EFEA] font-mono tabular-nums">
                      {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
                      {previewSnapshot.taskProductionSync.categorySummaries.map((s: any) => {
                        const dec = s.measurementUnit === 'GRAMS' ? 3 : 2;
                        return (
                          <tr key={`${s.taskType}-${s.measurementUnit}`}>
                            <td className="py-1.5 pr-3 font-sans font-semibold text-[#13221C]">{s.taskType}</td>
                            <td className="py-1.5 pr-3 font-sans text-[#7D5D0F]">{s.unitDisplay}</td>
                            <td className="py-1.5 px-2 text-right">{formatNumber(s.totalAssignedTarget, dec)}</td>
                            <td className="py-1.5 px-2 text-right font-bold text-[#0E3B2E]">{formatNumber(s.totalActualCompleted, dec)}</td>
                            <td className="py-1.5 px-2 text-right">
                              {s.achievementPercent !== null ? `${formatNumber(s.achievementPercent, 1)}%` : '—'}
                            </td>
                            <td className="py-1.5 pl-2 text-right text-[#8B6510]">
                              {formatNumber(s.totalRemainingQuantity, dec)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-[#34453E] mb-1">
                  Manager Comments & Operational Challenges (Optional)
                </label>
                <textarea
                  rows={3}
                  value={managerComments}
                  onChange={(e) => setManagerComments(e.target.value)}
                  placeholder="Describe equipment issues, delays, labour challenges, or observations. Leave blank to display exactly: Manager Comment: Null"
                  className={INPUT_CLS}
                />
              </div>

              <div className="flex justify-end gap-2">
                <button type="submit" disabled={busy || dupReports.length > 0} className={BTN_PRIMARY}>
                  <FilePlus2 className="w-4 h-4" />
                  {busy ? 'Saving Draft…' : 'Save Draft Report'}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* REPORTS LIST */}
      {loading ? (
        <LoadingPanel />
      ) : filteredReports.length === 0 ? (
        <EmptyState
          title={mode === 'feedback' ? 'No reports awaiting action' : 'No weekly reports generated yet'}
          description="Generate your first weekly report to automatically compile financial, task, and gold production data into a signed PDF."
        />
      ) : (
        <div className="rounded-xl border border-[#E2E7E3] bg-white overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-[#F6F8F6] text-xs text-[#54665E] border-b border-[#E2E7E3]">
              <tr>
                <th className="text-left px-4 py-3 font-medium">Reference</th>
                <th className="text-left px-4 py-3 font-medium">Type</th>
                <th className="text-left px-4 py-3 font-medium">Reporting Period</th>
                <th className="text-left px-4 py-3 font-medium">Version</th>
                <th className="text-left px-4 py-3 font-medium">Status</th>
                <th className="text-left px-4 py-3 font-medium">Last Updated</th>
                <th className="text-right px-4 py-3 font-medium">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#ECEFED]">
              {filteredReports.map((r) => (
                <tr key={r.id} className="hover:bg-[#FAFBF9]">
                  <td className="px-4 py-3 font-mono text-xs font-semibold text-[#0E3B2E] whitespace-nowrap">
                    {r.referenceNumber}
                    {r.isLocked && <Lock className="inline w-3 h-3 ml-1.5 text-[#54665E]" />}
                  </td>
                  <td className="px-4 py-3 text-xs text-[#34453E] whitespace-nowrap">
                    {REPORT_TYPE_LABEL[r.reportType as ReportType] ?? 'Weekly Report'}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs whitespace-nowrap">
                    {formatDateTZ(r.periodStart)} – {formatDateTZ(r.periodEnd)}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs">v{r.currentVersion}</td>
                  <td className="px-4 py-3"><ReportStatusText status={r.status} /></td>
                  <td className="px-4 py-3 font-mono text-xs text-[#54665E] whitespace-nowrap">
                    {formatDateTimeTZ(r.updatedAt, user.timeFormat)}
                  </td>
                  <td className="px-4 py-3 text-right whitespace-nowrap">
                    <button type="button" onClick={() => void openDetail(r.id)} className="inline-flex items-center gap-1 text-xs font-semibold text-[#0E3B2E] hover:underline">
                      <FileText className="w-3.5 h-3.5" /> Open
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* REPORT DETAIL & WORKFLOW MODAL */}
      <Modal
        open={Boolean(detail)}
        title={detail ? `${detail.report.referenceNumber}` : ''}
        subtitle={
          detail
            ? `Period: ${formatDateTZ(detail.report.periodStart)} – ${formatDateTZ(detail.report.periodEnd)} · ${detail.report.isLocked ? 'Locked (Approved)' : `Version ${detail.report.currentVersion}`}`
            : undefined
        }
        onClose={() => {
          setDetail(null);
          setActiveRequestId(null);
        }}
        wide
      >
        {detail && activeVersion && (
          <div className="space-y-6">
            {/* Version selector & PDF download */}
            <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#ECEFED]">
              <div className="flex items-center gap-2 flex-wrap">
                <label className="text-xs text-[#54665E]">Version:</label>
                <select
                  value={selectedVerNum}
                  onChange={(e) => setSelectedVerNum(Number(e.target.value))}
                  className="rounded-lg border border-[#CFD7D2] bg-white px-2.5 py-1.5 text-xs font-mono"
                >
                  {detail.versions.map((v) => (
                    <option key={v.id} value={v.versionNumber}>
                      v{v.versionNumber} ({v.status.replace(/_/g, ' ')})
                    </option>
                  ))}
                </select>
                <ReportStatusText status={detail.report.status} />
              </div>

              <div className="flex items-center gap-2">
                <button type="button" onClick={handleDownloadPdf} className={BTN_GOLD}>
                  <Download className="w-4 h-4" />
                  Download PDF
                </button>
                {detail.report.isLocked && (
                  <button type="button" onClick={() => setShowRevise(!showRevise)} className={`${BTN_SECONDARY} text-xs py-2`}>
                    Create Revision
                  </button>
                )}
              </div>
            </div>

            {showRevise && (
              <form onSubmit={handleCreateRevision} className="rounded-lg border border-[#E6D6A6] bg-[#FBF7EB] p-4 space-y-3">
                <p className="text-xs font-medium text-[#7D5D0F]">
                  Approved reports are immutable. Creating a revision opens a new draft version (v{detail.report.currentVersion + 1}) while preserving all signed historical versions.
                </p>
                <input required value={reviseReason} onChange={(e) => setReviseReason(e.target.value)} placeholder="Reason for authorized revision" className={INPUT_CLS} />
                <div className="flex justify-end">
                  <button type="submit" disabled={busy} className={BTN_PRIMARY}>Create v{detail.report.currentVersion + 1}</button>
                </div>
              </form>
            )}

            {/* Financial & Production Snapshot Summary */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="p-3 rounded-lg bg-[#F6F8F6] border border-[#E2E7E3]">
                <span className="text-[#54665E]">Opening Capital</span>
                <p className="font-mono font-bold text-[#0E3B2E] mt-1">{formatTZS(activeVersion.snapshotJson?.financial?.openingCapital)}</p>
              </div>
              <div className="p-3 rounded-lg bg-[#F6F8F6] border border-[#E2E7E3]">
                <span className="text-[#54665E]">Additional Capital</span>
                <p className="font-mono font-bold text-[#0E3B2E] mt-1">
                  {formatTZS(activeVersion.snapshotJson?.financial?.additionalCapital ?? activeVersion.snapshotJson?.financial?.periodCapital)}
                </p>
              </div>
              <div className="p-3 rounded-lg bg-[#F6F8F6] border border-[#E2E7E3]">
                <span className="text-[#54665E]">Period Expenses</span>
                <p className="font-mono font-bold mt-1">{formatTZS(activeVersion.snapshotJson?.financial?.periodActualExpenses)}</p>
              </div>
              <div className="p-3 rounded-lg bg-[#F6F8F6] border border-[#E2E7E3]">
                <span className="text-[#54665E]">Remaining Balance</span>
                <p className="font-mono font-bold mt-1">{formatTZS(activeVersion.snapshotJson?.financial?.cashBalance)}</p>
              </div>
              <div className="p-3 rounded-lg bg-[#F6F8F6] border border-[#E2E7E3]">
                <span className="text-[#54665E]">Task Achievement</span>
                <p className="font-mono font-bold text-[#0E3B2E] mt-1">{formatNumber(activeVersion.snapshotJson?.tasks?.overallAchievementPercent, 1)}%</p>
              </div>
              <div className="p-3 rounded-lg bg-[#F6F8F6] border border-[#E2E7E3]">
                <span className="text-[#54665E]">Fine Gold</span>
                <p className="font-mono font-bold text-[#7D5D0F] mt-1">{formatNumber(activeVersion.snapshotJson?.goldProduction?.currentPeriod?.fineGoldGrams, 3)} g</p>
              </div>
              <div className="p-3 rounded-lg bg-[#F6F8F6] border border-[#E2E7E3]">
                <span className="text-[#54665E]">Gold Target</span>
                <p className="font-mono font-bold mt-1">{formatNumber(activeVersion.snapshotJson?.goldProduction?.currentPeriod?.targetGoldGrams ?? 0, 2)} g</p>
              </div>
              <div className="p-3 rounded-lg bg-[#F6F8F6] border border-[#E2E7E3]">
                <span className="text-[#54665E]">Target Achieved</span>
                <p className="font-mono font-bold text-[#0E3B2E] mt-1">
                  {(activeVersion.snapshotJson?.goldProduction?.currentPeriod?.targetGoldGrams ?? 0) > 0
                    ? `${formatNumber(activeVersion.snapshotJson?.goldProduction?.currentPeriod?.targetAchievementPercent ?? 0, 1)}%`
                    : '—'}
                </p>
              </div>
            </div>

            {/* Task-Specific Mining Activity Totals (Separate Units) */}
            {activeVersion.snapshotJson?.miningActivities?.totals && (
              <div className="rounded-lg border border-[#E2E7E3] bg-[#FAFBF9] p-3.5 text-xs space-y-2">
                <p className="font-semibold text-[#13221C]">
                  Task-Specific Mining Production (Separate Measurement Units)
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                  <div>
                    <span className="text-[#54665E] block">Unloaded (Viroba)</span>
                    <span className="font-mono font-bold text-[#0E3B2E]">
                      {formatNumber(activeVersion.snapshotJson.miningActivities.totals.unloadedViroba ?? 0, 2)}
                    </span>
                  </div>
                  <div>
                    <span className="text-[#54665E] block">Unloaded (Vindoo)</span>
                    <span className="font-mono font-bold text-[#0E3B2E]">
                      {formatNumber(activeVersion.snapshotJson.miningActivities.totals.unloadedVindoo ?? 0, 2)}
                    </span>
                  </div>
                  <div>
                    <span className="text-[#54665E] block">Crushed (Viroba)</span>
                    <span className="font-mono font-bold text-[#0E3B2E]">
                      {formatNumber(activeVersion.snapshotJson.miningActivities.totals.crushedViroba ?? 0, 2)}
                    </span>
                  </div>
                  <div>
                    <span className="text-[#54665E] block">Washed (Viroba)</span>
                    <span className="font-mono font-bold text-[#0E3B2E]">
                      {formatNumber(activeVersion.snapshotJson.miningActivities.totals.washedViroba ?? 0, 2)}
                    </span>
                  </div>
                  <div>
                    <span className="text-[#54665E] block">Gold Recovered</span>
                    <span className="font-mono font-bold text-[#7D5D0F]">
                      {formatNumber(activeVersion.snapshotJson.miningActivities.totals.goldRecoveredGrams ?? 0, 3)} g
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* Synchronized Task Production Summary (Targets vs Actual — Separate Units) */}
            {Array.isArray(activeVersion.snapshotJson?.taskProductionSync?.categorySummaries) && (
              <div className="rounded-lg border border-[#DCE6DF] bg-[#F7FAF8] p-3.5 text-xs space-y-2 overflow-x-auto">
                <p className="font-semibold text-[#0E3B2E]">
                  Synchronized Task Production (Targets vs Actual — Separate Units)
                </p>
                <table className="w-full text-xs">
                  <thead className="text-[#54665E] border-b border-[#DCE6DF]">
                    <tr>
                      <th className="text-left py-1.5 pr-3 font-medium">Task Category</th>
                      <th className="text-left py-1.5 pr-3 font-medium">Unit</th>
                      <th className="text-right py-1.5 px-2 font-medium">Assigned Target</th>
                      <th className="text-right py-1.5 px-2 font-medium">Actual Completed</th>
                      <th className="text-right py-1.5 px-2 font-medium">Achievement %</th>
                      <th className="text-right py-1.5 pl-2 font-medium">Remaining</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E7EFEA] font-mono tabular-nums">
                    {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
                    {activeVersion.snapshotJson.taskProductionSync.categorySummaries.map((s: any) => {
                      const dec = s.measurementUnit === 'GRAMS' ? 3 : 2;
                      return (
                        <tr key={`${s.taskType}-${s.measurementUnit}`}>
                          <td className="py-1.5 pr-3 font-sans font-semibold text-[#13221C]">{s.taskType}</td>
                          <td className="py-1.5 pr-3 font-sans text-[#7D5D0F]">{s.unitDisplay}</td>
                          <td className="py-1.5 px-2 text-right">{formatNumber(s.totalAssignedTarget, dec)}</td>
                          <td className="py-1.5 px-2 text-right font-bold text-[#0E3B2E]">{formatNumber(s.totalActualCompleted, dec)}</td>
                          <td className="py-1.5 px-2 text-right">
                            {s.achievementPercent !== null ? `${formatNumber(s.achievementPercent, 1)}%` : '—'}
                          </td>
                          <td className="py-1.5 pl-2 text-right text-[#8B6510]">
                            {formatNumber(s.totalRemainingQuantity, dec)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* Manager Comments Display */}
            <div className="rounded-lg border border-[#E2E7E3] bg-[#FAFBF9] p-3.5 text-xs space-y-1">
              <p className="font-semibold text-[#13221C]">Manager Comments & Operational Challenges</p>
              <p className={activeVersion.managerComments === 'Manager Comment: Null' ? 'italic text-[#54665E]' : 'text-[#13221C] whitespace-pre-wrap'}>
                {activeVersion.managerComments}
              </p>
            </div>

            {/* Embedded Digital Signature Block */}
            {activeVersion.signatureDataUrl && (
              <div className="rounded-lg border border-[#E2E7E3] bg-white p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <img src={activeVersion.signatureDataUrl} alt="Manager digital signature" className="h-14 object-contain" />
                  <p className="text-[11px] text-[#54665E] mt-1 border-t border-[#D8E0DB] pt-1">Authorized Signature</p>
                </div>
                <div className="text-xs text-[#54665E] space-y-0.5">
                  <p><span className="font-medium text-[#13221C]">Signer:</span> {activeVersion.signerFullName}</p>
                  <p><span className="font-medium text-[#13221C]">Signed:</span> {formatDateTimeTZ(activeVersion.signedAt, user.timeFormat)} EAT</p>
                </div>
              </div>
            )}

            {/* Manager Submit / Resubmit Action */}
            {!detail.report.isLocked &&
              (detail.report.status === 'draft' || detail.report.status === 'correction_required') &&
              user.role === 'manager' && (
                <div className="rounded-lg border border-[#CFE0D7] bg-[#F2F7F4] p-4 space-y-3">
                  <p className="text-sm font-bold text-[#0E3B2E]">Confirm, Apply Digital Signature & Submit</p>
                  <textarea
                    rows={2}
                    value={submitComments}
                    onChange={(e) => setSubmitComments(e.target.value)}
                    placeholder="Optional Manager Comments (leave blank for Manager Comment: Null)"
                    className={INPUT_CLS}
                  />
                  <label className="flex items-start gap-2 text-xs text-[#13221C] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={confirmAttestation}
                      onChange={(e) => setConfirmAttestation(e.target.checked)}
                      className="mt-0.5 accent-[#0E3B2E]"
                    />
                    <span>
                      I confirm these figures are accurate and authorize applying my saved digital
                      signature ({user.fullName || user.email}) to this official report.
                    </span>
                  </label>
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={busy || !confirmAttestation || !user.hasActiveSignature}
                      onClick={() => void handleSubmitSigned()}
                      className={BTN_PRIMARY}
                    >
                      <Send className="w-4 h-4" />
                      {detail.report.status === 'correction_required' ? 'Sign & Resubmit' : 'Sign & Submit to Admin'}
                    </button>
                  </div>
                </div>
              )}

            {/* Admin Approval / Correction Panel */}
            {user.role === 'admin' && !detail.report.isLocked && detail.report.status !== 'draft' && (
              <div className="rounded-lg border border-[#E6D6A6] bg-[#FBF7EB] p-4 space-y-3">
                <p className="text-sm font-bold text-[#0E3B2E]">Admin Review Decision</p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <select
                    value={reviewAction}
                    onChange={(e) => setReviewAction(e.target.value as 'under_review' | 'correction_required' | 'approved')}
                    className={INPUT_CLS}
                  >
                    <option value="approved">Approve & Lock Report</option>
                    <option value="correction_required">Request Corrections</option>
                    <option value="under_review">Mark Under Review</option>
                  </select>
                  <input
                    value={reviewComment}
                    onChange={(e) => setReviewComment(e.target.value)}
                    placeholder={reviewAction === 'correction_required' ? 'Required feedback note…' : 'Optional approval/review note'}
                    className={`${INPUT_CLS} sm:col-span-2`}
                  />
                </div>
                <div className="flex justify-end">
                  <button type="button" disabled={busy} onClick={() => void handleAdminReview()} className={BTN_PRIMARY}>
                    <CheckCircle2 className="w-4 h-4" />
                    Submit Review Decision
                  </button>
                </div>
              </div>
            )}

            {/* Comments & Feedback Thread */}
            <div className="space-y-3 pt-2 border-t border-[#ECEFED]">
              <h3 className="text-xs font-bold text-[#13221C] flex items-center gap-1.5">
                <MessageSquare className="w-3.5 h-3.5" /> Comments & Correction Thread
              </h3>
              <div className="space-y-2 max-h-44 overflow-y-auto">
                {detail.comments.length === 0 ? (
                  <p className="text-xs text-[#54665E]">No feedback comments yet.</p>
                ) : (
                  detail.comments.map((c) => (
                    <div key={c.id} className="rounded-lg bg-[#F6F8F6] px-3 py-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#13221C]">
                          {c.authorName || 'User'} ({c.authorRole}) · {c.commentType.replace(/_/g, ' ')}
                        </span>
                        <span className="font-mono text-[11px] text-[#54665E]">
                          {formatDateTimeTZ(c.createdAt, user.timeFormat)}
                        </span>
                      </div>
                      <p className="mt-1 text-[#34453E]">{c.comment}</p>
                    </div>
                  ))
                )}
              </div>
              <form onSubmit={handlePostComment} className="flex gap-2">
                <input
                  value={threadComment}
                  onChange={(e) => setThreadComment(e.target.value)}
                  placeholder="Add response or feedback comment…"
                  className={`${INPUT_CLS} text-xs`}
                />
                <button type="submit" className={`${BTN_SECONDARY} text-xs py-1.5`}>
                  Post
                </button>
              </form>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
