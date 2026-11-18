import React, { useEffect, useId, useState } from 'react';
import PropTypes from 'prop-types';
import { toast } from 'react-toastify';
import { CheckCircle2, Star } from 'lucide-react';
import { submitReview } from '../guestDashboardApi';
import { cn } from '../../../../core/utils/cn';
import { errorMessage, formatDate } from '../utils/format';
import Sheet from './ui/Sheet';
import Button from './ui/Button';

// Rate a checked-out stay. Mirrors reviewModeration.controller.submitGuestReview:
// overall 1–5 (required), optional 1–5 per category, optional title, 10–2000 character review.
const CATEGORIES = [
  ['cleanliness', 'Cleanliness'], ['staff', 'Staff'], ['facilities', 'Facilities'],
  ['location', 'Location'], ['valueForMoney', 'Value for money'],
];
const WORDS = ['', 'Poor', 'Fair', 'Good', 'Very good', 'Excellent'];
const MIN = 10;
const MAX = 2000;

function Stars({ value, onChange, label, size = 'lg' }) {
  const [hover, setHover] = useState(0);
  const name = useId();
  const shown = hover || value;
  return (
    <div role="radiogroup" aria-label={label} className="flex items-center gap-1" onMouseLeave={() => setHover(0)}>
      {[1, 2, 3, 4, 5].map((n) => (
        <label key={n} className={cn('cursor-pointer rounded-full p-1 focus-within:outline-2 focus-within:outline-(--g-primary)', size === 'lg' ? 'p-1.5' : 'p-1')}
          onMouseEnter={() => setHover(n)}>
          <input type="radio" name={name} value={n} checked={value === n} onChange={() => onChange(value === n && size !== 'lg' ? 0 : n)}
            className="sr-only" aria-label={`${n} star${n === 1 ? '' : 's'}${WORDS[n] ? `, ${WORDS[n]}` : ''}`} />
          <Star aria-hidden="true" className={cn(size === 'lg' ? 'w-9 h-9' : 'w-6 h-6', 'transition-colors',
            n <= shown ? 'fill-amber-400 text-amber-400' : 'text-(--g-border-strong)')} />
        </label>
      ))}
    </div>
  );
}
Stars.propTypes = { value: PropTypes.number.isRequired, onChange: PropTypes.func.isRequired, label: PropTypes.string.isRequired, size: PropTypes.string };

