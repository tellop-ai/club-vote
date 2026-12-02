'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';

import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';
import { connectWallet, freighterStatus, insideTellopPreview } from '../lib/stellar/freighter.ts';
import type { ConnectResult } from '../lib/stellar/freighter.ts';
import { fundWithTestMoney } from '../lib/stellar/friendbot.ts';
import { loadBalances } from '../lib/stellar/horizon.ts';
import { explorerContractUrl } from '../lib/stellar/network.ts';
import type { StellarProblem } from '../lib/stellar/network.ts';
import { castVote, readBallot, readQuestion, readVoteSummary } from '../lib/stellar/vote.ts';
import type { VoteQuestion, VoteSummary } from '../lib/stellar/vote.ts';

import { problemWords } from './stellar-problems.ts';
import { ChangeButton, testMoneyWords, useWait } from './wallet-actions.tsx';
import { shortAddress } from './wallet-view.ts';
import type { BalanceState, WalletState } from './wallet-view.ts';
import { OpenQuestionForm } from './vote-open-form.tsx';
import { VoteOutcomeLine } from './vote-outcome.tsx';
import type { VoteOutcome } from './vote-outcome.tsx';
import { QuestionResult } from './vote-result.tsx';
import { earlierQuestionIds, endWords, failureWords, ownerArea, voteArea } from './vote-view.ts';
import type { BallotState, VoteArea, VoteFailure } from './vote-view.ts';

/**
 * The vote on this page: the current question and its result, a vote from the
 * visitor's own Varial wallet, the owner's form to open a question, and the
 * earlier questions on a press.
 *
 * What it shows is decided in `vote-view.ts`; this file finds things out and
 * draws them. The rules that keep the page working inside Tellop:
 *  - As the page loads, the only questions asked of the network are the
 *    published contract's own reads: how many questions, the owner, and the
 *    newest question. The wallet's test XLM and its vote wait until the
 *    person connects it; earlier questions wait for a press; nothing is asked
 *    on a timer. After a signed step succeeds, everything is read again once.
 *  - Inside Tellop's preview no wallet runs: each place with a wallet action
 *    shows the one-line hint to open the app in a browser, and no link to
 *    Stellar Expert shows.
 *  - Every expected state is words on the page, never the console.
 *
 * The first paint, on the server and in the browser alike, is "reading", so
 * the two always match.
 */

/** Where people get Varial (the wallet once called Freighter): its makers' own site. */
const VARIAL_SITE = 'https://varialwallet.com/';

/** The first reading of each contract while the page loads, shared by the two mounts React makes while an app is built. */
const firstReadings = new Map<string, Promise<VoteSummary>>();

function firstReading(contractId: string): Promise<VoteSummary> {
  let reading = firstReadings.get(contractId);
  if (reading === undefined) {
    reading = readVoteSummary(contractId).catch((): VoteSummary => ({ ok: false, reason: 'unexpected-answer' }));
    firstReadings.set(contractId, reading);
    void reading.then(() => firstReadings.delete(contractId));
  }
  return reading;
}

function afterConnect(answer: ConnectResult): WalletState {
  if (answer.ok) return { kind: 'connected', address: answer.address };
  if (answer.reason === 'wrong-network') return { kind: 'wrong-network', address: answer.address, busy: false };
  if (answer.reason === 'wallet-missing') return { kind: 'missing' };
  if (answer.reason === 'open-in-browser') return { kind: 'preview' };
  return { kind: 'ready', problem: answer.reason };
}

type Earlier =
  | { readonly kind: 'hidden' }
  | { readonly kind: 'reading' }
  | {
      readonly kind: 'shown';
      readonly items: readonly (
        | { readonly id: number; readonly ok: true; readonly question: VoteQuestion }
        | ({ readonly id: number; readonly ok: false } & VoteFailure)
      )[];
    };

