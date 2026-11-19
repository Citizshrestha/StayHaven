import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ChevronDown, HelpCircle, Link2, MessageCircle, RefreshCw, Search, X } from 'lucide-react';
import { toast } from 'react-toastify';
import RichText from './RichText';
import { toPlainText } from './plainText';
import { useContent } from '../../../core/hooks/useContent';
import { usePagesSummary } from '../../../core/hooks/usePagesSummary';
import { usePageBanner, bannerBackground } from '../../../core/hooks/usePageBanner';
import { usePageMeta } from '../hotels/lib/pageMeta';
import { getPublicFaq } from '../../../core/api/services/content.service';

const BRAND = 'linear-gradient(135deg, #115e59 0%, #0f766e 45%, #0f172a 100%)';

const matches = (item, words) => {
  if (!words.length) return true;
  const hay = `${item.question} ${toPlainText(item.answer)}`.toLowerCase();
  return words.every((w) => hay.includes(w));
};

/** Search engines read the questions as structured data (schema.org FAQPage). */
const useFaqStructuredData = (categories) => {
  useEffect(() => {
    if (!categories?.length) return undefined;
    const script = document.createElement('script');
    script.type = 'application/ld+json';
    script.dataset.stayhaven = 'faq';
    script.textContent = JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: categories.flatMap((c) => c.items.map((i) => ({
        '@type': 'Question',
        name: i.question,
        acceptedAnswer: { '@type': 'Answer', text: toPlainText(i.answer) },
      }))),
    });
    document.head.appendChild(script);
    return () => script.remove();
  }, [categories]);
};

