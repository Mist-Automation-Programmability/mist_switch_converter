/**
 * Damaged input: what happens to every fixture when its files do not arrive as the
 * switch printed them.
 *
 * Two families of damage:
 *  - damage of the transport (line endings, encoding marks, terminal escape codes,
 *    spaces at the end of the lines). It changes nothing of the configuration, so the
 *    result must be exactly the result of the clean files;
 *  - damage of the content (a file cut in the middle, lines lost, lines in another
 *    order...). The result differs, but the converter must not fail and the template
 *    must still respect every invariant.
 *
 * The damage is deterministic: a test that fails once fails every time.
 */
import { describe, expect, it } from 'vitest';
import { loadFixtures } from './support/fixtures';
import { convert, type InputFile } from './support/harness';
import { INVARIANTS } from './support/invariants';

type Damage = (text: string) => string;

const lines = (text: string): string[] => text.split('\n');
const eachLine = (change: (line: string, index: number) => string): Damage => (text) => lines(text).map(change).join('\n');

/** A generator of numbers that gives the same series at each run. */
function series(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

const SAME_RESULT: Record<string, Damage> = {
  'Windows line endings': (text) => text.replace(/\n/g, '\r\n'),
  'doubled carriage returns of a terminal log': (text) => text.replace(/\n/g, '\r\r\n'),
  'a UTF-8 mark at the start': (text) => `\ufeff${text}`,
  'UTF-16 read as UTF-8': (text) => `\ufffd\ufffd${[...text].map((char) => `${char}\u0000`).join('')}`,
  'colour codes of a terminal around each line': eachLine((line) => `\u001b[0m${line}\u001b[K`),
  'spaces at the end of each line': eachLine((line) => `${line}   `),
  'a tab at the end of each line': eachLine((line) => `${line}\t`),
  'empty lines at the start and at the end': (text) => `\n\n${text}\n\n\n`,
};

const NO_FAILURE: Record<string, Damage> = {
  'cut at a quarter': (text) => text.slice(0, Math.floor(text.length / 4)),
  'cut in the middle': (text) => text.slice(0, Math.floor(text.length / 2)),
  'cut in the middle of a line, near the end': (text) => text.slice(0, Math.floor(text.length * 0.9) + 3),
  'without its first half': (text) => text.slice(Math.floor(text.length / 2)),
  'one line in three lost': (text) => lines(text).filter((_line, index) => index % 3 !== 1).join('\n'),
  'one line in seven lost': (text) => lines(text).filter((_line, index) => index % 7 !== 3).join('\n'),
  'lines in reverse order': (text) => lines(text).reverse().join('\n'),
  'lines in a random order': (text) => {
    const next = series(7);
    return lines(text).map((line) => ({ line, key: next() })).sort((a, b) => a.key - b.key).map((entry) => entry.line).join('\n');
  },
  'without any indentation': eachLine((line) => line.trimStart()),
  'with every line indented': eachLine((line) => `  ${line}`),
  'in upper case': (text) => text.toUpperCase(),
  'pasted twice': (text) => `${text}\n${text}`,
  'one word in five lost': (text) => {
    const next = series(11);
    return eachLine((line) => line.split(' ').filter((word) => word === '' || next() > 0.2).join(' '))(text);
  },
  // Numbers that no switch accepts, or that one switch accepts and Mist does not
  ...Object.fromEntries(
    ['99999999999', '65536', '4095', '300', '1', '0'].map((value, index): [string, Damage] => [
      `three numbers in ten replaced by ${value}`,
      (text) => {
        const next = series(13 + index);
        return text.replace(/\b\d+\b/g, (number) => (next() > 0.7 ? value : number));
      },
    ]),
  ),
  'words replaced by a word that is not one': (text) => {
    const next = series(19);
    return eachLine((line) => line.split(' ').map((word) => (word !== '' && next() > 0.92 ? 'zzz' : word)).join(' '))(text);
  },
};

const damaged = (inputs: InputFile[], damage: Damage): InputFile[] => inputs.map((input) => ({ name: input.name, text: damage(input.text) }));

describe('Damaged input', () => {
  for (const fixture of loadFixtures()) {
    describe(fixture.name, () => {
      for (const [name, damage] of Object.entries(SAME_RESULT)) {
        it(`gives the same result with ${name}`, async () => {
          const clean = await convert(...fixture.inputs);
          const result = await convert(...damaged(fixture.inputs, damage));

          expect(result.template).toEqual(clean.template);
          expect(result.ports).toEqual(clean.ports);
          expect(result.files).toEqual(clean.files);
          // The same messages: only the numbers of the lines move when lines are added at the start.
          expect(result.logs.map((entry) => entry.message)).toEqual(clean.logs.map((entry) => entry.message));
        });
      }

      for (const [name, damage] of Object.entries(NO_FAILURE)) {
        it(`still gives a valid template ${name}`, async () => {
          const result = await convert(...damaged(fixture.inputs, damage));

          for (const [rule, check] of Object.entries(INVARIANTS)) expect(check(result), rule).toEqual([]);
        });
      }
    });
  }
});
