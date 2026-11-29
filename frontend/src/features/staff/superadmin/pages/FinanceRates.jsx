import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'react-toastify';
import { apiError } from '../utils/apiError';
import HotelPicker from '../components/HotelPicker';
import DeleteConfirmModal from '../components/DeleteConfirmModal';
import { getCommissionRules, createCommissionRule, updateCommissionRule, deleteCommissionRule } from '../../../../core/api/services/finance.service';

const EMPTY = { hotel: null, rate: '', validFrom: '', validUntil: '', note: '' };
const day = (value) => (value ? new Date(value).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : null);
const toInput = (value) => (value ? new Date(value).toISOString().slice(0, 10) : '');
// A date picked in the form is a Nepal calendar day: the rate starts at its
// first minute and ends at its last.
const startOf = (key) => (key ? `${key}T00:00:00+05:45` : null);
const endOf = (key) => (key ? `${key}T23:59:59.999+05:45` : null);

/**
 * Hotel rates: a hotel that pays a different commission from the platform
 * rate. Each booking is charged the rate in force on the day it was made.
 */
const FinanceRates = () => {
  const [rules, setRules] = useState([]);
  const [platformRate, setPlatformRate] = useState(null);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState(EMPTY);
  const [editing, setEditing] = useState(null); // rule being edited
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getCommissionRules();
      setRules(res.data || []);
      setPlatformRate(res.platformRate ?? null);
    } catch (error) {
      toast.error(apiError(error, 'Could not load hotel rates'));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const startEdit = (rule) => {
    setEditing(rule);
    setForm({
      hotel: rule.hotel ? { id: rule.hotel._id, name: rule.hotel.name } : null,
      rate: String(rule.rate),
      validFrom: toInput(rule.validFrom),
      validUntil: toInput(rule.validUntil),
      note: rule.notes || '',
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const reset = () => { setEditing(null); setForm(EMPTY); };
  // A rate already charged keeps its start; a new % takes effect from now.
  const started = Boolean(editing) && (!editing.validFrom || new Date(editing.validFrom) <= new Date());

  const submit = async (e) => {
    e.preventDefault();
    if (saving) return;
    const rate = Number(form.rate);
    if (!editing && !form.hotel) { toast.error('Choose a hotel from the list'); return; }
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) { toast.error('Enter a rate from 0 to 100'); return; }
    if (form.validFrom && form.validUntil && form.validFrom > form.validUntil) { toast.error('The start date must be before the end date'); return; }
    const body = { rate, validUntil: endOf(form.validUntil), note: form.note.trim(), ...(started ? {} : { validFrom: startOf(form.validFrom) }) };
    setSaving(true);
    try {
      const res = editing
        ? await updateCommissionRule(editing._id, body)
        : await createCommissionRule({ ...body, scope: 'hotel', hotel: form.hotel.id });
      toast.success(res?.message || 'Saved');
      reset();
      load();
    } catch (error) {
      toast.error(apiError(error, 'Could not save this rate'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!removing) return;
    setBusy(true);
    try {
      const res = await deleteCommissionRule(removing._id);
      toast.success(res?.message || 'Rate removed');
      if (editing?._id === removing._id) reset();
      setRemoving(null);
      load();
    } catch (error) {
      toast.error(apiError(error, 'Could not remove this rate'));
    } finally {
      setBusy(false);
    }
  };

  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  return (
    <div className="commissions-tab">
      <div className="fin-panel fin-rate-platform">
        <div>
          <h3>Platform rate: {platformRate == null ? '…' : `${platformRate}%`}</h3>
          <p>Every hotel pays this on the room charge (before VAT) of bookings made through the StayHaven website or app, unless it has its own rate below. Walk-ins and bookings the hotel enters itself are free.</p>
        </div>
        <Link className="btn-secondary" to="/system-config">Change platform rate</Link>
      </div>

      <form className="fin-panel mem-form fin-rate-form" onSubmit={submit}>
        <div className="fin-panel-header">
          <h3>{editing ? `Edit ${editing.hotel?.name || 'hotel'} rate` : 'Give a hotel its own rate'}</h3>
          <p>{started
            ? 'This rate is already in use. A new percentage applies from now; bookings made before keep the old one.'
            : 'For a launch deal or an agreed deal. A rate starts today or on a later day, and each booking uses the rate in force when it was made, so old bookings never change.'}</p>
        </div>
        <div className="mem-grid">
          <HotelPicker value={form.hotel} onChange={(hotel) => setForm((f) => ({ ...f, hotel }))} disabled={Boolean(editing)} required />
          <label>Commission (%)<input type="number" inputMode="decimal" min="0" max="100" step="0.01" value={form.rate} onChange={set('rate')} required /></label>
          <label>Starts on (optional, today if empty)<input type="date" value={form.validFrom} min={started ? undefined : new Date().toISOString().slice(0, 10)} onChange={set('validFrom')} disabled={started} /></label>
          <label>Ends after (optional)<input type="date" value={form.validUntil} min={form.validFrom || undefined} onChange={set('validUntil')} /></label>
          <label className="fin-span-2">Note (optional)<input value={form.note} onChange={set('note')} maxLength={300} placeholder="Why this hotel pays a different rate" /></label>
        </div>
        <div className="mem-actions fin-form-actions">
          <button type="submit" className="btn-primary" disabled={saving}>{saving ? 'Saving…' : editing ? 'Save rate' : 'Add rate'}</button>
          {editing && <button type="button" className="btn-secondary" onClick={reset}>Cancel</button>}
        </div>
      </form>

      <div className="fin-panel">
        <div className="fin-panel-header">
          <h3>Hotels with their own rate</h3>
          <p>A rate with no dates applies until you change or remove it.</p>
        </div>
        {loading ? (
          <p className="fin-table-empty">Loading…</p>
        ) : rules.length === 0 ? (
          <p className="fin-table-empty">No hotel has its own rate. Every hotel pays the platform rate.</p>
        ) : (
          <div className="fin-table-wrap">
            <table className="fin-table">
              <thead>
                <tr><th>Hotel</th><th className="fin-num">Rate</th><th>From</th><th>Until</th><th>Note</th><th>Status</th><th>Actions</th></tr>
              </thead>
              <tbody>
                {rules.map((rule) => {
                  const legacy = rule.scope !== 'hotel' || !rule.hotel;
                  const startsLater = !legacy && rule.validFrom && new Date(rule.validFrom) > new Date();
                  return (
                    <tr key={rule._id}>
                      <td className="fin-hotel-name" data-label="Hotel">{rule.hotel?.name || (legacy ? `Old ${rule.scope} rule` : 'Hotel removed')}</td>
                      <td className="fin-num fin-commission" data-label="Rate">{rule.rate}%</td>
                      <td data-label="From">{day(rule.validFrom) || 'Always'}</td>
                      <td data-label="Until">{day(rule.validUntil) || 'No end'}</td>
                      <td data-label="Note">{rule.notes || '—'}</td>
                      <td data-label="Status">
                        {legacy ? <span className="status-badge status-inactive">Not used</span>
                          : rule.applies ? <span className="status-badge status-active">In force</span>
                            : startsLater ? <span className="status-badge status-scheduled">Starts later</span>
                              : <span className="status-badge status-inactive">Ended</span>}
                      </td>
                      <td className="fin-actions" data-label="Actions">
                        {!legacy && (rule.applies || startsLater) && <button type="button" className="btn-small btn-primary" onClick={() => startEdit(rule)}>Edit</button>}
                        {!legacy && !rule.applies && !startsLater && <span className="fin-muted">Kept for past bookings</span>}
                        {(legacy || rule.applies || startsLater) && (
                          <button type="button" className="btn-small btn-danger" onClick={() => setRemoving(rule)}>{rule.applies ? 'End now' : 'Remove'}</button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <DeleteConfirmModal
        isOpen={Boolean(removing)}
        onClose={() => setRemoving(null)}
        onConfirm={remove}
        isDeleting={busy}
        title={removing?.applies ? 'End this rate today?' : 'Remove this rate?'}
        message={removing ? `${removing.hotel?.name || 'This hotel'} will pay the platform rate (${platformRate ?? '…'}%) on new bookings. Bookings already made keep the rate they were made under.` : ''}
        itemName={removing ? `${removing.hotel?.name || removing.scope} · ${removing.rate}%` : ''}
        confirmText={removing?.applies ? 'End rate' : 'Remove rate'}
        busyText="Saving…"
      />
    </div>
  );
};

export default FinanceRates;
