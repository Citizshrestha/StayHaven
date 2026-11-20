import { useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, MessageSquareHeart, Send } from 'lucide-react';
import axiosClient from '../../../../core/api/client';
import { usePageMeta } from '../../hotels/lib/pageMeta';

// Same limits as POST /api/v1/feedback.
const LIMITS = { fullName: 100, phoneNo: 30, email: 254, address: 300, feedback: 2000 };
const EMPTY = { fullName: '', phoneNo: '', email: '', address: '', feedback: '' };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const INPUT = 'block w-full min-w-0 rounded-xl border-2 border-slate-200 bg-white px-4 py-3 text-base text-gray-900 placeholder:text-gray-400 transition-colors focus:border-teal-600 focus:outline-none focus:ring-4 focus:ring-teal-600/15 aria-[invalid=true]:border-red-400';

const validate = (f) => {
  const e = {};
  if (!f.fullName.trim()) e.fullName = 'Enter your name.';
  if (f.phoneNo.replace(/\D/g, '').length < 7) e.phoneNo = 'Enter a phone number we can reach you on.';
  if (f.email.trim() && !EMAIL_RE.test(f.email.trim())) e.email = 'This email address doesn\'t look right.';
  if (f.feedback.trim().length < 5) e.feedback = 'Tell us a little more (at least 5 characters).';
  return e;
};

/** /feedback: tell StayHaven what went well or what to improve. */
const Feedback = () => {
  usePageMeta({ title: 'Feedback', description: 'Tell the StayHaven team what went well and what we can do better.' });
  const [form, setForm] = useState(EMPTY);
  const [errors, setErrors] = useState({});
  const [submitError, setSubmitError] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState('');

  // An error disappears as soon as that field is changed.
  const change = (e) => {
    const { name, value } = e.target;
    setForm((f) => ({ ...f, [name]: value }));
    if (errors[name]) setErrors((x) => ({ ...x, [name]: '' }));
    if (submitError) setSubmitError('');
  };

  const submit = async (e) => {
    e.preventDefault();
    const found = validate(form);
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) {
      document.getElementById(first)?.focus();
      return;
    }
    setSending(true);
    setSubmitError('');
    try {
      const body = Object.fromEntries(Object.entries(form).map(([k, v]) => [k, v.trim()]));
      const { data } = await axiosClient.post('/api/v1/feedback', body);
      setSent(data?.message || 'Thank you for your feedback!');
      setForm(EMPTY);
    } catch (err) {
      setSubmitError(err?.response?.data?.message || 'Your feedback could not be sent. Check your connection and try again.');
    } finally {
      setSending(false);
    }
  };

  const field = (id, label, { required = false, rows, ...props }) => (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1.5 block text-sm font-semibold text-gray-800">
        {label}{required ? <span className="text-red-600"> *</span> : <span className="font-normal text-gray-500"> (optional)</span>}
      </label>
      {rows ? (
        <textarea id={id} name={id} rows={rows} value={form[id]} onChange={change} maxLength={LIMITS[id]} aria-invalid={Boolean(errors[id])} aria-describedby={errors[id] ? `${id}-err` : undefined} className={`${INPUT} resize-y`} {...props} />
      ) : (
        <input id={id} name={id} value={form[id]} onChange={change} maxLength={LIMITS[id]} aria-invalid={Boolean(errors[id])} aria-describedby={errors[id] ? `${id}-err` : undefined} className={INPUT} {...props} />
      )}
      {errors[id] && <p id={`${id}-err`} className="mt-1.5 text-sm font-medium text-red-600">{errors[id]}</p>}
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-50 px-4 pb-16 pt-28 sm:px-6 sm:pt-32">
      <div className="mx-auto max-w-2xl">
        <header className="mb-6 text-center sm:mb-8">
          <MessageSquareHeart className="mx-auto h-10 w-10 text-teal-600" aria-hidden />
          <h1 className="mt-3 text-3xl font-bold text-gray-900 sm:text-4xl">Tell us what you think</h1>
          <p className="mx-auto mt-2 max-w-lg text-gray-600">What went well, and what we can do better. The StayHaven team reads every message.</p>
        </header>

        {sent ? (
          <div className="rounded-2xl bg-white p-6 text-center shadow-sm sm:p-10" role="status">
            <CheckCircle2 className="mx-auto h-12 w-12 text-teal-600" aria-hidden />
            <h2 className="mt-3 text-xl font-bold text-gray-900">Feedback sent</h2>
            <p className="mt-1 text-gray-600">{sent}</p>
            <div className="mt-6 flex flex-col justify-center gap-3 sm:flex-row">
              <button type="button" onClick={() => setSent('')} className="min-h-[48px] rounded-xl border border-slate-300 bg-white px-5 font-semibold text-gray-800 hover:bg-slate-50">Send more feedback</button>
              <Link to="/" className="inline-flex min-h-[48px] items-center justify-center rounded-xl bg-teal-600 px-5 font-semibold text-white hover:bg-teal-700">Back to home</Link>
            </div>
          </div>
        ) : (
          <form onSubmit={submit} noValidate className="space-y-5 rounded-2xl bg-white p-5 shadow-sm sm:p-8">
            {submitError && <p className="rounded-xl bg-red-50 p-3 text-sm font-semibold text-red-700" role="alert">{submitError}</p>}
            {field('fullName', 'Your name', { required: true, type: 'text', autoComplete: 'name', placeholder: 'Full name' })}
            <div className="grid gap-5 sm:grid-cols-2">
              {field('phoneNo', 'Phone number', { required: true, type: 'tel', inputMode: 'tel', autoComplete: 'tel', placeholder: '+977 98XXXXXXXX' })}
              {field('email', 'Email', { type: 'email', inputMode: 'email', autoComplete: 'email', placeholder: 'you@example.com' })}
            </div>
            {field('address', 'Address', { rows: 2, autoComplete: 'street-address', placeholder: 'City or address' })}
            <div>
              {field('feedback', 'Your feedback', { required: true, rows: 6, placeholder: 'What happened, and what would make it better?' })}
              <p className="mt-1 text-right text-xs text-gray-500">{form.feedback.trim().length}/{LIMITS.feedback}</p>
            </div>
            <button type="submit" disabled={sending} className="inline-flex min-h-[52px] w-full items-center justify-center gap-2 rounded-xl bg-teal-600 px-6 text-base font-bold text-white transition-colors hover:bg-teal-700 disabled:cursor-not-allowed disabled:opacity-60">
              <Send className="h-5 w-5" aria-hidden /> {sending ? 'Sending…' : 'Send feedback'}
            </button>
            <p className="text-center text-sm text-gray-500">
              Need an answer about a booking? <Link to="/contactus" className="font-semibold text-teal-700 underline">Contact us</Link> instead.
            </p>
          </form>
        )}
      </div>
    </div>
  );
};

export default Feedback;
