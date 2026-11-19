import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import {
  Wrench, Plus, RefreshCw, AlertTriangle, CheckCircle2, Wallet, CalendarClock, Repeat, MapPin, UserRound, Pencil, XCircle,
} from 'lucide-react';
import {
  PageHeader, Button, Input, Select, Textarea, Badge, StatCard, StatCardSkeleton, SearchInput, FilterTabs,
  EmptyState, Pagination, Modal,
} from '../components/ui';
import useDebouncedValue from '../hooks/useDebouncedValue';
import useHotelId from '../hooks/useHotelId';
import * as fieldApi from '../../../../core/api/services/field.service';
import { getStaffList } from '../../../../core/api/services/reception.service';
import '../styles/hotel-admin-tokens.css';

const PAGE_SIZE = 20;
const CATEGORIES = [
  ['repair', 'Repair'], ['preventive', 'Upkeep'], ['inspection', 'Inspection'], ['electrical', 'Electrical'],
  ['plumbing', 'Plumbing'], ['hvac', 'AC / heating'], ['deep-cleaning', 'Deep cleaning'], ['renovation', 'Renovation'], ['other', 'Other'],
];
const CATEGORY_LABEL = Object.fromEntries(CATEGORIES);
const PRIORITIES = [['low', 'Can wait'], ['normal', 'Normal'], ['high', 'Urgent'], ['critical', 'Emergency']];
const PRIORITY_LABEL = Object.fromEntries(PRIORITIES);
const REPEATS = [['none', 'Does not repeat'], ['daily', 'Every day'], ['weekly', 'Every week'], ['monthly', 'Every month']];
const STATUS = {
  scheduled: ['info', 'Planned'], overdue: ['danger', 'Overdue'], 'in-progress': ['accent', 'In progress'],
  paused: ['warning', 'On hold'], completed: ['success', 'Done'], cancelled: ['neutral', 'Cancelled'],
};
const FILTERS = [
  { value: 'active', label: 'Open', statKey: 'open' },
  { value: 'overdue', label: 'Overdue', statKey: 'overdue' },
  { value: 'paused', label: 'On hold', statKey: 'paused' },
  { value: 'completed', label: 'Done', statKey: 'completed' },
  { value: 'cancelled', label: 'Cancelled', statKey: 'cancelled' },
  { value: 'all', label: 'All', statKey: 'total' },
];

