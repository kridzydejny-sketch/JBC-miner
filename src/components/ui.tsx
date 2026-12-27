import type { ReactNode } from 'react';
import { AlertCircle, CheckCircle2, X } from 'lucide-react';
import { TASK_STATUS_META, REPORT_STATUS_LABEL, type ReportStatus, type TaskStatus } from '../lib/shared.ts';

export function BrandLogoMark({ dark = false }: { dark?: boolean }) {
  return (
    <div className="inline-flex items-center gap-2.5 shrink-0">
      <svg
        width="32"
        height="32"
        viewBox="0 0 36 36"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="shrink-0"
      >
        <rect
          width="36"
          height="36"
          rx="8"
          fill={dark ? '#C89B2E' : '#0E3B2E'}
        />
        <path
          d="M18 7L27.5 14.5L23.5 27H12.5L8.5 14.5L18 7Z"
          stroke={dark ? '#08231B' : '#DFB74E'}
          strokeWidth="2"
          strokeLinejoin="round"
        />
        <path
          d="M18 12.5L22.5 16.5L18 23.5L13.5 16.5L18 12.5Z"
          fill={dark ? '#08231B' : '#DFB74E'}
        />
      </svg>
      <span
        className={`font-display text-lg font-bold tracking-tight whitespace-nowrap ${
          dark ? 'text-white' : 'text-[#0E3B2E]'
        }`}
      >
        JBC Miner
      </span>
    </div>
  );
}

