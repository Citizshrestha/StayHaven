import { useState } from 'react';
import { verifyStaffMfa } from '../../../../core/api/services/staff.service';
import { fieldClass, primaryClass, primaryStyle, alertClass } from './staffAuthUi';

// Keep the challenge, QR and recovery codes in memory only.
export default function StaffVerification({ challenge, onSuccess, onCancel }) {
  const [step, setStep] = useState(challenge);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [backup, setBackup] = useState(false);
  const email = step.stage === 'email';
  const setup = step.stage === 'setup';
  const label = email ? 'Email code' : backup ? 'Recovery code' : 'Authenticator code';
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const data = await verifyStaffMfa(step.token, value.trim());
      if (data.mfa) setStep(data.mfa);
      else if (data.success) onSuccess(data);
    } catch (err) {
      setError(err.response?.data?.message || 'Unable to verify the code. Check your connection and try again.');
    } finally {
      setValue('');
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} className="min-w-0 space-y-4 text-sm text-slate-700">
      <h1 className="text-2xl font-bold text-slate-900">{email ? 'Confirm your email' : setup ? 'Set up your authenticator' : 'Two-step verification'}</h1>
      {email && <p>Enter the six digits sent to your work email. The code expires in five minutes.</p>}
      {setup && <>
        <p>Scan this QR code in your authenticator app or enter the setup key manually.</p>
        <img className="mx-auto max-w-full" width="204" height="204" src={step.qr} alt="Authenticator setup QR code" />
        <details><summary className="cursor-pointer">Show setup key</summary><code className="break-all">{step.secret}</code></details>
        <div className="rounded-xl bg-slate-100 p-3">
          <strong>Save these single-use recovery codes privately.</strong>
          <p>You’ll only see them here. Keep them separate from your phone.</p>
          <ul className="mt-2 font-mono">{step.codes.map(code => <li key={code} className="break-all">{code}</li>)}</ul>
        </div>
        <label className="flex items-center gap-2"><input type="checkbox" required />I saved my recovery codes</label>
      </>}
      {!email && !setup && <p>{backup ? 'Enter one unused recovery code.' : 'Enter the six digits from your authenticator app.'}</p>}
      {error && <p role="alert" className={alertClass + ' p-3'}>{error}</p>}
      <label className="block font-medium">{label}
        <input key={label} className={fieldClass + ' mt-1 h-12 px-3 text-base'} value={value}
          onChange={e => setValue(e.target.value.replace(/\s/g, ''))} autoComplete="one-time-code"
          inputMode={backup ? 'text' : 'numeric'} pattern={backup ? '[a-fA-F0-9]{20}' : '[0-9]{6}'}
          maxLength={backup ? 20 : 6} required disabled={busy} />
      </label>
      <button type="submit" className={primaryClass} style={primaryStyle} disabled={busy}>{busy ? 'Verifying…' : email ? 'Continue' : 'Verify and sign in'}</button>
      <div className="flex flex-wrap justify-between gap-2">
        {step.stage === 'verify' && <button type="button" disabled={busy} className="min-h-11 text-teal-700" onClick={() => {
          setBackup(!backup); setValue(''); setError('');
        }}>{backup ? 'Use authenticator' : 'Use a recovery code'}</button>}
        <button type="button" disabled={busy} className="min-h-11" onClick={onCancel}>Back to sign-in</button>
      </div>
    </form>
  );
}
