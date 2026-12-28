import { useEffect, useState, useCallback } from 'react';
import { Bell, CheckCheck } from 'lucide-react';
import { apiFetch, type ClientUser } from '../../lib/api.ts';
import { formatDateTimeTZ } from '../../lib/shared.ts';
import { BTN_SECONDARY, EmptyState, ErrorBanner, LoadingPanel, PageHeader } from '../ui.tsx';

interface NotificationRow {
  id: number;
  title: string;
  message: string;
  type: string;
  entityType: string | null;
  isRead: boolean;
  createdAt: string;
}

export function NotificationsView({
  user,
  onUnreadChange,
  onNavigate,
}: {
  user: ClientUser;
  onUnreadChange: (count: number) => void;
  onNavigate: (view: string) => void;
}) {
  const [items, setItems] = useState<NotificationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ notifications: NotificationRow[]; unreadCount: number }>('/api/notifications');
      setItems(res.notifications);
      onUnreadChange(res.unreadCount);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load notifications.');
    } finally {
      setLoading(false);
    }
  }, [onUnreadChange]);

  useEffect(() => {
    void load();
  }, [load]);

  const markAllRead = async () => {
    await apiFetch('/api/notifications/read-all', { method: 'POST' });
    await load();
  };

  const openNotification = async (n: NotificationRow) => {
    if (!n.isRead) {
      await apiFetch(`/api/notifications/${n.id}/read`, { method: 'PATCH' });
      onUnreadChange(Math.max(0, items.filter((i) => !i.isRead).length - 1));
    }
    if (n.entityType === 'task') onNavigate('tasks_pending');
    else if (n.entityType === 'expense_record') onNavigate('ledger');
    else if (n.entityType === 'capital_contribution') onNavigate('capital');
    else if (n.entityType === 'weekly_report') onNavigate('reports_history');
    else if (n.entityType === 'report_request') onNavigate('reports_generate');
    else if (n.entityType === 'gold_production' || n.entityType === 'mining_activity') onNavigate('gold');
    else if (n.entityType === 'user') onNavigate('settings');
    else await load();
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Notifications"
        description="Real-time alerts for task updates, expenses, gold production logs, report submissions, and Admin feedback."
        actions={
          <button type="button" onClick={() => void markAllRead()} className={`${BTN_SECONDARY} text-xs py-1.5`}>
            <CheckCheck className="w-3.5 h-3.5" />
            Mark all read
          </button>
        }
      />

      {error && <ErrorBanner message={error} />}

      {loading ? (
        <LoadingPanel />
      ) : items.length === 0 ? (
        <EmptyState
          title="No notifications yet"
          description="You will be alerted here whenever tasks change, expenses are logged, or reports move through review."
        />
      ) : (
        <div className="rounded-xl border border-[#E2E7E3] bg-white divide-y divide-[#ECEFED]">
          {items.map((n) => (
            <button
              key={n.id}
              type="button"
              onClick={() => void openNotification(n)}
              className={`w-full text-left px-5 py-4 flex items-start gap-3.5 hover:bg-[#FAFBF9] transition-colors ${
                !n.isRead ? 'bg-[#F4F8F5]' : ''
              }`}
            >
              <Bell className={`w-4 h-4 mt-0.5 shrink-0 ${!n.isRead ? 'text-[#C89B2E]' : 'text-[#8FA098]'}`} />
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <p className={`text-sm ${!n.isRead ? 'font-bold text-[#0E3B2E]' : 'font-medium text-[#13221C]'}`}>
                    {n.title}
                  </p>
                  <span className="font-mono text-[11px] text-[#54665E] whitespace-nowrap">
                    {formatDateTimeTZ(n.createdAt, user.timeFormat)}
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-[#54665E]">{n.message}</p>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
