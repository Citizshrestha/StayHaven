import React, { useState } from 'react';
import {
  Sparkles, Check, Play, Undo2, StickyNote, Wrench, LogOut, UserRound, PlaneLanding, AlertTriangle,
  ChevronDown, ChevronUp, CheckCircle2,
} from 'lucide-react';
import { Button, Empty, Pill, SectionTitle, Sheet, Field } from './parts';
import { clockTime, duration, minutesSince } from './format';

const REASON = {
  checkout: ['Guest checked out', LogOut],
  'room-change': ['Guest moved rooms', LogOut],
  'after-repair': ['After repair', Wrench],
  'stay-over': ['Stay-over clean', UserRound],
  manual: null,
};

const RoomCard = ({ card, busyId, onStart, onDone, onRelease, onNote, onReport, now, readOnly }) => {
  const busy = busyId === card._id;
  const reason = REASON[card.reason];
  const working = card.status === 'in-progress';
  const waited = minutesSince(card.dirtySince, now);
  const took = minutesSince(card.startedAt, now);
  const urgent = card.arrivingToday || card.priority === 'high';
  return (
    <article className={`fd-card ${card.mine ? 'mine' : ''} ${urgent ? 'urgent' : ''}`} data-card-id={card._id}>
      <div className="fd-card-top">
        <div className="fd-room-no" aria-label={`Room ${card.roomNumber}`}>{card.roomNumber}</div>
        <div className="fd-card-body">
          <div className="fd-card-title">
            {working ? 'Cleaning now' : 'Needs cleaning'}
            {card.roomType ? <span className="fd-card-sub" style={{ display: 'inline', marginLeft: 6 }}>{card.roomType}</span> : null}
          </div>
          <div className="fd-card-sub">
            {card.floor !== null && card.floor !== undefined ? `Floor ${card.floor}` : ''}
            {card.hotelName ? `${card.floor !== null && card.floor !== undefined ? ' · ' : ''}${card.hotelName}` : ''}
          </div>
          <div className="fd-pills">
            {card.arrivingToday && <Pill tone="red" icon={PlaneLanding}>Guest arriving today</Pill>}
            {!card.arrivingToday && card.priority === 'high' && <Pill tone="red" icon={AlertTriangle}>Urgent</Pill>}
            {reason && <Pill tone="blue" icon={reason[1]}>{reason[0]}</Pill>}
            {card.isOccupied && <Pill tone="amber" icon={UserRound}>{card.checkoutToday ? 'Guest leaves today' : 'Guest in room'}</Pill>}
            {working && took !== null && <Pill tone="accent">Started {duration(took)} ago</Pill>}
            {!working && waited !== null && waited >= 1 && <Pill>Waiting {duration(waited)}</Pill>}
            {card.estimatedTime ? <Pill>About {card.estimatedTime} min</Pill> : null}
          </div>
        </div>
      </div>
      {card.notes && <div className="fd-note"><b>Note: </b>{card.notes}</div>}
      {readOnly ? (
        <div className="fd-meta"><span>{card.assignedTo?.name || 'Someone'} has this room</span></div>
      ) : (
        <div className="fd-actions">
          {working && card.mine ? (
            <Button icon={Check} busy={busy} onClick={() => onDone(card)}>Done</Button>
          ) : (
            <Button icon={Play} busy={busy} onClick={() => onStart(card)}>{card.mine ? 'Start' : 'Start cleaning'}</Button>
          )}
          {card.mine && !working && (
            <Button variant="secondary" icon={Check} disabled={busy} onClick={() => onDone(card)}>Done</Button>
          )}
          {card.mine && (
            <Button variant="ghost" icon={Undo2} disabled={busy} onClick={() => onRelease(card)} aria-label={`Give back Room ${card.roomNumber}`}>Give back</Button>
          )}
          <Button variant="ghost" icon={StickyNote} disabled={busy} onClick={() => onNote(card)} aria-label={`Note for Room ${card.roomNumber}`}>Note</Button>
          <Button variant="ghost" icon={Wrench} disabled={busy} onClick={() => onReport(card)} aria-label={`Report a problem in Room ${card.roomNumber}`}>Problem</Button>
        </div>
      )}
    </article>
  );
};

