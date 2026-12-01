import { describe, expect, test } from 'bun:test';
import {
  numericQuantity,
  superSubDigitToAsciiMap,
  vulgarFractionToAsciiMap,
} from 'numeric-quantity';
import {
  buildLeadingQuantityPrefixRegex,
  buildTrailingQuantityRegex,
  defaultRangeSeparators,
} from './constants';
import { parseIngredient } from './parseIngredient';
import {
  createParseContext,
  startsWithQuantity,
  stripLeadingQuantityPrefixes,
} from './parsePhases';
import {
  isAcceptableQuantity,
  isTrailingQuantityStart,
  matchLeadingQuantity,
  matchTrailingQuantity,
} from './quantityScan';

/**
 * The leading-quantity search bounds itself with a character class that must cover every
 * character `numericQuantity` can consume, including the non-ASCII forms it normalizes
 * internally. If a character is missing from that class it is treated as the start of the
 * description instead, so these assertions exist to catch drift from upstream rather than
 * to re-test `numericQuantity` itself.
 */
const standaloneNumericChars = [
  ...Object.keys(vulgarFractionToAsciiMap),
  ...Object.keys(superSubDigitToAsciiMap),
  // A representative Unicode decimal digit from a few different blocks.
  '٢', // Arabic-Indic
  '२', // Devanagari
  '๒', // Thai
  '２', // Fullwidth
].filter(char => !isNaN(numericQuantity(char)));

test.each(standaloneNumericChars)('leading quantity handles %s', char => {
  expect(parseIngredient(`${char} cups sugar`)).toEqual([
    {
      quantity: numericQuantity(char),
      quantity2: null,
      unitOfMeasureID: 'cup',
      unitOfMeasure: 'cups',
      description: 'sugar',
      isGroupHeader: false,
    },
  ]);
});

test('leading quantity handles the fraction slash', () => {
  expect(parseIngredient('1\u20442 cups sugar')[0].quantity).toBe(0.5);
});

/**
 * The quantity is located by trying progressively shorter prefixes, so quantities of any
 * length must be extracted whole rather than truncated into the description.
 */
test.each([
  ['1 cup sugar', 1, 'sugar'],
  ['12 cups sugar', 12, 'sugar'],
  ['123 cups sugar', 123, 'sugar'],
  ['1234 cups sugar', 1234, 'sugar'],
  ['12345 cups sugar', 12345, 'sugar'],
  ['123456 cups sugar', 123456, 'sugar'],
  ['1234567 cups sugar', 1234567, 'sugar'],
  ['12345678 cups sugar', 12345678, 'sugar'],
  ['1 1/2 cups sugar', 1.5, 'sugar'],
  ['1 1/16 cups sugar', 1.063, 'sugar'],
  ['1 11/16 cups sugar', 1.688, 'sugar'],
  ['1 111/160 cups sugar', 1.694, 'sugar'],
  ['1.5 cups sugar', 1.5, 'sugar'],
  ['1.5678 cups sugar', 1.568, 'sugar'],
])('extracts the entire quantity from %s', (input, quantity, description) => {
  const [ingredient] = parseIngredient(input);
  expect(ingredient.quantity).toBe(quantity);
  expect(ingredient.description).toBe(description);
});

test.each([
  ['1 - 12345678 cups sugar', 12345678],
  ['1 to 1 11/16 cups sugar', 1.688],
  ['1 - 1.5678 cups sugar', 1.568],
])('extracts the entire second quantity from %s', (input, quantity2) => {
  const [ingredient] = parseIngredient(input);
  expect(ingredient.quantity2).toBe(quantity2);
  expect(ingredient.description).toBe('sugar');
});

test('quantities are rounded to three decimal places by default', () => {
  expect(parseIngredient('1 11/16 cups sugar')[0].quantity).toBe(1.688);
});

test('round: false preserves the exact value', () => {
  expect(parseIngredient('1 11/16 cups sugar', { round: false })[0].quantity).toBe(1.6875);
});

test('round applies to both quantities in a range', () => {
  expect(parseIngredient('1 1/3 to 1 2/3 cups sugar', { round: 1 })).toMatchObject([
    { quantity: 1.3, quantity2: 1.7 },
  ]);
});

/**
 * `quantity` and `quantity2` share one acceptance test, so they can never disagree
 * about whether a value counts as a quantity. Negatives, `NaN`, and `Infinity` are
 * rejected on both paths.
 */
test.each([
  [0, true],
  [0.5, true],
  [1, true],
  [Infinity, false],
  [-0.5, false],
  [-1, false],
  [-2, false],
  [-Infinity, false],
  [NaN, false],
])('isAcceptableQuantity(%p) is %p', (value, expected) => {
  expect(isAcceptableQuantity(value)).toBe(expected);
});

