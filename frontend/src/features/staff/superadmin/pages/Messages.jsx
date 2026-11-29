import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import SuperAdminLayout from './SuperAdminLayout';
import DeleteConfirmModal from '../components/DeleteConfirmModal';
import { useSocket } from '../../../../core/context/SocketContext';
import { useNotifications } from '../../../../core/context/useNotifications';
import { getMessages, setMessageStatus, deleteMessage, sendAnswer, ANSWER_MAX, ANSWER_COPY, normalizeMessage, normalizeSummary, mailLink, SOURCE_LABEL, SOURCE_OPTIONS } from '../../../../core/api/services/messages.service';
import './Messages.css';

const PAGE_SIZE = 20;
const LONG_MESSAGE = 280;

const STATUS_LABEL = { pending: 'New', reviewed: 'Read', resolved: 'Resolved' };

const formatDate = (value) =>
  value
    ? new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '';

const AnswerBox = ({ message, onSent, onClose }) => {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const boxRef = useRef(null);
  const trimmed = draft.trim();

  useEffect(() => { boxRef.current?.focus(); }, []);

  const submit = async (markResolved) => {
    if (!trimmed || sending) return;
    setSending(true);
    setError('');
    try {
      const { data } = await sendAnswer(message._id, trimmed, markResolved);
      toast.success(markResolved ? ANSWER_COPY.sentResolved : ANSWER_COPY.sent);
      onSent(data?.data);
    } catch (err) {
      setError(err?.response?.data?.message || ANSWER_COPY.failed);
    } finally {
      setSending(false);
    }
  };

  const leave = () => {
    if (trimmed && !window.confirm(ANSWER_COPY.discardAsk)) return;
    onClose();
  };

  return (
    <div className="msg-answer">
      <label htmlFor={`answer-${message._id}`} className="msg-answer-label">
        {ANSWER_COPY.to(message.email)}
      </label>
      <textarea
        id={`answer-${message._id}`}
        ref={boxRef}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit(false);
          if (e.key === 'Escape') leave();
        }}
        maxLength={ANSWER_MAX}
        rows={5}
        placeholder={`Hi ${message.fullName.split(' ')[0]}, …`}
        disabled={sending}
      />
      <div className="msg-answer-meta">
        <span>{ANSWER_COPY.hint}</span>
        <span>{draft.length}/{ANSWER_MAX}</span>
      </div>
      {error && <p role="alert" className="msg-answer-error">{error}</p>}
      <div className="msg-actions">
        <button type="button" className="msg-btn msg-btn-primary" disabled={!trimmed || sending} onClick={() => submit(false)}>
          {sending ? ANSWER_COPY.sending : ANSWER_COPY.send}
        </button>
        {message.status !== 'resolved' && (
          <button type="button" className="msg-btn" disabled={!trimmed || sending} onClick={() => submit(true)}>
            {ANSWER_COPY.sendResolve}
          </button>
        )}
        <button type="button" className="msg-btn" disabled={sending} onClick={leave}>{ANSWER_COPY.discard}</button>
      </div>
    </div>
  );
};

