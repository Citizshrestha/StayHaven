import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import RichText from '../../../public/legal/RichText';
import { WritingHelp, ConfirmBox } from './ContentPagesShared';
import { fillFacts, unknownFacts, errorMessage, formatDay, formatDayTime } from './contentPagesUtils';
import {
  getAdminLegal, getLegalTemplate, getAdminLegalVersion, saveLegalDraft, publishLegal, discardLegalDraft,
} from '../../../../core/api/services/content.service';
import './ContentPages.css';

const KINDS = [
  { value: 'privacy', label: 'Privacy Policy', path: '/privacy' },
  { value: 'terms', label: 'Terms of Service', path: '/terms' },
];

const blankSection = () => ({ heading: '', body: '' });
const toForm = (draft) => ({
  title: draft?.title || '',
  intro: draft?.intro || '',
  sections: (draft?.sections || []).map((s) => ({ heading: s.heading, body: s.body })),
});
// What the server will store: trimmed, empty sections dropped.
const normalise = (form) => ({
  title: form.title.trim(),
  intro: form.intro.trim(),
  sections: form.sections.map((s) => ({ heading: s.heading.trim(), body: s.body.trim() })).filter((s) => s.heading || s.body),
});
const isEmpty = (form) => !form.title.trim() && !form.intro.trim() && form.sections.every((s) => !s.heading.trim() && !s.body.trim());

/** Checks the editor before saving; the server checks the same things. */
const problems = (form, facts, limits) => {
  const list = [];
  form.sections.forEach((s, i) => {
    const h = s.heading.trim();
    const b = s.body.trim();
    if (!h && !b) return;
    if (!h) list.push(`Section ${i + 1} needs a heading.`);
    if (!b) list.push(`Section ${i + 1}${h ? ` ("${h.slice(0, 30)}")` : ''} has no text.`);
    if (b.length > limits.body) list.push(`Section ${i + 1} is too long (${b.length.toLocaleString()} of ${limits.body.toLocaleString()} characters).`);
  });
  const all = [form.title, form.intro, ...form.sections.flatMap((s) => [s.heading, s.body])].join('\n');
  const unknown = unknownFacts(all, facts);
  if (unknown.length) list.push(`Unknown placeholder ${unknown.map((n) => `{{${n}}}`).join(', ')}. Use a name from Writing help.`);
  return list;
};

const Preview = ({ content, facts }) => (
  <div className="cmp-doc-preview">
    <h2 className="cmp-doc-title">{fillFacts(content.title, facts) || 'Untitled'}</h2>
    {content.intro && <RichText text={fillFacts(content.intro, facts)} />}
    {content.sections.map((s, i) => (
      <section key={i} className="cmp-doc-section">
        <h3><span>{i + 1}.</span> {fillFacts(s.heading, facts)}</h3>
        <RichText text={fillFacts(s.body, facts)} />
      </section>
    ))}
  </div>
);

/**
 * Content → Legal pages: write the Privacy Policy and Terms of Service, save
 * drafts, preview, and publish numbered versions. Guests only ever see what
 * was published; each earlier version stays readable.
 */
