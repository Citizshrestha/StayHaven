import React from 'react';
import { BellRing, Check, Hand, User } from 'lucide-react';
import { Button, Empty, Pill, SectionTitle } from './parts';
import { ago } from './format';

const KIND_LABEL = {
  housekeeping: 'Room cleaning',
  amenities: 'Towels & toiletries',
  maintenance: 'Something needs fixing',
};
const URGENCY = { urgent: ['red', 'Urgent'], medium: ['amber', 'Soon'], low: ['grey', 'When free'] };

/** Guest requests for this team: "I'll do it", then "Done". */
const RequestsView = ({ requests, busyId, onAccept, onDone, now }) => {
  if (!requests.length) {
    return (
      <Empty
        icon={BellRing}
        title="No guest requests"
        text="New requests from guests show up here and you'll hear a sound."
      />
    );
  }
  const mine = requests.filter((r) => r.mine);
  const open = requests.filter((r) => !r.mine);
  const render = (r) => {
    const [tone, label] = URGENCY[r.urgency] || URGENCY.medium;
    return (
      <article key={r._id} className={`fd-card ${r.mine ? 'mine' : ''} ${r.urgency === 'urgent' ? 'urgent' : ''}`} data-request-id={r._id}>
        <div className="fd-card-top">
          <div className="fd-room-no small" aria-label={`Room ${r.roomNumber}`}>{r.roomNumber}</div>
          <div className="fd-card-body">
            <div className="fd-card-title">{KIND_LABEL[r.kind] || r.category || 'Request'}</div>
            <div className="fd-card-sub">{r.description}</div>
            <div className="fd-pills">
              <Pill tone={tone}>{label}</Pill>
              <Pill>{ago(r.createdAt, now)}</Pill>
              {r.guestName && <Pill icon={User}>{r.guestName}</Pill>}
              {r.hotelName && <Pill>{r.hotelName}</Pill>}
            </div>
          </div>
        </div>
        <div className="fd-actions">
          {r.mine ? (
            <Button icon={Check} busy={busyId === r._id} onClick={() => onDone(r)}>Done</Button>
          ) : (
            <>
              <Button icon={Hand} busy={busyId === r._id} onClick={() => onAccept(r)}>I'll do it</Button>
              <Button variant="secondary" icon={Check} disabled={busyId === r._id} onClick={() => onDone(r)}>Already done</Button>
            </>
          )}
        </div>
      </article>
    );
  };
  return (
    <>
      {mine.length > 0 && (
        <section className="fd-section">
          <SectionTitle count={mine.length}>Mine</SectionTitle>
          <div className="fd-list fd-grid">{mine.map(render)}</div>
        </section>
      )}
      {open.length > 0 && (
        <section className="fd-section">
          <SectionTitle count={open.length}>Waiting</SectionTitle>
          <div className="fd-list fd-grid">{open.map(render)}</div>
        </section>
      )}
    </>
  );
};

export default RequestsView;