const MessageCard = ({ message, busy, onStatus, onDelete, onAnswered }) => {
  const [open, setOpen] = useState(false);
  const [answering, setAnswering] = useState(false);
  const text = message.text;
  const long = text.length > LONG_MESSAGE;
  const status = message.status || 'pending';

  return (
    <li className={`msg-card ${status === 'pending' ? 'msg-card-new' : ''}`}>
      <div className="msg-card-top">
        <div className="msg-who">
          <strong>{message.fullName}</strong>
          <span className={`msg-pill ${message.source === 'contact' ? 'msg-pill-contact' : 'msg-pill-form'}`}>
            {SOURCE_LABEL[message.source] || 'Feedback'}
          </span>
          <span className={`msg-pill msg-status-${status}`}>{STATUS_LABEL[status]}</span>
        </div>
        <time className="msg-date" dateTime={message.createdAt}>{formatDate(message.createdAt)}</time>
      </div>

      {message.topic && <p className="msg-topic">{message.topic}</p>}
      <p className={`msg-text ${long && !open ? 'msg-text-clamp' : ''}`}>{text}</p>
      {long && (
        <button type="button" className="msg-link" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          {open ? 'Show less' : 'Show all'}
        </button>
      )}

      <div className="msg-contact">
        {message.email && (
          <a href={mailLink(message.email, message.topic)}>
            <span className="material-symbols-outlined" aria-hidden="true">email</span>
            {message.email}
          </a>
        )}
        {message.phoneNo && (
          <a href={`tel:${message.phoneNo.replace(/[^\d+]/g, '')}`}>
            <span className="material-symbols-outlined" aria-hidden="true">phone</span>
            {message.phoneNo}
          </a>
        )}
      </div>

      {message.answers.length > 0 && (
        <ol className="msg-thread" aria-label={ANSWER_COPY.listLabel}>
          {message.answers.map((a) => (
            <li key={a._id || a.sentAt}>
              <div className="msg-thread-head">
                <strong>{ANSWER_COPY.replied(a.sentByName)}</strong>
                <time dateTime={a.sentAt}>{formatDate(a.sentAt)}</time>
              </div>
              <p>{a.body}</p>
            </li>
          ))}
        </ol>
      )}

      {answering ? (
        <AnswerBox
          message={message}
          onClose={() => setAnswering(false)}
          onSent={(updated) => { setAnswering(false); onAnswered(updated); }}
        />
      ) : (
      <div className="msg-actions">
        {message.email ? (
          <button type="button" className="msg-btn msg-btn-primary" disabled={busy} onClick={() => setAnswering(true)}>
            {message.answers.length ? ANSWER_COPY.again : ANSWER_COPY.first}
          </button>
        ) : (
          <span className="msg-no-email">{ANSWER_COPY.noEmail}</span>
        )}
        {status !== 'resolved' && (
          <button type="button" className="msg-btn" disabled={busy} onClick={() => onStatus(message, 'resolved')}>
            Mark resolved
          </button>
        )}
        {status === 'pending' && (
          <button type="button" className="msg-btn" disabled={busy} onClick={() => onStatus(message, 'reviewed')}>
            Mark read
          </button>
        )}
        {status !== 'pending' && (
          <button type="button" className="msg-btn" disabled={busy} onClick={() => onStatus(message, 'pending')}>
            Mark new
          </button>
        )}
        <button type="button" className="msg-btn msg-btn-danger" disabled={busy} onClick={() => onDelete(message)}>
          Delete
        </button>
      </div>
      )}
    </li>
  );
};