export function TaskStatusInline({ status }: { status: TaskStatus }) {
  const meta = TASK_STATUS_META[status] ?? TASK_STATUS_META.pending;
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${meta.textClass}`}>
      <span aria-hidden="true">{meta.emoji}</span>
      <span>{meta.label}</span>
    </span>
  );
}

export function ReportStatusText({ status }: { status: string }) {
  const label = REPORT_STATUS_LABEL[status as ReportStatus] ?? status;
  const colorMap: Record<string, string> = {
    approved: 'text-[#0E5A3D] font-semibold',
    submitted: 'text-[#1B634E] font-medium',
    resubmitted: 'text-[#1B634E] font-medium',
    under_review: 'text-[#8B6510] font-medium',
    correction_required: 'text-[#B42318] font-semibold',
    draft: 'text-[#54665E]',
  };
  return <span className={`text-xs whitespace-nowrap ${colorMap[status] ?? 'text-[#54665E]'}`}>{label}</span>;
}

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-[#E2E7E3]">
      <div className="min-w-0">
        <h1 className="text-2xl font-bold tracking-tight text-[#13221C]">{title}</h1>
        {description && <p className="mt-1 text-sm text-[#54665E]">{description}</p>}
      </div>
      {actions && <div className="flex items-center gap-2.5 flex-wrap shrink-0">{actions}</div>}
    </div>
  );
}

export function MetricCell({
  label,
  value,
  hint,
  alert = false,
  accent = false,
}: {
  label: string;
  value: string;
  hint?: string;
  alert?: boolean;
  accent?: boolean;
}) {
  return (
    <div
      className={`p-4 sm:p-5 rounded-xl border ${
        alert
          ? 'bg-[#FEF3F2] border-[#FECDCA]'
          : accent
            ? 'bg-[#0E3B2E] border-[#0E3B2E] text-white'
            : 'bg-white border-[#E2E7E3]'
      }`}
    >
      <p
        className={`text-xs font-medium ${
          alert ? 'text-[#B42318]' : accent ? 'text-[#DFB74E]' : 'text-[#54665E]'
        }`}
      >
        {label}
      </p>
      <p
        className={`mt-2 font-mono text-xl sm:text-2xl font-semibold tracking-tight tabular-nums ${
          alert ? 'text-[#B42318]' : accent ? 'text-white' : 'text-[#13221C]'
        }`}
      >
        {value}
      </p>
      {hint && (
        <p
          className={`mt-1.5 text-xs ${
            alert ? 'text-[#B42318]/80' : accent ? 'text-[#DCE5E0]' : 'text-[#54665E]'
          }`}
        >
          {hint}
        </p>
      )}
    </div>
  );
}

export function ErrorBanner({ message, onDismiss }: { message: string; onDismiss?: () => void }) {
  return (
    <div
      role="alert"
      className="flex items-start gap-2.5 rounded-lg border border-[#FECDCA] bg-[#FEF3F2] px-4 py-3 text-sm text-[#B42318]"
    >
      <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
      <span className="flex-1">{message}</span>
      {onDismiss && (
        <button type="button" onClick={onDismiss} className="p-0.5 hover:opacity-70" aria-label="Dismiss error">
          <X className="w-4 h-4" />
        </button>
      )}
    </div>
  );
}

export function SuccessBanner({ message, onDismiss }: { message: string; onDismiss?: () => void }) {
  return (
    <div className="flex items-start gap-2.5 rounded-lg border border-[#ABEFC6] bg-[#ECFDF3] px-4 py-3 text-sm text-[#067647]">
      <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
      <span className="flex-1">{message}</span>
      {onDismiss && (
        <button type="button" onClick={onDismiss} className="p-0.5 hover:opacity-70" aria-label="Dismiss notice">
          <X className="w-4 h-4" />
        </button>
      )}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="rounded-xl border border-[#E2E7E3] bg-white px-6 py-12 text-center">
      <p className="font-display text-base font-semibold text-[#13221C]">{title}</p>
      <p className="mt-1.5 text-sm text-[#54665E] max-w-md mx-auto">{description}</p>
      {action && <div className="mt-5 flex justify-center">{action}</div>}
    </div>
  );
}

export function LoadingPanel() {
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="h-24 rounded-xl bg-white border border-[#E2E7E3] animate-pulse" />
        ))}
      </div>
      <div className="h-64 rounded-xl bg-white border border-[#E2E7E3] animate-pulse" />
    </div>
  );
}

export function Modal({
  open,
  title,
  subtitle,
  onClose,
  children,
  wide = false,
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#08231B]/55 backdrop-blur-[1px]">
      <div
        role="dialog"
        aria-modal="true"
        className={`w-full ${
          wide ? 'max-w-3xl' : 'max-w-lg'
        } max-h-[90vh] overflow-y-auto rounded-xl border border-[#E2E7E3] bg-white shadow-xl`}
      >
        <div className="sticky top-0 z-10 flex items-start justify-between gap-4 px-5 py-4 border-b border-[#E2E7E3] bg-white">
          <div>
            <h2 className="font-display text-lg font-bold text-[#13221C]">{title}</h2>
            {subtitle && <p className="mt-0.5 text-xs text-[#54665E]">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#54665E] hover:bg-[#EEF1EE] hover:text-[#13221C] transition-colors"
            aria-label="Close dialog"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

export const INPUT_CLS =
  'w-full rounded-lg border border-[#CFD7D2] bg-white px-3 py-2 text-sm text-[#13221C] placeholder:text-[#7B8B83] focus:border-[#0E3B2E] focus:ring-2 focus:ring-[#C89B2E]/25 focus:outline-none transition-colors';

export const BTN_PRIMARY =
  'inline-flex items-center justify-center gap-2 rounded-lg bg-[#0E3B2E] px-4 py-2 text-sm font-medium text-white hover:bg-[#144D3C] disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0';

export const BTN_GOLD =
  'inline-flex items-center justify-center gap-2 rounded-lg bg-[#C89B2E] px-4 py-2 text-sm font-semibold text-[#08231B] hover:bg-[#B48A24] disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0';

export const BTN_SECONDARY =
  'inline-flex items-center justify-center gap-2 rounded-lg border border-[#CFD7D2] bg-white px-4 py-2 text-sm font-medium text-[#13221C] hover:bg-[#F2F5F3] disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0';