describe('stripLeadingQuantityPrefixes', () => {
  const regex = buildLeadingQuantityPrefixRegex(['about', 'ca.']);

  test('returns the text unchanged when there is no prefix regex', () => {
    expect(stripLeadingQuantityPrefixes('  about 2 cups', null)).toBe('  about 2 cups');
  });

  test('returns empty text unchanged', () => {
    expect(stripLeadingQuantityPrefixes('', regex)).toBe('');
  });

  test('strips a prefix and the whitespace around it', () => {
    expect(stripLeadingQuantityPrefixes('  about   2 cups', regex)).toBe('2 cups');
  });

  test('strips a prefix that is adjacent to the quantity', () => {
    expect(stripLeadingQuantityPrefixes('ca.200 g', regex)).toBe('200 g');
  });

  test('strips repeatedly', () => {
    expect(stripLeadingQuantityPrefixes('about ca. 200 g', regex)).toBe('200 g');
  });

  test('strips text consisting only of prefixes down to nothing', () => {
    expect(stripLeadingQuantityPrefixes('about ca.', regex)).toBe('');
  });

  test('leaves text that does not start with a prefix', () => {
    expect(stripLeadingQuantityPrefixes('2 cups about', regex)).toBe('2 cups about');
  });

  test('stops on a zero-length match rather than looping forever', () => {
    expect(stripLeadingQuantityPrefixes('2 cups', buildLeadingQuantityPrefixRegex([/x?/u]))).toBe(
      '2 cups'
    );
  });

  /** Alternation is left-to-right, so a shorter pattern listed first wins (README note). */
  test('matches patterns in the order given', () => {
    expect(stripLeadingQuantityPrefixes('ca. 200 g', buildLeadingQuantityPrefixRegex(['ca']))).toBe(
      '. 200 g'
    );
    expect(
      stripLeadingQuantityPrefixes('ca. 200 g', buildLeadingQuantityPrefixRegex(['ca.', 'ca']))
    ).toBe('200 g');
  });
});

/**
 * Edge cases of the internal scanners that the parse pipeline never feeds them (it trims
 * input and only probes starts past index 0), but that their contracts still cover.
 */
describe('quantity scanner edge cases', () => {
  const ctx = createParseContext({});
  const { nqOpts } = ctx;

  test('startsWithQuantity is false for empty text', () => {
    expect(startsWithQuantity('', ctx)).toBe(false);
  });

  test('matchLeadingQuantity skips leading whitespace', () => {
    expect(matchLeadingQuantity(' 2', nqOpts, isAcceptableQuantity)).toEqual({
      value: 2,
      rest: '',
    });
  });

  test.each(['1..5', '1,.5', '1_.5'])(
    'matchLeadingQuantity stops at adjacent separators in %p',
    text => {
      expect(matchLeadingQuantity(text, nqOpts, isAcceptableQuantity)).toEqual({
        value: 1,
        rest: text.slice(1),
      });
    }
  );

  test('matchLeadingQuantity returns null when no prefix parses', () => {
    expect(matchLeadingQuantity('.', nqOpts, isAcceptableQuantity)).toBeNull();
  });

  test('isTrailingQuantityStart accepts the start of the text', () => {
    expect(isTrailingQuantityStart('2', 0)).toBe(true);
  });

  test('isTrailingQuantityStart rejects a digit after a comma in a number', () => {
    expect(isTrailingQuantityStart('1,2', 2)).toBe(false);
  });

  test('matchTrailingQuantity works without options', () => {
    expect(matchTrailingQuantity('2', nqOpts)).toEqual({ value: 2, startIndex: 0 });
  });

  test('matchTrailingQuantity does not split a surrogate pair at minStart', () => {
    expect(matchTrailingQuantity('𝟚', nqOpts, { minStart: 1 })).toBeNull();
  });

  test('matchTrailingQuantity does not span a gap between digits', () => {
    expect(matchTrailingQuantity('1 2', nqOpts)).toEqual({ value: 2, startIndex: 2 });
  });
});

/**
 * `buildTrailingQuantityRegex` inlines `numericRegex` twice, unanchored. Upstream's
 * integer part was an ambiguous nested quantifier, which made a failing match exponential
 * in the length of a digit run (~25 digits took over half a second here, and 30 digits
 * took ~15s on V8 against the bare pattern). Fixed in `numeric-quantity` v3.3.2, which
 * `package.json` requires as a minimum for that reason — there is no local mitigation, so
 * this is what would catch a bad downgrade or an upstream regression.
 *
 * The budget is deliberately loose — the point is exponential vs. not, and the
 * pre-fix cost for 32 digits was measured in tens of seconds.
 */
/** Min-of-runs wall time in ms, after one warmup. Min rejects GC/scheduler noise (additive only). */
const minTime = (fn: () => void, runs = 5): number => {
  fn();
  let best = Infinity;
  for (let i = 0; i < runs; i++) {
    const t = Bun.nanoseconds();
    fn();
    best = Math.min(best, Bun.nanoseconds() - t);
  }
  return best / 1e6;
};

