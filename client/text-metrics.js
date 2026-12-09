// text-metrics.js — how typed text is compared against the reference.
//
// Two independent decisions live here, both driven by config:
//
//   markingMode  what the typist sees   (positional | character | word)
//   errorMetric  what the stats report  (positional | character | word)
//
// They are deliberately separate. Positional comparison is cheap and is what
// the simulator has always done, but it cannot express a skipped or an added
// character: dropping one character shifts every position after it, so a single
// slip marks the rest of the passage wrong and inflates both error counts by
// hundreds. Aligning the two strings instead costs one error for one slip,
// which is what the text-entry literature's error rates assume — but as a live
// display it can also reinterpret text behind the cursor, which word alignment
// avoids by resynchronising at every word and separator boundary.
//
// Everything in this module is pure: no DOM, and the one cache it keeps (see
// countUnfixedErrors) never changes an answer, only how often it is computed.

export const MARKING_MODES = ['positional', 'character', 'word'];
export const ERROR_METRICS = ['positional', 'character', 'word'];

// Op kinds produced by every marking mode:
//   match     typed correctly
//   substitute wrong character in the right place
//   missing   a reference character the typist never typed
//   extra     a typed character with no counterpart in the reference
//   pending   not reached yet
// `missing` and `extra` only ever appear in the alignment modes.
const COUNTS_AS_ERROR = { substitute: true, missing: true, extra: true };

// How far out of step with the reference the alignment looks first. Searching
// only near the diagonal keeps the cost linear in the passage length, which
// matters because alignment runs on every keystroke. It is a starting point,
// not a limit: a skipped or repeated line drifts further than this, and the
// alignment widens until its answer is exact (see alignToPrefix).
const INITIAL_BAND = 64;

export function normalizeMarkingMode(value) {
  return MARKING_MODES.includes(value) ? value : 'positional';
}

export function normalizeErrorMetric(value) {
  return ERROR_METRICS.includes(value) ? value : 'positional';
}

// Levenshtein distance between two strings or two arrays of strings; the only
// requirements are indexing, `length` and strict equality.
export function editDistance(a, b) {
  let prev = new Array(b.length + 1);
  let cur = new Array(b.length + 1);

  for (let j = 0; j <= b.length; j++) prev[j] = j;

  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    const swap = prev;
    prev = cur;
    cur = swap;
  }

  return prev[b.length];
}

// Align `typed` against the best-matching PREFIX of `reference`, so the part
// not reached yet stays pending instead of counting as skipped.
//
// The search starts in a narrow band around the diagonal and doubles it until
// the answer is provably the true optimum. That proof is cheap: every step off
// the diagonal is an insertion or a deletion and costs 1, so any alignment that
// strays more than `band` cells from it costs more than `band`. A banded result
// costing no more than `band` therefore cannot be beaten outside the band.
// Ordinary typing settles in the first band; skipping a line of the passage, or
// typing one twice, takes a wider one, where a fixed band used to align every
// later character against the wrong text and report hundreds of errors.
function alignToPrefix(typed, reference) {
  const limit = Math.max(typed.length, reference.length);
  for (let band = INITIAL_BAND; ; band *= 2) {
    const result = alignWithinBand(typed, reference, band);
    if ((result && result.cost <= band) || band >= limit) return result;
  }
}

