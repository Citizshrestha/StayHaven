import React, { useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import { Button, Field, Sheet } from './parts';
import * as fieldApi from '../../../core/api/services/field.service';

const URGENCY = [
  { value: 'low', label: 'Can wait' },
  { value: 'normal', label: 'Normal' },
  { value: 'high', label: 'Urgent' },
  { value: 'critical', label: 'Emergency' },
];
const EMPTY = { roomId: '', location: '', title: '', details: '', priority: 'normal', blockRoom: false };

/**
 * Report something broken. It becomes a maintenance job and maintenance
 * staff are told. A room can be taken out of service until it is fixed.
 */
const ReportProblemSheet = ({ open, onClose, presetRoom, onReported }) => {
  const [rooms, setRooms] = useState([]);
  const [roomsError, setRoomsError] = useState('');
  const [form, setForm] = useState(EMPTY);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [notRoom, setNotRoom] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm({ ...EMPTY, roomId: presetRoom?._id || '' });
    setNotRoom(false);
    setErrors({});
    let alive = true;
    fieldApi.getFieldRooms()
      .then((res) => { if (alive) { setRooms(res?.data || []); setRoomsError(''); } })
      .catch((err) => { if (alive) setRoomsError(fieldApi.errorText(err, 'Could not load rooms.')); });
    return () => { alive = false; };
  }, [open, presetRoom]);

  const set = (key, value) => {
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((e) => ({ ...e, [key]: undefined }));
  };

  const room = rooms.find((r) => r._id === form.roomId) || (presetRoom && presetRoom._id === form.roomId ? presetRoom : null);

  const submit = async () => {
    const next = {};
    const title = form.title.trim();
    if (title.length < 3) next.title = 'Say what is wrong (at least 3 characters).';
    if (!notRoom && !form.roomId) next.roomId = 'Choose the room, or tick "Not a room".';
    if (notRoom && form.location.trim().length < 2) next.location = 'Say where it is.';
    setErrors(next);
    if (Object.keys(next).length) return;

    setBusy(true);
    try {
      const res = await fieldApi.reportProblem({
        title,
        details: form.details.trim() || undefined,
        priority: form.priority,
        ...(notRoom ? { location: form.location.trim() } : { roomId: form.roomId, blockRoom: form.blockRoom }),
      });
      toast.success(res?.message || 'Reported');
      onReported?.(res?.data);
      onClose();
    } catch (err) {
      toast.error(fieldApi.errorText(err, 'Could not send the report.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      title="Report a problem"
      onClose={onClose}
      busy={busy}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={submit} busy={busy}>Send report</Button>
        </>
      )}
    >
      {!notRoom ? (
        <Field label="Room" htmlFor="fd-report-room" error={errors.roomId || roomsError}>
          <select id="fd-report-room" value={form.roomId} onChange={(e) => set('roomId', e.target.value)} disabled={busy}>
            <option value="">Choose a room</option>
            {presetRoom && !rooms.some((r) => r._id === presetRoom._id) && (
              <option value={presetRoom._id}>Room {presetRoom.roomNumber}</option>
            )}
            {rooms.map((r) => (
              <option key={r._id} value={r._id}>Room {r.roomNumber}{r.floor !== null && r.floor !== undefined ? ` · Floor ${r.floor}` : ''}</option>
            ))}
          </select>
        </Field>
      ) : (
        <Field label="Where is it?" htmlFor="fd-report-where" error={errors.location} hint="For example: Lobby, kitchen store, roof water tank">
          <input id="fd-report-where" value={form.location} maxLength={100} onChange={(e) => set('location', e.target.value)} disabled={busy} />
        </Field>
      )}
      <label className="fd-checkline">
        <input type="checkbox" checked={notRoom} onChange={(e) => { setNotRoom(e.target.checked); setErrors({}); }} disabled={busy} />
        <span>Not a guest room</span>
      </label>

      <Field label="What is wrong?" htmlFor="fd-report-title" error={errors.title} hint="For example: Geyser not heating">
        <input id="fd-report-title" value={form.title} maxLength={120} onChange={(e) => set('title', e.target.value)} disabled={busy} />
      </Field>
      <Field label="More details (optional)" htmlFor="fd-report-details">
        <textarea id="fd-report-details" value={form.details} maxLength={1000} onChange={(e) => set('details', e.target.value)} disabled={busy} />
      </Field>
      <Field label="How urgent?">
        <div className="fd-choice four" role="radiogroup" aria-label="How urgent">
          {URGENCY.map((u) => (
            <button key={u.value} type="button" role="radio" aria-checked={form.priority === u.value}
              className={form.priority === u.value ? 'active' : ''} onClick={() => set('priority', u.value)} disabled={busy}>
              {u.label}
            </button>
          ))}
        </div>
      </Field>
      {!notRoom && form.roomId && (
        <label className="fd-checkline">
          <input type="checkbox" checked={form.blockRoom} onChange={(e) => set('blockRoom', e.target.checked)} disabled={busy} />
          <span>
            Don't let guests use {room ? `Room ${room.roomNumber}` : 'this room'} until it is fixed
            <span className="fd-field-hint" style={{ display: 'block' }}>If a guest is staying in it, it stays in use.</span>
          </span>
        </label>
      )}
    </Sheet>
  );
};

export default ReportProblemSheet;