export default function RateStaySheet({ stay, onClose, onDone }) {
  const [rating, setRating] = useState(0);
  const [categories, setCategories] = useState({});
  const [title, setTitle] = useState('');
  const [comment, setComment] = useState('');
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!stay) return;
    setRating(0); setCategories({}); setTitle(''); setComment(''); setErrors({}); setDone(false);
  }, [stay]);

  if (!stay) return null;
  const hotelName = stay.hotel?.name || 'your hotel';
  const length = comment.trim().length;

  const submit = async (e) => {
    e?.preventDefault();
    if (saving) return;
    const found = {};
    if (!rating) found.rating = 'Choose 1 to 5 stars';
    if (length < MIN) found.comment = `Write at least ${MIN} characters about your stay`;
    setErrors(found);
    if (Object.keys(found).length) {
      document.getElementById(found.rating ? 'rate-overall' : 'rate-comment')?.focus();
      return;
    }
    setSaving(true);
    try {
      const picked = Object.fromEntries(Object.entries(categories).filter(([, v]) => v > 0));
      const res = await submitReview({ bookingId: stay._id, rating, title: title.trim(), comment: comment.trim(), categories: picked });
      setDone(true);
      toast.success(res?.message || 'Thanks for your review!');
      onDone?.();
    } catch (error) {
      const status = error?.response?.status;
      toast.error(errorMessage(error, 'Could not send your review'));
      if (status === 409) { onDone?.(); onClose(); } // already reviewed (another tab)
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet open onClose={() => !saving && onClose()} title={done ? 'Thank you!' : 'Rate your stay'}
      description={done ? undefined : `${hotelName} · ${formatDate(stay.checkIn)} – ${formatDate(stay.checkOut)}`}
      dismissible={!saving}
      footer={done ? <Button className="w-full" onClick={onClose}>Done</Button> : (
        <div className="flex gap-2.5">
          <Button variant="secondary" className="flex-1" onClick={onClose} disabled={saving}>Not now</Button>
          <Button className="flex-1" onClick={submit} loading={saving}>Send review</Button>
        </div>
      )}>
      {done ? (
        <div className="flex flex-col items-center text-center gap-3 py-6">
          <span className="w-14 h-14 rounded-full g-tone-teal flex items-center justify-center"><CheckCircle2 className="w-7 h-7" aria-hidden="true" /></span>
          <p className="g-body text-(--g-text)">Your review of {hotelName} has been sent.</p>
          <p className="g-small text-(--g-text-muted)">It appears on the hotel’s page once StayHaven has checked it, usually within a day.</p>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-6" noValidate>
          <div>
            <p className="g-label text-(--g-text-muted)" id="rate-overall-label">Overall <span className="text-(--g-danger-text)" aria-hidden="true">*</span></p>
            <div id="rate-overall" tabIndex={-1} className="mt-1 flex flex-wrap items-center gap-x-3">
              <Stars value={rating} onChange={(n) => { setRating(n); setErrors((x) => ({ ...x, rating: undefined })); }} label="Overall rating" />
              <span className="g-body-strong text-(--g-text) min-w-[6rem]" aria-live="polite">{WORDS[rating]}</span>
            </div>
            {errors.rating && <p className="g-small text-(--g-danger-text) mt-1" role="alert">{errors.rating}</p>}
          </div>

          <fieldset>
            <legend className="g-label text-(--g-text-muted)">Rate the details <span className="font-normal normal-case">(optional)</span></legend>
            <div className="mt-2 divide-y divide-(--g-border) rounded-(--g-radius-md) border border-(--g-border)">
              {CATEGORIES.map(([key, label]) => (
                <div key={key} className="flex items-center justify-between gap-3 px-3 py-1.5 min-w-0">
                  <span className="g-body text-(--g-text) min-w-0 truncate">{label}</span>
                  <Stars size="sm" value={categories[key] || 0} label={label} onChange={(n) => setCategories((c) => ({ ...c, [key]: n }))} />
                </div>
              ))}
            </div>
          </fieldset>

          <div>
            <label htmlFor="rate-title" className="g-label text-(--g-text-muted)">Headline <span className="font-normal normal-case">(optional)</span></label>
            <input id="rate-title" type="text" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)}
              placeholder="Sum up your stay" className="g-input mt-1" />
          </div>

          <div>
            <label htmlFor="rate-comment" className="g-label text-(--g-text-muted)">Your review <span className="text-(--g-danger-text)" aria-hidden="true">*</span></label>
            <textarea id="rate-comment" rows={5} value={comment} maxLength={MAX}
              onChange={(e) => { setComment(e.target.value); if (errors.comment) setErrors((x) => ({ ...x, comment: undefined })); }}
              placeholder="What did you like? What could be better?"
              aria-invalid={Boolean(errors.comment) || undefined} aria-describedby="rate-comment-hint"
              className={cn('mt-1 w-full px-3 py-2.5 min-h-[120px] rounded-(--g-radius-sm) border bg-(--g-surface) text-(--g-text) g-body placeholder:text-(--g-text-subtle) outline-none focus:border-(--g-primary) resize-y',
                errors.comment ? 'border-(--g-danger)' : 'border-(--g-border)')} />
            <div id="rate-comment-hint" className="mt-1 flex justify-between gap-3 g-small">
              <span className={errors.comment ? 'text-(--g-danger-text)' : 'text-(--g-text-muted)'} role={errors.comment ? 'alert' : undefined}>
                {errors.comment || (length < MIN ? `At least ${MIN} characters` : 'Shown with your first name and last initial')}
              </span>
              <span className="text-(--g-text-muted) tabular-nums">{comment.length}/{MAX}</span>
            </div>
          </div>
        </form>
      )}
    </Sheet>
  );
}

RateStaySheet.propTypes = {
  stay: PropTypes.shape({ _id: PropTypes.string.isRequired, hotel: PropTypes.object, checkIn: PropTypes.string, checkOut: PropTypes.string }),
  onClose: PropTypes.func.isRequired,
  onDone: PropTypes.func,
};