// One pass of alignToPrefix, restricted to cells within `band` of the diagonal.
// Returns null when no end cell is in reach (the typed text is more than `band`
// longer than the whole reference).
function alignWithinBand(typed, reference, band) {
  const n = typed.length;
  const m = reference.length;

  // Only cells within the band are reachable, so each row stores just that
  // window. Storing full rows would allocate the whole n×m matrix on every
  // keystroke, which on a passage of any length is megabytes.
  const width = Math.min(2 * band + 1, m + 1);
  const INF = 0x3fffffff;
  const cells = new Int32Array((n + 1) * width).fill(INF);

  const lo = (i) => Math.max(0, i - band);
  const hi = (i) => Math.min(m, i + band);
  const at = (i, j) => (j < lo(i) || j > hi(i) ? INF : cells[i * width + (j - lo(i))]);
  const put = (i, j, v) => { cells[i * width + (j - lo(i))] = v; };

  for (let j = lo(0); j <= hi(0); j++) put(0, j, j);

  for (let i = 1; i <= n; i++) {
    for (let j = lo(i); j <= hi(i); j++) {
      if (j === 0) {
        put(i, 0, i);
        continue;
      }
      const sub = at(i - 1, j - 1) + (typed[i - 1] === reference[j - 1] ? 0 : 1);
      const del = at(i - 1, j) + 1;      // typed character absent from the reference
      const ins = at(i, j - 1) + 1;      // reference character never typed
      put(i, j, Math.min(sub, del, ins));
    }
  }

  // Where in the reference did this typing get to? Prefer consuming more of it
  // when two stopping points cost the same.
  let best = -1;
  for (let j = lo(n); j <= hi(n); j++) {
    if (best < 0 || at(n, j) <= at(n, best)) best = j;
  }
  if (best < 0) return null;
  const cost = at(n, best);

  const ops = [];
  let i = n;
  let j = best;
  while (i > 0 || j > 0) {
    const here = at(i, j);
    if (i > 0 && j > 0 && here === at(i - 1, j - 1) + (typed[i - 1] === reference[j - 1] ? 0 : 1)) {
      ops.push({ op: typed[i - 1] === reference[j - 1] ? 'match' : 'substitute', char: reference[j - 1] });
      i--;
      j--;
    } else if (i > 0 && here === at(i - 1, j) + 1) {
      ops.push({ op: 'extra', char: typed[i - 1] });
      i--;
    } else if (j > 0) {
      ops.push({ op: 'missing', char: reference[j - 1] });
      j--;
    } else {
      ops.push({ op: 'extra', char: typed[i - 1] });
      i--;
    }
  }
  ops.reverse();

  return { ops, consumed: best, cost };
}

function markPositional(typed, reference) {
  const ops = [];

  for (let i = 0; i < reference.length; i++) {
    if (i >= typed.length) ops.push({ op: 'pending', char: reference[i] });
    else ops.push({ op: typed[i] === reference[i] ? 'match' : 'substitute', char: reference[i] });
  }
  // Anything typed past the end of the reference has nowhere to sit.
  for (let i = reference.length; i < typed.length; i++) {
    ops.push({ op: 'extra', char: typed[i] });
  }

  return ops;
}

function markCharacter(typed, reference) {
  const { ops, consumed } = alignToPrefix(typed, reference);

  for (let i = consumed; i < reference.length; i++) {
    ops.push({ op: 'pending', char: reference[i] });
  }

  return ops;
}

// Runs of word characters, and runs of everything else — spaces and
// punctuation alike — kept in order so the reference can be rebuilt from them.
// Cutting only on whitespace would glue "check-first" into a single token and
// leave it to pair against "check"; splitting the separators out instead lets
// the dash pair with the space it was typed in place of, which costs one
// substitution rather than a word's worth of extras.
function tokenize(text) {
  return text.length ? text.match(/[\p{L}\p{N}_]+|[^\p{L}\p{N}_]+/gu) : [];
}

// A word never pairs with a separator, so the two cannot swap roles.
const isSeparator = (token) => !/[\p{L}\p{N}_]/u.test(token);

