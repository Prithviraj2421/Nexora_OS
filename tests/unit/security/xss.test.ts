import { describe, expect, it } from 'vitest';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown } from '@/components/screens/ops/Markdown';
import { JsonView } from '@/components/screens/_shared/kit';

const md = (source: string, maxChars?: number) => renderToStaticMarkup(React.createElement(Markdown, { source, maxChars }));
const json = (value: unknown) => renderToStaticMarkup(React.createElement(JsonView, { value, label: 'payload' }));

/** Every tag name that appears in rendered markup. */
const tags = (html: string) => [...html.matchAll(/<([a-z][a-z0-9]*)/gi)].map((m) => m[1]!.toLowerCase());
/** Opening tags only (text content has < and > escaped, so this cannot be confused by payload text). */
const openTags = (html: string) => [...html.matchAll(/<[a-z][^>]*>/gi)].map((m) => m[0]);
const SAFE_TAGS = new Set(['div', 'p', 'h3', 'h4', 'h5', 'ul', 'ol', 'li', 'strong', 'em', 'code', 'pre', 'blockquote', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'a', 'span', 'button', 'svg', 'path']);

describe('Markdown renderer: raw HTML is inert', () => {
  const payloads = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '<svg onload=alert(1)>',
    '<iframe src="javascript:alert(1)"></iframe>',
    '</div><script>alert(1)</script>',
    '<a href="javascript:alert(1)">x</a>',
    '"><script>alert(1)</script>',
  ];
  for (const p of payloads) {
    it(`escapes ${p.slice(0, 30)}`, () => {
      for (const src of [p, `# ${p}`, `- ${p}`, `> ${p}`, `**${p}**`, `| a | b |\n|---|---|\n| ${p} | x |`, `[${p}](https://ok.example)`, '```\n' + p + '\n```']) {
        const html = md(src);
        expect(html).not.toMatch(/<script/i);
        expect(html).not.toMatch(/<img/i);
        expect(html).not.toMatch(/<iframe/i);
        expect(html).not.toMatch(/<svg/i);
        for (const o of openTags(html)) expect(o).not.toMatch(/\son[a-z]+\s*=/i);
        for (const t of tags(html)) expect(SAFE_TAGS.has(t), `unexpected <${t}> for ${src}`).toBe(true);
      }
    });
  }
  it('shows the markup literally as escaped text', () => {
    expect(md('<script>alert(1)</script>')).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });
});

describe('Markdown renderer: link scheme allowlist', () => {
  const bad = ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html;base64,PHNjcmlwdD4=', 'vbscript:msgbox(1)', 'file:///etc/passwd', '//evil.example/x', '/relative', '&#106;avascript:alert(1)', 'java%0ascript:alert(1)', ' javascript:alert(1)'];
  for (const url of bad) {
    it(`does not create an anchor for ${url}`, () => {
      const html = md(`[click me](${url})`);
      expect(html).not.toMatch(/<a[\s>]/);
      expect(html).not.toMatch(/href=/i);
      expect(html).toContain('click me');
    });
  }
  it('allows http(s) and mailto with rel=noopener noreferrer nofollow and target=_blank', () => {
    for (const url of ['https://example.com/a?b=c', 'http://example.com', 'mailto:a@example.com']) {
      const html = md(`[ok](${url})`);
      expect(html).toMatch(/<a [^>]*href="/);
      expect(html).toContain('rel="noopener noreferrer nofollow"');
      expect(html).toContain('target="_blank"');
    }
  });
  it('an attribute-breaking URL stays inside the href attribute (quotes are escaped)', () => {
    const html = md('[x](https://e.example/"onmouseover="alert(1))');
    for (const o of openTags(html)) expect(o).not.toMatch(/\sonmouseover=/i);
    expect(html).toContain('&quot;');
  });
});

describe('Markdown renderer: bounds', () => {
  it('truncates huge input and says so', () => {
    const html = md('a'.repeat(5000), 1000);
    expect(html).toContain('Preview truncated at 1,000 characters');
    expect(html.length).toBeLessThan(2500);
  });
  it('does not hang on pathological emphasis/link input (regex backtracking)', () => {
    const t0 = Date.now();
    md('['.repeat(20000) + '*'.repeat(20000) + '`'.repeat(20000) + '_'.repeat(20000) + '(' .repeat(20000), 60_000);
    md('[' + 'a'.repeat(50000) + '](' + 'b'.repeat(50000), 60_000);
    md('*a '.repeat(20000), 60_000);
    expect(Date.now() - t0).toBeLessThan(5000);
  });
});

describe('JsonView (the only dangerouslySetInnerHTML in the web app) escapes before it tints', () => {
  it('never lets a payload create an element or event handler', () => {
    const evil = { '<script>alert(1)</script>': '<img src=x onerror=alert(1)>', nested: ['"><svg onload=alert(1)>', '&lt;b&gt;', 'a</pre><script>x</script>'], n: 1, t: true, z: null };
    const html = json(evil);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<img/i);
    expect(html).not.toMatch(/<svg onload/i);
    expect(html).not.toMatch(/<\/pre><script/i);
    // only the tinting <span style=...> elements and the viewer's own chrome exist
    const inner = html.slice(html.indexOf('<pre'), html.indexOf('</pre>') + 6);
    for (const t of tags(inner)) expect(['pre', 'span']).toContain(t);
    expect(inner).toContain('&lt;script&gt;');
    for (const o of openTags(inner)) expect(o).not.toMatch(/\son[a-z]+\s*=/i);
    // &lt; in the payload stays a literal ampersand-escaped string (no double-decode into markup)
    expect(inner).toContain('&amp;lt;b&amp;gt;');
  });
});