const Question = ({ item, open, onToggle }) => {
  const id = `q-${item._id}`;
  const copyLink = async () => {
    const url = `${window.location.origin}/faq#${id}`;
    try {
      await navigator.clipboard.writeText(url);
      toast.success('Link copied');
    } catch {
      toast.info(url);
    }
  };
  return (
    <div id={id} className="scroll-mt-28 border-b border-slate-100 last:border-0">
      <h3>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          aria-controls={`${id}-a`}
          className="flex min-h-[56px] w-full items-center justify-between gap-4 px-4 py-3 text-left text-[15px] font-semibold text-gray-900 transition-colors hover:bg-slate-50 sm:px-6 sm:text-base"
        >
          <span className="min-w-0 break-words">{item.question}</span>
          <ChevronDown className={`h-5 w-5 shrink-0 text-teal-700 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
        </button>
      </h3>
      {open && (
        <div id={`${id}-a`} role="region" aria-label={item.question} className="px-4 pb-5 sm:px-6">
          <RichText text={item.answer} />
          <button type="button" onClick={copyLink} className="mt-3 inline-flex min-h-[36px] items-center gap-1.5 rounded-lg px-2 text-xs font-semibold text-gray-500 hover:bg-slate-100 hover:text-gray-700">
            <Link2 className="h-3.5 w-3.5" aria-hidden /> Copy link to this answer
          </button>
        </div>
      )}
    </div>
  );
};

/** /faq: questions grouped by topic, with search and links to single answers. */
const FaqPage = () => {
  usePageMeta({
    title: 'Help & FAQ',
    description: 'Answers about booking, paying, cancelling and staying at hotels booked on StayHaven.',
  });
  const { banner } = usePageBanner('help');
  const { summary } = usePagesSummary();
  const { data, loading, error, refetch } = useContent('faq', getPublicFaq);
  const faq = data?.[0] || null;
  const categories = useMemo(() => faq?.categories || [], [faq]);
  useFaqStructuredData(categories);

  const [query, setQuery] = useState('');
  const [topic, setTopic] = useState('all');
  const [open, setOpen] = useState(() => new Set());
  const searchRef = useRef(null);

  // A link to one answer (/faq#q-…) opens and shows it, on arrival or when
  // the address changes while the page is open.
  useEffect(() => {
    if (!categories.length) return undefined;
    const openFromHash = () => {
      const hash = decodeURIComponent(window.location.hash.slice(1));
      if (!hash.startsWith('q-')) return;
      const exists = categories.some((c) => c.items.some((i) => `q-${i._id}` === hash));
      if (!exists) return;
      setTopic('all');
      setQuery('');
      setOpen((prev) => new Set(prev).add(hash.slice(2)));
      requestAnimationFrame(() => document.getElementById(hash)?.scrollIntoView({ block: 'start' }));
    };
    openFromHash();
    window.addEventListener('hashchange', openFromHash);
    return () => window.removeEventListener('hashchange', openFromHash);
  }, [categories]);

  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = categories
    .filter((c) => topic === 'all' || c.value === topic)
    .map((c) => ({ ...c, items: c.items.filter((i) => matches(i, words)) }))
    .filter((c) => c.items.length);
  const shownCount = shown.reduce((n, c) => n + c.items.length, 0);
  const searching = words.length > 0;

  const toggle = (id) => setOpen((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  return (
    <div className="min-h-screen bg-slate-50">
      <header
        className="px-4 pb-16 pt-28 text-white sm:px-6 sm:pb-20 sm:pt-32 lg:px-8"
        style={bannerBackground(banner, 'linear-gradient(rgba(15, 118, 110, 0.78), rgba(15, 23, 42, 0.85))') || { backgroundImage: BRAND }}
      >
        <div className="mx-auto max-w-3xl text-center">
          <span className="inline-flex items-center gap-2 rounded-full bg-white/15 px-3 py-1 text-xs font-semibold uppercase tracking-wider">
            <HelpCircle className="h-4 w-4" aria-hidden /> Help centre
          </span>
          <h1 className="mt-4 text-3xl font-bold sm:text-4xl md:text-5xl">{banner?.title || 'How can we help?'}</h1>
          <p className="mx-auto mt-3 max-w-xl text-teal-50 sm:text-lg">
            {banner?.subtitle || 'Answers about booking, paying, cancelling and your stay.'}
          </p>
          {categories.length > 0 && (
            <form role="search" onSubmit={(e) => { e.preventDefault(); searchRef.current?.blur(); }} className="mx-auto mt-7 max-w-xl">
              <label htmlFor="faq-search" className="sr-only">Search the questions</label>
              <div className="flex min-h-[52px] items-center gap-3 rounded-2xl bg-white px-4 text-gray-900 shadow-lg focus-within:ring-4 focus-within:ring-teal-300/40">
                <Search className="h-5 w-5 shrink-0 text-gray-400" aria-hidden />
                <input
                  ref={searchRef}
                  id="faq-search"
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search, e.g. refund, VAT, check-in"
                  maxLength={80}
                  autoComplete="off"
                  className="min-h-[48px] min-w-0 flex-1 bg-transparent text-base placeholder:text-gray-400 focus:outline-none"
                />
                {query && (
                  <button type="button" onClick={() => setQuery('')} aria-label="Clear search" className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-gray-500 hover:bg-slate-100">
                    <X className="h-4 w-4" aria-hidden />
                  </button>
                )}
              </div>
            </form>
          )}
        </div>
      </header>

      <div className="relative mx-auto -mt-8 max-w-3xl px-4 pb-16 sm:px-6">
        {loading && !faq && !error && (
          <div className="space-y-3" aria-busy="true" aria-label="Loading">
            {[0, 1, 2, 3].map((i) => <div key={i} className="h-14 animate-pulse rounded-2xl bg-white shadow-sm" />)}
          </div>
        )}

        {error && !faq && (
          <div className="rounded-2xl bg-white p-6 text-center shadow-sm sm:p-10" role="alert">
            <AlertTriangle className="mx-auto h-10 w-10 text-amber-500" aria-hidden />
            <h2 className="mt-3 text-lg font-semibold text-gray-900">The questions didn't load</h2>
            <p className="mt-1 text-gray-600">Check your connection and try again.</p>
            <button type="button" onClick={refetch} className="mt-5 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-teal-600 px-5 font-semibold text-white hover:bg-teal-700">
              <RefreshCw className="h-4 w-4" aria-hidden /> Try again
            </button>
          </div>
        )}

        {faq && categories.length === 0 && (
          <div className="rounded-2xl bg-white p-6 text-center shadow-sm sm:p-10">
            <HelpCircle className="mx-auto h-10 w-10 text-teal-600" aria-hidden />
            <h2 className="mt-3 text-lg font-semibold text-gray-900">No questions here yet</h2>
            <p className="mt-1 text-gray-600">Ask us directly and we'll help.</p>
          </div>
        )}

        {categories.length > 0 && (
          <>
            {/* Topics wrap onto more lines on phones instead of scrolling sideways. */}
            <div className="mb-5 flex flex-wrap gap-2 rounded-2xl bg-white p-3 shadow-sm" role="group" aria-label="Topics">
              {[{ value: 'all', label: 'All topics', count: faq.total }, ...categories.map((c) => ({ value: c.value, label: c.label, count: c.items.length }))].map((t) => (
                <button
                  key={t.value}
                  type="button"
                  onClick={() => setTopic(t.value)}
                  aria-pressed={topic === t.value}
                  className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-full px-3.5 text-sm font-semibold transition-colors ${topic === t.value ? 'bg-teal-600 text-white' : 'bg-slate-100 text-gray-700 hover:bg-slate-200'}`}
                >
                  {t.label}
                  <span className={`rounded-full px-1.5 text-xs ${topic === t.value ? 'bg-white/20' : 'bg-white text-gray-500'}`}>{t.count}</span>
                </button>
              ))}
            </div>

            {searching && (
              <p className="mb-3 px-1 text-sm text-gray-600" role="status">
                {shownCount === 0 ? 'No answers match your search.' : `${shownCount} answer${shownCount === 1 ? '' : 's'} found`}
              </p>
            )}

            {shown.length === 0 ? (
              <div className="rounded-2xl bg-white p-6 text-center shadow-sm">
                <p className="text-gray-700">Nothing matches “{query.trim()}”{topic !== 'all' ? ' in this topic' : ''}.</p>
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  <button type="button" onClick={() => setQuery('')} className="min-h-[44px] rounded-xl bg-teal-600 px-4 text-sm font-semibold text-white hover:bg-teal-700">Clear search</button>
                  {topic !== 'all' && (
                    <button type="button" onClick={() => setTopic('all')} className="min-h-[44px] rounded-xl border border-slate-200 bg-white px-4 text-sm font-semibold text-gray-700 hover:bg-slate-50">Search all topics</button>
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-5">
                {shown.map((c) => (
                  <section key={c.value} aria-labelledby={`topic-${c.value}`} className="overflow-hidden rounded-2xl bg-white shadow-sm">
                    <h2 id={`topic-${c.value}`} className="border-b border-slate-100 bg-teal-50/60 px-4 py-3 text-sm font-bold uppercase tracking-wider text-teal-800 sm:px-6">
                      {c.label}
                    </h2>
                    {c.items.map((item) => (
                      <Question key={item._id} item={item} open={searching || open.has(String(item._id))} onToggle={() => toggle(String(item._id))} />
                    ))}
                  </section>
                ))}
              </div>
            )}
          </>
        )}

        <div className="mt-8 rounded-2xl bg-gradient-to-br from-teal-600 to-teal-800 p-6 text-white shadow-sm sm:p-8">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <h2 className="text-lg font-bold sm:text-xl">Didn't find your answer?</h2>
              <p className="mt-1 text-teal-50">Send us a message and we'll get back to you.</p>
            </div>
            <Link to="/contactus" className="inline-flex min-h-[48px] shrink-0 items-center justify-center gap-2 rounded-xl bg-white px-5 font-semibold text-teal-800 hover:bg-teal-50">
              <MessageCircle className="h-5 w-5" aria-hidden /> Contact us
            </Link>
          </div>
          {(summary?.privacy || summary?.terms) && (
            <p className="mt-5 border-t border-white/20 pt-4 text-sm text-teal-50">
              See also{' '}
              {summary?.terms && <Link to="/terms" className="font-semibold text-white underline">Terms of Service</Link>}
              {summary?.terms && summary?.privacy && ' and '}
              {summary?.privacy && <Link to="/privacy" className="font-semibold text-white underline">Privacy Policy</Link>}.
            </p>
          )}
        </div>
      </div>
    </div>
  );
};

export default FaqPage;
