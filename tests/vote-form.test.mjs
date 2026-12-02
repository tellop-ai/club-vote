/**
 * The owner's "open a new question" form, checked against the contract's own
 * limits (`contracts/vote/src/lib.rs`) before anything is signed.
 *
 * Held here: the question is 1 to 200 bytes of UTF-8 text and a choice at most
 * 80, counted in bytes (a `ş` is two), each on, below and above its limit;
 * two to six choices, none repeated, the filled ones first and `""` after them
 * up to six; voting ends at the end of the chosen day in this computer's own
 * time, which must be after now and at most 90 days from now, on, below and
 * above each edge; and every problem has its own words in both languages, read
 * from the real locale files. No network, and the clock is handed in.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

import {
  FIRST_CHOICE_FIELDS,
  MOST_CHOICE_FIELDS,
  canAddChoice,
  canRemoveChoice,
  checkDraft,
  choiceCountWords,
  choiceProblemWords,
  compactChoices,
  endOfDay,
  endProblem,
  endProblemWords,
  isPlainText,
  questionProblemWords,
  utf8Bytes,
} from '../app/vote-form.ts';
import { MESSAGES } from '../lib/i18n/index.js';
import { VOTE_LIMITS } from '../lib/stellar/vote.ts';

const DAY = 24 * 60 * 60;
const NINETY_DAYS = 90 * DAY;

/** A day a week after `nowMs`, written the way the date field hands it over. */
function dayAfter(nowMs, days) {
  const at = new Date(nowMs);
  const day = new Date(at.getFullYear(), at.getMonth(), at.getDate() + days);
  const pad = (number) => String(number).padStart(2, '0');
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

const NOW = new Date(2026, 11, 1, 15, 30).getTime();

function draft(overrides = {}) {
  return { question: 'Where should we go?', choices: ['Sea', 'Mountains'], endDay: dayAfter(NOW, 7), ...overrides };
}

test('the limits are the contract’s own numbers', () => {
  assert.deepEqual({ ...VOTE_LIMITS }, {
    fewestChoices: 2,
    mostChoices: 6,
    questionMostBytes: 200,
    choiceMostBytes: 80,
    longestVoteSeconds: 7_776_000,
  });
  assert.equal(FIRST_CHOICE_FIELDS, 2);
  assert.equal(MOST_CHOICE_FIELDS, 6);
});

test('text is counted in bytes of UTF-8, as the contract counts it', () => {
  assert.equal(utf8Bytes(''), 0);
  assert.equal(utf8Bytes('abc'), 3);
  assert.equal(utf8Bytes('ş'), 2);
  assert.equal(utf8Bytes('€'), 3);
  assert.equal(utf8Bytes('🗳'), 4);
});

test('the question: empty refuses, 1 and 200 bytes pass, 201 refuses, a Turkish letter counting as two', () => {
  const problem = (question) => {
    const checked = checkDraft(draft({ question }), NOW);
    return checked.ok ? null : checked.problems.question;
  };
  assert.equal(problem(''), 'empty');
  assert.equal(problem('   '), 'empty');
  assert.equal(problem('a'), null);
  assert.equal(problem('a'.repeat(199)), null);
  assert.equal(problem('a'.repeat(200)), null);
  assert.equal(problem('a'.repeat(201)), 'too-long');
  assert.equal(problem('ş'.repeat(100)), null);
  assert.equal(problem(`${'ş'.repeat(100)}a`), 'too-long');
  // Spaces around the words are not sent, so they do not count.
  assert.equal(problem(`  ${'a'.repeat(200)}  `), null);
});

test('a choice: 79 and 80 bytes pass, 81 refuses, in bytes', () => {
  const problems = (choice) => {
    const checked = checkDraft(draft({ choices: ['Sea', choice] }), NOW);
    return checked.ok ? null : checked.problems.choices;
  };
  assert.equal(problems('b'.repeat(79)), null);
  assert.equal(problems('b'.repeat(80)), null);
  assert.deepEqual(problems('b'.repeat(81)), [null, 'too-long']);
  assert.equal(problems('ğ'.repeat(40)), null);
  assert.deepEqual(problems(`${'ğ'.repeat(40)}b`), [null, 'too-long']);
});

test('plain text only: a line break, a control character or a hidden one refuses, inside the words too', () => {
  for (const plain of ['Where to?', 'Nereye gidelim, çocuklar?', 'Café au lait', 'İyi mi? 👍', '❤️ Sea', 'a\u00A0b']) {
    assert.equal(isPlainText(plain), true, JSON.stringify(plain));
  }
  const hidden = ['a\nb', 'a\r\nb', 'a\tb', 'a\u0000b', 'a\u007Fb', 'a\u0085b', 'a\u200Bb', 'a\u2060b', 'a\uFEFFb', 'a\u00ADb', 'a\u202Eb', 'a\u2028b', 'a\u3164b', 'a\uD800b', '\u2800', 'a\u2064', 'a\u206Fb', '\u200D', 'a\u200D', '\u200Ca', '\u200D\u200C', '\u200Da', 'a\u200C', 'a\u115Fb', 'a\u1160b', 'a\uFFA0b', '\uFE0F', '\uFE0F\u200D\uFE0F', '\u{E0020}', '\u{E007F}', '\u034F', '\u0301a', '\uFE0F\u200Ca'];
  for (const text of hidden) assert.equal(isPlainText(text), false, JSON.stringify(text));
  // A joiner inside a text, and a subdivision flag's tag characters, are plain: emoji such as a coder or a
  // rainbow flag, Persian and Sinhala words, and the flag of Scotland.
  const joined = ['\u{1F469}\u200D\u{1F4BB} Code night', '\u{1F3F3}\uFE0F\u200D\u{1F308}', '\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645', '\u0DC1\u0DCA\u200D\u0DBB\u0DD3', '\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}'];
  for (const text of joined) assert.equal(isPlainText(text), true, JSON.stringify(text));
  const checked = checkDraft(draft({ question: 'Where\nto?', choices: ['Sea', 'Se\u200Ba', 'Sea\u0000'] }), NOW);
  assert.equal(checked.problems.question, 'not-plain');
  assert.deepEqual(checked.problems.choices, [null, 'not-plain', 'not-plain']);
  // A question of nothing but hidden characters is not plain, never sent as words nobody can read.
  assert.equal(checkDraft(draft({ question: '\u200B\u200B' }), NOW).problems.question, 'not-plain');
  // Spaces and line breaks at the ends are trimmed away, so the contract never sees a space at either end.
  const trimmed = checkDraft(draft({ question: ' \n Where? \n', choices: ['\tSea ', 'Hills\u2028'] }), NOW);
  assert.equal(trimmed.ok, true);
  assert.equal(trimmed.call.question, 'Where?');
  assert.deepEqual(trimmed.call.choices.slice(0, 2), ['Sea', 'Hills']);
});

test('a repeated choice is marked where it repeats, after trimming, and only an exact repeat counts', () => {
  const checked = checkDraft(draft({ choices: ['Sea', ' Sea ', 'sea', 'Hills'] }), NOW);
  assert.equal(checked.ok, false);
  assert.deepEqual(checked.problems.choices, [null, 'repeated', null, null]);
});

test('one or no choice refuses, two and six pass, seven refuses', () => {
  const count = (choices) => {
    const checked = checkDraft(draft({ choices }), NOW);
    return checked.ok ? null : checked.problems.choiceCount;
  };
  assert.equal(count([]), 'too-few');
  assert.equal(count(['Sea', '']), 'too-few');
  assert.equal(count(['Sea', '   ']), 'too-few');
  assert.equal(count(['Sea', 'Hills']), null);
  assert.equal(count(['a', 'b', 'c', 'd', 'e', 'f']), null);
  assert.equal(count(['a', 'b', 'c', 'd', 'e', 'f', 'g']), 'too-many');
});

test('choices reach the contract trimmed, the filled ones first, then empty up to six', () => {
  assert.deepEqual(compactChoices(['Sea', '', ' Hills ', '  ']), ['Sea', 'Hills', '', '', '', '']);
  assert.deepEqual(compactChoices(['', 'a', '', 'b', 'c', '']), ['a', 'b', 'c', '', '', '']);
  assert.deepEqual(compactChoices(['a', 'b', 'c', 'd', 'e', 'f']), ['a', 'b', 'c', 'd', 'e', 'f']);
  const checked = checkDraft(draft({ question: '  Where?  ', choices: ['', 'Sea', ' ', 'Hills'] }), NOW);
  assert.equal(checked.ok, true);
  assert.equal(checked.call.question, 'Where?');
  assert.deepEqual(checked.call.choices, ['Sea', 'Hills', '', '', '', '']);
  assert.equal(typeof checked.call.endsAt, 'bigint');
});

test('a choice field can be added up to six and removed down to two, never past either', () => {
  assert.equal(canAddChoice(5), true);
  assert.equal(canAddChoice(6), false);
  assert.equal(canAddChoice(7), false);
  assert.equal(canRemoveChoice(1), false);
  assert.equal(canRemoveChoice(2), false);
  assert.equal(canRemoveChoice(3), true);
});

test('voting ends at the chosen day’s last second, 23:59:59, in this computer’s own time, and only a real day has an end', () => {
  const end = endOfDay('2026-12-25');
  assert.equal(end, new Date(2026, 11, 26).getTime() / 1000 - 1);
  const at = new Date(end * 1000);
  assert.deepEqual([at.getFullYear(), at.getMonth(), at.getDate(), at.getHours(), at.getMinutes(), at.getSeconds()], [2026, 11, 25, 23, 59, 59]);
  // The last day of a month, of a year and of a leap February end on that day, not the next.
  assert.equal(endOfDay('2026-12-31'), new Date(2027, 0, 1).getTime() / 1000 - 1);
  assert.equal(endOfDay('2028-02-29'), new Date(2028, 2, 1).getTime() / 1000 - 1);
  assert.equal(new Date(endOfDay('2028-02-29') * 1000).getDate(), 29);
  for (const odd of ['', '2026-02-30', '2027-02-29', '2026-13-01', '2026-00-10', '24.12.2026', '2026-1-5', '1969-12-31', 'today']) {
    assert.equal(endOfDay(odd), null, odd);
  }
});

test('in a zone with summer time, a day the clocks change on still ends at its own 23:59:59', () => {
  // Run in a fresh process with its zone fixed, so the check does not depend on this computer's zone.
  const script = [
    `import { endOfDay } from ${JSON.stringify(new URL('../app/vote-form.ts', import.meta.url).href)};`,
    "const days = ['2026-03-07', '2026-03-08', '2026-03-09', '2026-10-31', '2026-11-01', '2026-11-02', '2026-12-25'];",
    'console.log(JSON.stringify(days.map((day) => new Date(endOfDay(day) * 1000).toISOString())));',
  ].join('\n');
  const answer = spawnSync(process.execPath, ['--input-type=module', '--no-warnings', '-e', script], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', TZ: 'America/New_York' },
  });
  assert.equal(answer.status, 0, answer.stderr);
  assert.deepEqual(JSON.parse(answer.stdout), [
    '2026-03-08T04:59:59.000Z', // a winter day: 23:59:59 at UTC-5
    '2026-03-09T03:59:59.000Z', // clocks go forward that morning: the day has 23 hours, and ends at UTC-4
    '2026-03-10T03:59:59.000Z',
    '2026-11-01T03:59:59.000Z',
    '2026-11-02T04:59:59.000Z', // clocks go back that morning: the day has 25 hours, and ends at UTC-5
    '2026-11-03T04:59:59.000Z',
    '2026-12-26T04:59:59.000Z',
  ]);
});