// Pair up two token streams. Pairing token k with token k would only work while
// both streams agree on where the spaces are: type "checkfirst;" instead of
// "check first;" and every later word is compared against the wrong one, which
// is the character-level cascade all over again, one level up. Aligning the
// streams keeps a separator slip local, like any other slip.
function alignTokens(typedTokens, refTokens) {
  const n = typedTokens.length;
  const m = refTokens.length;
  const INF = 0x3fffffff;
  const width = m + 1;
  const cost = new Int32Array((n + 1) * width);

  // Classify each token once; the table below visits every pair, and a regex
  // per visit was most of the time spent on each keystroke in a long passage.
  const typedSep = typedTokens.map(isSeparator);
  const refSep = refTokens.map(isSeparator);

  for (let i = 0; i <= n; i++) cost[i * width] = i;
  for (let j = 0; j <= m; j++) cost[j] = j;

  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const t = typedTokens[i - 1];
      const r = refTokens[j - 1];
      const substitute = typedSep[i - 1] === refSep[j - 1]
        ? cost[(i - 1) * width + (j - 1)] + (t === r ? 0 : 1)
        : INF;
      cost[i * width + j] = Math.min(
        substitute,
        cost[(i - 1) * width + j] + 1,   // token typed that the reference lacks
        cost[i * width + (j - 1)] + 1    // reference token never typed
      );
    }
  }

  // Stop at the reference token the typing actually reached. Charging for the
  // untyped remainder would make it cheaper to pair the last typed token with
  // the last reference token and call everything in between skipped.
  let best = 0;
  for (let j = 0; j <= m; j++) {
    if (cost[n * width + j] <= cost[n * width + best]) best = j;
  }

  const pairs = [];
  let i = n;
  let j = best;
  while (i > 0 || j > 0) {
    const t = i > 0 ? typedTokens[i - 1] : null;
    const r = j > 0 ? refTokens[j - 1] : null;
    const pairable = t !== null && r !== null && typedSep[i - 1] === refSep[j - 1];

    if (pairable && cost[i * width + j] === cost[(i - 1) * width + (j - 1)] + (t === r ? 0 : 1)) {
      pairs.push({ typed: t, ref: r });
      i--;
      j--;
    } else if (t !== null && cost[i * width + j] === cost[(i - 1) * width + j] + 1) {
      pairs.push({ typed: t, ref: null });
      i--;
    } else if (r !== null) {
      pairs.push({ typed: null, ref: r });
      j--;
    } else {
      pairs.push({ typed: t, ref: null });
      i--;
    }
  }
  pairs.reverse();

  return { pairs, consumed: best };
}

function markWord(typed, reference) {
  const refTokens = tokenize(reference);
  const { pairs, consumed } = alignTokens(tokenize(typed), refTokens);
  const ops = [];

  // The typing has moved past a reference token only once a later WORD has
  // been typed. A separator on its own doesn't count: a space or period slipped
  // into the passage's last word would otherwise mark the rest of that word
  // skipped, leave nothing pending, and end the task there, mid-word, with no
  // way back. Until a later word arrives, what is left of the word stays pending.
  let lastReached = -1;
  for (let p = 0; p < pairs.length; p++) {
    if (pairs[p].typed !== null && !isSeparator(pairs[p].typed)) lastReached = p;
  }

  for (let p = 0; p < pairs.length; p++) {
    const { typed: typedToken, ref: refToken } = pairs[p];

    if (refToken === null) {
      for (let i = 0; i < typedToken.length; i++) ops.push({ op: 'extra', char: typedToken[i] });
      continue;
    }

    if (typedToken === null) {
      const op = p > lastReached ? 'pending' : 'missing';
      for (let i = 0; i < refToken.length; i++) ops.push({ op, char: refToken[i] });
      continue;
    }

    // Characters are aligned within the pair, not compared by position: a
    // letter dropped from the middle of a word should cost that one letter
    // rather than reddening everything after it. The alignment cannot escape
    // the token, which is what keeps a slip contained to its word.
    const inner = alignToPrefix(typedToken, refToken);
    for (let i = 0; i < inner.ops.length; i++) ops.push(inner.ops[i]);

    // The token being typed right now is unfinished, not wrong — and so is any
    // token after it that only separators have reached so far.
    const unfinished = p >= lastReached;
    for (let i = inner.consumed; i < refToken.length; i++) {
      ops.push({ op: unfinished ? 'pending' : 'missing', char: refToken[i] });
    }
  }

  // Whatever the typing has not got to yet.
  for (let k = consumed; k < refTokens.length; k++) {
    for (let i = 0; i < refTokens[k].length; i++) {
      ops.push({ op: 'pending', char: refTokens[k][i] });
    }
  }

  return ops;
}

// Compare `typed` against `reference` and return the ops the renderer draws.
export function markText(mode, typed, reference) {
  if (!reference) return [];

  switch (normalizeMarkingMode(mode)) {
    case 'character': return markCharacter(typed, reference);
    case 'word': return markWord(typed, reference);
    default: return markPositional(typed, reference);
  }
}

