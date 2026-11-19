import React, { useState } from 'react';
import {
  Wrench, Play, Check, Pause, Repeat, UserRound, MapPin, CalendarClock, AlertTriangle, ChevronDown, ChevronUp,
  CheckCircle2, DoorOpen, ClipboardList,
} from 'lucide-react';
import { Button, Empty, Pill, SectionTitle, Sheet, Field } from './parts';
import { clockTime, dayLabel, duration, minutesSince } from './format';

const CATEGORY = {
  preventive: 'Upkeep', repair: 'Repair', inspection: 'Inspection', 'deep-cleaning': 'Deep cleaning',
  renovation: 'Renovation', electrical: 'Electrical', plumbing: 'Plumbing', hvac: 'AC / heating', other: 'Other',
};
const PRIORITY = { critical: ['red', 'Emergency'], high: ['red', 'Urgent'], normal: null, low: ['grey', 'Can wait'] };
const REPEAT = { daily: 'Every day', weekly: 'Every week', monthly: 'Every month' };

const where = (job) => (job.roomNumber ? `Room ${job.roomNumber}` : job.location || 'Hotel');

const JobCard = ({ job, busyId, onStart, onPause, onFinish, onChecklist, now, readOnly }) => {
  const busy = busyId === job._id;
  const working = job.status === 'in-progress';
  const priority = PRIORITY[job.priority];
  const took = minutesSince(job.startedAt, now);
  const canTick = job.mine && working && !readOnly;
  const toggle = (index) => {
    const next = job.checklist.map((c, i) => (i === index ? { ...c, completed: !c.completed } : c));
    onChecklist(job, next);
  };
  return (
    <article className={`fd-card ${job.mine ? 'mine' : ''} ${job.priority === 'critical' || job.priority === 'high' || job.status === 'overdue' ? 'urgent' : ''}`} data-job-id={job._id}>
      <div className="fd-card-top">
        <div className="fd-room-no small" aria-hidden="true">{job.roomNumber || <MapPin size={20} />}</div>
        <div className="fd-card-body">
          <div className="fd-card-title">{job.title}</div>
          <div className="fd-card-sub">{where(job)}{job.hotelName ? ` · ${job.hotelName}` : ''}</div>
          <div className="fd-pills">
            {job.status === 'overdue' && <Pill tone="red" icon={AlertTriangle}>Overdue since {dayLabel(job.scheduledDate)}</Pill>}
            {job.status === 'paused' && <Pill tone="amber" icon={Pause}>On hold</Pill>}
            {working && <Pill tone="accent">{took !== null ? `Started ${duration(took)} ago` : 'In progress'}</Pill>}
            {job.status === 'scheduled' && <Pill icon={CalendarClock}>{dayLabel(job.scheduledDate)}{job.scheduledTime ? ` ${job.scheduledTime}` : ''}</Pill>}
            {priority && <Pill tone={priority[0]}>{priority[1]}</Pill>}
            <Pill>{CATEGORY[job.category] || 'Job'}</Pill>
            {job.repeat && <Pill icon={Repeat}>{REPEAT[job.repeat]}</Pill>}
            {job.guestInRoom && <Pill tone="amber" icon={UserRound}>Guest in room · knock first</Pill>}
          </div>
        </div>
      </div>
      {job.description && <div className="fd-note">{job.description}</div>}
      {job.status === 'paused' && job.pausedReason && <div className="fd-note"><b>On hold: </b>{job.pausedReason}</div>}
      {job.checklist.length > 0 && (
        <div className="fd-check" aria-label="Checklist">
          {job.checklist.map((c, i) => (
            <label key={`${c.item}-${i}`} className={c.completed ? 'done' : ''}>
              <input type="checkbox" checked={c.completed} disabled={!canTick || busy} onChange={() => toggle(i)} />
              <span>{c.item}</span>
            </label>
          ))}
        </div>
      )}
      <div className="fd-meta">
        {job.reportedBy && <span>{job.category === 'repair' ? 'Reported' : 'Added'} by {job.reportedBy}</span>}
        {readOnly && <span>{job.assignedTo?.name || 'Someone'} has this job</span>}
      </div>
      {!readOnly && (
        <div className="fd-actions">
          {working ? (
            <>
              <Button icon={Check} busy={busy} onClick={() => onFinish(job)}>Finish</Button>
              <Button variant="secondary" icon={Pause} disabled={busy} onClick={() => onPause(job)}>On hold</Button>
            </>
          ) : (
            <>
              <Button icon={Play} busy={busy} onClick={() => onStart(job)}>{job.status === 'paused' ? 'Resume' : 'Start'}</Button>
              {job.mine && <Button variant="secondary" icon={Check} disabled={busy} onClick={() => onFinish(job)}>Finish</Button>}
            </>
          )}
        </div>
      )}
    </article>
  );
};

