import { useEffect, useState, useCallback } from 'react';
import { Search } from 'lucide-react';
import { apiFetch, type ClientUser } from '../../lib/api.ts';
import { formatDateTimeTZ } from '../../lib/shared.ts';
import { EmptyState, ErrorBanner, INPUT_CLS, LoadingPanel, PageHeader } from '../ui.tsx';

interface AuditRow {
  id: number;
  actorEmail: string | null;
  actorRole: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  summary: string;
  isBackdated: boolean;
  backdateReason: string | null;
  createdAt: string;
}

export function AuditLogsView({ user }: { user: ClientUser }) {
  const [logs, setLogs] = useState<AuditRow[]>([]);
  const [search, setSearch] = useState('');
  const [backdatedOnly, setBackdatedOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (backdatedOnly) qs.set('backdatedOnly', 'true');
      if (search.trim()) qs.set('search', search.trim());
      const res = await apiFetch<{ logs: AuditRow[] }>(`/api/audit-logs?${qs.toString()}`);
      setLogs(res.logs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load audit logs.');
    } finally {
      setLoading(false);
    }
  }, [backdatedOnly, search]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Audit Logs"
        description="Immutable record of system actions, approvals, capital changes, signature updates, and backdated entries."
      />

      {error && <ErrorBanner message={error} />}

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative max-w-sm w-full">
          <Search className="w-4 h-4 text-[#7B8B83] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search action, user, entity…"
            className={`${INPUT_CLS} pl-9`}
          />
        </div>
        <label className="inline-flex items-center gap-2 text-xs font-medium text-[#34453E] cursor-pointer">
          <input
            type="checkbox"
            checked={backdatedOnly}
            onChange={(e) => setBackdatedOnly(e.target.checked)}
            className="accent-[#0E3B2E]"
          />
          Show backdated entries only
        </label>
      </div>

      {loading ? (
        <LoadingPanel />
      ) : logs.length === 0 ? (
        <EmptyState title="No audit events match this filter" description="All sensitive operations are logged automatically with Tanzania timestamps." />
      ) : (
        <div className="rounded-xl border border-[#E2E7E3] bg-white overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-[#F6F8F6] text-xs text-[#54665E] border-b border-[#E2E7E3]">
              <tr>
                <th className="text-left px-4 py-3 font-medium">Timestamp (EAT)</th>
                <th className="text-left px-4 py-3 font-medium">Actor</th>
                <th className="text-left px-4 py-3 font-medium">Action</th>
                <th className="text-left px-4 py-3 font-medium">Summary</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#ECEFED]">
              {logs.map((l) => (
                <tr key={l.id} className="hover:bg-[#FAFBF9]">
                  <td className="px-4 py-3 font-mono text-xs text-[#54665E] whitespace-nowrap">
                    {formatDateTimeTZ(l.createdAt, user.timeFormat)}
                  </td>
                  <td className="px-4 py-3 text-xs">
                    <span className="text-[#13221C] font-medium block">{l.actorEmail || 'System'}</span>
                    <span className="text-[#54665E] capitalize">{l.actorRole || ''}</span>
                  </td>
                  <td className="px-4 py-3 text-xs font-mono text-[#0E3B2E] whitespace-nowrap">
                    {l.action}
                  </td>
                  <td className="px-4 py-3 text-xs text-[#13221C]">
                    {l.summary}
                    {l.isBackdated && (
                      <span className="block text-[#B42318] font-medium mt-0.5">
                        Backdate Reason: {l.backdateReason}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
