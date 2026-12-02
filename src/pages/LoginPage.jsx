import { useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import {
  loginUser,
  registerUser,
  requestPasswordReset,
  resetPassword,
  verifyRegistrationOtp,
} from '../services/api';
import { Input } from '../components/ui/input.jsx';
import { Button } from '../components/ui/button.jsx';

export default function LoginPage() {
  const navigate = useNavigate();
  const [mode, setMode] = useState('login');
  const [step, setStep] = useState('details');
  const [form, setForm] = useState({ email: '', password: '', name: '', code: '', newPassword: '' });
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  function handleChange(event) {
    const { name, value } = event.target;
    setForm(current => ({ ...current, [name]: value }));
  }

  function storeLogin(res) {
    localStorage.setItem('auth_token', res.token);
    window.dispatchEvent(new Event('pose-auth-change'));
    navigate('/profile');
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');
    setMessage('');
    setBusy(true);
    try {
      if (mode === 'register' && step === 'details') {
        await registerUser({ username: form.email, password: form.password, email: form.email, name: form.name });
        setStep('verify');
        setMessage(`We sent a six-digit verification code to ${form.email}.`);
      } else if (mode === 'register') {
        const res = await verifyRegistrationOtp({ email: form.email, code: form.code });
        storeLogin(res);
      } else if (mode === 'forgot' && step === 'details') {
        await requestPasswordReset({ email: form.email });
        setStep('reset');
        setMessage('If an account exists for that email, a reset code has been sent.');
      } else if (mode === 'forgot') {
        await resetPassword({ email: form.email, code: form.code, password: form.newPassword });
        setMode('login');
        setStep('details');
        setForm(current => ({ ...current, password: '', newPassword: '', code: '' }));
        setMessage('Password reset. Sign in with your new password.');
      } else {
        const res = await loginUser({ username: form.email, password: form.password });
        storeLogin(res);
      }
    } catch (err) {
      setError(err?.message || 'The request failed. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  async function resendCode() {
    setError('');
    setMessage('');
    setBusy(true);
    try {
      if (mode === 'register') {
        await registerUser({ username: form.email, password: form.password, email: form.email, name: form.name });
        setMessage(`A new verification code was sent to ${form.email}.`);
      } else {
        await requestPasswordReset({ email: form.email });
        setMessage('If an account exists for that email, a new reset code has been sent.');
      }
    } catch (err) {
      setError(err?.message || 'Could not resend the code. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  function changeMode(nextMode) {
    setMode(nextMode);
    setStep('details');
    setError('');
    setMessage('');
    setForm(current => ({ ...current, code: '', newPassword: '' }));
  }

  const isOtpStep = (mode === 'register' && step === 'verify') || (mode === 'forgot' && step === 'reset');
  const heading = mode === 'register'
    ? (isOtpStep ? 'Verify your email' : 'Create your account')
    : mode === 'forgot'
      ? (isOtpStep ? 'Reset your password' : 'Forgot password')
      : 'Welcome back';
  const submitLabel = busy ? 'Please wait…'
    : mode === 'register' ? (isOtpStep ? 'Verify & create account' : 'Send verification code')
      : mode === 'forgot' ? (isOtpStep ? 'Reset password' : 'Send reset code')
        : 'Sign in';

  return (
    <div className="neo-page login-page">
      <form onSubmit={handleSubmit} className="neo-card login-card">
        <div className="login-mark">PC</div>
        <p className="eyebrow">YOUR MOVEMENT STUDIO</p>
        <h1>{heading}</h1>
        <p className="login-subtitle">
          {mode === 'register'
            ? 'Verify your email to protect your training history and account.'
            : mode === 'forgot'
              ? 'We’ll email a one-time code so you can choose a new password.'
              : 'Save your training sessions and see how your movement changes over time.'}
        </p>

        {mode === 'register' && step === 'details' && (
          <label className="text-sm block">
            <div className="mb-1 text-neutral-300">Name</div>
            <Input name="name" value={form.name} onChange={handleChange} className="neo-input" autoComplete="name" required />
          </label>
        )}
        <label className="text-sm block">
          <div className="mb-1 text-neutral-300">Email</div>
          <Input
            type="email"
            name="email"
            value={form.email}
            onChange={handleChange}
            className="neo-input"
            autoComplete="email"
            readOnly={isOtpStep}
            required
          />
        </label>

        {mode === 'login' && (
          <label className="text-sm block">
            <div className="mb-1 text-neutral-300">Password</div>
            <Input type="password" name="password" value={form.password} onChange={handleChange} className="neo-input" autoComplete="current-password" required />
          </label>
        )}
        {mode === 'register' && step === 'details' && (
          <label className="text-sm block">
            <div className="mb-1 text-neutral-300">Password</div>
            <Input type="password" name="password" value={form.password} onChange={handleChange} className="neo-input" autoComplete="new-password" minLength={8} required />
          </label>
        )}
        {mode === 'register' && isOtpStep && (
          <label className="text-sm block">
            <div className="mb-1 text-neutral-300">Email verification code</div>
            <Input name="code" value={form.code} onChange={handleChange} className="neo-input" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} placeholder="6-digit code" required />
          </label>
        )}
        {mode === 'forgot' && isOtpStep && (
          <>
            <label className="text-sm block">
              <div className="mb-1 text-neutral-300">Reset code</div>
              <Input name="code" value={form.code} onChange={handleChange} className="neo-input" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} placeholder="6-digit code" required />
            </label>
            <label className="text-sm block">
              <div className="mb-1 text-neutral-300">New password</div>
              <Input type="password" name="newPassword" value={form.newPassword} onChange={handleChange} className="neo-input" autoComplete="new-password" minLength={8} required />
            </label>
          </>
        )}

        {message && <p className="text-sm text-emerald-700" role="status">{message}</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <Button type="submit" className="neo-button neo-button-lime login-submit" disabled={busy}>
          {submitLabel} <span>↗</span>
        </Button>
        {isOtpStep && (
          <div className="login-switch">
            <button type="button" onClick={resendCode} disabled={busy}>Resend code</button>
          </div>
        )}

        {mode === 'login' && (
          <div className="login-switch">
            <button type="button" onClick={() => changeMode('forgot')}>Forgot password?</button>
          </div>
        )}
        {mode !== 'forgot' && (
          <div className="login-switch">
            {mode === 'register' ? 'Already have an account?' : "Don't have an account?"} {' '}
            <button type="button" onClick={() => changeMode(mode === 'register' ? 'login' : 'register')}>
              {mode === 'register' ? 'Login' : 'Register'}
            </button>
          </div>
        )}
        {mode === 'forgot' && (
          <div className="login-switch">
            <button type="button" onClick={() => changeMode('login')}>Back to sign in</button>
          </div>
        )}
        <div className="text-center">
          <Link className="login-guest" to="/">Back to home</Link>
        </div>
      </form>
    </div>
  );
}
