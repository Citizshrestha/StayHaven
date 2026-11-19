import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertTriangle, ChevronDown, FileText, History, Printer, RefreshCw, ShieldCheck } from 'lucide-react';
import RichText from './RichText';
import { useContent } from '../../../core/hooks/useContent';
import { usePageBanner, bannerBackground } from '../../../core/hooks/usePageBanner';
import { usePageMeta } from '../hotels/lib/pageMeta';
import { getPublicLegal, getFooterContent } from '../../../core/api/services/content.service';
import './legal.css';

const PAGES = {
  privacy: {
    title: 'Privacy Policy',
    icon: ShieldCheck,
    description: 'How StayHaven collects, uses and protects your personal information.',
    missing: 'We are still writing our Privacy Policy.',
  },
  terms: {
    title: 'Terms of Service',
    icon: FileText,
    description: 'The terms for using StayHaven and booking hotel stays through it.',
    missing: 'We are still writing our Terms of Service.',
  },
};

const BRAND = 'linear-gradient(135deg, #115e59 0%, #0f766e 45%, #0f172a 100%)';

const formatLegalDate = (value) =>
  value ? new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : '';

const slug = (text, i) =>
  `${i + 1}-${String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)}`;

const Contents = ({ sections, onPick }) => (
  <ol className="space-y-1 text-sm">
    {sections.map((s, i) => (
      <li key={s.id}>
        <a
          href={`#${s.id}`}
          onClick={(e) => onPick(e, s.id)}
          className="flex min-h-[40px] items-start gap-2 rounded-lg px-3 py-2 text-gray-600 transition-colors hover:bg-teal-50 hover:text-teal-800"
        >
          <span className="w-5 shrink-0 text-right font-semibold text-teal-700">{i + 1}.</span>
          <span className="min-w-0 break-words">{s.heading}</span>
        </a>
      </li>
    ))}
  </ol>
);