test('the end must be after now and at most 90 days away: on, below and above each edge', () => {
  const nowMs = Date.UTC(2026, 11, 1, 12, 0, 0, 400);
  const now = Math.floor(nowMs / 1000);
  assert.equal(endProblem(null, nowMs), 'missing');
  assert.equal(endProblem(now - 1, nowMs), 'past');
  assert.equal(endProblem(now, nowMs), 'past');
  assert.equal(endProblem(now + 1, nowMs), null);
  assert.equal(endProblem(now + NINETY_DAYS - 1, nowMs), null);
  assert.equal(endProblem(now + NINETY_DAYS, nowMs), null);
  assert.equal(endProblem(now + NINETY_DAYS + 1, nowMs), 'too-far');
});

test('a chosen day: yesterday refuses, today passes, the day whose end is 90 days away passes, the next refuses', () => {
  const endDay = (day) => {
    const checked = checkDraft(draft({ endDay: day }), NOW);
    return checked.ok ? null : checked.problems.endDay;
  };
  assert.equal(endDay(null), 'missing');
  assert.equal(endDay('not a day'), 'missing');
  assert.equal(endDay(dayAfter(NOW, -1)), 'past');
  assert.equal(endDay(dayAfter(NOW, 0)), null);
  // The latest day whose end is at most 90 days from now, and the one after it.
  let last = 0;
  while (endOfDay(dayAfter(NOW, last + 1)) - Math.floor(NOW / 1000) <= NINETY_DAYS) last += 1;
  assert.ok(last >= 88 && last <= 90, String(last));
  assert.equal(endDay(dayAfter(NOW, last)), null);
  assert.equal(endDay(dayAfter(NOW, last + 1)), 'too-far');
  // Today can be chosen until its last second begins; from then on, today has ended.
  const justBefore = new Date(2026, 11, 1, 23, 59, 58, 999).getTime();
  assert.equal(checkDraft(draft({ endDay: '2026-12-01' }), justBefore).ok, true);
  const lastSecond = new Date(2026, 11, 1, 23, 59, 59, 0).getTime();
  assert.equal(checkDraft(draft({ endDay: '2026-12-01' }), lastSecond).problems.endDay, 'past');
  const midnight = new Date(2026, 11, 2, 0, 0, 0).getTime();
  assert.equal(checkDraft(draft({ endDay: '2026-12-01' }), midnight).problems.endDay, 'past');
});