/** Superadmin → Messages: what visitors sent through Contact us (and the old Feedback form). */
const Messages = () => {
  const [items, setItems] = useState([]);
  const [summary, setSummary] = useState(normalizeSummary());
  const [pagination, setPagination] = useState({ page: 1, pages: 1, total: 0 });
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [source, setSource] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const { data } = await getMessages({
        page,
        limit: PAGE_SIZE,
        status: status || undefined,
        source: source || undefined,
        search: search || undefined,
      });
      setItems((data?.data || []).map(normalizeMessage));
      setSummary(normalizeSummary(data?.summary));
      setPagination(data?.pagination || { page: 1, pages: 1, total: 0 });
    } catch (err) {
      setError(err?.response?.data?.message || 'Could not load messages.');
    } finally {
      setLoading(false);
    }
  }, [page, status, source, search]);

  useEffect(() => {
    load();
  }, [load]);

  // Live: a new Contact us / Feedback message arrives as a "notification" socket
  // event pointing at /messages. Reload quietly so it shows without Refresh.
  const { subscribe } = useSocket() || {};
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    if (!subscribe) return undefined;
    return subscribe('notification', (data) => {
      if (data?.actionUrl === '/messages') loadRef.current();
    });
  }, [subscribe]);

  // Being on this page means the "new message" bell items are seen.
  const { notifications, markRead } = useNotifications();
  useEffect(() => {
    notifications
      .filter((n) => !n.isRead && n.actionUrl === '/messages')
      .forEach((n) => markRead(n.id));
  }, [notifications, markRead]);

  const handleStatus = async (message, next) => {
    setBusyId(message._id);
    try {
      await setMessageStatus(message._id, next);
      toast.success(`Marked ${STATUS_LABEL[next].toLowerCase()}`);
      await load();
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not update the message');
    } finally {
      setBusyId(null);
    }
  };

  // Show the sent answer straight away, then refresh the counts.
  const handleAnswered = (updated) => {
    if (updated?._id) setItems((prev) => prev.map((m) => (m._id === updated._id ? normalizeMessage(updated) : m)));
    load();
  };

  const handleDelete = async () => {
    if (!confirmDelete) return;
    setDeleting(true);
    try {
      await deleteMessage(confirmDelete._id);
      toast.success('Message deleted');
      setConfirmDelete(null);
      if (items.length === 1 && page > 1) setPage((p) => p - 1);
      else await load();
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not delete the message');
    } finally {
      setDeleting(false);
    }
  };

  const filtered = Boolean(status || source || search);

  return (
    <SuperAdminLayout pageTitle="Messages">
      <div className="msg-page">
        <div className="msg-head">
          <p className="msg-summary">
            <strong>{summary.fresh}</strong> new · {summary.contact} from Contact us{summary.forms > 0 ? ` · ${summary.forms} from the old Feedback form` : ''}
          </p>
          <button type="button" className="msg-btn" onClick={load} disabled={loading}>Refresh</button>
        </div>

        <div className="msg-filters">
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search name, email, phone or text"
            aria-label="Search messages"
          />
          <select value={source} onChange={(e) => { setSource(e.target.value); setPage(1); }} aria-label="Form">
            {SOURCE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} aria-label="Status">
            <option value="">All statuses</option>
            <option value="pending">New</option>
            <option value="reviewed">Read</option>
            <option value="resolved">Resolved</option>
          </select>
        </div>

        {error ? (
          <div role="alert" className="msg-state msg-state-error">
            {error} <button type="button" className="msg-link" onClick={load}>Try again</button>
          </div>
        ) : loading && items.length === 0 ? (
          <div className="msg-skeleton" aria-busy="true">
            {Array.from({ length: 3 }).map((_, i) => <div key={i} />)}
          </div>
        ) : items.length === 0 ? (
          <div className="msg-state">
            <h2>{filtered ? 'No matching messages' : 'No messages yet'}</h2>
            <p>{filtered ? 'Try a different search or filter.' : 'Messages sent from the Contact us page will appear here.'}</p>
          </div>
        ) : (
          <>
            <ul className="msg-list">
              {items.map((m) => (
                <MessageCard key={m._id} message={m} busy={busyId === m._id} onStatus={handleStatus} onDelete={setConfirmDelete} onAnswered={handleAnswered} />
              ))}
            </ul>
            {pagination.pages > 1 && (
              <nav className="msg-pager" aria-label="Pages">
                <button type="button" className="msg-btn" disabled={page <= 1 || loading} onClick={() => setPage((p) => p - 1)}>Previous</button>
                <span>Page {pagination.page} of {pagination.pages}</span>
                <button type="button" className="msg-btn" disabled={page >= pagination.pages || loading} onClick={() => setPage((p) => p + 1)}>Next</button>
              </nav>
            )}
          </>
        )}
      </div>

      <DeleteConfirmModal
        isOpen={!!confirmDelete}
        onClose={() => setConfirmDelete(null)}
        onConfirm={handleDelete}
        isDeleting={deleting}
        title="Delete message"
        message={`Delete the message from ${confirmDelete?.fullName || 'this visitor'}? This cannot be undone.`}
      />
    </SuperAdminLayout>
  );
};

export default Messages;
