/**
 * What the vote's screen shows, checked without a browser, a wallet or a
 * network (`app/vote-view.ts`), and the vote's words in the real locale files.
 *
 * Held here: after a question's end nobody gets vote buttons; a wallet that
 * voted sees its choice and no buttons; a wallet with no test XLM is offered
 * test XLM first; inside Tellop's preview only the hint shows; only the owner's
 * wallet gets the form; the earlier questions are newest first, at most ten;
 * each bar's share and mark; every one of the contract's refusals (900 to 915)
 * has its own words in both languages; and no vote word names machinery or
 * claims the contract was checked.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { formatDate, formatTime } from '../lib/format.js';
import { MESSAGES, t } from '../lib/i18n/index.js';
import { problemWords } from '../app/stellar-problems.ts';
import {
  VOTE_REFUSAL_KEYS,
  earlierQuestionIds,
  endWords,
  failureWords,
  isOwnerWallet,
  ownerArea,
  tally,
  voteArea,
  votesWords,
} from '../app/vote-view.ts';

const ME = 'GDQERENWDDSQZS7R7WKHZI3BSOYMV3FSWR7TFUYFTKQ447PIX6NREOJM';
const OTHER = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';

const connected = { kind: 'connected', address: ME };
const funded = { kind: 'funded', testMoney: '100' };
const notVoted = { kind: 'known', choice: null };

/* ------------------------------------------------------------------------ */
/* Who may do what                                                          */
/* ------------------------------------------------------------------------ */

test('after the end nobody gets a vote button, whatever the wallet', () => {
  for (const wallet of [{ kind: 'checking' }, { kind: 'preview' }, { kind: 'missing' }, { kind: 'ready', problem: null }, connected]) {
    for (const balance of [funded, { kind: 'not-funded' }, { kind: 'reading' }]) {
      const area = voteArea({ open: false, wallet, balance, ballot: notVoted });
      assert.equal(area.kind, 'ended', `${wallet.kind} ${balance.kind}`);
    }
  }
  // A wallet that voted still sees what it chose.
  assert.deepEqual(voteArea({ open: false, wallet: connected, balance: funded, ballot: { kind: 'known', choice: 2 } }), { kind: 'ended', choice: 2 });
  // Another page's last answer is never shown for a wallet not connected.
  assert.deepEqual(voteArea({ open: false, wallet: { kind: 'missing' }, balance: funded, ballot: { kind: 'known', choice: 2 } }), { kind: 'ended', choice: null });
});

test('while open: a connected wallet with test XLM that has not voted may pick and vote', () => {
  assert.deepEqual(voteArea({ open: true, wallet: connected, balance: funded, ballot: notVoted }), { kind: 'pick', address: ME });
});

test('a wallet that voted sees its choice and no vote buttons, even with no test XLM left', () => {
  for (const balance of [funded, { kind: 'not-funded' }, { kind: 'reading' }]) {
    assert.deepEqual(voteArea({ open: true, wallet: connected, balance, ballot: { kind: 'known', choice: 3 } }), { kind: 'voted', address: ME, choice: 3 });
  }
});

test('a wallet with no test XLM is offered test XLM first, never the vote buttons', () => {
  assert.deepEqual(voteArea({ open: true, wallet: connected, balance: { kind: 'not-funded' }, ballot: notVoted }), { kind: 'fund', address: ME });
});

test('while its test XLM or its vote is read, or either cannot be, no vote button shows', () => {
  assert.equal(voteArea({ open: true, wallet: connected, balance: { kind: 'reading' }, ballot: notVoted }).kind, 'reading');
  assert.equal(voteArea({ open: true, wallet: connected, balance: funded, ballot: { kind: 'reading' } }).kind, 'reading');
  assert.deepEqual(voteArea({ open: true, wallet: connected, balance: { kind: 'problem', reason: 'busy' }, ballot: notVoted }), {
    kind: 'balance-problem',
    address: ME,
    reason: 'busy',
  });
  const failure = { reason: 'call-refused', code: 909 };
  assert.deepEqual(voteArea({ open: true, wallet: connected, balance: funded, ballot: { kind: 'problem', failure } }), {
    kind: 'ballot-problem',
    address: ME,
    failure,
  });
});

