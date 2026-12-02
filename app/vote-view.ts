/**
 * What the vote's screen shows, decided from what it knows.
 *
 * The panel (`vote-panel.tsx`) finds things out one at a time: the vote's
 * owner, how many questions, the newest one, the visitor's wallet, its test
 * XLM and whether it voted. The functions here turn what is known into exactly
 * one thing to show, so the checks in `tests/vote-view.test.mjs` hold every
 * combination without a browser, a wallet or a network.
 *
 * The rules it keeps:
 *  - After a question's end nobody sees a vote button.
 *  - A wallet that voted sees what it chose, and no vote buttons.
 *  - A vote costs a very small network fee, so a wallet with no test XLM is
 *    offered free test XLM first, and no vote buttons.
 *  - Only the owner's wallet sees the form that opens a question.
 *  - The contract's own refusals (900 to 916) each have their own words, under
 *    keys written out one by one; anything else reads through `problemWords`.
 *
 * Pure: no network and no clock.
 */

import { formatDate, formatTime } from '../lib/format.js';
import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';
import type { StellarProblem } from '../lib/stellar/network.ts';
import type { VoteQuestion } from '../lib/stellar/vote.ts';

import { problemWords } from './stellar-problems.ts';
import type { BalanceState, WalletState } from './wallet-view.ts';

/** The words for each of the contract's own refusals (`Error` in `lib.rs`), written out one by one. */
export const VOTE_REFUSAL_KEYS: Readonly<Record<number, string>> = Object.freeze({
  900: 'vote.refused.ownerIsContract',
  901: 'vote.refused.questionEmpty',
  902: 'vote.refused.questionTooLong',
  903: 'vote.refused.tooFewChoices',
  904: 'vote.refused.choiceAfterEmpty',
  905: 'vote.refused.choiceTooLong',
  906: 'vote.refused.choiceRepeated',
  907: 'vote.refused.endNotAfterNow',
  908: 'vote.refused.endTooFar',
  909: 'vote.refused.noSuchQuestion',
  910: 'vote.refused.votingEnded',
  911: 'vote.refused.noSuchChoice',
  912: 'vote.refused.alreadyVoted',
  913: 'vote.refused.voterIsContract',
  914: 'vote.refused.tooManyQuestions',
  915: 'vote.refused.countOverflow',
  916: 'vote.refused.textNotPlain',
});

/** A "no" from any call in `lib/stellar/`, with the contract's own number when it refused. */
export type VoteFailure = { readonly reason: StellarProblem; readonly code?: number };

/** The words for a "no": the contract's own words for its numbered refusals, the kit's for everything else. */
export function failureWords(failure: VoteFailure, locale: Locale): string {
  const { reason, code } = failure;
  if (reason === 'call-refused' && code !== undefined && Object.hasOwn(VOTE_REFUSAL_KEYS, code)) {
    return t(VOTE_REFUSAL_KEYS[code], locale);
  }
  return problemWords(reason, locale);
}

/* ------------------------------------------------------------------------ */
/* The result                                                               */
/* ------------------------------------------------------------------------ */

/** The five chart marks a bar can take; a sixth choice takes the first again. */
export type Mark = 1 | 2 | 3 | 4 | 5;

export type TallyRow = {
  readonly number: number;
  readonly choice: string;
  readonly count: number;
  /** A whole percent of all votes, 0 while there are none. */
  readonly percent: number;
  readonly mark: Mark;
};

export type Tally = { readonly rows: readonly TallyRow[]; readonly total: number };

const MARKS: readonly Mark[] = Object.freeze([1, 2, 3, 4, 5]);

/** Each choice with its count, its share of all votes and its bar's mark, and the total. */
export function tally(choices: readonly string[], votes: readonly number[]): Tally {
  const total = votes.reduce((sum, count) => sum + count, 0);
  const rows = choices.map((choice, index) => {
    const count = votes[index] ?? 0;
    return Object.freeze({
      number: index + 1,
      choice,
      count,
      percent: total === 0 ? 0 : Math.round((count * 100) / total),
      mark: MARKS[index % MARKS.length],
    });
  });
  return Object.freeze({ rows: Object.freeze(rows), total });
}

/** "1 vote", "12 votes": the count in words, one key for one and one for any other number. */
export function votesWords(count: number, locale: Locale): string {
  return count === 1 ? t('vote.oneVote', locale) : t('vote.votes', locale, { count: String(count) });
}

/** When voting ends or ended, in the reader's own time: the date and the time of day. */
export function endWords(question: Pick<VoteQuestion, 'endsAt' | 'open'>, locale: Locale): string {
  const end = new Date(Number(question.endsAt) * 1000);
  const values = { date: formatDate(end, locale), time: formatTime(end, locale) };
  return question.open ? t('vote.endsAt', locale, values) : t('vote.endedAt', locale, values);
}

