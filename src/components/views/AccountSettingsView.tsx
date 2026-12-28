import { useEffect, useState, useCallback, type FormEvent } from 'react';
import { Copy, KeyRound, ShieldAlert, UserCheck } from 'lucide-react';
import { apiFetch, type ClientUser } from '../../lib/api.ts';
import { formatDateTimeTZ } from '../../lib/shared.ts';
import { SignaturePad } from '../SignaturePad.tsx';
import { BTN_GOLD, BTN_PRIMARY, BTN_SECONDARY, ErrorBanner, INPUT_CLS, PageHeader, SuccessBanner } from '../ui.tsx';

interface ManagedUser {
  id: number;
  email: string;
  role: string;
  isActive: boolean;
  setupCompleted: boolean;
  fullName: string | null;
  phone: string | null;
  lastLoginAt: string | null;
  hasActiveSignature: boolean;
  hasPendingReset?: boolean;
  signatureUpdatedAt: string | null;
}

export function AccountSettingsView({
  user,
  onUserUpdated,
}: {
  user: ClientUser;
  onUserUpdated: (u: ClientUser) => void;
}) {
  const [fullName, setFullName] = useState(user.fullName);
  const [phone, setPhone] = useState(user.phone);
  const [jobTitle, setJobTitle] = useState(user.jobTitle);
  const [timeFormat, setTimeFormat] = useState<'24h' | '12h'>(user.timeFormat);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');

  const [sigDraft, setSigDraft] = useState<{ dataUrl: string; method: 'drawn' | 'uploaded' } | null>(null);
  const [sigHistory, setSigHistory] = useState<Array<{ id: number; signatureDataUrl: string; method: string; isActive: boolean; createdAt: string }>>([]);

  // Admin user management
  const [usersList, setUsersList] = useState<ManagedUser[]>([]);
  const [issuedCodeInfo, setIssuedCodeInfo] = useState<{ email: string; code: string; label: string } | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadExtras = useCallback(async () => {
    try {
      const sigRes = await apiFetch<{ signatures: typeof sigHistory }>('/api/account/signatures');
      setSigHistory(sigRes.signatures);
      if (user.role === 'admin') {
        const uRes = await apiFetch<{ users: ManagedUser[] }>('/api/admin/users');
        setUsersList(uRes.users);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load settings.');
    }
  }, [user.role]);

  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [copiedCode, setCopiedCode] = useState(false);

  useEffect(() => {
    setFullName(user.fullName);
    setPhone(user.phone);
    setJobTitle(user.jobTitle);
    setTimeFormat(user.timeFormat);
  }, [user.fullName, user.phone, user.jobTitle, user.timeFormat]);

  useEffect(() => {
    void loadExtras();
  }, [loadExtras]);

  const activeSig = sigHistory.find((s) => s.isActive);

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ user: ClientUser }>('/api/account/profile', {
        method: 'PUT',
        body: JSON.stringify({ fullName, phone, jobTitle, timeFormat }),
      });
      onUserUpdated(res.user);
      setNotice('Profile and time display settings updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update profile.');
    } finally {
      setBusy(false);
    }
  };

  const handleSavePassword = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters.');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setError('New passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      await apiFetch('/api/account/password', {
        method: 'PUT',
        body: JSON.stringify({ currentPassword: currentPassword || undefined, newPassword }),
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      setNotice('Password updated securely.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update password.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSignature = async () => {
    if (!sigDraft) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetch('/api/account/signature', {
        method: 'POST',
        body: JSON.stringify({ signatureDataUrl: sigDraft.dataUrl, method: sigDraft.method }),
      });
      setSigDraft(null);
      const me = await apiFetch<{ user: ClientUser }>('/api/auth/me');
      onUserUpdated(me.user);
      await loadExtras();
      setNotice('Digital signature updated. It will apply only to future reports; prior signed reports remain intact.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update signature.');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleAccess = async (target: ManagedUser) => {
    setError(null);
    try {
      await apiFetch(`/api/admin/users/${target.id}/access`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !target.isActive }),
      });
      setNotice(`Account access updated for ${target.email}.`);
      await loadExtras();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update access.');
    }
  };

  const handleIssueReset = async (target: ManagedUser) => {
    setError(null);
    try {
      const res = await apiFetch<{ email: string; resetCode: string }>(`/api/admin/users/${target.id}/reset-password`, {
        method: 'POST',
      });
      setIssuedCodeInfo({
        email: res.email,
        code: res.resetCode,
        label: `24-hour password reset code generated. Share it securely with the user so they can set a new password under the ${target.role === 'admin' ? 'Admin' : 'Business Manager'} Reset tab.`,
      });
      await loadExtras();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to issue reset code.');
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Account Settings"
        description="Manage profile details, timezone clock preference (Africa/Dar_es_Salaam), password, digital signature, and account access."
      />

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
      {notice && <SuccessBanner message={notice} onDismiss={() => setNotice(null)} />}

      {issuedCodeInfo && (
        <div className="rounded-xl border border-[#C89B2E] bg-[#FBF7EB] p-4 space-y-2">
          <p className="text-xs font-semibold text-[#7D5D0F]">{issuedCodeInfo.label}</p>
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs text-[#13221C]">Email: <strong>{issuedCodeInfo.email}</strong></span>
            <span className="font-mono text-base font-bold tracking-wider text-[#0E3B2E] bg-white px-3 py-1 rounded border border-[#E6D6A6]">
              {issuedCodeInfo.code}
            </span>
            <button
              type="button"
              onClick={async () => {
                try {
                  if (navigator.clipboard && navigator.clipboard.writeText) {
                    await navigator.clipboard.writeText(issuedCodeInfo.code);
                  } else {
                    const ta = document.createElement('textarea');
                    ta.value = issuedCodeInfo.code;
                    ta.style.position = 'fixed';
                    ta.style.opacity = '0';
                    document.body.appendChild(ta);
                    ta.select();
                    document.execCommand('copy');
                    ta.remove();
                  }
                  setCopiedCode(true);
                  setTimeout(() => setCopiedCode(false), 2000);
                } catch {
                  setError('Unable to copy automatically. Select and copy the code manually.');
                }
              }}
              className={`${BTN_SECONDARY} py-1 px-2.5 text-xs`}
            >
              <Copy className="w-3.5 h-3.5" /> {copiedCode ? 'Copied!' : 'Copy Code'}
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Profile Form */}
        <form onSubmit={handleSaveProfile} className="rounded-xl border border-[#E2E7E3] bg-white p-5 space-y-4">
          <h2 className="font-display text-base font-bold text-[#13221C]">Profile & Time Display</h2>
          <div>
            <label className="block text-xs font-medium text-[#34453E] mb-1">Full Registered Name</label>
            <input required value={fullName} onChange={(e) => setFullName(e.target.value)} className={INPUT_CLS} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#34453E] mb-1">Phone</label>
              <input value={phone} onChange={(e) => setPhone(e.target.value)} className={INPUT_CLS} />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#34453E] mb-1">Job Title</label>
              <input value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} className={INPUT_CLS} />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#34453E] mb-1">Time Display Preference (UTC+3)</label>
            <select value={timeFormat} onChange={(e) => setTimeFormat(e.target.value as '24h' | '12h')} className={INPUT_CLS}>
              <option value="24h">24-hour format (Default)</option>
              <option value="12h">12-hour format (AM/PM)</option>
            </select>
          </div>
          <button type="submit" disabled={busy} className={BTN_PRIMARY}>Save Profile</button>
        </form>

        {/* Password Form */}
        <form onSubmit={handleSavePassword} className="rounded-xl border border-[#E2E7E3] bg-white p-5 space-y-4">
          <h2 className="font-display text-base font-bold text-[#13221C] flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#0E3B2E]" /> Password & Credentials
          </h2>
          <div>
            <label className="block text-xs font-medium text-[#34453E] mb-1">Current Password (if already set)</label>
            <input type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} className={INPUT_CLS} />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#34453E] mb-1">New Password (min 8 characters)</label>
            <input type="password" minLength={8} required value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className={INPUT_CLS} />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#34453E] mb-1">Confirm New Password</label>
            <input type="password" minLength={8} required value={confirmNewPassword} onChange={(e) => setConfirmNewPassword(e.target.value)} className={INPUT_CLS} />
          </div>
          <button type="submit" disabled={busy} className={BTN_SECONDARY}>Update Password</button>
        </form>
      </div>

      {/* Digital Signature Studio */}
      <div className="rounded-xl border border-[#E2E7E3] bg-white p-5 sm:p-6 space-y-4">
        <div>
          <h2 className="font-display text-base font-bold text-[#13221C]">Digital Signature Studio</h2>
          <p className="text-xs text-[#54665E] mt-0.5">
            Your active signature is inserted automatically into submitted PDF reports. Updating your signature applies only to future reports; all previous signatures are permanently preserved.
          </p>
        </div>

        <SignaturePad onChange={setSigDraft} existingUrl={activeSig?.signatureDataUrl} />

        {sigDraft && (
          <div className="flex justify-end">
            <button type="button" disabled={busy} onClick={() => void handleSaveSignature()} className={BTN_GOLD}>
              Save New Active Signature
            </button>
          </div>
        )}

        {sigHistory.length > 0 && (
          <div className="pt-4 border-t border-[#ECEFED]">
            <p className="text-xs font-semibold text-[#54665E] mb-2">Preserved Signature Archive</p>
            <div className="flex flex-wrap gap-3">
              {sigHistory.map((s) => (
                <div key={s.id} className="p-2.5 rounded-lg border border-[#E2E7E3] bg-[#FAFBF9]">
                  <img src={s.signatureDataUrl} alt="Archived signature" className="h-10 object-contain" />
                  <p className="mt-1 text-[10px] font-mono text-[#54665E]">
                    {s.isActive ? 'ACTIVE' : 'ARCHIVED'} · {formatDateTimeTZ(s.createdAt, user.timeFormat)}
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Admin Only: Registered Accounts Directory & Access Control */}
      {user.role === 'admin' && (
        <div className="rounded-xl border border-[#E2E7E3] bg-white p-5 sm:p-6 space-y-5">
          <div>
            <h2 className="font-display text-base font-bold text-[#13221C]">User Accounts & Access Control</h2>
            <p className="text-xs text-[#54665E] mt-0.5">
              Admins and Business Managers register independently with their own email and password. Review registered accounts, issue one-time password reset codes, or suspend access here.
            </p>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-xs text-[#54665E] border-b border-[#E2E7E3]">
                <tr>
                  <th className="text-left py-2 pr-4 font-medium">User</th>
                  <th className="text-left py-2 px-3 font-medium">Role</th>
                  <th className="text-left py-2 px-3 font-medium">Status / Setup</th>
                  <th className="text-left py-2 px-3 font-medium">Signature</th>
                  <th className="text-right py-2 pl-3 font-medium">Access Controls</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#ECEFED]">
                {usersList.map((u) => (
                  <tr key={u.id}>
                    <td className="py-3 pr-4">
                      <p className="font-medium text-[#13221C]">{u.fullName || 'Pending Name'}</p>
                      <p className="text-xs text-[#54665E]">{u.email}</p>
                    </td>
                    <td className="py-3 px-3 text-xs capitalize font-medium">{u.role}</td>
                    <td className="py-3 px-3 text-xs">
                      <span className={u.isActive ? 'text-[#0E5A3D] font-medium' : 'text-[#B42318] font-semibold'}>
                        {u.isActive ? 'Active' : 'Suspended'}
                      </span>
                      {' · '}
                      <span className="text-[#54665E]">{u.setupCompleted ? 'Configured' : 'Pending setup'}</span>
                    </td>
                    <td className="py-3 px-3 text-xs text-[#54665E]">
                      {u.hasActiveSignature ? 'On file' : 'Missing'}
                    </td>
                    <td className="py-3 pl-3 text-right whitespace-nowrap space-x-3">
                      {u.id !== user.id && (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleIssueReset(u)}
                            className="text-xs font-medium text-[#0E3B2E] hover:underline"
                          >
                            Reset Code
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleToggleAccess(u)}
                            className={`inline-flex items-center gap-1 text-xs font-semibold ${u.isActive ? 'text-[#B42318]' : 'text-[#0E5A3D]'} hover:underline`}
                          >
                            {u.isActive ? <ShieldAlert className="w-3.5 h-3.5" /> : <UserCheck className="w-3.5 h-3.5" />}
                            {u.isActive ? 'Suspend' : 'Reactivate'}
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
