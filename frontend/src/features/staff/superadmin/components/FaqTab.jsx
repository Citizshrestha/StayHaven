import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'react-toastify';
import RichText from '../../../public/legal/RichText';
import { WritingHelp, ConfirmBox } from './ContentPagesShared';
import { fillFacts, unknownFacts, errorMessage, formatDay } from './contentPagesUtils';
import {
  getAdminFaq, createFaq, updateFaq, deleteFaq, reorderFaq, addStarterFaq,
} from '../../../../core/api/services/content.service';
import './ContentPages.css';

const EMPTY = { question: '', answer: '', category: '', status: 'published' };

/** Add or edit one question. Shows how the answer will look on the page. */
const FaqEditor = ({ item, categories, facts, limits, onClose, onSaved }) => {
  const [form, setForm] = useState(() => (item ? { question: item.question, answer: item.answer, category: item.category, status: item.status } : { ...EMPTY, category: categories[0]?.value || '' }));
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState(false);

  const set = (key, value) => {
    setForm((f) => ({ ...f, [key]: value }));
    if (errors[key]) setErrors((e) => ({ ...e, [key]: '' }));
  };

  const validate = () => {
    const next = {};
    const q = form.question.trim();
    const a = form.answer.trim();
    if (q.length < 5) next.question = 'Write a question of at least 5 characters.';
    else if (q.length > limits.question) next.question = `At most ${limits.question} characters.`;
    if (a.length < 2) next.answer = 'Write an answer.';
    else if (a.length > limits.answer) next.answer = `At most ${limits.answer.toLocaleString()} characters.`;
    const unknown = unknownFacts(`${q}\n${a}`, facts);
    if (unknown.length) next.answer = `Unknown placeholder ${unknown.map((n) => `{{${n}}}`).join(', ')}. Use a name from Writing help.`;
    if (!form.category) next.category = 'Choose a topic.';
    return next;
  };

  const save = async (e) => {
    e.preventDefault();
    const found = validate();
    setErrors(found);
    if (Object.keys(found).length) return;
    setSaving(true);
    try {
      const body = { question: form.question.trim(), answer: form.answer.trim(), category: form.category, status: form.status };
      const { data } = item ? await updateFaq(item._id, body) : await createFaq(body);
      toast.success(data?.message || 'Saved');
      onSaved();
    } catch (err) {
      const message = errorMessage(err, 'The question could not be saved.');
      if (/already in that category/i.test(message)) setErrors({ question: message });
      else toast.error(message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="cmp-backdrop cmp-backdrop-side" onClick={(e) => { if (e.target === e.currentTarget && !saving) onClose(); }}>
      <form className="cmp-drawer" onSubmit={save} noValidate aria-label={item ? 'Edit question' : 'New question'}>
        <header className="cmp-drawer-head">
          <h3>{item ? 'Edit question' : 'New question'}</h3>
          <button type="button" className="cm-icon-btn" onClick={onClose} disabled={saving} aria-label="Close">
            <span className="material-symbols-outlined">close</span>
          </button>
        </header>

        <label className="cmp-field">
          <span className="cmp-label">Question</span>
          <input className="cmp-input" value={form.question} onChange={(e) => set('question', e.target.value)} maxLength={limits.question} placeholder="e.g. Can I pay at the hotel?" aria-invalid={!!errors.question} autoFocus />
          <span className="cmp-hint">{form.question.trim().length}/{limits.question}</span>
          {errors.question && <span className="cmp-error" role="alert">{errors.question}</span>}
        </label>

        <label className="cmp-field">
          <span className="cmp-label">Topic</span>
          <select className="cmp-input" value={form.category} onChange={(e) => set('category', e.target.value)} aria-invalid={!!errors.category}>
            {categories.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
          {errors.category && <span className="cmp-error" role="alert">{errors.category}</span>}
        </label>

        <div className="cmp-field">
          <div className="cmp-label-row">
            <span className="cmp-label" id="faq-answer-label">Answer</span>
            <div className="cmp-seg" role="group" aria-label="Write or preview">
              <button type="button" aria-pressed={!preview} onClick={() => setPreview(false)}>Write</button>
              <button type="button" aria-pressed={preview} onClick={() => setPreview(true)}>Preview</button>
            </div>
          </div>
          {preview ? (
            <div className="cmp-preview">
              {form.answer.trim() ? <RichText text={fillFacts(form.answer, facts)} /> : <p className="cmp-muted">Nothing to preview yet.</p>}
            </div>
          ) : (
            <textarea className="cmp-input cmp-textarea" rows={8} value={form.answer} onChange={(e) => set('answer', e.target.value)} maxLength={limits.answer} aria-labelledby="faq-answer-label" aria-invalid={!!errors.answer} />
          )}
          <span className="cmp-hint">{form.answer.trim().length.toLocaleString()}/{limits.answer.toLocaleString()}</span>
          {errors.answer && <span className="cmp-error" role="alert">{errors.answer}</span>}
        </div>

        <WritingHelp facts={facts} />

        <label className="cmp-check">
          <input type="checkbox" checked={form.status === 'published'} onChange={(e) => set('status', e.target.checked ? 'published' : 'draft')} />
          <span>Show on the FAQ page</span>
        </label>

        <div className="cmp-drawer-actions">
          <button type="button" className="cm-btn cm-btn-ghost" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="submit" className="cm-btn cm-btn-primary" disabled={saving}>{saving ? 'Saving…' : item ? 'Save changes' : 'Add question'}</button>
        </div>
      </form>
    </div>
  );
};

/** Content → FAQ: questions and answers on the public /faq page. */
const FaqTab = () => {
  const [state, setState] = useState({ items: [], categories: [], facts: [], limits: { question: 200, answer: 3000 } });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [search, setSearch] = useState('');
  const [topic, setTopic] = useState('');
  const [status, setStatus] = useState('');
  const [editing, setEditing] = useState(null); // null | 'new' | item
  const [deleting, setDeleting] = useState(null);
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    setLoadError('');
    try {
      const { data } = await getAdminFaq();
      setState(data.data);
    } catch (err) {
      setLoadError(errorMessage(err, 'The questions could not be loaded.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const filtering = Boolean(search.trim()) || Boolean(status);
  const groups = useMemo(() => {
    const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return state.categories
    .filter((c) => !topic || c.value === topic)
    .map((c) => ({
      ...c,
      all: state.items.filter((i) => i.category === c.value),
      items: state.items.filter((i) => i.category === c.value
        && (!status || i.status === status)
        && words.every((w) => `${i.question} ${i.answer}`.toLowerCase().includes(w))),
    }));
  }, [state, topic, status, search]);

  const published = state.items.filter((i) => i.status === 'published').length;
  const drafts = state.items.length - published;

  const toggleStatus = async (item) => {
    setBusy(`s-${item._id}`);
    try {
      const next = item.status === 'published' ? 'draft' : 'published';
      await updateFaq(item._id, { status: next });
      toast.success(next === 'published' ? 'Now on the FAQ page' : 'Hidden from the FAQ page');
      await load();
    } catch (err) {
      toast.error(errorMessage(err, 'Could not change it.'));
    } finally {
      setBusy('');
    }
  };

  const move = async (group, index, delta) => {
    const ids = group.all.map((i) => String(i._id));
    const target = index + delta;
    if (target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target], ids[index]];
    setBusy(`m-${group.value}`);
    try {
      await reorderFaq(group.value, ids);
      await load();
    } catch (err) {
      toast.error(errorMessage(err, 'The new order could not be saved.'));
      await load();
    } finally {
      setBusy('');
    }
  };

  const addStarters = async () => {
    setBusy('starter');
    try {
      const { data } = await addStarterFaq();
      toast.success(`${data.message}. Read them, then tick "Show on the FAQ page".`);
      setStatus('draft');
      await load();
    } catch (err) {
      const message = errorMessage(err, 'Could not add the starter questions.');
      if (err?.response?.status === 409) toast.info(message);
      else toast.error(message);
    } finally {
      setBusy('');
    }
  };

  const confirmDelete = async () => {
    setBusy('delete');
    try {
      await deleteFaq(deleting._id);
      toast.success('Question deleted');
      setDeleting(null);
      await load();
    } catch (err) {
      toast.error(errorMessage(err, 'Could not delete it.'));
    } finally {
      setBusy('');
    }
  };

  if (loading) {
    return <div className="cmp-card cmp-loading" aria-busy="true">{[0, 1, 2].map((i) => <div key={i} className="cm-skeleton-line" />)}</div>;
  }
  if (loadError) {
    return (
      <div className="cmp-card cmp-center" role="alert">
        <p>{loadError}</p>
        <button type="button" className="cm-btn cm-btn-primary" onClick={() => { setLoading(true); load(); }}>Try again</button>
      </div>
    );
  }

  return (
    <div className="cmp">
      <div className="cmp-card cmp-summary">
        <div className="cmp-summary-text">
          <h2 className="cmp-title">FAQ</h2>
          <p className="cmp-muted">
            {state.items.length === 0 ? 'No questions yet.' : `${published} on the page${drafts ? ` · ${drafts} hidden` : ''}`}
            {' · '}
            <a href="/faq" target="_blank" rel="noopener noreferrer" className="cmp-link">Open the FAQ page</a>
          </p>
        </div>
        <div className="cmp-actions">
          <button type="button" className="cm-btn cm-btn-soft" onClick={addStarters} disabled={busy === 'starter'}>
            <span className="material-symbols-outlined" aria-hidden>auto_awesome</span>
            {busy === 'starter' ? 'Adding…' : 'Add starter questions'}
          </button>
          <button type="button" className="cm-btn cm-btn-primary" onClick={() => setEditing('new')}>
            <span className="material-symbols-outlined" aria-hidden>add</span> New question
          </button>
        </div>
      </div>

      {state.items.length > 0 && (
        <div className="cmp-card cmp-filters">
          <label className="cmp-search">
            <span className="material-symbols-outlined" aria-hidden>search</span>
            <span className="sr-only">Search questions</span>
            <input className="cmp-input" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search questions and answers" />
          </label>
          <select className="cmp-input" value={topic} onChange={(e) => setTopic(e.target.value)} aria-label="Topic">
            <option value="">All topics</option>
            {state.categories.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
          <select className="cmp-input" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Shown or hidden">
            <option value="">Shown and hidden</option>
            <option value="published">On the page</option>
            <option value="draft">Hidden</option>
          </select>
        </div>
      )}

      {state.items.length === 0 ? (
        <div className="cmp-card cmp-center">
          <span className="material-symbols-outlined cmp-big-icon" aria-hidden>quiz</span>
          <h3 className="cmp-title">Start your FAQ</h3>
          <p className="cmp-muted">Add the starter questions about booking, paying, cancelling and stays, then edit them. Or write your own.</p>
        </div>
      ) : (
        groups.map((g) => (g.items.length === 0 && (filtering || topic) ? null : (
          <section key={g.value} className="cmp-card cmp-group" aria-labelledby={`faq-g-${g.value}`}>
            <h3 id={`faq-g-${g.value}`} className="cmp-group-title">
              {g.label} <span className="cmp-count">{g.all.length}</span>
            </h3>
            {g.items.length === 0 ? (
              <p className="cmp-muted cmp-pad">No questions in this topic.</p>
            ) : (
              <ul className="cmp-rows">
                {g.items.map((item) => {
                  const index = g.all.findIndex((i) => i._id === item._id);
                  return (
                    <li key={item._id} className="cmp-row">
                      <div className="cmp-row-main">
                        <p className="cmp-row-title">{item.question}</p>
                        <p className="cmp-row-sub">{fillFacts(item.answer, state.facts).replace(/\*\*/g, '')}</p>
                        <p className="cmp-row-meta">
                          <span className={`cm-status ${item.status === 'published' ? 'published' : 'draft'}`}>{item.status === 'published' ? 'On the page' : 'Hidden'}</span>
                          <span>Updated {formatDay(item.updatedAt)}</span>
                        </p>
                      </div>
                      <div className="cmp-row-actions">
                        {!filtering && (
                          <>
                            <button type="button" className="cm-icon-btn" onClick={() => move(g, index, -1)} disabled={index === 0 || Boolean(busy)} aria-label={`Move "${item.question}" up`}>
                              <span className="material-symbols-outlined">arrow_upward</span>
                            </button>
                            <button type="button" className="cm-icon-btn" onClick={() => move(g, index, 1)} disabled={index === g.all.length - 1 || Boolean(busy)} aria-label={`Move "${item.question}" down`}>
                              <span className="material-symbols-outlined">arrow_downward</span>
                            </button>
                          </>
                        )}
                        <button type="button" className="cm-icon-btn" onClick={() => toggleStatus(item)} disabled={busy === `s-${item._id}`} aria-label={item.status === 'published' ? `Hide "${item.question}"` : `Show "${item.question}"`}>
                          <span className="material-symbols-outlined">{item.status === 'published' ? 'visibility_off' : 'visibility'}</span>
                        </button>
                        <button type="button" className="cm-icon-btn edit" onClick={() => setEditing(item)} aria-label={`Edit "${item.question}"`}>
                          <span className="material-symbols-outlined">edit</span>
                        </button>
                        <button type="button" className="cm-icon-btn cmp-danger" onClick={() => setDeleting(item)} aria-label={`Delete "${item.question}"`}>
                          <span className="material-symbols-outlined">delete</span>
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        )))
      )}
      {filtering && groups.every((g) => g.items.length === 0) && state.items.length > 0 && (
        <div className="cmp-card cmp-center">
          <p className="cmp-muted">No questions match.</p>
          <button type="button" className="cm-btn cm-btn-ghost" onClick={() => { setSearch(''); setStatus(''); setTopic(''); }}>Clear filters</button>
        </div>
      )}
      {filtering && state.items.length > 0 && <p className="cmp-muted cmp-pad">Clear the search and filters to change the order.</p>}

      {editing && (
        <FaqEditor
          item={editing === 'new' ? null : editing}
          categories={state.categories}
          facts={state.facts}
          limits={state.limits}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); load(); }}
        />
      )}

      <ConfirmBox
        open={Boolean(deleting)}
        title="Delete this question?"
        confirmText="Delete"
        danger
        busy={busy === 'delete'}
        onCancel={() => setDeleting(null)}
        onConfirm={confirmDelete}
      >
        <p>“{deleting?.question}” will be removed from the FAQ. To keep it but hide it, use the eye button instead.</p>
      </ConfirmBox>
    </div>
  );
};

export default FaqTab;
