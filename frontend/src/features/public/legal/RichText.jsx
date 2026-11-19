import { Fragment } from 'react';

// Renders the simple text format used by the FAQ and the legal pages, without
// ever treating it as HTML:
//   blank line → new paragraph, "- " → bullet, "1. " → numbered item,
//   **text** → bold, emails and https:// addresses → links.

const LINK_RE = /(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"]|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/gi;
const BOLD_RE = /\*\*([^*\n]+)\*\*/g;

const linkify = (text, keyBase) => {
  const out = [];
  let last = 0;
  let i = 0;
  for (const match of text.matchAll(LINK_RE)) {
    if (match.index > last) out.push(text.slice(last, match.index));
    const value = match[0];
    const href = value.includes('@') && !/^https?:/i.test(value) ? `mailto:${value}` : value;
    const external = /^https?:/i.test(href);
    out.push(
      <a
        key={`${keyBase}-l${i++}`}
        href={href}
        className="font-medium text-teal-700 underline decoration-teal-300 underline-offset-2 hover:text-teal-900 break-words"
        {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
      >
        {value}
      </a>
    );
    last = match.index + value.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
};

/** Inline formatting for one line: bold, then links. */
const renderInline = (text, keyBase = 'i') => {
  const out = [];
  let last = 0;
  let i = 0;
  for (const match of text.matchAll(BOLD_RE)) {
    if (match.index > last) out.push(...linkify(text.slice(last, match.index), `${keyBase}-t${i}`));
    out.push(
      <strong key={`${keyBase}-b${i}`} className="font-semibold text-gray-900">
        {linkify(match[1], `${keyBase}-bl${i}`)}
      </strong>
    );
    i += 1;
    last = match.index + match[0].length;
  }
  if (last < text.length) out.push(...linkify(text.slice(last), `${keyBase}-t${i}`));
  return out;
};

const BULLET = /^\s*[-•]\s+/;
const NUMBER = /^\s*\d+[.)]\s+/;

/** Splits a block into runs of plain lines, bullets and numbered items. */
const groupLines = (lines) => {
  const groups = [];
  lines.forEach((line) => {
    const type = BULLET.test(line) ? 'ul' : NUMBER.test(line) ? 'ol' : 'p';
    const text = type === 'ul' ? line.replace(BULLET, '') : type === 'ol' ? line.replace(NUMBER, '') : line;
    const prev = groups[groups.length - 1];
    if (prev && prev.type === type) prev.lines.push(text);
    else groups.push({ type, lines: [text] });
  });
  return groups;
};

const RichText = ({ text, className = '' }) => {
  if (!text) return null;
  const blocks = String(text).replace(/\r\n/g, '\n').split(/\n\s*\n/).map((b) => b.split('\n').filter((l) => l.trim()));
  return (
    <div className={`space-y-3 text-[15px] leading-relaxed text-gray-700 sm:text-base ${className}`}>
      {blocks.map((lines, b) => (
        <Fragment key={b}>
          {groupLines(lines).map((g, gi) => {
            const key = `${b}-${gi}`;
            if (g.type === 'ul') {
              return (
                <ul key={key} className="list-disc space-y-1.5 pl-5 marker:text-teal-600">
                  {g.lines.map((l, li) => <li key={li} className="pl-1">{renderInline(l, `${key}-${li}`)}</li>)}
                </ul>
              );
            }
            if (g.type === 'ol') {
              return (
                <ol key={key} className="list-decimal space-y-1.5 pl-5 marker:font-semibold marker:text-teal-700">
                  {g.lines.map((l, li) => <li key={li} className="pl-1">{renderInline(l, `${key}-${li}`)}</li>)}
                </ol>
              );
            }
            return (
              <p key={key} className="break-words">
                {g.lines.map((l, li) => (
                  <Fragment key={li}>
                    {li > 0 && <br />}
                    {renderInline(l, `${key}-${li}`)}
                  </Fragment>
                ))}
              </p>
            );
          })}
        </Fragment>
      ))}
    </div>
  );
};

export default RichText;