test('before a wallet is connected: the preview gets its hint, a browser without Varial words, others a connect step', () => {
  const area = (wallet) => voteArea({ open: true, wallet, balance: funded, ballot: notVoted });
  assert.deepEqual(area({ kind: 'checking' }), { kind: 'checking' });
  assert.deepEqual(area({ kind: 'preview' }), { kind: 'preview' });
  assert.deepEqual(area({ kind: 'missing' }), { kind: 'no-wallet' });
  assert.deepEqual(area({ kind: 'ready', problem: 'declined' }), { kind: 'connect', busy: false, problem: 'declined' });
  assert.deepEqual(area({ kind: 'connecting' }), { kind: 'connect', busy: true, problem: null });
  assert.deepEqual(area({ kind: 'wrong-network', address: ME, busy: false }), { kind: 'wrong-network', address: ME, busy: false });
});

test('only the owner’s connected wallet gets the form, and only once it has test XLM', () => {
  assert.equal(isOwnerWallet(connected, ME), true);
  assert.equal(isOwnerWallet(connected, OTHER), false);
  assert.equal(isOwnerWallet(connected, null), false);
  assert.equal(isOwnerWallet({ kind: 'wrong-network', address: ME, busy: false }, ME), false);
  assert.equal(isOwnerWallet({ kind: 'preview' }, ME), false);
  assert.deepEqual(ownerArea(connected, ME, funded), { kind: 'form' });
  assert.deepEqual(ownerArea(connected, OTHER, funded), { kind: 'none' });
  assert.deepEqual(ownerArea(connected, ME, { kind: 'not-funded' }), { kind: 'fund' });
  assert.deepEqual(ownerArea(connected, ME, { kind: 'reading' }), { kind: 'reading' });
  assert.deepEqual(ownerArea(connected, ME, { kind: 'problem', reason: 'unreachable' }), { kind: 'balance-problem', reason: 'unreachable' });
});

