import React from 'react';

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  lrm: '\u200E',
  rlm: '\u200F',
  zwnj: '\u200C',
  zwj: '\u200D',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  laquo: '«',
  raquo: '»',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  middot: '·',
  bull: '•',
  copy: '©',
  reg: '®',
  trade: '™',
  times: '×',
  plusmn: '±',
  euro: '€',
  pound: '£',
  yen: '¥',
};

function decodeEntitiesOnce(input: string): string {
  return input.replace(/&([a-zA-Z]+|#\d+|#x[0-9a-fA-F]+);/g, (full, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower in NAMED_ENTITIES) return NAMED_ENTITIES[lower];
    if (lower.startsWith('#x')) {
      const code = parseInt(lower.slice(2), 16);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        try { return String.fromCodePoint(code); } catch { return full; }
      }
      return full;
    }
    if (lower.startsWith('#')) {
      const code = parseInt(lower.slice(1), 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        try { return String.fromCodePoint(code); } catch { return full; }
      }
      return full;
    }
    return full;
  });
}

/**
 * Normalizes Telegram post text received from either the old live worker (1.1.0-connect,
 * which emits literal "\\n\\n", "&lrm;", "&#33;", and broken escapes) or the upgraded
 * 1.3.0 worker. Preserves Persian half-space (U+200C), emojis, links, and paragraphs.
 */