/**
 * Asserts ~linear scaling via time ratio at `n` vs `4n` — machine speed cancels out.
 * Linear ≈ 4×, quadratic ≈ 16×; threshold 8×. `n` doubles from its start until the small
 * run takes ≥2ms: sub-ms timings are noise, and JSC's regex engine has a size-dependent
 * cliff (~20× between 10k and 20k digits) that a ratio straddling it misreads as superlinear.
 * Absolute backstop catches inputs catastrophic at every size.
 */
const expectLinear = (make: (n: number) => string, run: (s: string) => void, n: number) => {
  let small = make(n);
  let tSmall = minTime(() => run(small));
  while (tSmall < 2 && n < 1_000_000) {
    n *= 2;
    small = make(n);
    tSmall = minTime(() => run(small));
  }
  const big = make(n * 4);
  const tBig = minTime(() => run(big));
  expect(tBig).toBeLessThan(5_000);
  expect(tBig / tSmall).toBeLessThan(8);
};

describe('trailing quantity regex backtracking', () => {
  const regex = buildTrailingQuantityRegex(defaultRangeSeparators);

  test('fails fast on a long digit run', () => {
    const line = `Beef, cut into ${'1'.repeat(32)} inch cubes`;
    const start = performance.now();
    expect(regex.exec(line)).toBeNull();
    expect(performance.now() - start).toBeLessThan(500);
  });

  test('still matches the quantities it is meant to', () => {
    expect(regex.exec('2 to 3 cups')?.groups).toMatchObject({ qty1: '2', qty2: '3', uom: 'cups' });
    expect(regex.exec('1,234.5 g')?.groups).toMatchObject({ qty2: '1,234.5', uom: 'g' });
    expect(regex.exec('1 1/2 tsp')?.groups).toMatchObject({ qty2: '1 1/2', uom: 'tsp' });
    expect(regex.exec('1_000 ml')?.groups).toMatchObject({ qty2: '1_000', uom: 'ml' });
    expect(regex.exec('1.5e3 g')?.groups).toMatchObject({ qty2: '1.5e3', uom: 'g' });
  });

  /**
   * Unanchored and `$`-terminated, so each start position is tried; these once cost
   * quadratic-to-quartic time (or hit JSC's backtrack cap and silently returned `null`).
   * Large size is ~20k chars; asserted via scaling ratio, not wall time.
   */
  test.each<[string, (n: number) => string, number]>([
    ['whitespace run', n => `salt${' '.repeat(n)}y`, 2_500],
    // Needs `numeric-quantity` >= v3.3.4
    ['whitespace after sign', n => `oz-${' '.repeat(n)}1+`, 5_000],
    ['digit run', n => `x ${'1'.repeat(n)} !`, 5_000],
    ['slash chain', n => `x ${'1/'.repeat(n)}!`, 2_500],
    ['comma chain', n => `x ${'1,'.repeat(n)}!`, 2_500],
    ['underscore chain', n => `x ${'_1'.repeat(n)} !`, 2_500],
    ['dot chain', n => `x ${'1.'.repeat(n)}!`, 2_500],
    ['letter/digit chain', n => `x ${'a1'.repeat(n)} !`, 2_500],
    ['exponent chain', n => `x ${'1e'.repeat(n)}!`, 2_500],
    ['x-prefix chain', n => `${'x1'.repeat(n)} !`, 2_500],
    ['hyphenated unit chain', n => `${'0oz-'.repeat(n)}\tg`, 1_250],
  ])('scales linearly on a %s', (_, make, n) => {
    expectLinear(make, s => regex.exec(s), n);
  });

  test('never yields an empty qty2', () => {
    // `numericRegex` matches empty when unanchored; the unit then swallowed the number
    expect(regex.exec('x 1/1/1/1')?.groups?.qty2).toBe('1/1');
  });

  test('does not split a number between qty2 and the unit', () => {
    expect(regex.exec('Item 12-pack')).toBeNull();
  });
});

/** Same lines as above, but through the leading/trailing quantity scans and unit lookups. */
describe('parse pipeline superlinear inputs', () => {
  test.each<[string, (n: number) => string, number]>([
    ['vulgar run', n => '½'.repeat(n), 2_500],
    ['unmatched sign', n => `1+${'٣'.repeat(n)}cupe`, 2_500],
    ['unslashed gap', n => `٣\t${'٣'.repeat(n)}fl_`, 2_500],
    ['digit gap', n => `0 ${'0'.repeat(n)}+⨯`, 2_500],
    ['spaced digits', n => `${'1 '.repeat(n)}x`, 2_500],
    ['separator run', n => `${'1__'.repeat(n)}x`, 1_250],
    ['decimal gap', n => `1. ${'1'.repeat(n)}x`, 2_500],
    ['astral gap', n => `𝟙 ${'𝟙'.repeat(n)} cups`, 2_500],
    ['slashed unit', n => `2 cups${'/1'.repeat(n)}`, 2_500],
  ])('scales linearly on a %s', (_, make, n) => {
    expectLinear(
      make,
      s => expect(parseIngredient(s, { descriptionMeasurements: true }).length).toBeGreaterThan(0),
      n
    );
  });
});