test('the earlier questions are newest first, at most ten, never the current one', () => {
  assert.deepEqual(earlierQuestionIds(0), []);
  assert.deepEqual(earlierQuestionIds(1), []);
  assert.deepEqual(earlierQuestionIds(2), [1]);
  assert.deepEqual(earlierQuestionIds(10), [9, 8, 7, 6, 5, 4, 3, 2, 1]);
  assert.deepEqual(earlierQuestionIds(11), [10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
  assert.deepEqual(earlierQuestionIds(12), [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
});

/* ------------------------------------------------------------------------ */
/* The result                                                               */
/* ------------------------------------------------------------------------ */

test('each bar is its share of all votes, in whole percent, with no votes at nothing', () => {
  const { rows, total } = tally(['a', 'b', 'c'], [1, 1, 1]);
  assert.equal(total, 3);
  assert.deepEqual(rows.map((row) => row.percent), [33, 33, 33]);
  assert.deepEqual(tally(['a', 'b'], [0, 0]).rows.map((row) => row.percent), [0, 0]);
  assert.deepEqual(tally(['a', 'b'], [2, 1]).rows.map((row) => [row.number, row.choice, row.count, row.percent]), [
    [1, 'a', 2, 67],
    [2, 'b', 1, 33],
  ]);
  assert.deepEqual(tally(['a', 'b'], [5, 0]).rows.map((row) => row.percent), [100, 0]);
});

test('the bars take the five chart marks in order, and a sixth choice takes the first again', () => {
  const marks = tally(['a', 'b', 'c', 'd', 'e', 'f'], [1, 1, 1, 1, 1, 1]).rows.map((row) => row.mark);
  assert.deepEqual(marks, [1, 2, 3, 4, 5, 1]);
});

test('a count reads as words: one vote, and any other number of votes', () => {
  for (const locale of ['en', 'tr']) {
    assert.equal(votesWords(1, locale), t('vote.oneVote', locale));
    assert.equal(votesWords(0, locale), t('vote.votes', locale, { count: '0' }));
    assert.equal(votesWords(2, locale), t('vote.votes', locale, { count: '2' }));
  }
});

test('the end shows as a date and a time of day in the reader’s own time, open or ended', () => {
  const endsAt = BigInt(Math.floor(new Date(2026, 11, 25).getTime() / 1000));
  const end = new Date(Number(endsAt) * 1000);
  for (const locale of ['en', 'tr']) {
    const values = { date: formatDate(end, locale), time: formatTime(end, locale) };
    assert.equal(endWords({ endsAt, open: true }, locale), t('vote.endsAt', locale, values));
    assert.equal(endWords({ endsAt, open: false }, locale), t('vote.endedAt', locale, values));
  }
});

/* ------------------------------------------------------------------------ */
/* Words                                                                    */
/* ------------------------------------------------------------------------ */

test('each of the contract’s refusals, 900 to 916, has its own words in both languages', () => {
  const codes = Object.keys(VOTE_REFUSAL_KEYS).map(Number).sort((a, b) => a - b);
  assert.deepEqual(codes, Array.from({ length: 17 }, (_, index) => 900 + index));
  for (const locale of ['en', 'tr']) {
    const said = codes.map((code) => failureWords({ reason: 'call-refused', code }, locale));
    for (const [index, words] of said.entries()) {
      assert.equal(words, MESSAGES[locale][VOTE_REFUSAL_KEYS[codes[index]]], `${locale} ${codes[index]}`);
    }
    assert.equal(new Set(said).size, said.length, `${locale}: two refusals share words`);
  }
  for (const code of codes) assert.notEqual(MESSAGES.tr[VOTE_REFUSAL_KEYS[code]], MESSAGES.en[VOTE_REFUSAL_KEYS[code]]);
});

test('a refusal with no number of this contract’s, and every other reason, reads through the kit’s words', () => {
  for (const locale of ['en', 'tr']) {
    assert.equal(failureWords({ reason: 'call-refused' }, locale), problemWords('call-refused', locale));
    assert.equal(failureWords({ reason: 'call-refused', code: 107 }, locale), problemWords('call-refused', locale));
    assert.equal(failureWords({ reason: 'call-refused', code: 917 }, locale), problemWords('call-refused', locale));
    assert.equal(failureWords({ reason: 'declined' }, locale), problemWords('declined', locale));
    assert.equal(failureWords({ reason: 'not-funded', code: 912 }, locale), problemWords('not-funded', locale));
  }
});

const voteKeys = Object.keys(MESSAGES.en).filter((key) => key.startsWith('vote.'));

/** The kit's machinery words (`AGENTS.md` rule 5 and the wallet panel's own check), and Turkish "işlem". */
const MACHINERY =
  /\b(?:transactions?|xdr|soroban|stroops?|lumens?|wasm|keypairs?|horizon|friendbot|contract calls?|ledgers?|rpc|simulat\w*|tables?|columns?|rows?|migrations?|sql|schemas?|constraints?|index(?:es)?|rollbacks?|branch(?:es)?|commits?|merges?)\b|İşlem|işlem/i;

/** Any claim that the contract was checked, reviewed, audited or is safe. */
const CHECK_CLAIM = /\b(?:checked|reviewed|audited|safe|secure|verified)\b|kontrol edil|incelen|denetlen|güvenli|doğrulan/i;

test('every vote word is in English and Turkish, translated, with the same placeholders', () => {
  assert.ok(voteKeys.length >= 80, `only ${voteKeys.length} vote words were found, so nothing was measured`);
  assert.deepEqual(Object.keys(MESSAGES.tr).filter((key) => key.startsWith('vote.')).sort(), [...voteKeys].sort());
  const placeholders = (words) => [...words.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
  for (const key of voteKeys) {
    for (const locale of ['en', 'tr']) assert.ok(MESSAGES[locale][key].trim().length > 0, `${locale} ${key}`);
    assert.deepEqual(placeholders(MESSAGES.tr[key]), placeholders(MESSAGES.en[key]), key);
  }
  assert.deepEqual(voteKeys.filter((key) => MESSAGES.tr[key] === MESSAGES.en[key]), []);
});

test('no vote word names machinery, and none claims the contract was checked, but the one line saying it had no audit', () => {
  const found = [];
  for (const key of voteKeys) {
    for (const locale of ['en', 'tr']) {
      const words = MESSAGES[locale][key];
      if (MACHINERY.test(words)) found.push(`${locale} ${key}: ${words}`);
      if (key !== 'vote.notAudited' && CHECK_CLAIM.test(words)) found.push(`${locale} ${key}: ${words}`);
    }
  }
  assert.deepEqual(found, []);
  // The checks can fire: without this, a check that never matches passes as well.
  assert.ok(MACHINERY.test('Your vote is in the transaction.') && MACHINERY.test('Oy işlemi tamamlandı.'));
  assert.ok(CHECK_CLAIM.test('This contract was reviewed.') && CHECK_CLAIM.test('Bu sözleşme güvenlidir.'));
  // The one excepted line says no audit happened, and never uses Tellop's own words for a checked contract
  // (master's kit refuses those in any locale file: tests/stellar-guide.test.mjs).
  const TELLOP_MARK = /(not )?checked by Tellop|Tellop (has )?(not )?checked|reviewed by Tellop|Tellop reviewed/i;
  for (const locale of ['en', 'tr']) assert.doesNotMatch(MESSAGES[locale]['vote.notAudited'], TELLOP_MARK);
  assert.match(MESSAGES.en['vote.notAudited'], /has not had an independent audit/);
  assert.match(MESSAGES.tr['vote.notAudited'], /denetimden geçmedi/);
});