const LegalPagesTab = ({ onDirtyChange }) => {
  const [kind, setKind] = useState('privacy');
  const [view, setView] = useState(null);
  const [form, setForm] = useState(toForm(null));
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [mode, setMode] = useState('edit');
  const [busy, setBusy] = useState('');
  const [conflict, setConflict] = useState('');
  const [dialog, setDialog] = useState(null); // { type: 'switch'|'template'|'discard'|'publish', … }
  const [changeNote, setChangeNote] = useState('');
  const [version, setVersion] = useState(null); // an earlier version being read
  const saveRef = useRef(null);

  const facts = useMemo(() => view?.facts || [], [view]);
  const limits = view?.limits || { title: 120, intro: 2000, heading: 120, body: 12000, sections: 40, changeNote: 300 };
  const meta = KINDS.find((k) => k.value === kind);

  const load = useCallback(async (which) => {
    setLoading(true);
    setLoadError('');
    setConflict('');
    try {
      const { data } = await getAdminLegal(which);
      setView(data.data);
      setForm(toForm(data.data.draft));
    } catch (err) {
      setLoadError(errorMessage(err, 'This page could not be loaded.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(kind); }, [kind, load]);

  const dirty = Boolean(view) && JSON.stringify(normalise(form)) !== JSON.stringify(normalise(toForm(view.draft)));
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  // Leaving the site with unsaved edits asks first.
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const issues = problems(form, facts, limits);

  const applyResult = (data) => {
    setView(data);
    setForm(toForm(data.draft));
    setConflict('');
  };

  const handleError = (err, fallback) => {
    const message = errorMessage(err, fallback);
    if (err?.response?.status === 409 && /someone else|changed while|published by someone/i.test(message)) setConflict(message);
    else toast.error(message);
  };

  const save = async () => {
    if (issues.length) {
      toast.error(issues[0]);
      return false;
    }
    setBusy('save');
    try {
      const { data } = await saveLegalDraft(kind, { ...normalise(form), baseUpdatedAt: view.draftUpdatedAt });
      applyResult(data.data);
      toast.success('Draft saved. Guests still see the published version.');
      return data.data;
    } catch (err) {
      handleError(err, 'The draft could not be saved.');
      return false;
    } finally {
      setBusy('');
    }
  };
  saveRef.current = save;

  // Ctrl/Cmd + S saves the draft.
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (!busy) saveRef.current?.();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy]);

  const openPublish = () => {
    if (issues.length) { toast.error(issues[0]); return; }
    const content = normalise(form);
    if (!content.title) { toast.error('Give the page a title first.'); return; }
    if (content.sections.length === 0) { toast.error('Add at least one section first.'); return; }
    setChangeNote('');
    setDialog({ type: 'publish' });
  };

  const publish = async () => {
    setBusy('publish');
    try {
      // Save first so what is published is exactly what's on screen.
      let base = view;
      if (dirty) {
        const saved = await saveRef.current();
        if (!saved) return;
        base = saved;
        setBusy('publish');
      }
      const { data } = await publishLegal(kind, { changeNote: changeNote.trim(), baseUpdatedAt: base.draftUpdatedAt });
      applyResult(data.data);
      setDialog(null);
      toast.success(data.message);
    } catch (err) {
      handleError(err, 'The page could not be published.');
    } finally {
      setBusy('');
    }
  };

  const loadTemplate = async () => {
    setBusy('template');
    try {
      const { data } = await getLegalTemplate(kind);
      setForm(toForm(data.data));
      setDialog(null);
      setMode('edit');
      toast.info('Template loaded. Read it, change anything that is not right for StayHaven, then save.');
    } catch (err) {
      toast.error(errorMessage(err, 'The template could not be loaded.'));
    } finally {
      setBusy('');
    }
  };

  const discard = async () => {
    setBusy('discard');
    try {
      // Unsaved edits only: going back to the saved draft needs no server call.
      if (!view.hasUnpublishedChanges) {
        setForm(toForm(view.draft));
      } else {
        const { data } = await discardLegalDraft(kind, { baseUpdatedAt: view.draftUpdatedAt });
        applyResult(data.data);
      }
      setDialog(null);
      toast.success(`Back to version ${view.published.version}`);
    } catch (err) {
      handleError(err, 'Could not go back to the published version.');
    } finally {
      setBusy('');
    }
  };

  const switchKind = (next) => {
    if (next === kind) return;
    if (dirty) setDialog({ type: 'switch', next });
    else { setKind(next); setMode('edit'); }
  };

  const openVersion = async (v) => {
    setBusy(`v-${v}`);
    try {
      const { data } = await getAdminLegalVersion(kind, v);
      setVersion(data.data);
    } catch (err) {
      toast.error(errorMessage(err, 'That version could not be loaded.'));
    } finally {
      setBusy('');
    }
  };

  const setSection = (i, key, value) => setForm((f) => ({ ...f, sections: f.sections.map((s, j) => (j === i ? { ...s, [key]: value } : s)) }));
  const moveSection = (i, delta) => setForm((f) => {
    const sections = [...f.sections];
    const j = i + delta;
    if (j < 0 || j >= sections.length) return f;
    [sections[i], sections[j]] = [sections[j], sections[i]];
    return { ...f, sections };
  });
  const removeSection = (i) => setForm((f) => ({ ...f, sections: f.sections.filter((_, j) => j !== i) }));
  const addSection = () => {
    if (form.sections.length >= limits.sections) { toast.info(`A page can have at most ${limits.sections} sections.`); return; }
    setForm((f) => ({ ...f, sections: [...f.sections, blankSection()] }));
    requestAnimationFrame(() => document.getElementById(`legal-h-${form.sections.length}`)?.focus());
  };

  const published = view?.published;
  const savedChanges = view?.hasUnpublishedChanges;

  return (
    <div className="cmp">
      <div className="cmp-card cmp-kinds" role="tablist" aria-label="Legal pages">
        {KINDS.map((k) => (
          <button key={k.value} type="button" role="tab" aria-selected={kind === k.value} className={`cmp-kind ${kind === k.value ? 'active' : ''}`} onClick={() => switchKind(k.value)}>
            <span className="material-symbols-outlined" aria-hidden>{k.value === 'privacy' ? 'shield' : 'gavel'}</span>
            {k.label}
          </button>
        ))}
      </div>

      {loading && <div className="cmp-card cmp-loading" aria-busy="true">{[0, 1, 2, 3].map((i) => <div key={i} className="cm-skeleton-line" />)}</div>}

      {!loading && loadError && (
        <div className="cmp-card cmp-center" role="alert">
          <p>{loadError}</p>
          <button type="button" className="cm-btn cm-btn-primary" onClick={() => load(kind)}>Try again</button>
        </div>
      )}

      {!loading && view && !loadError && (
        <>
          <div className="cmp-card cmp-summary">
            <div className="cmp-summary-text">
              <h2 className="cmp-title">{meta.label}</h2>
              <p className="cmp-status-line">
                {published ? (
                  <>
                    <span className="cm-status published">Live</span>
                    <span>Version {published.version}, published {formatDay(published.publishedAt)}</span>
                    <a href={meta.path} target="_blank" rel="noopener noreferrer" className="cmp-link">Open the page</a>
                  </>
                ) : (
                  <>
                    <span className="cm-status draft">Not published</span>
                    <span>Guests see “We are still writing” until you publish.</span>
                  </>
                )}
              </p>
              {(dirty || savedChanges) && (
                <p className="cmp-changes">
                  <span className="material-symbols-outlined" aria-hidden>edit_note</span>
                  {dirty ? 'You have edits that are not saved yet.' : 'Saved draft with changes that are not published yet.'}
                </p>
              )}
            </div>
            <div className="cmp-actions">
              <button type="button" className="cm-btn cm-btn-ghost" onClick={() => (isEmpty(form) ? loadTemplate() : setDialog({ type: 'template' }))} disabled={Boolean(busy)}>
                <span className="material-symbols-outlined" aria-hidden>description</span> Start from template
              </button>
              {published && (dirty || savedChanges) && (
                <button type="button" className="cm-btn cm-btn-ghost" onClick={() => setDialog({ type: 'discard' })} disabled={Boolean(busy)}>
                  <span className="material-symbols-outlined" aria-hidden>undo</span> Back to version {published.version}
                </button>
              )}
              <button type="button" className="cm-btn cm-btn-soft" onClick={save} disabled={!dirty || Boolean(busy)}>
                <span className="material-symbols-outlined" aria-hidden>save</span> {busy === 'save' ? 'Saving…' : 'Save draft'}
              </button>
              <button type="button" className="cm-btn cm-btn-primary" onClick={openPublish} disabled={Boolean(busy) || (!dirty && !savedChanges)}>
                <span className="material-symbols-outlined" aria-hidden>publish</span> Publish
              </button>
            </div>
          </div>

          {conflict && (
            <div className="cmp-card cmp-alert" role="alert">
              <p>{conflict}</p>
              <button type="button" className="cm-btn cm-btn-primary" onClick={() => load(kind)}>Reload</button>
            </div>
          )}

          {!published && (
            <p className="cmp-note">
              <span className="material-symbols-outlined" aria-hidden>info</span>
              The template is a plain-language starting point that matches how StayHaven works. It is not legal advice: have a lawyer read it before you publish.
            </p>
          )}

          <div className="cmp-layout">
            <div className="cmp-main">
              <div className="cmp-seg cmp-seg-wide" role="group" aria-label="Edit or preview">
                <button type="button" aria-pressed={mode === 'edit'} onClick={() => setMode('edit')}>Edit</button>
                <button type="button" aria-pressed={mode === 'preview'} onClick={() => setMode('preview')}>Preview</button>
              </div>

              {mode === 'preview' ? (
                <div className="cmp-card">
                  {isEmpty(form) ? <p className="cmp-muted">Nothing to preview yet.</p> : <Preview content={normalise(form)} facts={facts} />}
                </div>
              ) : (
                <div className="cmp-card cmp-editor">
                  <label className="cmp-field">
                    <span className="cmp-label">Page title</span>
                    <input className="cmp-input" value={form.title} maxLength={limits.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} placeholder={meta.label} />
                  </label>
                  <label className="cmp-field">
                    <span className="cmp-label">Introduction</span>
                    <textarea className="cmp-input cmp-textarea" rows={4} value={form.intro} maxLength={limits.intro} onChange={(e) => setForm((f) => ({ ...f, intro: e.target.value }))} placeholder="What this page covers, in a few sentences." />
                  </label>

                  {form.sections.length === 0 && (
                    <div className="cmp-empty-sections">
                      <p>No sections yet. Start from the template, or add your first section.</p>
                    </div>
                  )}

                  <ol className="cmp-sections">
                    {form.sections.map((s, i) => (
                      <li key={i} className="cmp-section">
                        <div className="cmp-section-head">
                          <span className="cmp-section-num">{i + 1}</span>
                          <label className="sr-only" htmlFor={`legal-h-${i}`}>Heading of section {i + 1}</label>
                          <input id={`legal-h-${i}`} className="cmp-input" value={s.heading} maxLength={limits.heading} onChange={(e) => setSection(i, 'heading', e.target.value)} placeholder="Section heading" />
                          <div className="cmp-section-tools">
                            <button type="button" className="cm-icon-btn" onClick={() => moveSection(i, -1)} disabled={i === 0} aria-label={`Move section ${i + 1} up`}><span className="material-symbols-outlined">arrow_upward</span></button>
                            <button type="button" className="cm-icon-btn" onClick={() => moveSection(i, 1)} disabled={i === form.sections.length - 1} aria-label={`Move section ${i + 1} down`}><span className="material-symbols-outlined">arrow_downward</span></button>
                            <button type="button" className="cm-icon-btn cmp-danger" onClick={() => removeSection(i)} aria-label={`Remove section ${i + 1}`}><span className="material-symbols-outlined">delete</span></button>
                          </div>
                        </div>
                        <label className="sr-only" htmlFor={`legal-b-${i}`}>Text of section {i + 1}</label>
                        <textarea id={`legal-b-${i}`} className="cmp-input cmp-textarea" rows={Math.min(14, Math.max(4, s.body.split('\n').length + 1))} value={s.body} maxLength={limits.body} onChange={(e) => setSection(i, 'body', e.target.value)} />
                        {s.body.length > limits.body * 0.8 && <span className="cmp-hint">{s.body.length.toLocaleString()}/{limits.body.toLocaleString()}</span>}
                      </li>
                    ))}
                  </ol>
                  <button type="button" className="cm-btn cm-btn-ghost cmp-add" onClick={addSection}>
                    <span className="material-symbols-outlined" aria-hidden>add</span> Add section
                  </button>

                  {issues.length > 0 && (
                    <ul className="cmp-issues" role="alert">
                      {issues.map((m) => <li key={m}>{m}</li>)}
                    </ul>
                  )}
                </div>
              )}
            </div>

            <aside className="cmp-side">
              <WritingHelp facts={facts} defaultOpen={typeof window !== 'undefined' && window.innerWidth >= 1100} />
              <section className="cmp-card cmp-history" aria-labelledby="legal-history">
                <h3 id="legal-history" className="cmp-group-title">Published versions</h3>
                {view.versions.length === 0 ? (
                  <p className="cmp-muted cmp-pad">Nothing published yet.</p>
                ) : (
                  <ul className="cmp-rows">
                    {view.versions.map((v) => (
                      <li key={v.version} className="cmp-row">
                        <div className="cmp-row-main">
                          <p className="cmp-row-title">Version {v.version}{published?.version === v.version ? ' · live' : ''}</p>
                          <p className="cmp-row-meta"><span>{formatDayTime(v.publishedAt)}</span>{v.publishedBy && <span>by {v.publishedBy}</span>}</p>
                          {v.changeNote && <p className="cmp-row-sub">{v.changeNote}</p>}
                        </div>
                        <button type="button" className="cm-icon-btn preview" onClick={() => openVersion(v.version)} disabled={busy === `v-${v.version}`} aria-label={`Read version ${v.version}`}>
                          <span className="material-symbols-outlined">visibility</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </aside>
          </div>
        </>
      )}

      <ConfirmBox
        open={dialog?.type === 'publish'}
        title={`Publish version ${(published?.version || 0) + 1}?`}
        confirmText="Publish"
        busy={busy === 'publish' || busy === 'save'}
        confirmDisabled={Boolean(published) && changeNote.trim().length < 3}
        onCancel={() => setDialog(null)}
        onConfirm={publish}
      >
        <p>Guests will see this text on {meta.path} straight away.{dirty ? ' Your unsaved edits are saved first.' : ''}</p>
        {published && <p>People who signed up earlier agreed to version {published.version}; that version stays readable.</p>}
        <label className="cmp-field">
          <span className="cmp-label">What changed{published ? '' : ' (optional)'}</span>
          <textarea className="cmp-input cmp-textarea" rows={3} maxLength={limits.changeNote} value={changeNote} onChange={(e) => setChangeNote(e.target.value)} placeholder="e.g. Clearer refund times" />
          <span className="cmp-hint">Shown to guests in the page's history. {changeNote.trim().length}/{limits.changeNote}</span>
        </label>
      </ConfirmBox>

      <ConfirmBox
        open={dialog?.type === 'template'}
        title="Replace the text with the template?"
        confirmText="Use the template"
        busy={busy === 'template'}
        onCancel={() => setDialog(null)}
        onConfirm={loadTemplate}
      >
        <p>Everything in the editor is replaced. Nothing is saved or published until you choose to.</p>
      </ConfirmBox>

      <ConfirmBox
        open={dialog?.type === 'discard'}
        title={`Go back to version ${published?.version}?`}
        confirmText="Throw away my changes"
        danger
        busy={busy === 'discard'}
        onCancel={() => setDialog(null)}
        onConfirm={discard}
      >
        <p>{savedChanges ? 'Your saved draft and any unsaved edits are thrown away.' : 'Your unsaved edits are thrown away.'} The live page doesn't change.</p>
      </ConfirmBox>

      <ConfirmBox
        open={dialog?.type === 'switch'}
        title="Leave without saving?"
        confirmText="Leave without saving"
        danger
        onCancel={() => setDialog(null)}
        onConfirm={() => { const next = dialog.next; setDialog(null); setKind(next); setMode('edit'); }}
      >
        <p>You have edits to the {meta.label} that are not saved.</p>
      </ConfirmBox>

      {version && (
        <div className="cmp-backdrop cmp-backdrop-side" onClick={(e) => { if (e.target === e.currentTarget) setVersion(null); }}>
          <div className="cmp-drawer cmp-drawer-wide" role="dialog" aria-modal="true" aria-label={`Version ${version.version}`}>
            <header className="cmp-drawer-head">
              <div>
                <h3>Version {version.version}</h3>
                <p className="cmp-muted">Published {formatDayTime(version.publishedAt)}{version.publishedBy ? ` by ${version.publishedBy}` : ''}. Figures are shown as they are today.</p>
              </div>
              <button type="button" className="cm-icon-btn" onClick={() => setVersion(null)} aria-label="Close"><span className="material-symbols-outlined">close</span></button>
            </header>
            <Preview content={version} facts={facts} />
          </div>
        </div>
      )}
    </div>
  );
};

export default LegalPagesTab;