test('every problem is reported beside its own field at once, and nothing becomes a call', () => {
  const checked = checkDraft({ question: '', choices: ['Sea', 'Sea', 'b'.repeat(81)], endDay: null }, NOW);
  assert.deepEqual(checked, {
    ok: false,
    problems: { question: 'empty', choices: [null, 'repeated', 'too-long'], choiceCount: null, endDay: 'missing' },
  });
});

test('every form problem has its own words in English and Turkish, translated', () => {
  const words = [];
  for (const locale of ['en', 'tr']) {
    const said = [
      questionProblemWords('empty', locale),
      questionProblemWords('too-long', locale),
      questionProblemWords('not-plain', locale),
      choiceProblemWords('too-long', locale),
      choiceProblemWords('not-plain', locale),
      choiceProblemWords('repeated', locale),
      choiceCountWords('too-few', locale),
      choiceCountWords('too-many', locale),
      endProblemWords('missing', locale),
      endProblemWords('past', locale),
      endProblemWords('too-far', locale),
    ];
    for (const sentence of said) {
      assert.ok(sentence.trim().length > 0 && !sentence.startsWith('vote.'), `${locale}: ${sentence}`);
      assert.ok(Object.values(MESSAGES[locale]).includes(sentence));
    }
    assert.equal(new Set(said).size, said.length, `${locale} repeats words for two problems`);
    words.push(said);
  }
  words[0].forEach((english, index) => assert.notEqual(words[1][index], english));
});
