import { useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Briefcase,
  KeyRound,
  RotateCcw,
  ShieldCheck,
  UserPlus,
} from 'lucide-react';
import { apiFetch, setSessionToken, type ClientUser } from '../lib/api.ts';
import { BrandLogoMark, BTN_GOLD, BTN_PRIMARY, BTN_SECONDARY, ErrorBanner, INPUT_CLS, SuccessBanner } from './ui.tsx';
import { SignaturePad } from './SignaturePad.tsx';
import { PROJECT_INFO } from '../lib/shared.ts';
import mineLandscapeImg from '../assets/images/jbc_mine_landscape_1798364665621.jpg';

interface AuthPortalProps {
  hasAdmin?: boolean;
  onAuthenticated: (user: ClientUser) => void;
}

type PortalRole = 'admin' | 'manager';
type PortalMode = 'login' | 'register' | 'reset';

export function AuthPortal({ onAuthenticated }: AuthPortalProps) {
  const [selectedRole, setSelectedRole] = useState<PortalRole | null>(null);
  const [mode, setMode] = useState<PortalMode>('login');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Shared login state
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  // Registration state (independent per role)
  const [regName, setRegName] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPhone, setRegPhone] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regConfirmPassword, setRegConfirmPassword] = useState('');
  const [regTimeFormat, setRegTimeFormat] = useState<'24h' | '12h'>('24h');
  const [regSignature, setRegSignature] = useState<{ dataUrl: string; method: 'drawn' | 'uploaded' } | null>(null);

  // Password reset state
  const [resetReqEmail, setResetReqEmail] = useState('');
  const [resetEmail, setResetEmail] = useState('');
  const [resetCode, setResetCode] = useState('');
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState('');

  const clearFeedback = () => {
    setError(null);
    setNotice(null);
  };

  const selectPortal = (role: PortalRole) => {
    setSelectedRole(role);
    setMode('login');
    clearFeedback();
    setLoginEmail('');
    setLoginPassword('');
    setRegName('');
    setRegEmail('');
    setRegPhone('');
    setRegPassword('');
    setRegConfirmPassword('');
    setRegSignature(null);
    setResetReqEmail('');
    setResetEmail('');
    setResetCode('');
    setResetNewPassword('');
    setResetConfirmPassword('');
  };

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedRole) return;
    clearFeedback();
    setBusy(true);
    try {
      const data = await apiFetch<{ token: string; user: ClientUser }>('/api/auth/login', {
        method: 'POST',
        requireAuth: false,
        body: JSON.stringify({
          email: loginEmail,
          password: loginPassword,
          expectedRole: selectedRole,
        }),
      });
      setSessionToken(data.token);
      onAuthenticated(data.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleRegister = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedRole) return;
    clearFeedback();

    const trimmedName = regName.trim();
    const trimmedEmail = regEmail.trim().toLowerCase();
    if (trimmedName.length < 2) {
      setError('Please enter your full name (at least 2 characters).');
      return;
    }
    if (regPassword.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (regPassword !== regConfirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    if (selectedRole === 'manager' && !regSignature) {
      setError('Please draw or upload your digital signature so it can be inserted automatically into reports.');
      return;
    }

    setBusy(true);
    try {
      const endpoint =
        selectedRole === 'admin' ? '/api/auth/register-admin' : '/api/auth/register-manager';
      const payload =
        selectedRole === 'admin'
          ? {
              fullName: trimmedName,
              email: trimmedEmail,
              phone: regPhone.trim(),
              password: regPassword,
              timeFormat: regTimeFormat,
            }
          : {
              fullName: trimmedName,
              email: trimmedEmail,
              phone: regPhone.trim(),
              password: regPassword,
              timeFormat: regTimeFormat,
              signatureDataUrl: regSignature?.dataUrl,
              signatureMethod: regSignature?.method,
            };

      const data = await apiFetch<{ token: string; user: ClientUser }>(endpoint, {
        method: 'POST',
        requireAuth: false,
        body: JSON.stringify(payload),
      });
      setSessionToken(data.token);
      onAuthenticated(data.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Account creation failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleRequestReset = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedRole) return;
    clearFeedback();
    setBusy(true);
    try {
      const data = await apiFetch<{ message: string }>('/api/auth/request-password-reset', {
        method: 'POST',
        requireAuth: false,
        body: JSON.stringify({ email: resetReqEmail, expectedRole: selectedRole }),
      });
      setResetEmail(resetReqEmail);
      setNotice(data.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit password reset request.');
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteReset = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedRole) return;
    clearFeedback();

    if (resetNewPassword !== resetConfirmPassword) {
      setError('New passwords do not match.');
      return;
    }

    setBusy(true);
    try {
      const data = await apiFetch<{ message: string }>('/api/auth/reset-password', {
        method: 'POST',
        requireAuth: false,
        body: JSON.stringify({
          email: resetEmail,
          resetCode,
          newPassword: resetNewPassword,
          expectedRole: selectedRole,
        }),
      });
      setLoginEmail(resetEmail);
      setLoginPassword('');
      setResetCode('');
      setResetNewPassword('');
      setResetConfirmPassword('');
      setMode('login');
      setNotice(data.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reset password.');
    } finally {
      setBusy(false);
    }
  };

  const isAdminPortal = selectedRole === 'admin';
  const roleLabel = isAdminPortal ? 'Admin' : 'Business Manager';

  return (
    <div className="min-h-screen grid grid-cols-1 lg:grid-cols-12 bg-[#F6F7F5]">
      {/* Left visual panel */}
      <div className="relative hidden lg:flex lg:col-span-6 xl:col-span-7 flex-col justify-between p-12 bg-[#08231B] overflow-hidden">
        <img
          src={mineLandscapeImg}
          alt="Gold mining and mineral processing site in Tanga Region, Tanzania"
          referrerPolicy="no-referrer"
          className="absolute inset-0 w-full h-full object-cover opacity-55"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-[#08231B] via-[#0E3B2E]/65 to-[#08231B]/75" />

        <div className="relative z-10">
          <BrandLogoMark dark />
        </div>

        <div className="relative z-10 max-w-xl space-y-6">
          <h1 className="font-display text-4xl xl:text-5xl font-bold text-white leading-[1.1] tracking-tight">
            Integrated Gold Mining Management
          </h1>
          <p className="text-base text-[#E2ECE6] leading-relaxed">
            Unified capital tracking, operational task oversight, expense verification, doré gold
            production logs, digital signatures, and executive weekly & monthly PDF reporting for{' '}
            {PROJECT_INFO.location}.
          </p>
          <div className="grid grid-cols-3 gap-6 pt-6 border-t border-white/20">
            <div>
              <p className="text-xs text-[#DFB74E]">Currency</p>
              <p className="mt-1 font-mono text-sm font-medium text-white">TZS (Shillings)</p>
            </div>
            <div>
              <p className="text-xs text-[#DFB74E]">Timezone</p>
              <p className="mt-1 font-mono text-sm font-medium text-white">Dar es Salaam (UTC+3)</p>
            </div>
            <div>
              <p className="text-xs text-[#DFB74E]">Date Standard</p>
              <p className="mt-1 font-mono text-sm font-medium text-white">DD/MM/YYYY</p>
            </div>
          </div>
        </div>

        <p className="relative z-10 text-xs text-[#B9CEC3]">
          JBC Miner Operations Portal · Independent Admin & Business Manager Access
        </p>
      </div>

      {/* Right auth portal panel */}
      <div className="lg:col-span-6 xl:col-span-5 flex flex-col justify-center px-6 py-10 sm:px-12 lg:px-14">
        <div className="w-full max-w-md mx-auto space-y-6">
          <div className="lg:hidden pb-2">
            <BrandLogoMark />
            <p className="mt-1 text-xs text-[#54665E]">{PROJECT_INFO.location}</p>
          </div>

          {/* STEP 1: Role Chooser (ALWAYS shown first) */}
          {!selectedRole && (
            <div className="space-y-6">
              <div>
                <h2 className="font-display text-2xl font-bold text-[#13221C]">
                  Welcome to JBC Miner
                </h2>
                <p className="mt-1.5 text-sm text-[#54665E]">
                  Choose your account type to sign in or create a new account.
                </p>
              </div>

              <div className="space-y-4">
                <button
                  type="button"
                  onClick={() => selectPortal('admin')}
                  className="w-full text-left rounded-xl border-2 border-[#0E3B2E] bg-[#0E3B2E] hover:bg-[#145240] transition-colors p-5 flex items-center justify-between gap-4 group"
                >
                  <div className="flex items-start gap-3.5">
                    <div className="w-11 h-11 rounded-lg bg-[#C89B2E] text-[#08231B] flex items-center justify-center shrink-0">
                      <ShieldCheck className="w-6 h-6" />
                    </div>
                    <div>
                      <p className="font-display text-sm font-bold tracking-wide text-white uppercase">
                        LOG IN AS ADMIN
                      </p>
                      <p className="mt-1 text-xs text-[#DCE5E0]">
                        Capital oversight, approvals, audit logs, and full administration.
                      </p>
                    </div>
                  </div>
                  <ArrowRight className="w-5 h-5 text-[#DFB74E] shrink-0 transition-transform group-hover:translate-x-0.5" />
                </button>

                <button
                  type="button"
                  onClick={() => selectPortal('manager')}
                  className="w-full text-left rounded-xl border-2 border-[#C89B2E] bg-white hover:bg-[#FBF7EB] transition-colors p-5 flex items-center justify-between gap-4 group"
                >
                  <div className="flex items-start gap-3.5">
                    <div className="w-11 h-11 rounded-lg bg-[#0E3B2E] text-[#DFB74E] flex items-center justify-center shrink-0">
                      <Briefcase className="w-6 h-6" />
                    </div>
                    <div>
                      <p className="font-display text-sm font-bold tracking-wide text-[#0E3B2E] uppercase">
                        LOG IN AS BUSINESS MANAGER
                      </p>
                      <p className="mt-1 text-xs text-[#54665E]">
                        Tasks, expenses, gold production, signatures, and reporting.
                      </p>
                    </div>
                  </div>
                  <ArrowRight className="w-5 h-5 text-[#0E3B2E] shrink-0 transition-transform group-hover:translate-x-0.5" />
                </button>
              </div>

              <p className="text-xs text-[#54665E] text-center">
                Admin and Business Manager accounts have separate logins, registration pages, and server-enforced permissions.
              </p>
            </div>
          )}

          {/* STEP 2: Selected Role Portal */}
          {selectedRole && (
            <div className="space-y-5">
              <button
                type="button"
                onClick={() => {
                  setSelectedRole(null);
                  clearFeedback();
                }}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0E3B2E] hover:underline"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Choose Account Type
              </button>

              <div className="flex items-center gap-3">
                <div
                  className={`w-10 h-10 rounded-lg flex items-center justify-center shrink-0 ${
                    isAdminPortal ? 'bg-[#0E3B2E] text-[#DFB74E]' : 'bg-[#C89B2E] text-[#08231B]'
                  }`}
                >
                  {isAdminPortal ? <ShieldCheck className="w-5 h-5" /> : <Briefcase className="w-5 h-5" />}
                </div>
                <div>
                  <h2 className="font-display text-xl font-bold text-[#13221C]">
                    {mode === 'login'
                      ? `${roleLabel} Login`
                      : mode === 'register'
                        ? `Create ${roleLabel} Account`
                        : `${roleLabel} Password Reset`}
                  </h2>
                  <p className="text-xs text-[#54665E]">
                    {mode === 'login'
                      ? `Sign in using your registered ${roleLabel.toLowerCase()} email and password.`
                      : mode === 'register'
                        ? isAdminPortal
                          ? 'Register an independent Admin account with your own credentials.'
                          : 'Register directly as a Business Manager — no invitation code needed.'
                        : `Request or apply a password reset code for your ${roleLabel.toLowerCase()} account.`}
                  </p>
                </div>
              </div>

              {/* Mode tabs */}
              <div className="inline-flex items-center gap-1 p-1 bg-[#E8ECE9] rounded-lg w-full">
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    clearFeedback();
                  }}
                  className={`flex-1 inline-flex items-center justify-center gap-1 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    mode === 'login'
                      ? 'bg-white text-[#0E3B2E] shadow-xs'
                      : 'text-[#54665E] hover:text-[#13221C]'
                  }`}
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  Login
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('register');
                    clearFeedback();
                  }}
                  className={`flex-1 inline-flex items-center justify-center gap-1 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    mode === 'register'
                      ? 'bg-white text-[#0E3B2E] shadow-xs'
                      : 'text-[#54665E] hover:text-[#13221C]'
                  }`}
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  Create Account
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('reset');
                    clearFeedback();
                  }}
                  className={`flex-1 inline-flex items-center justify-center gap-1 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    mode === 'reset'
                      ? 'bg-white text-[#0E3B2E] shadow-xs'
                      : 'text-[#54665E] hover:text-[#13221C]'
                  }`}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Reset
                </button>
              </div>

              {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
              {notice && <SuccessBanner message={notice} onDismiss={() => setNotice(null)} />}

              {/* LOGIN FORM */}
              {mode === 'login' && (
                <form onSubmit={handleLogin} className="space-y-4">
                  <div>
                    <label className="block text-xs font-medium text-[#34453E] mb-1">
                      {roleLabel} Email Address
                    </label>
                    <input
                      type="email"
                      required
                      autoComplete="email"
                      value={loginEmail}
                      onChange={(e) => setLoginEmail(e.target.value)}
                      placeholder={isAdminPortal ? 'admin@jbcminer.co.tz' : 'manager@jbcminer.co.tz'}
                      className={INPUT_CLS}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#34453E] mb-1">Password</label>
                    <input
                      type="password"
                      required
                      autoComplete="current-password"
                      value={loginPassword}
                      onChange={(e) => setLoginPassword(e.target.value)}
                      className={INPUT_CLS}
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={busy}
                    className={`${isAdminPortal ? BTN_PRIMARY : BTN_GOLD} w-full py-2.5`}
                  >
                    {busy ? 'Signing In…' : `Sign In as ${roleLabel}`}
                  </button>
                  <div className="flex items-center justify-between text-xs pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setMode('register');
                        clearFeedback();
                      }}
                      className="font-semibold text-[#0E3B2E] hover:underline"
                    >
                      Create {roleLabel} Account
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMode('reset');
                        clearFeedback();
                      }}
                      className="text-[#54665E] hover:text-[#0E3B2E] hover:underline"
                    >
                      Forgot password?
                    </button>
                  </div>
                </form>
              )}

              {/* REGISTRATION FORM */}
              {mode === 'register' && (
                <form onSubmit={handleRegister} className="space-y-3.5">
                  <div>
                    <label className="block text-xs font-medium text-[#34453E] mb-1">
                      Full Registered Name
                    </label>
                    <input
                      required
                      value={regName}
                      onChange={(e) => setRegName(e.target.value)}
                      placeholder={isAdminPortal ? 'e.g. John Mwakalinga' : 'e.g. Amina Hassan'}
                      className={INPUT_CLS}
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-[#34453E] mb-1">
                        Email Address
                      </label>
                      <input
                        type="email"
                        required
                        autoComplete="email"
                        value={regEmail}
                        onChange={(e) => setRegEmail(e.target.value)}
                        placeholder="you@example.com"
                        className={INPUT_CLS}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-[#34453E] mb-1">
                        Phone (Optional)
                      </label>
                      <input
                        value={regPhone}
                        onChange={(e) => setRegPhone(e.target.value)}
                        placeholder="+255 7XX XXX XXX"
                        className={INPUT_CLS}
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-[#34453E] mb-1">
                        Password (min 8)
                      </label>
                      <input
                        type="password"
                        required
                        minLength={8}
                        autoComplete="new-password"
                        value={regPassword}
                        onChange={(e) => setRegPassword(e.target.value)}
                        className={INPUT_CLS}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-[#34453E] mb-1">
                        Confirm Password
                      </label>
                      <input
                        type="password"
                        required
                        minLength={8}
                        autoComplete="new-password"
                        value={regConfirmPassword}
                        onChange={(e) => setRegConfirmPassword(e.target.value)}
                        className={INPUT_CLS}
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#34453E] mb-1">
                      Time Display Preference (Africa/Dar_es_Salaam)
                    </label>
                    <select
                      value={regTimeFormat}
                      onChange={(e) => setRegTimeFormat(e.target.value as '24h' | '12h')}
                      className={INPUT_CLS}
                    >
                      <option value="24h">24-hour format (Default)</option>
                      <option value="12h">12-hour format (AM/PM)</option>
                    </select>
                  </div>

                  {!isAdminPortal && (
                    <div>
                      <label className="block text-xs font-medium text-[#34453E] mb-1.5">
                        Digital Signature (Required for PDF Reports)
                      </label>
                      <SignaturePad onChange={setRegSignature} />
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={busy}
                    className={`${isAdminPortal ? BTN_PRIMARY : BTN_GOLD} w-full py-2.5`}
                  >
                    {busy ? 'Creating Account…' : `Create ${roleLabel} Account`}
                  </button>
                </form>
              )}

              {/* PASSWORD RESET */}
              {mode === 'reset' && (
                <div className="space-y-5">
                  <form onSubmit={handleRequestReset} className="rounded-xl border border-[#E2E7E3] bg-white p-4 space-y-3">
                    <p className="text-xs font-semibold text-[#13221C]">
                      Step 1: Request a Password Reset
                    </p>
                    <p className="text-xs text-[#54665E]">
                      Log a reset request for your {roleLabel.toLowerCase()} email so an Administrator can issue a one-time 24-hour reset code from Account Settings.
                    </p>
                    <input
                      type="email"
                      required
                      value={resetReqEmail}
                      onChange={(e) => setResetReqEmail(e.target.value)}
                      placeholder="Registered email address"
                      className={INPUT_CLS}
                    />
                    <button type="submit" disabled={busy} className={`${BTN_SECONDARY} w-full py-2 text-xs`}>
                      {busy ? 'Submitting…' : 'Request Reset Code'}
                    </button>
                  </form>

                  <form onSubmit={handleCompleteReset} className="rounded-xl border border-[#E2E7E3] bg-white p-4 space-y-3">
                    <p className="text-xs font-semibold text-[#13221C]">
                      Step 2: Apply Reset Code & Set New Password
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <input
                        type="email"
                        required
                        value={resetEmail}
                        onChange={(e) => setResetEmail(e.target.value)}
                        placeholder="Email address"
                        className={INPUT_CLS}
                      />
                      <input
                        required
                        value={resetCode}
                        onChange={(e) => setResetCode(e.target.value.toUpperCase())}
                        placeholder="12-CHAR RESET CODE"
                        className={`${INPUT_CLS} font-mono uppercase`}
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <input
                        type="password"
                        required
                        minLength={8}
                        value={resetNewPassword}
                        onChange={(e) => setResetNewPassword(e.target.value)}
                        placeholder="New password (min 8)"
                        className={INPUT_CLS}
                      />
                      <input
                        type="password"
                        required
                        minLength={8}
                        value={resetConfirmPassword}
                        onChange={(e) => setResetConfirmPassword(e.target.value)}
                        placeholder="Confirm password"
                        className={INPUT_CLS}
                      />
                    </div>
                    <button type="submit" disabled={busy} className={`${BTN_PRIMARY} w-full py-2 text-xs`}>
                      {busy ? 'Updating Password…' : 'Reset Password'}
                    </button>
                  </form>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