/** Jobs due now (mine, free to take, others') and coming up. */
export const JobsView = ({ data, busyId, onStart, onPause, onFinish, onChecklist, now }) => {
  const [showOthers, setShowOthers] = useState(false);
  const [showUpcoming, setShowUpcoming] = useState(false);
  const { mine, available, others, upcoming } = data;
  const props = { busyId, onStart, onPause, onFinish, onChecklist, now };
  return (
    <>
      <section className="fd-section">
        <SectionTitle count={mine.length}>My jobs</SectionTitle>
        {mine.length ? (
          <div className="fd-list fd-grid">{mine.map((j) => <JobCard key={j._id} job={j} {...props} />)}</div>
        ) : (
          <Empty icon={Wrench} title="No jobs given to you" text={available.length ? 'Take a job from the list below.' : 'Nothing due right now.'} />
        )}
      </section>
      <section className="fd-section">
        <SectionTitle count={available.length}>Jobs to take</SectionTitle>
        {available.length ? (
          <div className="fd-list fd-grid">{available.map((j) => <JobCard key={j._id} job={j} {...props} />)}</div>
        ) : (
          <Empty icon={CheckCircle2} title="No open jobs" text="Problems reported by staff and guests appear here." />
        )}
      </section>
      {others.length > 0 && (
        <section className="fd-section">
          <button type="button" className="fd-toggle-row" onClick={() => setShowOthers((v) => !v)} aria-expanded={showOthers}>
            <span>Other staff have {others.length} {others.length === 1 ? 'job' : 'jobs'}</span>
            {showOthers ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
          </button>
          {showOthers && <div className="fd-list fd-grid" style={{ marginTop: 10 }}>{others.map((j) => <JobCard key={j._id} job={j} {...props} readOnly />)}</div>}
        </section>
      )}
      {upcoming.length > 0 && (
        <section className="fd-section">
          <button type="button" className="fd-toggle-row" onClick={() => setShowUpcoming((v) => !v)} aria-expanded={showUpcoming}>
            <span>Coming up in the next 2 weeks: {upcoming.length}</span>
            {showUpcoming ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
          </button>
          {showUpcoming && (
            <div className="fd-rows" style={{ marginTop: 10 }}>
              {upcoming.map((j) => (
                <div className="fd-row" key={j._id}>
                  <div className="fd-row-main">
                    <div className="fd-row-title">{j.title}</div>
                    <div className="fd-row-sub">{where(j)}{j.assignedTo ? ` · ${j.mine ? 'You' : j.assignedTo.name}` : ''}{j.repeat ? ` · ${REPEAT[j.repeat]}` : ''}</div>
                  </div>
                  <div className="fd-row-end">{dayLabel(j.scheduledDate)}{j.scheduledTime ? <><br />{j.scheduledTime}</> : null}</div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </>
  );
};

/** Rooms out of service, and putting one back when nothing is left to fix. */
export const OutOfServiceView = ({ rooms, busyId, onBackInService, onReport }) => {
  if (!rooms.length) {
    return <Empty icon={DoorOpen} title="Every room is in service" text="Rooms taken out for repairs show up here." />;
  }
  return (
    <section className="fd-section">
      <SectionTitle count={rooms.length}>Out of service</SectionTitle>
      <div className="fd-list fd-grid">
        {rooms.map((r) => (
          <article className="fd-card" key={r._id}>
            <div className="fd-card-top">
              <div className="fd-room-no">{r.roomNumber}</div>
              <div className="fd-card-body">
                <div className="fd-card-title">Guests can't book it</div>
                <div className="fd-card-sub">
                  {r.hasJob ? 'It comes back when its job is finished.' : 'No open job for this room.'}
                  {r.hotelName ? ` · ${r.hotelName}` : ''}
                </div>
              </div>
            </div>
            {!r.hasJob && (
              <div className="fd-actions">
                <Button icon={Check} busy={busyId === r._id} onClick={() => onBackInService(r)}>Back in service</Button>
                <Button variant="secondary" icon={ClipboardList} disabled={busyId === r._id} onClick={() => onReport({ _id: r._id, roomNumber: r.roomNumber })}>Add a job</Button>
              </div>
            )}
          </article>
        ))}
      </div>
    </section>
  );
};

export const MaintenanceDoneView = ({ data }) => (
  <>
    <div className="fd-tiles" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
      <div className="fd-tile"><div className="fd-tile-n">{data.stats.doneToday}</div><div className="fd-tile-l">Jobs finished</div></div>
      <div className="fd-tile"><div className="fd-tile-n">{data.stats.outOfService}</div><div className="fd-tile-l">Rooms out of service</div></div>
    </div>
    <section className="fd-section">
      <SectionTitle count={data.done.length}>Finished today</SectionTitle>
      {data.done.length ? (
        <div className="fd-rows">
          {data.done.map((j) => (
            <div className="fd-row" key={j._id}>
              <div className="fd-row-main">
                <div className="fd-row-title">{j.title}</div>
                <div className="fd-row-sub">{where(j)}{j.hotelName ? ` · ${j.hotelName}` : ''}</div>
              </div>
              <div className="fd-row-end">{clockTime(j.completedAt)}</div>
            </div>
          ))}
        </div>
      ) : (
        <Empty icon={Wrench} title="Nothing yet today" text="Jobs you finish appear here." />
      )}
    </section>
  </>
);

/** Finish a job: what was done (required), cost and anything found. */
export const FinishSheet = ({ job, busy, onClose, onConfirm }) => {
  const [work, setWork] = useState('');
  const [cost, setCost] = useState('');
  const [issues, setIssues] = useState('');
  const [error, setError] = useState({});
  const submit = () => {
    const next = {};
    if (work.trim().length < 3) next.work = 'Say what you did (at least 3 characters).';
    const n = cost === '' ? undefined : Number(cost);
    if (n !== undefined && (!Number.isFinite(n) || n < 0 || n > 10000000)) next.cost = 'Enter an amount in rupees, or leave it empty.';
    setError(next);
    if (Object.keys(next).length) return;
    onConfirm(job, { workPerformed: work.trim(), actualCost: n, issuesFound: issues.trim() || undefined });
  };
  const unticked = job ? job.checklist.filter((c) => !c.completed).length : 0;
  return (
    <Sheet
      open={Boolean(job)}
      title={job ? `Finish: ${job.title}` : ''}
      onClose={onClose}
      busy={busy}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button icon={Check} busy={busy} onClick={submit}>Mark finished</Button>
        </>
      )}
    >
      {unticked > 0 && <p className="fd-field-error" role="status">{unticked} checklist {unticked === 1 ? 'item is' : 'items are'} not ticked.</p>}
      {job?.roomNumber && <p className="fd-sheet-text">If Room {job.roomNumber} was out of service, it goes to housekeeping for cleaning.</p>}
      <Field label="What did you do?" htmlFor="fd-work" error={error.work}>
        <textarea id="fd-work" value={work} maxLength={2000} onChange={(e) => { setWork(e.target.value); setError((x) => ({ ...x, work: undefined })); }} disabled={busy} />
      </Field>
      <Field label="Cost of parts (Rs, optional)" htmlFor="fd-cost" error={error.cost}>
        <input id="fd-cost" inputMode="decimal" value={cost} onChange={(e) => { setCost(e.target.value.replace(/[^\d.]/g, '')); setError((x) => ({ ...x, cost: undefined })); }} disabled={busy} />
      </Field>
      <Field label="Anything else that needs fixing? (optional)" htmlFor="fd-issues">
        <textarea id="fd-issues" value={issues} maxLength={1000} onChange={(e) => setIssues(e.target.value)} disabled={busy} />
      </Field>
    </Sheet>
  );
};

/** Put a job on hold with a reason. */
export const PauseSheet = ({ job, busy, onClose, onConfirm }) => {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const quick = ['Waiting for parts', 'Guest is in the room', 'Need an outside technician'];
  const submit = () => {
    if (reason.trim().length < 3) { setError('Say why (at least 3 characters).'); return; }
    onConfirm(job, reason.trim());
  };
  return (
    <Sheet
      open={Boolean(job)}
      title={job ? `Put on hold: ${job.title}` : ''}
      onClose={onClose}
      busy={busy}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button icon={Pause} busy={busy} onClick={submit}>Put on hold</Button>
        </>
      )}
    >
      <div className="fd-choice">
        {quick.map((q) => (
          <button key={q} type="button" className={reason === q ? 'active' : ''} onClick={() => { setReason(q); setError(''); }} disabled={busy}>{q}</button>
        ))}
      </div>
      <Field label="Why?" htmlFor="fd-pause" error={error}>
        <textarea id="fd-pause" value={reason} maxLength={300} onChange={(e) => { setReason(e.target.value); setError(''); }} disabled={busy} />
      </Field>
    </Sheet>
  );
};