export function VotePanel({ contractId, locale }: { readonly contractId: string; readonly locale: Locale }) {
  const [summary, setSummary] = useState<VoteSummary | null>(null);
  const [wallet, setWallet] = useState<WalletState>({ kind: 'checking' });
  const [balance, setBalance] = useState<BalanceState>({ kind: 'reading' });
  const [ballot, setBallot] = useState<BallotState>({ kind: 'reading' });
  const [fundingProblem, setFundingProblem] = useState<StellarProblem | null>(null);
  const [fundingDone, setFundingDone] = useState(false);
  const [pick, setPick] = useState<number | null>(null);
  const [pickMissing, setPickMissing] = useState(false);
  const [voteOutcome, setVoteOutcome] = useState<VoteOutcome | null>(null);
  const [openOutcome, setOpenOutcome] = useState<VoteOutcome | null>(null);
  const [formShown, setFormShown] = useState(false);
  const [earlier, setEarlier] = useState<Earlier>({ kind: 'hidden' });
  const [busy, setBusy] = useState(false);
  const connectWait = useWait();
  const fundingWait = useWait();
  const voteWait = useWait();
  const summaryTurn = useRef(0);
  const balanceTurn = useRef(0);
  const ballotTurn = useRef(0);

  const newest = summary !== null && summary.ok ? summary.newest : null;
  const ownerWallet = summary !== null && summary.ok ? summary.ownerWallet : null;
  const count = summary !== null && summary.ok ? summary.count : 0;

  /** Reads what this wallet chose on question `questionId`; `keep` leaves the last answer on screen meanwhile. */
  const readChoice = useCallback(
    (address: string, questionId: number, keep: boolean) => {
      ballotTurn.current += 1;
      const turn = ballotTurn.current;
      if (!keep) setBallot({ kind: 'reading' });
      void readBallot(contractId, questionId, address).then((answer) => {
        if (turn !== ballotTurn.current) return;
        setBallot(answer.ok ? { kind: 'known', choice: answer.choice } : { kind: 'problem', failure: answer });
      });
    },
    [contractId],
  );

  /** Reads the wallet's test XLM; `keep` leaves the last answer on screen meanwhile. */
  const readBalance = useCallback((address: string, keep: boolean) => {
    balanceTurn.current += 1;
    const turn = balanceTurn.current;
    if (!keep) setBalance({ kind: 'reading' });
    void loadBalances(address).then((answer) => {
      if (turn !== balanceTurn.current) return;
      if (!answer.ok) setBalance({ kind: 'problem', reason: answer.reason });
      else setBalance(answer.state === 'funded' ? { kind: 'funded', testMoney: answer.testMoney } : { kind: 'not-funded' });
    });
  }, []);

  /**
   * Reads the vote again: after a change (`keep`, the old result stays meanwhile) or after a problem.
   * A new newest question has its wallet's vote read by the effect below, never the old question's shown.
   */
  const readSummary = useCallback(
    (keep: boolean) => {
      summaryTurn.current += 1;
      const turn = summaryTurn.current;
      if (!keep) setSummary(null);
      void readVoteSummary(contractId)
        .catch((): VoteSummary => ({ ok: false, reason: 'unexpected-answer' }))
        .then((answer) => {
          if (turn !== summaryTurn.current) return;
          // After a confirmed change, a failed re-read keeps the last result, and the confirmation with it.
          if (keep && !answer.ok) return;
          setSummary(answer);
        });
    },
    [contractId],
  );

  useEffect(() => {
    let wanted = true;
    summaryTurn.current += 1;
    const turn = summaryTurn.current;
    void firstReading(contractId).then((answer) => {
      if (wanted && turn === summaryTurn.current) setSummary(answer);
    });
    return () => {
      wanted = false;
    };
  }, [contractId]);

  useEffect(() => {
    if (insideTellopPreview()) {
      setWallet({ kind: 'preview' });
      return undefined;
    }
    let wanted = true;
    void freighterStatus().then((status) => {
      if (wanted) setWallet(status.available ? { kind: 'ready', problem: null } : { kind: 'missing' });
    });
    return () => {
      wanted = false;
    };
  }, []);

  // The vote of a connected wallet on the newest question, read once both are known.
  const connectedAddress = wallet.kind === 'connected' ? wallet.address : null;
  const newestId = newest === null ? null : newest.id;
  useEffect(() => {
    if (connectedAddress !== null && newestId !== null) readChoice(connectedAddress, newestId, false);
  }, [connectedAddress, newestId, readChoice]);

  const connect = async () => {
    setWallet(wallet.kind === 'wrong-network' ? { ...wallet, busy: true } : { kind: 'connecting' });
    const answer = await connectWait.run((onStage) => {
      onStage('connecting');
      return connectWallet();
    });
    const next = afterConnect(answer);
    setWallet(next);
    if (next.kind === 'connected') readBalance(next.address, false);
  };

  const getTestMoney = async (address: string) => {
    setFundingProblem(null);
    const answer = await fundingWait.run((onStage) => {
      onStage('funding');
      return fundWithTestMoney(address);
    }, setBusy);
    setFundingProblem(answer.ok ? null : answer.reason);
    if (!answer.ok) return;
    if (answer.state === 'funded') setFundingDone(true);
    readBalance(address, true);
  };

  const vote = async (address: string, question: VoteQuestion) => {
    if (busy) return;
    setVoteOutcome(null);
    setPickMissing(pick === null);
    if (pick === null) return;
    const choice = pick;
    const sent = await voteWait.run((onStage) => castVote(contractId, address, question.id, choice, onStage), setBusy);
    if (sent.ok) {
      const words = t('vote.votedThanks', locale, { choice: question.choices[choice - 1] ?? '' });
      setVoteOutcome({ ok: true, hash: sent.hash, words });
      setPick(null);
      // The network confirmed it: this wallet's vote is known, and then read again once with the counts.
      setBallot({ kind: 'known', choice });
      readSummary(true);
      readChoice(address, question.id, true);
      readBalance(address, true);
    } else {
      setVoteOutcome(sent);
    }
  };

  const opened = (address: string) => (hash: string) => {
    setFormShown(false);
    setOpenOutcome({ ok: true, hash, words: t('vote.form.opened', locale) });
    setVoteOutcome(null);
    setEarlier({ kind: 'hidden' });
    readSummary(true);
    readBalance(address, true);
  };

  const showEarlier = async () => {
    const ids = earlierQuestionIds(count);
    setEarlier({ kind: 'reading' });
    const items: Extract<Earlier, { readonly kind: 'shown' }>['items'][number][] = [];
    // One after another, never many at once: the test network's service turns away a burst.
    for (const id of ids) {
      const answer = await readQuestion(contractId, id);
      items.push(answer.ok ? { id, ok: true as const, question: answer.question } : { id, ...answer });
    }
    setEarlier({ kind: 'shown', items });
  };

  const area: VoteArea = voteArea({ open: newest?.open ?? true, wallet, balance, ballot });
  const ownerPart = ownerArea(wallet, ownerWallet, balance);
  // Set only once the page knows where it is showing, so the first paint matches the server's.
  const linksShown = wallet.kind !== 'checking' && wallet.kind !== 'preview';
  const contractLink = linksShown ? explorerContractUrl(contractId) : null;

  if (summary === null) {
    return (
      <Card>
        <CardContent>
          <p className="m-0 text-muted-foreground" role="status">
            {t('vote.reading', locale)}
          </p>
        </CardContent>
      </Card>
    );
  }

  if (!summary.ok) {
    return (
      <Card>
        <CardContent className="flex flex-col items-start gap-3">
          <p className="m-0" role="alert">
            {failureWords(summary, locale)}
          </p>
          <Button onClick={() => readSummary(false)} variant="outline">
            {t('vote.tryAgain', locale)}
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>{newest === null ? t('vote.noQuestionTitle', locale) : t('vote.currentTitle', locale)}</CardTitle>
          {newest === null ? null : (
            <CardAction>
              <Badge variant={newest.open ? 'default' : 'secondary'}>{newest.open ? t('vote.open', locale) : t('vote.ended', locale)}</Badge>
            </CardAction>
          )}
          {newest === null ? null : <CardDescription>{endWords(newest, locale)}</CardDescription>}
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          {newest === null ? (
            <p className="m-0">{t('vote.noQuestion', locale)}</p>
          ) : (
            <QuestionResult choices={newest.choices} locale={locale} text={newest.text} votes={newest.votes}>
              <VoteAreaView
                area={area}
                busy={busy}
                locale={locale}
                onPick={(choice) => {
                  setPick(choice);
                  setPickMissing(false);
                }}
                onRetryBallot={(address) => readChoice(address, newest.id, false)}
                onVote={(address) => void vote(address, newest)}
                pick={pick}
                pickMissing={pickMissing}
                question={newest}
                wait={voteWait.wait}
              />
              <VoteOutcomeLine contractId={contractId} locale={locale} outcome={voteOutcome} />
            </QuestionResult>
          )}
        </CardContent>
        <CardFooter className="flex flex-col items-start gap-1">
          <p className="m-0 text-sm text-muted-foreground">{t('vote.public', locale)}</p>
          <p className="m-0 text-sm text-muted-foreground">{t('vote.resultKept', locale)}</p>
          {contractLink === null ? null : (
            <a className="text-sm underline underline-offset-4" href={contractLink} rel="noopener noreferrer" target="_blank">
              {t('vote.seeContract', locale)}
            </a>
          )}
        </CardFooter>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('vote.walletTitle', locale)}</CardTitle>
          <CardDescription>{t('vote.walletIntro', locale)}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <WalletPart
            balance={balance}
            busy={busy}
            connectWait={connectWait.wait}
            fundingDone={fundingDone}
            fundingProblem={fundingProblem}
            fundingWait={fundingWait.wait}
            locale={locale}
            onConnect={() => void connect()}
            onFund={(address) => void getTestMoney(address)}
            onRetryBalance={(address) => readBalance(address, false)}
            wallet={wallet}
          />
        </CardContent>
      </Card>

      {ownerPart.kind !== 'form' && openOutcome === null ? null : (
        <Card>
          <CardHeader>
            <CardTitle>{t('vote.form.title', locale)}</CardTitle>
            {ownerPart.kind === 'form' ? <CardDescription>{t('vote.form.ownerOnly', locale)}</CardDescription> : null}
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <VoteOutcomeLine contractId={contractId} locale={locale} outcome={openOutcome} />
            {ownerPart.kind !== 'form' || connectedAddress === null ? null : newest === null || formShown ? (
              <OpenQuestionForm
                busy={busy}
                contractId={contractId}
                locale={locale}
                onBusy={setBusy}
                onCancel={newest === null ? undefined : () => setFormShown(false)}
                onOpened={opened(connectedAddress)}
                ownerWallet={connectedAddress}
              />
            ) : (
              <div>
                <Button
                  disabled={busy}
                  onClick={() => {
                    setOpenOutcome(null);
                    setFormShown(true);
                  }}
                  variant="outline"
                >
                  {t('vote.form.title', locale)}
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {count > 1 ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('vote.earlierTitle', locale)}</CardTitle>
            {count - 1 > 10 ? <CardDescription>{t('vote.earlierLimit', locale)}</CardDescription> : null}
          </CardHeader>
          <CardContent className="flex flex-col gap-6">
            {earlier.kind === 'hidden' ? (
              <div>
                <Button onClick={() => void showEarlier()} variant="outline">
                  {t('vote.earlierAction', locale)}
                </Button>
              </div>
            ) : null}
            {earlier.kind === 'reading' ? (
              <p className="m-0 text-muted-foreground" role="status">
                {t('vote.earlierReading', locale)}
              </p>
            ) : null}
            {earlier.kind === 'shown'
              ? earlier.items.map((item) => (
                  <section className="flex flex-col gap-3 border-t pt-4 first:border-t-0 first:pt-0" key={item.id}>
                    <h3 className="m-0 flex flex-wrap items-center gap-2 text-base font-medium">
                      {t('vote.questionNumber', locale, { number: String(item.id) })}
                      {item.ok ? (
                        <Badge variant={item.question.open ? 'default' : 'secondary'}>
                          {item.question.open ? t('vote.open', locale) : t('vote.ended', locale)}
                        </Badge>
                      ) : null}
                    </h3>
                    {item.ok ? (
                      <>
                        <p className="m-0 text-sm text-muted-foreground">{endWords(item.question, locale)}</p>
                        <QuestionResult
                          choices={item.question.choices}
                          locale={locale}
                          text={item.question.text}
                          votes={item.question.votes}
                        />
                      </>
                    ) : (
                      <p className="m-0 text-sm">{failureWords(item, locale)}</p>
                    )}
                  </section>
                ))
              : null}
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}

/** The part under the current question where a vote is given. */
function VoteAreaView(props: {
  readonly area: VoteArea;
  readonly question: VoteQuestion;
  readonly locale: Locale;
  readonly pick: number | null;
  readonly pickMissing: boolean;
  readonly busy: boolean;
  readonly wait: ReturnType<typeof useWait>['wait'];
  readonly onPick: (choice: number) => void;
  readonly onVote: (address: string) => void;
  readonly onRetryBallot: (address: string) => void;
}) {
  const { area, question, locale } = props;
  const choiceName = (choice: number) => question.choices[choice - 1] ?? '';
  switch (area.kind) {
    case 'ended':
      return (
        <div className="flex flex-col gap-1">
          <p className="m-0">{t('vote.endedNoVote', locale)}</p>
          {area.choice === null ? null : <p className="m-0 text-sm">{t('vote.voted', locale, { choice: choiceName(area.choice) })}</p>}
        </div>
      );
    case 'checking':
      return null;
    case 'preview':
      return <p className="m-0">{problemWords('open-in-browser', locale)}</p>;
    case 'no-wallet':
    case 'connect':
    case 'wrong-network':
      return <p className="m-0">{t('vote.connectToVote', locale)}</p>;
    case 'reading':
      return (
        <p className="m-0 text-muted-foreground" role="status">
          {t('vote.readingBallot', locale)}
        </p>
      );
    case 'fund':
      return <p className="m-0">{t('vote.needTestXlm', locale)}</p>;
    case 'balance-problem':
      return null;
    case 'ballot-problem':
      return (
        <div className="flex flex-col items-start gap-3">
          <p className="m-0 text-sm text-destructive" role="alert">
            {failureWords(area.failure, locale)}
          </p>
          <Button onClick={() => props.onRetryBallot(area.address)} variant="outline">
            {t('vote.tryAgain', locale)}
          </Button>
        </div>
      );
    case 'voted':
      return <p className="m-0 font-medium">{t('vote.voted', locale, { choice: choiceName(area.choice) })}</p>;
    case 'pick':
      return (
        <div className="flex flex-col gap-3">
          <p className="m-0 text-sm font-medium" id="vote-choice-label">
            {t('vote.chooseLabel', locale)}
          </p>
          <div aria-labelledby="vote-choice-label" className="vote-choices flex flex-wrap gap-2" role="group">
            {question.choices.map((choice, index) => {
              const number = index + 1;
              const picked = props.pick === number;
              return (
                <Button
                  aria-pressed={picked}
                  className="vote-choice max-w-full"
                  disabled={props.wait !== null}
                  key={number}
                  onClick={() => props.onPick(number)}
                  title={choice}
                  variant={picked ? 'default' : 'outline'}
                >
                  <span className="min-w-0 truncate">{choice}</span>
                </Button>
              );
            })}
          </div>
          {props.pickMissing ? (
            <p className="m-0 text-sm text-destructive" role="alert">
              {t('vote.pickFirst', locale)}
            </p>
          ) : null}
          <ChangeButton busy={props.busy} locale={locale} onClick={() => props.onVote(area.address)} wait={props.wait}>
            {t('vote.voteAction', locale)}
          </ChangeButton>
          <p className="m-0 text-sm text-muted-foreground">{t('vote.onceOnly', locale)}</p>
        </div>
      );
  }
}

/** The visitor's wallet: connect it, see its test XLM, get free test XLM. */
function WalletPart(props: {
  readonly wallet: WalletState;
  readonly balance: BalanceState;
  readonly locale: Locale;
  readonly busy: boolean;
  readonly connectWait: ReturnType<typeof useWait>['wait'];
  readonly fundingWait: ReturnType<typeof useWait>['wait'];
  readonly fundingProblem: StellarProblem | null;
  readonly fundingDone: boolean;
  readonly onConnect: () => void;
  readonly onFund: (address: string) => void;
  readonly onRetryBalance: (address: string) => void;
}) {
  const { wallet, balance, locale } = props;
  switch (wallet.kind) {
    case 'checking':
      return (
        <p className="m-0 text-muted-foreground" role="status">
          {t('vote.walletChecking', locale)}
        </p>
      );
    case 'preview':
      return <p className="m-0">{problemWords('open-in-browser', locale)}</p>;
    case 'missing':
      return (
        <div className="flex flex-col items-start gap-3">
          <p className="m-0">{problemWords('wallet-missing', locale)}</p>
          <div className="flex flex-wrap items-center gap-4">
            <Button disabled>{t('vote.connect', locale)}</Button>
            <a className="text-sm underline underline-offset-4" href={VARIAL_SITE} rel="noopener noreferrer" target="_blank">
              {t('vote.getVarial', locale)}
            </a>
          </div>
        </div>
      );
    case 'ready':
    case 'connecting':
      return (
        <div className="flex flex-col items-start gap-3">
          {wallet.kind === 'ready' && wallet.problem !== null ? (
            <p className="m-0 text-sm text-destructive" role="alert">
              {problemWords(wallet.problem, locale)}
            </p>
          ) : null}
          <ChangeButton busy={wallet.kind === 'connecting'} locale={locale} onClick={props.onConnect} wait={props.connectWait}>
            {t('vote.connect', locale)}
          </ChangeButton>
        </div>
      );
    case 'wrong-network':
      return (
        <div className="flex flex-col items-start gap-3">
          <p className="m-0 text-sm" title={wallet.address}>
            {t('vote.walletAddress', locale, { address: shortAddress(wallet.address) })}
          </p>
          <p className="m-0" role="alert">
            {t('vote.wrongNetwork', locale)}
          </p>
          <ChangeButton busy={wallet.busy} locale={locale} onClick={props.onConnect} variant="outline" wait={props.connectWait}>
            {t('vote.checkAgain', locale)}
          </ChangeButton>
        </div>
      );
    case 'connected':
      return (
        <div className="flex flex-col items-start gap-3">
          <p className="m-0" title={wallet.address}>
            {t('vote.walletAddress', locale, { address: shortAddress(wallet.address) })}
          </p>
          {balance.kind === 'reading' ? (
            <p className="m-0 text-muted-foreground" role="status">
              {t('vote.balanceReading', locale)}
            </p>
          ) : null}
          {balance.kind === 'funded' ? (
            <p className="m-0">{t('vote.balance', locale, { amount: testMoneyWords(balance.testMoney, locale) })}</p>
          ) : null}
          {props.fundingDone && balance.kind === 'funded' ? (
            <p className="m-0 text-sm" role="status">
              {t('vote.funded', locale)}
            </p>
          ) : null}
          {balance.kind === 'not-funded' ? (
            <>
              <p className="m-0">{t('vote.needTestXlmHere', locale)}</p>
              {props.fundingProblem === null ? null : (
                <p className="m-0 text-sm text-destructive" role="alert">
                  {problemWords(props.fundingProblem, locale)}
                </p>
              )}
              <ChangeButton busy={props.busy} locale={locale} onClick={() => props.onFund(wallet.address)} wait={props.fundingWait}>
                {t('vote.getTestXlm', locale)}
              </ChangeButton>
            </>
          ) : null}
          {balance.kind === 'problem' ? (
            <>
              <p className="m-0 text-sm text-destructive" role="alert">
                {problemWords(balance.reason, locale)}
              </p>
              <Button onClick={() => props.onRetryBalance(wallet.address)} variant="outline">
                {t('vote.tryAgain', locale)}
              </Button>
            </>
          ) : null}
        </div>
      );
  }
}