/** Rooms to clean: mine, free to take, and (folded) others'. */
export const RoomsView = ({ data, busyId, onStart, onDone, onRelease, onNote, onReport, now }) => {
  const [showOthers, setShowOthers] = useState(false);
  const { mine, available, others, outOfService } = data;
  const cardProps = { busyId, onStart, onDone, onRelease, onNote, onReport, now };

  return (
    <>
      <section className="fd-section">
        <SectionTitle count={mine.length}>My rooms</SectionTitle>
        {mine.length ? (
          <div className="fd-list fd-grid">{mine.map((c) => <RoomCard key={c._id} card={c} {...cardProps} />)}</div>
        ) : (
          <Empty icon={Sparkles} title="No rooms given to you" text={available.length ? 'Take a room from the list below.' : 'Nothing to clean right now.'} />
        )}
      </section>

      <section className="fd-section">
        <SectionTitle count={available.length}>Rooms to take</SectionTitle>
        {available.length ? (
          <div className="fd-list fd-grid">{available.map((c) => <RoomCard key={c._id} card={c} {...cardProps} />)}</div>
        ) : (
          <Empty icon={CheckCircle2} title="All rooms are taken or clean" text="New rooms appear here when guests check out." />
        )}
      </section>

      {others.length > 0 && (
        <section className="fd-section">
          <button type="button" className="fd-toggle-row" onClick={() => setShowOthers((v) => !v)} aria-expanded={showOthers}>
            <span>Other staff are on {others.length} {others.length === 1 ? 'room' : 'rooms'}</span>
            {showOthers ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
          </button>
          {showOthers && (
            <div className="fd-list fd-grid" style={{ marginTop: 10 }}>
              {others.map((c) => <RoomCard key={c._id} card={c} {...cardProps} readOnly />)}
            </div>
          )}
        </section>
      )}

      {outOfService.length > 0 && (
        <section className="fd-section">
          <SectionTitle count={outOfService.length}>Out of service</SectionTitle>
          <div className="fd-pills">
            {outOfService.map((r) => <Pill key={r._id} tone="amber" icon={Wrench}>Room {r.roomNumber}</Pill>)}
          </div>
          <p className="fd-sheet-text" style={{ marginTop: 8, fontSize: 13 }}>These rooms come to you for cleaning when maintenance finishes.</p>
        </section>
      )}
    </>
  );
};

/** What I finished today. */
export const HousekeepingDoneView = ({ data }) => {
  const { done, stats } = data;
  return (
    <>
      <div className="fd-tiles" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
        <div className="fd-tile"><div className="fd-tile-n">{stats.cleanedToday}</div><div className="fd-tile-l">Rooms cleaned</div></div>
        <div className="fd-tile"><div className="fd-tile-n">{stats.requestsDoneToday}</div><div className="fd-tile-l">Requests done</div></div>
      </div>
      <section className="fd-section">
        <SectionTitle count={done.length}>Cleaned today</SectionTitle>
        {done.length ? (
          <div className="fd-rows">
            {done.map((c) => {
              const took = c.startedAt && c.completedAt ? Math.round((new Date(c.completedAt) - new Date(c.startedAt)) / 60000) : null;
              return (
                <div className="fd-row" key={c._id}>
                  <div className="fd-room-no small">{c.roomNumber}</div>
                  <div className="fd-row-main">
                    <div className="fd-row-title">Room {c.roomNumber}{c.roomType ? ` · ${c.roomType}` : ''}</div>
                    <div className="fd-row-sub">{took !== null && took >= 1 ? `Took ${duration(took)}` : 'Done'}{c.hotelName ? ` · ${c.hotelName}` : ''}</div>
                  </div>
                  <div className="fd-row-end">{clockTime(c.completedAt)}</div>
                </div>
              );
            })}
          </div>
        ) : (
          <Empty icon={Sparkles} title="Nothing yet today" text="Rooms you mark as done appear here." />
        )}
      </section>
    </>
  );
};

/** Confirm "Room clean", with an optional note for the front desk. */
export const DoneSheet = ({ card, busy, onClose, onConfirm }) => {
  const [note, setNote] = useState('');
  return (
    <Sheet
      open={Boolean(card)}
      title={card ? `Room ${card.roomNumber} is clean?` : ''}
      onClose={onClose}
      busy={busy}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Not yet</Button>
          <Button icon={Check} busy={busy} onClick={() => onConfirm(card, note.trim())}>Yes, it's clean</Button>
        </>
      )}
    >
      <p className="fd-sheet-text">
        {card?.isOccupied ? 'The guest is still staying, so the room stays occupied.' : 'The room becomes ready to sell.'}
      </p>
      <Field label="Note for the front desk (optional)" htmlFor="fd-done-note" hint="For example: minibar used, lamp bulb missing">
        <textarea id="fd-done-note" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} disabled={busy} />
      </Field>
    </Sheet>
  );
};

/** Add or change the note on a room. */
export const NoteSheet = ({ card, busy, onClose, onSave }) => {
  const [note, setNote] = useState(card?.notes || '');
  return (
    <Sheet
      open={Boolean(card)}
      title={card ? `Note for Room ${card.roomNumber}` : ''}
      onClose={onClose}
      busy={busy}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button busy={busy} onClick={() => onSave(card, note)}>Save note</Button>
        </>
      )}
    >
      <Field label="Note" htmlFor="fd-note" hint={`${note.length}/500 · The front desk can see it.`}>
        <textarea id="fd-note" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} disabled={busy} />
      </Field>
    </Sheet>
  );
};

