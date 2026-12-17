import * as React from 'react';

/**
 * Small, SAFE markdown renderer. Every piece of text becomes a React text node (escaped by React); there is no
 * dangerouslySetInnerHTML and raw HTML in the source is shown literally. Only http(s)/mailto links are made clickable.
 * Supported: headings, paragraphs, lists, blockquotes, fenced code, tables, rules, **bold**, *italic*, `code`, [links](url).
 */
const SAFE_URL = /^(https?:\/\/|mailto:)/i;

function inline(text: string, keyBase: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  // Inner quantifiers are BOUNDED: an unbounded `[^\]]+` rescans to the end of the text for every unmatched "[" (quadratic; ~9 s on 60 KB of hostile input).
  const re = /(`[^`]{1,500}`)|(\*\*[^*]{1,500}\*\*)|(__[^_]{1,500}__)|(\[[^\]]{1,300}\]\([^)\s]{1,2000}\))|(\*[^*\s][^*]{0,500}\*)|(_[^_\s][^_]{0,500}_)/g;
  let last = 0, m: RegExpExecArray | null, i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0]; const key = `${keyBase}-${i++}`;
    if (tok.startsWith('`')) out.push(<code key={key} className="rounded-[2px] border border-border bg-bg px-1 py-px font-mono text-[0.85em] text-accent">{tok.slice(1, -1)}</code>);
    else if (tok.startsWith('**') || tok.startsWith('__')) out.push(<strong key={key} className="font-semibold text-text">{inline(tok.slice(2, -2), key)}</strong>);
    else if (tok.startsWith('[')) {
      const lm = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(tok)!;
      out.push(SAFE_URL.test(lm[2]!) ? <a key={key} href={lm[2]} target="_blank" rel="noopener noreferrer nofollow" className="text-accent-2 underline underline-offset-2 hover:text-accent">{lm[1]}</a> : <span key={key}>{lm[1]}</span>);
    } else out.push(<em key={key} className="italic text-text/90">{inline(tok.slice(1, -1), key)}</em>);
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

type Block =
  | { t: 'h'; level: number; text: string } | { t: 'p'; text: string } | { t: 'ul' | 'ol'; items: string[] } | { t: 'quote'; text: string }
  | { t: 'code'; text: string; lang: string } | { t: 'hr' } | { t: 'table'; head: string[]; rows: string[][] };

function parse(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;
  const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) { i++; continue; }
    const fence = /^```(\w*)/.exec(line);
    if (fence) { const buf: string[] = []; i++; while (i < lines.length && !/^```/.test(lines[i]!)) buf.push(lines[i++]!); i++; blocks.push({ t: 'code', text: buf.join('\n'), lang: fence[1] ?? '' }); continue; }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) { blocks.push({ t: 'h', level: h[1]!.length, text: h[2]! }); i++; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { blocks.push({ t: 'hr' }); i++; continue; }
    if (/^\s*>/.test(line)) { const buf: string[] = []; while (i < lines.length && /^\s*>/.test(lines[i]!)) buf.push(lines[i++]!.replace(/^\s*>\s?/, '')); blocks.push({ t: 'quote', text: buf.join(' ') }); continue; }
    if (/^\s*[-*+]\s+/.test(line)) { const items: string[] = []; while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i]!)) items.push(lines[i++]!.replace(/^\s*[-*+]\s+/, '')); blocks.push({ t: 'ul', items }); continue; }
    if (/^\s*\d+[.)]\s+/.test(line)) { const items: string[] = []; while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i]!)) items.push(lines[i++]!.replace(/^\s*\d+[.)]\s+/, '')); blocks.push({ t: 'ol', items }); continue; }
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1]!)) {
      const head = cells(line); i += 2; const rows: string[][] = [];
      while (i < lines.length && lines[i]!.includes('|') && lines[i]!.trim()) rows.push(cells(lines[i++]!));
      blocks.push({ t: 'table', head, rows }); continue;
    }
    const buf: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^(#{1,6}\s|```|\s*>|\s*[-*+]\s+|\s*\d+[.)]\s+)/.test(lines[i]!)) buf.push(lines[i++]!);
    if (buf.length === 0) { buf.push(line); i++; }
    blocks.push({ t: 'p', text: buf.join(' ') });
  }
  return blocks;
}

export function Markdown({ source, className, maxChars = 60_000 }: { source: string; className?: string; maxChars?: number }) {
  const trimmed = source.length > maxChars;
  const blocks = React.useMemo(() => parse(trimmed ? source.slice(0, maxChars) : source), [source, trimmed, maxChars]);
  return (
    <div className={['space-y-3 text-[13px] leading-relaxed text-text/90 [overflow-wrap:anywhere]', className].filter(Boolean).join(' ')}>
      {blocks.map((b, i) => {
        const k = `b${i}`;
        switch (b.t) {
          case 'h': return b.level <= 1
            ? <h3 key={k} className="font-display text-lg font-semibold text-text">{inline(b.text, k)}</h3>
            : b.level === 2 ? <h4 key={k} className="mt-1 border-b border-border pb-1 font-display text-[15px] font-semibold text-text">{inline(b.text, k)}</h4>
            : <h5 key={k} className="mono-label pt-1 text-text/80">{inline(b.text, k)}</h5>;
          case 'p': return <p key={k}>{inline(b.text, k)}</p>;
          case 'ul': return <ul key={k} className="list-disc space-y-1 pl-5 marker:text-accent/70">{b.items.map((it, j) => <li key={j}>{inline(it, `${k}-${j}`)}</li>)}</ul>;
          case 'ol': return <ol key={k} className="list-decimal space-y-1 pl-5 marker:font-mono marker:text-muted">{b.items.map((it, j) => <li key={j}>{inline(it, `${k}-${j}`)}</li>)}</ol>;
          case 'quote': return <blockquote key={k} className="border-l-2 border-accent-2/50 pl-3 text-muted">{inline(b.text, k)}</blockquote>;
          case 'code': return <pre key={k} className="overflow-x-auto border border-border bg-bg p-3 font-mono text-xs leading-relaxed text-text/90"><code>{b.text}</code></pre>;
          case 'hr': return <hr key={k} className="border-border" />;
          case 'table': return (
            <div key={k} className="overflow-x-auto border border-border"><table className="w-full border-collapse text-left text-xs">
              <thead><tr className="border-b border-border bg-bg/60">{b.head.map((c, j) => <th key={j} className="mono-label px-2 py-1.5 font-normal">{inline(c, `${k}h${j}`)}</th>)}</tr></thead>
              <tbody>{b.rows.map((r, ri) => <tr key={ri} className="border-b border-border/60 last:border-0">{r.map((c, j) => <td key={j} className="px-2 py-1.5 align-top">{inline(c, `${k}r${ri}c${j}`)}</td>)}</tr>)}</tbody>
            </table></div>
          );
          default: return null;
        }
      })}
      {trimmed && <p className="mono-label text-warn">Preview truncated at {maxChars.toLocaleString('en-US')} characters</p>}
    </div>
  );
}
