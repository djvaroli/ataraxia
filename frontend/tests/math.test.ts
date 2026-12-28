import { describe, expect, test } from 'vitest';
import { prepareMath } from '../src/lib/math';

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
