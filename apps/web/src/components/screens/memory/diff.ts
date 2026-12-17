export interface DiffLine { kind: 'same' | 'add' | 'del'; text: string }

/** Line diff via longest-common-subsequence. Inputs are capped (20k chars on the server) so O(n*m) on lines is fine. */
export function diffLines(a: string, b: string): DiffLine[] {
  const x = a.split('\n'), y = b.split('\n');
  const n = x.length, m = y.length;
  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i]![j] = x[i] === y[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: DiffLine[] = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) { out.push({ kind: 'same', text: x[i]! }); i++; j++; }
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) out.push({ kind: 'del', text: x[i++]! });
    else out.push({ kind: 'add', text: y[j++]! });
  }
  while (i < n) out.push({ kind: 'del', text: x[i++]! });
  while (j < m) out.push({ kind: 'add', text: y[j++]! });
  return out;
}

/** ts_headline output uses <<match>> markers: split into plain/marked parts (never rendered as HTML). */
export function parseSnippet(s: string): Array<{ text: string; mark: boolean }> {
  const parts: Array<{ text: string; mark: boolean }> = [];
  const re = /<<(.*?)>>/gs;
  let last = 0, m: RegExpExecArray | null;
  while ((m = re.exec(s))) { if (m.index > last) parts.push({ text: s.slice(last, m.index), mark: false }); parts.push({ text: m[1] ?? '', mark: true }); last = m.index + m[0].length; }
  if (last < s.length) parts.push({ text: s.slice(last), mark: false });
  return parts;
}
