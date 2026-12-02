/**
 * The owner's "open a new question" form, checked before anything is signed.
 *
 * The contract (`contracts/vote/src/lib.rs`) refuses a question it cannot take,
 * but only after the owner has been asked to approve it in Varial. So the page
 * checks the same limits first, with the same counting:
 *  - the question: 1 to 200 bytes of UTF-8 text (a letter such as `ş` is two);
 *  - two to six choices, each at most 80 bytes, none repeated, and the unused
 *    ones `""` at the end ({@link compactChoices});
 *  - plain text only, the same as the contract's own check (refusal 916) and
 *    a little stricter: the page refuses every format character except the two
 *    joiners inside a text and the tag characters, and a text that starts with
 *    a character that shows nothing by itself, where the contract refuses only
 *    its own list ({@link isPlainText});
 *  - the last day of voting: voting ends at the last second of that day in the
 *    owner's own time ({@link endOfDay}), which must be after now and at most
 *    90 days from now ({@link endProblem}).
 *
 * Words are trimmed first: a choice of only spaces is an empty field. Pure: the
 * clock is handed in, nothing is asked of the network.
 */

import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';
import { VOTE_LIMITS } from '../lib/stellar/vote.ts';
import type { OpenQuestionCall } from '../lib/stellar/vote.ts';

/** How many choice fields the form starts with, and the most it offers. */
export const FIRST_CHOICE_FIELDS = VOTE_LIMITS.fewestChoices;
export const MOST_CHOICE_FIELDS = VOTE_LIMITS.mostChoices;

const encoder = new TextEncoder();

/**
 * A character a person cannot see or that breaks a line: control characters,
 * format characters such as the zero-width space, the soft hyphen and the
 * marks that turn text around, the line and paragraph separators, the blank
 * Hangul fillers and the braille blank, and half a character pair. The
 * contract refuses the same and a little less (it reads only its own list of
 * format characters). Two format characters are allowed: the zero-width
 * joiner and non-joiner, which emoji such as a coder or a rainbow flag and
 * Persian and Sinhala words need, but never at either end; and the tag
 * characters that a subdivision flag (Scotland, Wales) is made of.
 */
const NOT_PLAIN = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u115F\u1160\u3164\uFFA0\u2800]|(?![\u200C\u200D\u{E0020}-\u{E007F}])\p{Cf}/u;

/** A joiner at either end: it joins nothing there. */
const JOINER_AT_AN_END = /^[\u200C\u200D]|[\u200C\u200D]$/u;

/**
 * A first character that shows nothing by itself: a combining mark (an emoji's
 * variation selector, a combining grapheme joiner, an accent with no letter)
 * or a tag character. A pasted text made only of such characters would be a
 * choice with no words.
 */
const SHOWS_NOTHING_FIRST = /^[\p{M}\u{E0020}-\u{E007F}]/u;

/** Whether `text`, already trimmed, is plain text the contract takes and a reader sees whole. */
export function isPlainText(text: string): boolean {
  return !NOT_PLAIN.test(text) && !JOINER_AT_AN_END.test(text) && !SHOWS_NOTHING_FIRST.test(text);
}

/** The length of `text` as the contract counts it: bytes of UTF-8. */
export function utf8Bytes(text: string): number {
  return encoder.encode(text).length;
}

/** Whether one more choice field may be added to `fields` fields. */
export function canAddChoice(fields: number): boolean {
  return fields < MOST_CHOICE_FIELDS;
}

/** Whether a choice field may be removed from `fields` fields: never below two. */
export function canRemoveChoice(fields: number): boolean {
  return fields > FIRST_CHOICE_FIELDS;
}

/** The choices as the contract takes them: trimmed, the filled ones first in order, then `""` up to six. */
export function compactChoices(fields: readonly string[]): readonly string[] {
  const filled = fields.map((field) => field.trim()).filter((field) => field !== '');
  const padded = [...filled];
  while (padded.length < MOST_CHOICE_FIELDS) padded.push('');
  return Object.freeze(padded);
}

const CIVIL_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * The end of the day `isoDay` (`YYYY-MM-DD`) in this computer's own time: its
 * last second, 23:59:59, one second before the next day's midnight, in seconds
 * since 1970, so the page reads "Dec 25 at 11:59 PM" for a last day of Dec 25.
 * The contract refuses a vote at this second or later. `null` for anything that
 * is not a real day. Built from the calendar, never by adding 24 hours, so a day
 * the clocks change on (23 or 25 hours long) still ends at its own last second.
 */
export function endOfDay(isoDay: string): number | null {
  const match = CIVIL_DAY.exec(isoDay);
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const start = new Date(year, month, day);
  if (year < 1970 || start.getFullYear() !== year || start.getMonth() !== month || start.getDate() !== day) return null;
  const nextMidnight = new Date(year, month, day + 1).getTime();
  return Number.isFinite(nextMidnight) ? Math.floor(nextMidnight / 1000) - 1 : null;
}

