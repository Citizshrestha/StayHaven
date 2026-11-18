/**
 * Guest Dashboard - Reviews
 * Stays the guest can still rate, and the reviews they have written with
 * where each one stands and any public reply from the hotel.
 * ?rate=<bookingId> opens the rating sheet for that stay.
 */
import React, { useCallback, useEffect, useState } from 'react';
import PropTypes from 'prop-types';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, MessageSquareQuote, RefreshCw, Star } from 'lucide-react';
import { getMyReviews } from '../guestDashboardApi';
import { errorMessage, formatDate, formatLocation } from '../utils/format';
import PageHeader from '../components/ui/PageHeader';
import Button from '../components/ui/Button';
import EmptyState from '../components/ui/EmptyState';
import StatusBadge from '../components/ui/StatusBadge';
import { SkeletonCard } from '../components/ui/Skeleton';
import RateStaySheet from '../components/RateStaySheet';
import StarRow from '../components/StarRow';

const HotelThumb = ({ hotel }) => (
  hotel?.images?.[0]
    ? <img src={hotel.images[0]} alt="" className="w-14 h-14 rounded-(--g-radius-sm) object-cover shrink-0" loading="lazy" />
    : <span className="w-14 h-14 rounded-(--g-radius-sm) g-tone-sky shrink-0" aria-hidden="true" />
);
HotelThumb.propTypes = { hotel: PropTypes.object };

export default function ReviewsView() {
  const [params, setParams] = useSearchParams();
  const [state, setState] = useState({ loading: true, error: '', data: null });
  const [rating, setRating] = useState(null);

  const load = useCallback(async () => {
    setState((s) => ({ ...s, loading: true, error: '' }));
    try {
      const res = await getMyReviews();
      setState({ loading: false, error: '', data: res.data });
    } catch (error) {
      setState({ loading: false, error: errorMessage(error, 'Could not load your reviews'), data: null });
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  // Deep link from the dashboard, bookings or an email: open that stay's sheet once.
  useEffect(() => {
    const id = params.get('rate');
    if (!id || !state.data) return;
    const stay = state.data.pendingStays.find((s) => s._id === id);
    if (stay) setRating(stay);
    params.delete('rate');
    setParams(params, { replace: true });
  }, [params, setParams, state.data]);

  const header = <PageHeader title="Reviews" subtitle="Rate the hotels you stayed at and see what you’ve written." />;
  if (state.loading && !state.data) {
    return <div className="space-y-6">{header}<div className="grid grid-cols-1 gap-4 md:grid-cols-2"><SkeletonCard /><SkeletonCard /></div></div>;
  }
  if (state.error) {
    return (
      <div className="space-y-6">{header}
        <EmptyState icon={AlertTriangle} title="Couldn’t load your reviews" description={state.error}
          action={<Button variant="secondary" icon={RefreshCw} onClick={load}>Try again</Button>} />
      </div>
    );
  }

  const { pendingStays, reviews } = state.data;
  return (
    <div className="space-y-8">
      {header}

      <section aria-labelledby="to-rate">
        <h2 id="to-rate" className="g-h2 text-(--g-text) mb-3">Stays to rate</h2>
        {pendingStays.length === 0 ? (
          <p className="g-body text-(--g-text-muted) rounded-(--g-radius-md) border border-dashed border-(--g-border) p-4">
            {reviews.length ? 'You’ve rated all your stays. Thank you!' : 'After you check out, you can rate your stay here.'}
          </p>
        ) : (
          <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {pendingStays.map((stay) => (
              <li key={stay._id} className="flex items-center gap-3 rounded-(--g-radius-md) border border-(--g-border) bg-(--g-surface) p-3 shadow-(--g-shadow-sm) min-w-0">
                <HotelThumb hotel={stay.hotel} />
                <div className="min-w-0 flex-1">
                  <p className="g-body-strong text-(--g-text) truncate">{stay.hotel?.name || 'Hotel'}</p>
                  <p className="g-small text-(--g-text-muted) truncate">{formatDate(stay.checkIn)} – {formatDate(stay.checkOut)}</p>
                </div>
                <Button className="shrink-0" icon={Star} onClick={() => setRating(stay)}>Rate</Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="your-reviews">
        <h2 id="your-reviews" className="g-h2 text-(--g-text) mb-3">Your reviews</h2>
        {reviews.length === 0 ? (
          <EmptyState icon={MessageSquareQuote} title="No reviews yet" description="Your reviews appear here once you’ve rated a stay." />
        ) : (
          <ul className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {reviews.map((r) => (
              <li key={r._id} className="rounded-(--g-radius-md) border border-(--g-border) bg-(--g-surface) p-4 shadow-(--g-shadow-sm) min-w-0">
                <div className="flex items-start gap-3 min-w-0">
                  <HotelThumb hotel={r.hotel} />
                  <div className="min-w-0 flex-1">
                    <p className="g-body-strong text-(--g-text) truncate">{r.hotel?.name || 'Hotel'}</p>
                    {formatLocation(r.hotel?.location) && <p className="g-small text-(--g-text-muted) truncate">{formatLocation(r.hotel.location)}</p>}
                    <div className="mt-1 flex flex-wrap items-center gap-2">
                      <StarRow value={r.rating} />
                      <StatusBadge domain="review" status={r.status} />
                    </div>
                  </div>
                </div>
                {r.title && <p className="mt-3 g-body-strong text-(--g-text) break-words">{r.title}</p>}
                <p className="mt-1 g-body text-(--g-text) whitespace-pre-line break-words">{r.comment}</p>
                <p className="mt-2 g-small text-(--g-text-muted)">Written {formatDate(r.createdAt)}
                  {r.status === 'in_review' && ' · appears on the hotel’s page once StayHaven has checked it'}
                  {r.status === 'not_published' && ' · not shown publicly because it didn’t meet the review guidelines'}
                </p>
                {r.hotelReply && (
                  <div className="mt-3 rounded-(--g-radius-sm) bg-(--g-surface-sunken) p-3">
                    <p className="g-label text-(--g-text-muted)">Reply from the hotel</p>
                    <p className="g-body text-(--g-text) mt-1 whitespace-pre-line break-words">{r.hotelReply.text}</p>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {rating && <RateStaySheet stay={rating} onClose={() => setRating(null)} onDone={load} />}
    </div>
  );
}
