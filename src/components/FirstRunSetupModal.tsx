import { useState, type FormEvent } from 'react';
import { apiFetch, type ClientUser } from '../lib/api.ts';
import { SignaturePad } from './SignaturePad.tsx';
import { BrandLogoMark, BTN_PRIMARY, ErrorBanner, INPUT_CLS } from './ui.tsx';

export function FirstRunSetup({
  user,
  onCompleted,
}: {
  user: ClientUser;
  onCompleted: (u: ClientUser) => void;
}) {
  const [fullName, setFullName] = useState(user.fullName || '');
  const [phone, setPhone] = useState(user.phone || '');
  const [jobTitle, setJobTitle] = useState(
    user.jobTitle || (user.role === 'admin' ? 'Owner / Administrator' : 'Business Manager'),
  );
  const [timeFormat, setTimeFormat] = useState<'24h' | '12h'>(user.timeFormat || '24h');
  const [signature, setSignature] = useState<{ dataUrl: string; method: 'drawn' | 'uploaded' } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const needsSignature = user.role === 'manager' && !user.hasActiveSignature;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (needsSignature && !signature) {
      setError('A digital signature is required to complete Business Manager setup.');
      return;
    }
    setBusy(true);
    try {
      const data = await apiFetch<{ user: ClientUser }>('/api/auth/complete-setup', {
        method: 'POST',
        body: JSON.stringify({
          fullName,
          phone,
          jobTitle,
          timeFormat,
          signatureDataUrl: signature?.dataUrl,
          signatureMethod: signature?.method,
        }),
      });
      onCompleted(data.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save setup.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F6F7F5] flex items-center justify-center p-4 sm:p-8">
      <div className="w-full max-w-xl rounded-xl border border-[#E2E7E3] bg-white p-6 sm:p-8 space-y-6">
        <div className="flex items-center justify-between gap-4 pb-4 border-b border-[#E2E7E3]">
          <BrandLogoMark />
          <span className="text-xs font-medium text-[#54665E]">
            {user.role === 'admin' ? 'Owner Admin Setup' : 'Business Manager Setup'}
          </span>
        </div>

        <div>
          <h1 className="font-display text-2xl font-bold text-[#13221C]">Complete Account Setup</h1>
          <p className="mt-1 text-sm text-[#54665E]">
            Confirm your registered name and display preferences
            {needsSignature ? ', and configure your digital signature for weekly PDF reports.' : '.'}
          </p>
        </div>

        {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-[#34453E] mb-1">Full Registered Name</label>
            <input
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Full legal name"
              className={INPUT_CLS}
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-[#34453E] mb-1">Phone Number</label>
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+255 7XX XXX XXX"
                className={INPUT_CLS}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#34453E] mb-1">Job Title</label>
              <input
                value={jobTitle}
                onChange={(e) => setJobTitle(e.target.value)}
                className={INPUT_CLS}
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#34453E] mb-1">Time Display Format (EAT UTC+3)</label>
            <select
              value={timeFormat}
              onChange={(e) => setTimeFormat(e.target.value as '24h' | '12h')}
              className={INPUT_CLS}
            >
              <option value="24h">24-hour format (Default — e.g. 14:30)</option>
              <option value="12h">12-hour format (e.g. 02:30 PM)</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#34453E] mb-1.5">
              Digital Signature {needsSignature ? '(Required)' : '(Optional)'}
            </label>
            <SignaturePad onChange={setSignature} />
          </div>
          <button type="submit" disabled={busy} className={`${BTN_PRIMARY} w-full py-2.5`}>
            {busy ? 'Saving Setup…' : 'Save & Enter Workspace'}
          </button>
        </form>
      </div>
    </div>
  );
}
