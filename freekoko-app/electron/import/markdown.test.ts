import { describe, expect, it } from 'vitest';

import { markdownChapters } from './markdown';

const prose = (md: string) => markdownChapters(md).map((c) => c.text).join('\n\n');

describe('markdownChapters', () => {
  it('starts a chapter at every # and ## heading, dropping empty ones', () => {
    const md = 'Before.\n\n# Book\n\n## One *two* ##\nText\nwrapped.\n\n### Sub\nMore.\n\nTitle\n---\nEnd.';
    expect(markdownChapters(md)).toEqual([
      { title: '', text: 'Before.' },
      { title: 'One two', text: 'One two.\n\nText wrapped.\n\nSub.\n\nMore.' },
      { title: 'Title', text: 'Title.\n\nEnd.' },
    ]);
  });

  it.each([
    ['**bold *it* x** and __a__ _b_ ~~c~~', 'bold it x and a b c'],
    ['snake_case_name, 2 * 3 * 4, a < b', 'snake_case_name, 2 * 3 * 4, a < b'],
    ['[a *link*](http://x.y/a_(b)) and [ref][1] and `code_*x*`', 'a link and ref and code_*x*'],
    ['See ![alt](a.png)[![x](y)](z) it[^1].', 'See it.'],
    ['\\*not bold\\* &amp; &#228;&nbsp;x<br>y <b class="z">z</b>', '*not bold* & ä x y z'],
    ['<https://x.y/a_b>', 'https://x.y/a_b'],
    ['- one\n- [x] two!\n  more\n1. three', 'one.\n\ntwo! more.\n\nthree.'],
    ['It was in\n1986. A good year.', 'It was in 1986. A good year.'],
    ['> quoted\n> text', 'quoted text'],
    ['| A | B |\n|---|:-:|\n| 1 | *2* |', 'A, B.\n\n1, 2.'],
    ['A | B\n--|--\n1 | 2\n\nx | y', 'A, B.\n\n1, 2.\n\nx | y'],
    ['a\n\n```js\n# no\n```\n\n~~~\n```\n~~~\nb', 'a\n\nb'],
    ['a <!-- x\n\n# y --> b\n\n***\n\n[1]: http://x', 'a b'],
    ['---\ntitle: X\n---\nBody', 'Body'],
    ['---\nKept text\n\n---\nBody', 'Kept text\n\nBody'],
    ['<script>\nalert(1)\n</script>\nhi', 'hi'],
    ['`a_b_` ``*c*`` x ```d``` ``` `e``', 'a_b_ *c* x d ``` `e``'],
  ])('reads %j as prose', (md, expected) => {
    expect(prose(md)).toBe(expected);
  });

  it.each(['`'.repeat(200_000), `a${'`'.repeat(200_000)}b`, '\n'.repeat(200_000)])(
    'reads a run of 200,000 characters at once',
    (md) => {
      const start = performance.now();
      markdownChapters(md);
      // Linear time takes milliseconds, quadratic time minutes: the limit only
      // has to tell those apart, also on a slow CI runner.
      expect(performance.now() - start).toBeLessThan(2000);
    }
  );

  it('handles long pathological input quickly', () => {
    const start = performance.now();
    for (const s of ['[', '![', '*a ', '_a ', '`a', '<!--', '[a](', '|', '# ', '<a ', '~~a', '> ']) {
      markdownChapters(s.repeat(100_000));
    }
    expect(performance.now() - start).toBeLessThan(5000);
  });
});