// Whether the marks leave nothing still to type — the end of the passage as the
// typist sees it. Positionally that is just having typed as many characters as
// the passage has. Under alignment a skipped character is marked `missing`, not
// pending, so reaching the last character finishes the passage whatever was
// skipped on the way. Counting keystrokes instead left a passage with one
// skipped character impossible to finish: the display showed it done, one
// mistake marked, and nothing happened.
export function nothingLeftToType(ops) {
  for (let i = 0; i < ops.length; i++) {
    if (ops[i].op === 'pending') return false;
  }
  return true;
}

// How long the typed text may grow. Positionally, never past the passage. Under
// alignment every extra character pushes the end of the passage one keystroke
// further out, so the cap has to leave room for all the extras a real attempt
// can contain, or it refuses keystrokes while part of the passage is still to
// type and the task can never finish. A quarter of the passage covers several
// lines typed twice over; the cap exists only so a held key can't grow the text
// (and the alignment's work) without bound.
export function maxTypedLength(mode, referenceLength) {
  if (normalizeMarkingMode(mode) === 'positional') return referenceLength;
  return referenceLength + Math.max(INITIAL_BAND, Math.ceil(referenceLength / 4));
}

export function countMarkedErrors(ops) {
  let errors = 0;
  for (let i = 0; i < ops.length; i++) {
    if (COUNTS_AS_ERROR[ops[i].op]) errors++;
  }
  return errors;
}

// Recent countUnfixedErrors answers, newest first.
const unfixedCache = [];

// Errors still present in `typed`, under the configured metric. Every metric
// counts in characters, so a task's thresholds keep their meaning when the
// metric changes. Characters not yet reached never count, matching the
// long-standing behaviour where untyped positions are pending, not wrong.
export function countUnfixedErrors(metric, typed, reference) {
  if (!reference || !typed) return 0;

  const kind = normalizeErrorMetric(metric);
  // The same count is asked for repeatedly: each keystroke needs it for the
  // text before and after (countNewErrors), the live stats ask again, and they
  // refresh every 100 ms whether or not anything changed. Under the alignment
  // metrics each answer is an alignment of the whole passage, so remember the
  // last few; the count before a keystroke is the count after the previous one.
  for (let k = 0; k < unfixedCache.length; k++) {
    const hit = unfixedCache[k];
    if (hit.kind === kind && hit.typed === typed && hit.reference === reference) return hit.count;
  }

  const count = countMarkedErrors(markText(kind, typed, reference));
  unfixedCache.unshift({ kind, typed, reference, count });
  if (unfixedCache.length > 4) unfixedCache.pop();
  return count;
}

// How many of the characters just entered were mistakes, under the configured
// metric. `before` and `after` are the field's value either side of one input
// event, which is how the simulator accrues "Total Errors Made".
export function countNewErrors(metric, before, after, reference) {
  if (normalizeErrorMetric(metric) === 'positional') {
    // The characters this event actually introduced are what is left of `after`
    // once the prefix and suffix it still shares with `before` are trimmed —
    // the same diff handleInput uses. Keying off the length instead would miss
    // a same-length edit: selecting a correct character and typing a wrong one
    // over it is a mistake, and one the typist is charged a keystroke for.
    let start = 0;
    const shared = Math.min(before.length, after.length);
    while (start < shared && before[start] === after[start]) start++;

    let endBefore = before.length;
    let endAfter = after.length;
    while (endAfter > start && endBefore > start && before[endBefore - 1] === after[endAfter - 1]) {
      endBefore--;
      endAfter--;
    }

    let errors = 0;
    for (let i = start; i < endAfter; i++) {
      // Past the end of the reference there is nothing to be right about, which
      // is how markPositional treats it too.
      if (i >= reference.length || after[i] !== reference[i]) errors++;
    }
    return errors;
  }

  if (after === before) return 0;

  // Under an alignment metric, typing on past an earlier slip adds no further
  // errors — only the slip itself counts, however late it is noticed.
  const grew = countUnfixedErrors(metric, after, reference) - countUnfixedErrors(metric, before, reference);
  return Math.max(0, grew);
}
