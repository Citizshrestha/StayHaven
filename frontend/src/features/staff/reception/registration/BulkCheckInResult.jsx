import { failedCheckIns } from './checkInFeedback';
import './GuestRegistration.css';

export default function BulkCheckInResult({ result, arrivals, isDark, onReview, onDismiss }) {
  const succeeded = result.success?.length || 0;
  const issues = failedCheckIns(result.failed || [], arrivals);
  return (
    <div className={isDark ? 'gr-dark' : ''}>
      <section className={`gr-status ${issues.length ? 'gr-status-todo' : 'gr-status-ok'}`}
        style={{ display: 'block', textAlign: 'left', overflowWrap: 'anywhere' }}>
        <div className="gr-check-in-row">
          <strong role="status">
            {succeeded} {succeeded === 1 ? 'booking' : 'bookings'} checked in
            {issues.length > 0 && ` · ${issues.length} ${issues.length === 1 ? 'needs' : 'need'} attention`}
          </strong>
          {onDismiss && <button type="button" className="gr-btn gr-btn-ghost" onClick={onDismiss}>Dismiss</button>}
        </div>
        {issues.length > 0 && (
          <ul style={{ display: 'grid', gap: 12, margin: '12px 0 0', listStyle: 'none', padding: 0 }}>
            {issues.map(({ bookingId, label, item, reason }) => (
              <li key={bookingId} className="gr-check-in-row">
                <div>
                  <strong>{label}</strong>
                  <div>{reason}</div>
                </div>
                {onReview && item && item.status !== 'checked-in' && (
                  <button type="button" className="gr-btn gr-btn-soft" onClick={() => onReview(item)}>
                    Review check-in
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
