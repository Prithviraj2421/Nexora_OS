import { describe, it, expect } from 'vitest';
import { collectRefs, getPath, interpolate, interpolateValue, resolveRef, type InterpolationContext } from './interpolate';

const ctx: InterpolationContext = {
  input: { topic: 'pricing', empty: '' },
  steps: {
    research: { text: 'Found 3 competitors', summary: 'three', data: { count: 3, nested: { list: ['a', 'b'], ok: true }, 'odd-key': 'x' } },
    review: { text: 'ok', summary: 'fine', data: { verdict: 'approve' } },
  },
};

describe('interpolate', () => {
  it('resolves input and step references', () => {
    const r = interpolate('Topic: {{input.topic}}; {{steps.research.summary}}; n={{steps.research.data.count}}; v={{ steps.review.data.verdict }}', ctx);
    expect(r.text).toBe('Topic: pricing; three; n=3; v=approve');
    expect(r.unresolved).toEqual([]);
  });

  it('leaves unknown references visible and reports each once', () => {
    const r = interpolate('{{input.nope}} {{steps.ghost.text}} {{input.nope}} {{steps.research.data.missing}} {{whatever}}', ctx);
    expect(r.text).toBe('{{input.nope}} {{steps.ghost.text}} {{input.nope}} {{steps.research.data.missing}} {{whatever}}');
    expect(r.unresolved).toEqual(['input.nope', 'steps.ghost.text', 'steps.research.data.missing', 'whatever']);
  });

  it('never executes code or walks the prototype chain', () => {
    for (const ref of ['input.__proto__', 'input.constructor', 'steps.research.data.constructor', 'steps.research.data.__proto__.polluted', 'steps.constructor.text', 'steps.research.data.nested.list.length', 'input.toString']) {
      expect(resolveRef(ref, ctx), ref).toBeUndefined();
    }
    const r = interpolate('{{ 1+1 }} {{input.topic.length}} ${process.exit(1)} {{steps.research.text}}', ctx);
    expect(r.text).toBe('{{ 1+1 }} {{input.topic.length}} ${process.exit(1)} Found 3 competitors');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('indexes arrays by number only and stringifies objects', () => {
    expect(resolveRef('steps.research.data.nested.list.1', ctx)).toBe('b');
    expect(resolveRef('steps.research.data.nested.list.x', ctx)).toBeUndefined();
    expect(interpolate('{{steps.research.data.nested}}', ctx).text).toBe('{"list":["a","b"],"ok":true}');
  });

  it('treats an empty-string input as a present value (the caller decides about defaults)', () => {
    expect(interpolate('[{{input.empty}}]', ctx).text).toBe('[]');
  });

  it('is not re-entrant: substituted text containing braces is not interpolated again', () => {
    const c: InterpolationContext = { input: { x: '{{input.y}}', y: 'SECRET' }, steps: {} };
    expect(interpolate('{{input.x}}', c).text).toBe('{{input.y}}');
  });

  it('bounds the size of inserted values', () => {
    const c: InterpolationContext = { input: { big: 'x'.repeat(50_000) }, steps: {} };
    expect(interpolate('{{input.big}}', c).text.length).toBeLessThan(20_100);
  });

  it('interpolateValue keeps native types for whole-token strings and walks objects/arrays', () => {
    const { value, unresolved } = interpolateValue({ n: '{{steps.research.data.count}}', ok: '{{steps.research.data.nested.ok}}', s: 'x {{input.topic}}', arr: ['{{input.topic}}', 5], deep: { q: '{{input.missing}}' }, __proto__x: 1 }, ctx);
    expect(value).toEqual({ n: 3, ok: true, s: 'x pricing', arr: ['pricing', 5], deep: { q: '{{input.missing}}' }, __proto__x: 1 });
    expect(unresolved).toEqual(['input.missing']);
  });

  it('collectRefs finds every reference in nested structures', () => {
    expect([...collectRefs({ a: 'x {{input.a}}', b: ['{{steps.n.text}}', { c: '{{input.b}} {{input.a}}' }] })].sort()).toEqual(['input.a', 'input.b', 'steps.n.text']);
  });

  it('getPath refuses forbidden segments', () => {
    expect(getPath({ a: { b: 1 } }, ['a', 'b'])).toBe(1);
    expect(getPath({ a: { b: 1 } }, ['a', '__proto__'])).toBeUndefined();
  });
});