export function cleanTelegramText(raw: string): string {
  if (!raw) return '';
  let text = String(raw);

  // Convert literal escaped line breaks emitted by older JSON/HTML scrapers
  text = text
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\n')
    .replace(/\\t/g, '  ')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  // Remove broken repeated "n/n/n/" artifacts anywhere (even directly glued to Persian text)
  text = text.replace(/(?:n\/){2,}/gi, '\n\n');

  // Convert leftover HTML line breaks or paragraph tags if any came through unstripped
  text = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>\s*<p[^>]*>/gi, '\n\n')
    .replace(/<\/?(?:p|div)[^>]*>/gi, '\n')
    .replace(/<\/?(?:span|font)[^>]*>/gi, '');

  // Decode HTML entities twice to catch double-escaped values like &amp;#33;
  text = decodeEntitiesOnce(decodeEntitiesOnce(text));

  // Unescape common backslash-escaped quotes/slashes left by older worker builds
  text = text.replace(/\\(["'])/g, '$1');

  // Normalize spaces per line (preserving code block indentation and intentional blank lines)
  text = text
    .split(/(```[\s\S]*?```)/g)
    .map((seg) => seg.startsWith('```')
      ? seg
      : seg.split('\n').map((line) => line.replace(/^[ \t\u00A0]+|[ \t\u00A0]+$/g, '')).join('\n'))
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return text;
}

const TOKEN_RE =
  /(\[[^\]]+\]\(https?:\/\/[^\s)]+\))|(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(__(?!_)[^_\n]+__)|(https?:\/\/[^\s<>()]+)|(@[A-Za-z][A-Za-z0-9_]{3,})|(#[\p{L}\p{N}_]+)/gu;

function renderInline(
  line: string,
  keyPrefix: string,
  onJoinInvite?: (payload: string) => void,
): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  TOKEN_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  let tokenIdx = 0;
  while ((match = TOKEN_RE.exec(line)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(line.slice(lastIndex, match.index));
    }
    const key = `${keyPrefix}-${tokenIdx++}`;
    const [raw, mdLink, codeSpan, boldSpan, underlineSpan, rawUrl, mention, hashtag] = match;

    if (mdLink) {
      const parsed = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(mdLink);
      if (parsed) {
        const [, label, href] = parsed;
        const isInternal = typeof window !== 'undefined' && href.startsWith(window.location.origin) && (/#(j=|[ucg][=.~:])/.test(href) || /[?&](u|c|g|i|j|invite)=/.test(href));
        nodes.push(
          <a
            key={key}
            href={href}
            target={isInternal ? undefined : '_blank'}
            rel={isInternal ? undefined : 'noopener noreferrer'}
            onClick={(e) => {
              e.stopPropagation();
              if (isInternal && onJoinInvite) {
                e.preventDefault();
                onJoinInvite(href);
              }
            }}
            className="underline break-words font-medium"
            style={{ color: 'var(--tg-accent)' }}
          >
            {label}
          </a>,
        );
      } else {
        nodes.push(raw);
      }
    } else if (codeSpan) {
      nodes.push(
        <code
          key={key}
          dir="ltr"
          className="px-1.5 py-0.5 rounded-md font-mono text-[0.9em] break-all"
          style={{ backgroundColor: 'var(--tg-code-bg)', color: 'var(--tg-text)' }}
        >
          {codeSpan.slice(1, -1)}
        </code>,
      );
    } else if (boldSpan) {
      nodes.push(<strong key={key} className="font-bold">{boldSpan.slice(2, -2)}</strong>);
    } else if (underlineSpan) {
      nodes.push(<span key={key} className="underline">{underlineSpan.slice(2, -2)}</span>);
    } else if (rawUrl) {
      // Strip trailing punctuation often attached to URLs in Persian/English prose
      const trimmedUrl = rawUrl.replace(/[.,;:!?؛،»)\]]+$/, '');
      const trailing = rawUrl.slice(trimmedUrl.length);
      const isInternal = typeof window !== 'undefined' && trimmedUrl.startsWith(window.location.origin) && (/#(j=|[ucg][=.~:])/.test(trimmedUrl) || /[?&](u|c|g|i|j|invite)=/.test(trimmedUrl));
      nodes.push(
        <a
          key={key}
          href={trimmedUrl}
          target={isInternal ? undefined : '_blank'}
          rel={isInternal ? undefined : 'noopener noreferrer'}
          dir="ltr"
          onClick={(e) => {
            e.stopPropagation();
            if (isInternal && onJoinInvite) {
              e.preventDefault();
              onJoinInvite(trimmedUrl);
            }
          }}
          className="underline break-all"
          style={{ color: 'var(--tg-accent)' }}
        >
          {trimmedUrl.length > 52 ? `${trimmedUrl.slice(0, 49)}…` : trimmedUrl}
        </a>,
      );
      if (trailing) nodes.push(trailing);
    } else if (mention) {
      nodes.push(
        <a
          key={key}
          href={`https://t.me/${mention.slice(1)}`}
          target="_blank"
          rel="noopener noreferrer"
          dir="ltr"
          onClick={(e) => e.stopPropagation()}
          className="hover:underline"
          style={{ color: 'var(--tg-accent)' }}
        >
          {mention}
        </a>,
      );
    } else if (hashtag) {
      nodes.push(
        <span key={key} style={{ color: 'var(--tg-accent)' }}>{hashtag}</span>,
      );
    } else {
      nodes.push(raw);
    }
    lastIndex = match.index + raw.length;
  }

  if (lastIndex < line.length) {
    nodes.push(line.slice(lastIndex));
  }
  return nodes;
}

/** Safely renders Telegram-style formatting as pure React elements (no HTML injection). */
export function renderTelegramFormattedText(
  raw: string,
  onJoinInvite?: (payload: string) => void,
): React.ReactNode {
  const cleaned = cleanTelegramText(raw);
  if (!cleaned) return null;

  const blocks = cleaned.split(/(```[\s\S]*?```)/g);
  return blocks.map((block, blockIdx) => {
    if (block.startsWith('```') && block.endsWith('```') && block.length >= 6) {
      const codeContent = block.slice(3, -3).replace(/^\w+\n/, '').trim();
      return (
        <pre
          key={`pre-${blockIdx}`}
          dir="ltr"
          className="my-1.5 p-2.5 rounded-xl overflow-x-auto font-mono text-[0.86em] leading-relaxed text-left selectable"
          style={{ backgroundColor: 'var(--tg-code-bg)', color: 'var(--tg-text)' }}
        >
          <code>{codeContent}</code>
        </pre>
      );
    }

    const lines = block.split('\n');
    return (
      <React.Fragment key={`blk-${blockIdx}`}>
        {lines.map((line, lineIdx) => {
          const isQuote = line.startsWith('> ');
          const content = isQuote ? line.slice(2) : line;
          const rendered = renderInline(content, `t-${blockIdx}-${lineIdx}`, onJoinInvite);
          if (isQuote) {
            return (
              <span
                key={`q-${blockIdx}-${lineIdx}`}
                className="block my-1 pr-2.5 border-r-2 opacity-90"
                style={{ borderColor: 'var(--tg-accent)' }}
              >
                {rendered}
              </span>
            );
          }
          return (
            <React.Fragment key={`l-${blockIdx}-${lineIdx}`}>
              {rendered}
              {lineIdx < lines.length - 1 ? '\n' : null}
            </React.Fragment>
          );
        })}
      </React.Fragment>
    );
  });
}