/** The earlier questions to read on a press: newest first, at most ten, never the newest itself. */
export function earlierQuestionIds(count: number): readonly number[] {
  const ids: number[] = [];
  for (let id = count - 1; id >= 1 && ids.length < 10; id -= 1) ids.push(id);
  return Object.freeze(ids);
}

/* ------------------------------------------------------------------------ */
/* Who may do what                                                          */
/* ------------------------------------------------------------------------ */

/** What is known of the connected wallet's vote on the current question. */
export type BallotState =
  | { readonly kind: 'reading' }
  | { readonly kind: 'known'; readonly choice: number | null }
  | { readonly kind: 'problem'; readonly failure: VoteFailure };

/** The part under a question where a vote is given. */
export type VoteArea =
  /** Voting has ended: no vote buttons for anyone; `choice` is this wallet's, when known. */
  | { readonly kind: 'ended'; readonly choice: number | null }
  | { readonly kind: 'checking' }
  | { readonly kind: 'preview' }
  | { readonly kind: 'no-wallet' }
  | { readonly kind: 'connect'; readonly busy: boolean; readonly problem: StellarProblem | null }
  | { readonly kind: 'wrong-network'; readonly address: string; readonly busy: boolean }
  /** Connected; its test XLM or its vote is being read. */
  | { readonly kind: 'reading'; readonly address: string }
  | { readonly kind: 'fund'; readonly address: string }
  | { readonly kind: 'balance-problem'; readonly address: string; readonly reason: StellarProblem }
  | { readonly kind: 'ballot-problem'; readonly address: string; readonly failure: VoteFailure }
  | { readonly kind: 'voted'; readonly address: string; readonly choice: number }
  /** May vote: pick a choice, then press Vote. */
  | { readonly kind: 'pick'; readonly address: string };

/** The wallet part alone, before anything about the question is known. */
function walletArea(wallet: WalletState): VoteArea | null {
  switch (wallet.kind) {
    case 'checking':
      return { kind: 'checking' };
    case 'preview':
      return { kind: 'preview' };
    case 'missing':
      return { kind: 'no-wallet' };
    case 'ready':
      return { kind: 'connect', busy: false, problem: wallet.problem };
    case 'connecting':
      return { kind: 'connect', busy: true, problem: null };
    case 'wrong-network':
      return { kind: 'wrong-network', address: wallet.address, busy: wallet.busy };
    case 'connected':
      return null;
  }
}

/** What shows under `question` for this wallet. */
export function voteArea(input: {
  readonly open: boolean;
  readonly wallet: WalletState;
  readonly balance: BalanceState;
  readonly ballot: BallotState;
}): VoteArea {
  const { open, wallet, balance, ballot } = input;
  const choice = ballot.kind === 'known' ? ballot.choice : null;
  if (!open) return { kind: 'ended', choice: wallet.kind === 'connected' ? choice : null };
  const before = walletArea(wallet);
  if (before !== null || wallet.kind !== 'connected') return before ?? { kind: 'checking' };
  const { address } = wallet;
  if (choice !== null) return { kind: 'voted', address, choice };
  if (balance.kind === 'reading' || ballot.kind === 'reading') return { kind: 'reading', address };
  if (balance.kind === 'problem') return { kind: 'balance-problem', address, reason: balance.reason };
  if (balance.kind === 'not-funded') return { kind: 'fund', address };
  if (ballot.kind === 'problem') return { kind: 'ballot-problem', address, failure: ballot.failure };
  return { kind: 'pick', address };
}

/** Whether the connected wallet is the vote's owner, the only wallet that opens questions. */
export function isOwnerWallet(wallet: WalletState, ownerWallet: string | null): boolean {
  return wallet.kind === 'connected' && ownerWallet !== null && wallet.address === ownerWallet;
}

/** The owner's part: where the form to open a question shows, and whether test XLM is needed first. */
export type OwnerArea =
  | { readonly kind: 'none' }
  | { readonly kind: 'reading' }
  | { readonly kind: 'fund' }
  | { readonly kind: 'balance-problem'; readonly reason: StellarProblem }
  | { readonly kind: 'form' };

export function ownerArea(wallet: WalletState, ownerWallet: string | null, balance: BalanceState): OwnerArea {
  if (!isOwnerWallet(wallet, ownerWallet)) return { kind: 'none' };
  if (balance.kind === 'reading') return { kind: 'reading' };
  if (balance.kind === 'problem') return { kind: 'balance-problem', reason: balance.reason };
  if (balance.kind === 'not-funded') return { kind: 'fund' };
  return { kind: 'form' };
}