/** /privacy and /terms: the published page, or an earlier version with ?version=N. */
const LegalPage = ({ kind }) => {
  const page = PAGES[kind];
  const [params, setParams] = useSearchParams();
  const versionParam = params.get('version');
  const { banner } = usePageBanner('help');
  const { data: footerData } = useContent('footer', getFooterContent);
  const contact = footerData?.[0]?.contactInfo || {};

  const fetchPage = useCallback(() => getPublicLegal(kind, versionParam), [kind, versionParam]);
  const { data, loading, error, refetch } = useContent(`legal:${kind}:${versionParam || 'current'}`, fetchPage);
  // A missing ?version=N must not leave the previous version on screen.
  const notFoundVersion = Boolean(error?.response?.status === 404 && versionParam);
  const doc = notFoundVersion ? null : (data?.[0] || null);

  usePageMeta({ title: doc?.title || page.title, description: page.description });

  const sections = useMemo(
    () => (doc?.sections || []).map((s, i) => ({ ...s, id: slug(s.heading, i) })),
    [doc]
  );

  // Open the section named in the address (#3-cancellations-and-refunds) once the page is in.
  useEffect(() => {
    if (!sections.length || !window.location.hash) return;
    const el = document.getElementById(decodeURIComponent(window.location.hash.slice(1)));
    if (el) requestAnimationFrame(() => el.scrollIntoView({ block: 'start' }));
  }, [sections]);

  // Printing leaves out the site menu and footer.
  useEffect(() => {
    document.body.classList.add('sh-print-article');
    return () => document.body.classList.remove('sh-print-article');
  }, []);

  const [tocOpen, setTocOpen] = useState(false);
  const goTo = (e, id) => {
    e.preventDefault();
    const el = document.getElementById(id);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#${id}`);
    setTocOpen(false);
  };

  const Icon = page.icon;

  return (
    <div className="sh-legal-page min-h-screen bg-slate-50">
      <header
        className="relative overflow-hidden px-4 pb-14 pt-28 text-white sm:px-6 sm:pb-16 sm:pt-32 lg:px-8"
        style={bannerBackground(banner, 'linear-gradient(rgba(15, 118, 110, 0.78), rgba(15, 23, 42, 0.85))') || { backgroundImage: BRAND }}
      >
        <div className="mx-auto max-w-5xl">
          <span className="inline-flex items-center gap-2 rounded-full bg-white/15 px-3 py-1 text-xs font-semibold uppercase tracking-wider">
            <Icon className="h-4 w-4" aria-hidden /> Legal
          </span>
          <h1 className="mt-4 text-3xl font-bold leading-tight sm:text-4xl md:text-5xl">{doc?.title || page.title}</h1>
          {doc && (
            <p className="mt-3 text-sm text-teal-50 sm:text-base">
              Version {doc.version} · {doc.isCurrent ? 'Last updated' : 'Published'} {formatLegalDate(doc.publishedAt)}
            </p>
          )}
        </div>
      </header>

      <div className="relative mx-auto -mt-8 max-w-5xl px-4 pb-16 sm:px-6 lg:px-8">
        {loading && !doc && !error && (
          <div className="rounded-2xl bg-white p-6 shadow-sm sm:p-10" aria-busy="true" aria-label="Loading">
            {[80, 95, 70, 90, 60].map((w, i) => (
              <div key={i} className="mb-4 h-4 animate-pulse rounded bg-slate-200" style={{ width: `${w}%` }} />
            ))}
          </div>
        )}

        {error && !doc && (
          <div className="rounded-2xl bg-white p-6 text-center shadow-sm sm:p-10" role="alert">
            <AlertTriangle className="mx-auto h-10 w-10 text-amber-500" aria-hidden />
            {notFoundVersion ? (
              <>
                <h2 className="mt-3 text-lg font-semibold text-gray-900">There is no version {versionParam} of this page</h2>
                <button type="button" onClick={() => setParams({})} className="mt-5 inline-flex min-h-[44px] items-center rounded-xl bg-teal-600 px-5 font-semibold text-white hover:bg-teal-700">
                  Read the current version
                </button>
              </>
            ) : (
              <>
                <h2 className="mt-3 text-lg font-semibold text-gray-900">This page didn't load</h2>
                <p className="mt-1 text-gray-600">Check your connection and try again.</p>
                <button type="button" onClick={refetch} className="mt-5 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-teal-600 px-5 font-semibold text-white hover:bg-teal-700">
                  <RefreshCw className="h-4 w-4" aria-hidden /> Try again
                </button>
              </>
            )}
          </div>
        )}

        {!loading && !error && !doc && (
          <div className="rounded-2xl bg-white p-6 text-center shadow-sm sm:p-10">
            <Icon className="mx-auto h-10 w-10 text-teal-600" aria-hidden />
            <h2 className="mt-3 text-lg font-semibold text-gray-900">{page.missing}</h2>
            <p className="mx-auto mt-2 max-w-md text-gray-600">
              It will appear here soon. If you have a question in the meantime,{' '}
              {contact.email
                ? <>write to <a className="font-medium text-teal-700 underline" href={`mailto:${contact.email}`}>{contact.email}</a>.</>
                : <>please <Link className="font-medium text-teal-700 underline" to="/contactus">contact us</Link>.</>}
            </p>
          </div>
        )}

        {doc && (
          <>
            {!doc.isCurrent && (
              <div className="mb-4 flex flex-col gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-amber-900 shadow-sm sm:flex-row sm:items-center sm:justify-between" role="note">
                <p className="text-sm">
                  You are reading an earlier version (version {doc.version}). The current version is {doc.currentVersion}.
                </p>
                <button type="button" onClick={() => setParams({})} className="min-h-[44px] shrink-0 rounded-xl bg-amber-600 px-4 text-sm font-semibold text-white hover:bg-amber-700">
                  Read the current version
                </button>
              </div>
            )}

            <div className="grid gap-6 lg:grid-cols-[260px_minmax(0,1fr)]">
              {sections.length > 1 && (
                <aside className="sh-legal-toc lg:sticky lg:top-24 lg:self-start">
                  {/* Phones: a folding list. Desktop: always open beside the text. */}
                  <div className="rounded-2xl bg-white shadow-sm lg:hidden">
                    <button
                      type="button"
                      onClick={() => setTocOpen((o) => !o)}
                      aria-expanded={tocOpen}
                      aria-controls="legal-contents"
                      className="flex min-h-[52px] w-full items-center justify-between gap-3 px-4 text-left font-semibold text-gray-900"
                    >
                      On this page
                      <ChevronDown className={`h-5 w-5 shrink-0 text-gray-500 transition-transform ${tocOpen ? 'rotate-180' : ''}`} aria-hidden />
                    </button>
                    {tocOpen && <div id="legal-contents" className="border-t border-slate-100 p-2"><Contents sections={sections} onPick={goTo} /></div>}
                  </div>
                  <nav aria-label="On this page" className="hidden rounded-2xl bg-white p-3 shadow-sm lg:block">
                    <p className="px-3 pb-2 pt-1 text-xs font-semibold uppercase tracking-wider text-gray-500">On this page</p>
                    <Contents sections={sections} onPick={goTo} />
                  </nav>
                </aside>
              )}

              <article className={`min-w-0 rounded-2xl bg-white p-5 shadow-sm sm:p-8 lg:p-10 ${sections.length > 1 ? '' : 'lg:col-span-2'}`}>
                {doc.intro && <RichText text={doc.intro} className="text-base text-gray-800 sm:text-lg" />}
                {sections.map((s, i) => (
                  <section key={s.id} id={s.id} className="scroll-mt-28 border-t border-slate-100 pt-6 first:border-0 first:pt-0 [&:not(:first-child)]:mt-6" aria-labelledby={`${s.id}-h`}>
                    <h2 id={`${s.id}-h`} className="mb-3 text-lg font-bold text-gray-900 sm:text-xl">
                      <span className="mr-2 text-teal-700">{i + 1}.</span>{s.heading}
                    </h2>
                    <RichText text={s.body} />
                  </section>
                ))}

                <div className="sh-legal-actions mt-10 flex flex-col gap-3 border-t border-slate-100 pt-6 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-sm text-gray-600">
                    Questions about this page? <Link to="/contactus" className="font-medium text-teal-700 underline">Contact us</Link>
                  </p>
                  <button type="button" onClick={() => window.print()} className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-200 px-4 text-sm font-semibold text-gray-700 hover:bg-slate-50">
                    <Printer className="h-4 w-4" aria-hidden /> Print or save as PDF
                  </button>
                </div>

                {doc.versions?.length > 1 && (
                  <details className="sh-legal-history mt-6 rounded-xl bg-slate-50 p-4">
                    <summary className="flex min-h-[32px] cursor-pointer items-center gap-2 text-sm font-semibold text-gray-800">
                      <History className="h-4 w-4 text-teal-700" aria-hidden /> Earlier versions and what changed
                    </summary>
                    <ul className="mt-3 space-y-2">
                      {doc.versions.map((v) => (
                        <li key={v.version} className="flex flex-col gap-1 rounded-lg bg-white p-3 text-sm sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                          <div className="min-w-0">
                            <p className="font-semibold text-gray-900">
                              Version {v.version} · {formatLegalDate(v.publishedAt)}
                              {v.version === doc.currentVersion && <span className="ml-2 rounded-full bg-teal-50 px-2 py-0.5 text-xs font-semibold text-teal-800">Current</span>}
                            </p>
                            {v.changeNote && <p className="mt-0.5 break-words text-gray-600">{v.changeNote}</p>}
                          </div>
                          {v.version !== doc.version && (
                            <button
                              type="button"
                              onClick={() => { setParams(v.version === doc.currentVersion ? {} : { version: String(v.version) }); window.scrollTo({ top: 0 }); }}
                              className="min-h-[40px] shrink-0 self-start rounded-lg px-3 text-sm font-semibold text-teal-700 hover:bg-teal-50"
                            >
                              Read
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </article>
            </div>
          </>
        )}
      </div>
    </div>
  );
};

export default LegalPage;