export type EndProblem = 'missing' | 'past' | 'too-far';

/**
 * Why voting cannot end at `endsAt` (seconds) when it is `nowMs` now, or `null`
 * when it can: after now, and at most 90 days from now, exactly as the contract
 * counts (`ends_at <= now` and `ends_at - now > 90 days` refuse).
 */
export function endProblem(endsAt: number | null, nowMs: number): EndProblem | null {
  if (endsAt === null) return 'missing';
  const now = Math.floor(nowMs / 1000);
  if (endsAt <= now) return 'past';
  if (endsAt - now > VOTE_LIMITS.longestVoteSeconds) return 'too-far';
  return null;
}

export type QuestionProblem = 'empty' | 'too-long' | 'not-plain';
export type ChoiceProblem = 'too-long' | 'not-plain' | 'repeated';
export type ChoiceCountProblem = 'too-few' | 'too-many';

/** What the owner typed. */
export type QuestionDraft = {
  readonly question: string;
  /** Every choice field, in order, as typed. */
  readonly choices: readonly string[];
  /** The last day of voting, `YYYY-MM-DD`, or `null` before one is chosen. */
  readonly endDay: string | null;
};

export type DraftProblems = {
  readonly question: QuestionProblem | null;
  /** One for each choice field, in the same order. */
  readonly choices: readonly (ChoiceProblem | null)[];
  readonly choiceCount: ChoiceCountProblem | null;
  readonly endDay: EndProblem | null;
};

export type DraftCheck =
  | { readonly ok: true; readonly call: OpenQuestionCall }
  | { readonly ok: false; readonly problems: DraftProblems };

/** The draft as the contract's call, or every problem in it, each beside its own field. */
export function checkDraft(draft: QuestionDraft, nowMs: number): DraftCheck {
  const question = draft.question.trim();
  const questionProblem: QuestionProblem | null =
    question === ''
      ? 'empty'
      : utf8Bytes(question) > VOTE_LIMITS.questionMostBytes
        ? 'too-long'
        : isPlainText(question)
          ? null
          : 'not-plain';

  const seen = new Set<string>();
  const choiceProblems = draft.choices.map((field): ChoiceProblem | null => {
    const choice = field.trim();
    if (choice === '') return null;
    if (utf8Bytes(choice) > VOTE_LIMITS.choiceMostBytes) return 'too-long';
    if (!isPlainText(choice)) return 'not-plain';
    if (seen.has(choice)) return 'repeated';
    seen.add(choice);
    return null;
  });
  const filled = draft.choices.filter((field) => field.trim() !== '').length;
  const choiceCount: ChoiceCountProblem | null =
    filled < VOTE_LIMITS.fewestChoices ? 'too-few' : filled > VOTE_LIMITS.mostChoices ? 'too-many' : null;

  const endsAt = draft.endDay === null ? null : endOfDay(draft.endDay);
  const endDay = endProblem(endsAt, nowMs);

  if (questionProblem !== null || choiceCount !== null || endDay !== null || choiceProblems.some((problem) => problem !== null)) {
    return { ok: false, problems: { question: questionProblem, choices: choiceProblems, choiceCount, endDay } };
  }
  return { ok: true, call: { question, endsAt: BigInt(endsAt as number), choices: compactChoices(draft.choices) } };
}

/* ------------------------------------------------------------------------ */
/* Words                                                                    */
/* ------------------------------------------------------------------------ */

/** The words for each problem, by keys written out one by one. */
export function questionProblemWords(problem: QuestionProblem, locale: Locale): string {
  if (problem === 'empty') return t('vote.form.questionEmpty', locale);
  return problem === 'too-long' ? t('vote.form.questionTooLong', locale) : t('vote.form.questionNotPlain', locale);
}

export function choiceProblemWords(problem: ChoiceProblem, locale: Locale): string {
  if (problem === 'too-long') return t('vote.form.choiceTooLong', locale);
  return problem === 'not-plain' ? t('vote.form.choiceNotPlain', locale) : t('vote.form.choiceRepeated', locale);
}

export function choiceCountWords(problem: ChoiceCountProblem, locale: Locale): string {
  return problem === 'too-few' ? t('vote.form.tooFewChoices', locale) : t('vote.form.tooManyChoices', locale);
}

export function endProblemWords(problem: EndProblem, locale: Locale): string {
  switch (problem) {
    case 'missing':
      return t('vote.form.endMissing', locale);
    case 'past':
      return t('vote.form.endPast', locale);
    case 'too-far':
      return t('vote.form.endTooFar', locale);
  }
}
