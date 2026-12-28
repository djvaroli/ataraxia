import katex, { type KatexOptions } from 'katex';
import { describe, expect, test } from 'vitest';
import { KATEX_OPTIONS, prepareMath } from '../src/lib/math';

describe('prepareMath', () => {
  test.each([
    ['A line:\n\n$$a+b$$\n\nDone', 'A line:\n\n$$\na+b\n$$\n\nDone'],
    ['Take it\n  $$a$$ \nand go', 'Take it\n  $$\n  a\n  $$\nand go'],
    ['> $$a$$', '> $$\n> a\n> $$'],
  ])('sets a formula that fills a line apart: %j', (markdown, prepared) => {
    expect(prepareMath(markdown)).toBe(prepared);
  });

  test.each([
    ['gets $1,001,000 and $1,000', 'gets \\$1,001,000 and $1,000'],
    ['from $5-$10, or $x$', 'from \\$5-\\$10, or $x$'],
    ['$5 or $6 for $2^n$\nof $7 each', '\\$5 or \\$6 for $2^n$\nof $7 each'],
    ['```sh``` runs\nfrom $5 to $10', '```sh``` runs\nfrom \\$5 to $10'],
    ['- ```\n  ls\n  ```\n- $5 or $6', '- ```\n  ls\n  ```\n- \\$5 or $6'],
    ['1. ```\n   ls\n$5 or $6', '1. ```\n   ls\n\\$5 or $6'],
    ['> ```\n> ls\n\n$5 or $6', '> ```\n> ls\n\n\\$5 or $6'],
    ['-\t```\n\tls\n\t```\n- $5 or $6', '-\t```\n\tls\n\t```\n- \\$5 or $6'],
    ['```\n    ```\n$1\n```\n$5 or $6', '```\n    ```\n$1\n```\n\\$5 or $6'],
  ])('does not take money for a formula: %j', (markdown, prepared) => {
    expect(prepareMath(markdown)).toBe(prepared);
  });

  test.each([
    'so $$a$$ holds, as does $2 \\times 2$ and $n$',
    '$$\na+b\n$$',
    'already \\$5 and \\$6 here',
    'run `cost $1 and $2` or ``a ` $3 $4``',
    '```sh\necho $1 $2\n$$a$$\n```\n\nafter',
    '````md\n```\n$5 and $6\n```\n$7 and $8\n````',
    '~~~\n```\n$5 and $6\n~~~',
    '```\n$5 and $6\n``` is not the end\n$7 and $8\n```',
    '```\n$5 and $6\n    ```\n$7 and $8\n```',
    '> ```\n>     ```\n> $7 and $8\n> ```',
    '- ```sh\n  echo $1 $2\n  ```',
    '-\t```sh\n\techo $1 $2\n\t```',
    '> 1. ~~~\n>    $5 and $6\n>\n>    $7 and $8\n>    ~~~',
    '```md\n> ```\n$5 and $6\n- ```\n$7 and $8\n```',
    'one amount of $5 only',
    '',
  ])('leaves everything else alone: %j', (markdown) => {
    expect(prepareMath(markdown)).toBe(markdown);
  });
});

describe('a formula', () => {
  /** What is displayed of it, without the copy of its source. */
  const shown = (tex: string, options?: KatexOptions) => {
    const page = document.createElement('div');
    page.innerHTML = katex.renderToString(tex, {
      ...KATEX_OPTIONS,
      ...options,
    });
    return page
      .querySelector('.katex-html')
      ?.textContent.replace(/\u200b/g, '');
  };

  test('is typeset', () => {
    expect(shown('\\frac{a}{b}')).toMatch(/ba/);
  });

  // KaTeX does these with a definition of its own.
  test.each([
    ['E=mc^2 \\tag{1}', /c2\s*\(1\)$/],
    ['E=mc^2 \\tag*{A $x$}', /c2\s*A\s*x$/],
    [
      '\\begin{aligned}a&=b\\tag{3}\\\\c&=d\\tag{4}\\end{aligned}',
      /b\s*\(3\).*d\s*\(4\)$/,
    ],
    ['\\begin{align}a&=b\\notag\\\\c&=d\\nonumber\\end{align}', /=b[^a-z]*=d$/],
    ['\\begin{align}a&=b\\\\\\notag c&=d\\end{align}', /=b[^a-z]*=d$/],
  ])('has the number that Claude gives it, or none: %s', (tex, end) => {
    expect(shown(tex, { displayMode: true })).toMatch(end);
  });

  // A few definitions that use each other make a short formula take minutes.
  test.each([
    '\\def\\a{xy}',
    '\\gdef\\a{xy}',
    '\\edef\\a{xy}',
    '\\xdef\\a{xy}',
    '\\global\\def\\a{xy}',
    '\\newcommand{\\a}{xy}',
    '\\renewcommand{\\a}{xy}',
    '\\providecommand{\\a}{xy}',
    '\\let\\a=x',
    '\\global\\let\\a=x',
    '\\futurelet\\a xx',
  ])('cannot define commands: %s', (definition) => {
    expect(shown(`${definition}\\a\\a`)).toMatch(/\\a\\a$/);
  });

  test('cannot define what KaTeX does for itself either', () => {
    expect(shown('\\gdef\\df@tag{xy}\\df@tag')).toMatch(/\\df@tag$/);
  });
});