const rs = (n) => `Rs ${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;
const fmtDate = (d) => (d ? new Date(d).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const toDateInput = (d) => {
  const x = d ? new Date(d) : new Date();
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};
const where = (job) => (job.roomNumber ? `Room ${job.roomNumber}` : job.location || 'Whole hotel');
const errorText = (err, fallback) => fieldApi.errorText(err, fallback);

const EMPTY_FORM = {
  title: '', roomId: '', location: '', category: 'repair', priority: 'normal', date: toDateInput(), time: '',
  repeat: 'none', assignedTo: '', checklist: '', description: '', estimatedCost: '',
};

/** Create or edit a job. */
function JobForm({ job, rooms, staff, onClose, onSaved }) {
  const [form, setForm] = useState(() => (job ? {
    title: job.title || '',
    roomId: job.room?._id || job.room || '',
    location: job.location || '',
    category: job.category || 'repair',
    priority: job.priority || 'normal',
    date: toDateInput(job.scheduledDate),
    time: job.scheduledTime || '',
    repeat: job.recurring ? job.recurrencePattern?.frequency || 'none' : 'none',
    assignedTo: job.assignedTo?._id || job.assignedTo || '',
    checklist: (job.checklist || []).map((c) => c.item).join('\n'),
    description: job.description || '',
    estimatedCost: job.estimatedCost ? String(job.estimatedCost) : '',
  } : EMPTY_FORM));
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const set = (k) => (e) => { setForm((f) => ({ ...f, [k]: e.target.value })); setErrors((x) => ({ ...x, [k]: undefined })); };

  const save = async () => {
    const next = {};
    if (form.title.trim().length < 2) next.title = 'Give the job a name.';
    if (!form.date) next.date = 'Choose a date.';
    const items = form.checklist.split('\n').map((s) => s.trim()).filter(Boolean);
    if (items.length > 50) next.checklist = 'Up to 50 items.';
    if (items.some((s) => s.length > 200)) next.checklist = 'Each item can be up to 200 characters.';
    const cost = form.estimatedCost === '' ? 0 : Number(form.estimatedCost);
    if (!Number.isFinite(cost) || cost < 0) next.estimatedCost = 'Enter an amount in rupees.';
    setErrors(next);
    if (Object.keys(next).length) return;

    const [y, m, d] = form.date.split('-').map(Number);
    const [hh, mm] = (form.time || '09:00').split(':').map(Number);
    const scheduledDate = new Date(y, m - 1, d, hh, mm).toISOString();
    const keep = new Map((job?.checklist || []).map((c) => [c.item, c.completed]));
    const payload = {
      title: form.title.trim(),
      category: form.category,
      priority: form.priority,
      scheduledDate,
      scheduledTime: form.time || undefined,
      repeat: form.repeat,
      assignedTo: form.assignedTo || null,
      checklist: items.map((item) => ({ item, completed: Boolean(keep.get(item)) })),
      description: form.description.trim(),
      estimatedCost: cost,
      location: form.roomId ? '' : form.location.trim(),
    };
    setSaving(true);
    try {
      if (job) {
        await fieldApi.updateJob(job._id, payload);
        toast.success('Job updated');
      } else {
        await fieldApi.createJob({
          ...payload,
          scheduleType: form.repeat === 'none' ? 'one-time' : form.repeat,
          roomId: form.roomId || undefined,
          assignedTo: form.assignedTo || undefined,
          location: form.roomId ? undefined : form.location.trim() || undefined,
        });
        toast.success('Job added. Maintenance staff can see it.');
      }
      onSaved();
    } catch (err) {
      toast.error(errorText(err, 'Could not save the job.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      busy={saving}
      size="lg"
      title={job ? 'Edit job' : 'New maintenance job'}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={save} loading={saving}>{job ? 'Save changes' : 'Add job'}</Button>
        </>
      )}
    >
      <div className="ha-form-grid">
        <div className="ha-form-grid__full">
          <Input label="What needs doing?" required value={form.title} onChange={set('title')} maxLength={200} error={errors.title} placeholder="For example: Service the generator" />
        </div>
        {job ? (
          <Input label="Where" value={where(job)} disabled hint="The room can't be changed on an existing job." />
        ) : (
          <Select label="Room" value={form.roomId} onChange={set('roomId')}>
            <option value="">Not a room</option>
            {rooms.map((r) => <option key={r._id} value={r._id}>Room {r.roomNumber}</option>)}
          </Select>
        )}
        {(!form.roomId && !job) || (job && !job.roomNumber) ? (
          <Input label="Where (if not a room)" value={form.location} onChange={set('location')} maxLength={100} placeholder="Lobby, roof tank, kitchen…" />
        ) : <div />}
        <Select label="Type" value={form.category} onChange={set('category')}>
          {CATEGORIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </Select>
        <Select label="How urgent" value={form.priority} onChange={set('priority')}>
          {PRIORITIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </Select>
        <Input label="Date" type="date" required value={form.date} onChange={set('date')} error={errors.date} />
        <Input label="Time (optional)" type="time" value={form.time} onChange={set('time')} />
        <Select label="Repeat" value={form.repeat} onChange={set('repeat')}>
          {REPEATS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </Select>
        <Select label="Give to" value={form.assignedTo} onChange={set('assignedTo')}>
          <option value="">Anyone in maintenance</option>
          {staff.map((s) => <option key={s._id} value={s._id}>{s.name}{s.role !== 'maintenance' ? ` (${s.role})` : ''}</option>)}
        </Select>
        <div className="ha-form-grid__full">
          <Textarea label="Checklist (one step per line, optional)" value={form.checklist} onChange={set('checklist')} rows={4} error={errors.checklist} placeholder={'Check oil level\nClean air filter\nTest run 10 minutes'} />
        </div>
        <div className="ha-form-grid__full">
          <Textarea label="Details (optional)" value={form.description} onChange={set('description')} rows={3} maxLength={1000} counter />
        </div>
        <Input label="Expected cost, Rs (optional)" inputMode="decimal" value={form.estimatedCost} onChange={(e) => set('estimatedCost')({ target: { value: e.target.value.replace(/[^\d.]/g, '') } })} error={errors.estimatedCost} />
      </div>
    </Modal>
  );
}

/** Cancel a job with a reason. */
function CancelJob({ job, onClose, onDone }) {
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const confirm = async () => {
    setSaving(true);
    try {
      const res = await fieldApi.cancelJob(job._id, reason.trim() || undefined);
      toast.success(res?.roomSentToCleaning ? `Job cancelled. Room ${job.roomNumber} is sent for cleaning.` : 'Job cancelled');
      onDone();
    } catch (err) {
      toast.error(errorText(err, 'Could not cancel the job.'));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal isOpen onClose={onClose} busy={saving} size="sm" title={`Cancel "${job.title}"?`}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Keep job</Button>
          <Button variant="danger" onClick={confirm} loading={saving}>Cancel job</Button>
        </>
      )}>
      <Textarea label="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} rows={3} />
      {job.recurring && <p className="ha-small" style={{ color: 'var(--ha-text-subtle)', marginTop: 8 }}>This stops the repeat too.</p>}
    </Modal>
  );
}

const JobCard = ({ job, onEdit, onCancel }) => {
  const [tone, label] = STATUS[job.status] || ['neutral', job.status];
  const active = ['scheduled', 'overdue', 'in-progress', 'paused'].includes(job.status);
  return (
    <article className="ha-card ha-card--pad" style={{ display: 'grid', gap: 10, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <div style={{ minWidth: 0, flex: '1 1 200px' }}>
          <div className="ha-body-strong" style={{ color: 'var(--ha-text)', overflowWrap: 'anywhere' }}>{job.title}</div>
          <div className="ha-small" style={{ color: 'var(--ha-text-subtle)', display: 'flex', alignItems: 'center', gap: 4 }}>
            <MapPin size={13} aria-hidden="true" /> {where(job)} · {CATEGORY_LABEL[job.category] || 'Job'}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <Badge tone={tone}>{label}</Badge>
          {(job.priority === 'high' || job.priority === 'critical') && <Badge tone="danger">{PRIORITY_LABEL[job.priority]}</Badge>}
        </div>
      </div>
      <div className="ha-small" style={{ color: 'var(--ha-text-muted)', display: 'flex', flexWrap: 'wrap', gap: '4px 14px' }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><CalendarClock size={13} aria-hidden="true" />{fmtDate(job.scheduledDate)}{job.scheduledTime ? ` ${job.scheduledTime}` : ''}</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><UserRound size={13} aria-hidden="true" />{job.assignedTo?.fullname || job.assignedToName || 'Anyone in maintenance'}</span>
        {job.recurring && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><Repeat size={13} aria-hidden="true" />{REPEATS.find(([v]) => v === job.recurrencePattern?.frequency)?.[1] || 'Repeats'}</span>}
        {job.createdByName && <span>Added by {job.createdByName}</span>}
      </div>
      {job.status === 'paused' && job.pausedReason && <div className="ha-alert ha-alert--info">On hold: {job.pausedReason}</div>}
      {job.status === 'completed' && (
        <div className="ha-small" style={{ color: 'var(--ha-text-muted)', overflowWrap: 'anywhere' }}>
          Done {fmtDate(job.completedAt)} by {job.completedBy?.fullname || job.completedByName || 'staff'}
          {job.actualCost ? ` · ${rs(job.actualCost)}` : ''}
          {job.workPerformed ? <><br />{job.workPerformed}</> : null}
          {job.issuesFound ? <><br /><strong>Also found:</strong> {job.issuesFound}</> : null}
        </div>
      )}
      {job.status === 'cancelled' && job.cancellationReason && <div className="ha-small" style={{ color: 'var(--ha-text-muted)' }}>Reason: {job.cancellationReason}</div>}
      {active && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button size="sm" variant="secondary" onClick={() => onEdit(job)}><Pencil size={14} aria-hidden="true" /> Edit</Button>
          <Button size="sm" variant="ghost" onClick={() => onCancel(job)}><XCircle size={14} aria-hidden="true" /> Cancel</Button>
        </div>
      )}
    </article>
  );
};

export default function MaintenanceManagement() {
  const hotelId = useHotelId();
  const [filter, setFilter] = useState('active');
  const [search, setSearch] = useState('');
  const debounced = useDebouncedValue(search, 300);
  const [page, setPage] = useState(1);
  const [jobs, setJobs] = useState([]);
  const [total, setTotal] = useState(0);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [rooms, setRooms] = useState([]);
  const [staff, setStaff] = useState([]);
  const [editing, setEditing] = useState(null); // job | 'new'
  const [cancelling, setCancelling] = useState(null);
  const requestId = useRef(0);

  const load = useCallback(async (manual = false) => {
    const id = ++requestId.current;
    if (manual) setRefreshing(true);
    setError('');
    try {
      const res = await fieldApi.listJobs({ status: filter, search: debounced || undefined, page, limit: PAGE_SIZE });
      if (id !== requestId.current) return;
      setJobs(res?.data || []);
      setTotal(res?.pagination?.total || 0);
      setStats(res?.stats || null);
    } catch (err) {
      if (id !== requestId.current) return;
      setError(errorText(err, 'Check your connection and try again.'));
    } finally {
      if (id === requestId.current) { setLoading(false); setRefreshing(false); }
    }
  }, [filter, debounced, page]);

  useEffect(() => { if (hotelId) load(); }, [load, hotelId]);
  useEffect(() => { setPage(1); }, [filter, debounced]);
  useEffect(() => {
    if (!hotelId) return;
    fieldApi.getFieldRooms().then((r) => setRooms(r?.data || [])).catch(() => setRooms([]));
    getStaffList().then((r) => {
      const list = (r?.data || []).filter((s) => s.status !== 'on-leave');
      // Maintenance staff first, then everyone else who could take a job.
      setStaff([...list.filter((s) => s.role === 'maintenance'), ...list.filter((s) => s.role !== 'maintenance' && ['housekeeping', 'manager', 'hoteladmin'].includes(s.role))]);
    }).catch(() => setStaff([]));
  }, [hotelId]);

  const tabs = useMemo(() => FILTERS.map((f) => ({ value: f.value, label: f.label, count: stats ? stats[f.statKey] : undefined })), [stats]);
  const hasMaintenanceStaff = staff.some((s) => s.role === 'maintenance');

  if (!hotelId) {
    return <div className="ha-page"><EmptyState icon={<Wrench size={26} />} title="No hotel selected" description="Your account has no hotel assigned yet." /></div>;
  }

  return (
    <div className="ha-page">
      <PageHeader
        title="Maintenance"
        subtitle="Repairs and regular upkeep. Maintenance staff see these jobs on their phones."
        actions={(
          <>
            <Button variant="secondary" onClick={() => load(true)} disabled={refreshing}><RefreshCw size={16} aria-hidden="true" /> Refresh</Button>
            <Button onClick={() => setEditing('new')}><Plus size={16} aria-hidden="true" /> New job</Button>
          </>
        )}
        toolbar={(
          <>
            <SearchInput value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by job, room or person…" ariaLabel="Search jobs" />
            <FilterTabs options={tabs} value={filter} onChange={setFilter} ariaLabel="Show jobs" />
          </>
        )}
      />

      {!hasMaintenanceStaff && staff.length > 0 && (
        <div className="ha-alert ha-alert--info" style={{ marginBottom: 16 }}>
          No maintenance staff yet. Add one in Staff Management so jobs reach someone's phone.
        </div>
      )}

      <div className="ha-kpi-grid" style={{ marginBottom: 24 }}>
        {loading && !stats ? Array.from({ length: 4 }).map((_, i) => <StatCardSkeleton key={i} />) : (
          <>
            <StatCard icon={<Wrench size={22} />} iconBg="linear-gradient(135deg,#f59e0b,#d97706)" label="Open jobs" value={stats?.open ?? 0} trend={`${stats?.today ?? 0} due today`} trendTone="flat" onClick={() => setFilter('active')} />
            <StatCard icon={<AlertTriangle size={22} />} iconBg="var(--ha-danger, #dc2626)" label="Overdue" value={stats?.overdue ?? 0} trendTone={stats?.overdue ? 'warn' : 'flat'} onClick={() => setFilter('overdue')} />
            <StatCard icon={<CheckCircle2 size={22} />} iconBg="var(--ha-success)" label="Done, last 30 days" value={stats?.completedLast30Days ?? 0} onClick={() => setFilter('completed')} />
            <StatCard icon={<Wallet size={22} />} iconBg="var(--ha-info)" label="Spent, last 30 days" value={rs(stats?.costLast30Days)} />
          </>
        )}
      </div>

      {error ? (
        <EmptyState icon={<Wrench size={26} />} title="Couldn't load jobs" description={error} action={<Button variant="secondary" size="sm" onClick={() => load(true)}>Retry</Button>} />
      ) : loading ? (
        <div style={{ display: 'grid', gap: 12 }}>{[0, 1, 2].map((i) => <div key={i} className="ha-skel" style={{ height: 110, borderRadius: 12 }} />)}</div>
      ) : jobs.length === 0 ? (
        <EmptyState
          icon={<Wrench size={26} />}
          title={debounced || filter !== 'active' ? 'No jobs match' : 'No open jobs'}
          description={debounced || filter !== 'active' ? 'Try another search or filter.' : 'Add regular upkeep (generator service, fire extinguisher checks) or wait for staff to report problems.'}
          action={!debounced && filter === 'active' ? <Button size="sm" onClick={() => setEditing('new')}><Plus size={14} aria-hidden="true" /> New job</Button> : null}
        />
      ) : (
        <>
          <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fill, minmax(min(360px, 100%), 1fr))' }}>
            {jobs.map((j) => <JobCard key={j._id} job={j} onEdit={setEditing} onCancel={setCancelling} />)}
          </div>
          <div style={{ marginTop: 16 }}>
            <Pagination page={page} pageSize={PAGE_SIZE} totalItems={total} onPageChange={setPage} itemLabel="jobs" />
          </div>
        </>
      )}

      {editing && (
        <JobForm
          job={editing === 'new' ? null : editing}
          rooms={rooms}
          staff={staff}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); load(); }}
        />
      )}
      {cancelling && <CancelJob job={cancelling} onClose={() => setCancelling(null)} onDone={() => { setCancelling(null); load(); }} />}
    </div>
  );
}
