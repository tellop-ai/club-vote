/**
 * The app's calls to its `vote` contract (`contracts/vote/src/lib.rs`), built
 * on the three general calls in `contract.ts` and the wallet's `signWithWallet`.
 *
 *  - Reads, nothing signed: {@link readOwner}, {@link readQuestionCount},
 *    {@link readQuestion}, {@link readBallot}, and {@link readVoteSummary},
 *    the one reading a page makes as it loads (how many questions, the owner,
 *    the newest question).
 *  - Changes, signed in the person's own wallet: {@link openQuestion} (the
 *    owner only) and {@link castVote} (any wallet, once per question). Each is
 *    prepared ({@link prepareOpenQuestion}, {@link prepareVote}), signed, then
 *    sent, and reports each step through `onStage` so a button can say where it is.
 *
 * Every answer is `{ ok: true, ... }` or `{ ok: false, reason }`, `reason` one of
 * `STELLAR_PROBLEMS`. The contract's own refusals are `call-refused`, with its
 * number (900 to 915) in `code`. An answer whose shape is not the contract's is
 * `unexpected-answer`: a `u64` must come back as a `bigint` and a `u32` as a
 * whole number, never trusted unchecked.
 */

import { prepareCall, readContract, sendCall } from './contract.ts';
import type { ContractArgument, PreparedContractCall } from './contract.ts';
import { signWithWallet } from './freighter.ts';
import { isAccountAddress, isContractAddress } from './network.ts';
import type { Endpoints, StellarProblem } from './network.ts';

/** The contract's own limits, the same numbers as `lib.rs`; the page checks them before anything is signed. */
export const VOTE_LIMITS = Object.freeze({
  fewestChoices: 2,
  mostChoices: 6,
  /** In bytes of UTF-8 text, as the contract counts them, not in letters. */
  questionMostBytes: 200,
  choiceMostBytes: 80,
  /** The longest a question may stay open: 90 days from the moment it opens. */
  longestVoteSeconds: 90 * 24 * 60 * 60,
});

/** The largest time a page can show as a date (the last second of the year 9999), in seconds. */
const LAST_SHOWABLE_SECOND = BigInt('253402300799');

const U32_MAX = 4_294_967_295;

/** One question as the contract answers it, checked. */
export type VoteQuestion = {
  readonly id: number;
  readonly text: string;
  /** In order: choice number 1 is the first. */
  readonly choices: readonly string[];
  /** Seconds since 1970, as the network keeps time. */
  readonly openedAt: bigint;
  /** A vote at this second or later is refused. */
  readonly endsAt: bigint;
  /** One count for each choice, in the same order. */
  readonly votes: readonly number[];
  /** Whether voting was open when the network answered. */
  readonly open: boolean;
};

type Failure = { readonly ok: false; readonly reason: StellarProblem; readonly code?: number };

const UNEXPECTED: Failure = Object.freeze({ ok: false, reason: 'unexpected-answer' });

function isU32(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= U32_MAX;
}

function isSecond(value: unknown): value is bigint {
  return typeof value === 'bigint' && value >= BigInt(0) && value <= LAST_SHOWABLE_SECOND;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function failed(answer: { readonly reason: string; readonly code?: number }): Failure {
  const reason = answer.reason as StellarProblem;
  return answer.code === undefined ? { ok: false, reason } : { ok: false, reason, code: answer.code };
}

/**
 * The contract's `question` answer as a {@link VoteQuestion}, or `null` when it
 * is not the shape `lib.rs` gives: text, two to six texts, two seconds as
 * `bigint`, one whole count per choice, and whether it is open.
 */
export function questionFromAnswer(id: number, value: unknown): VoteQuestion | null {
  if (!isU32(id) || id === 0 || !isPlainObject(value)) return null;
  const { text, choices, votes, open } = value;
  const openedAt = value.opened_at;
  const endsAt = value.ends_at;
  if (typeof text !== 'string' || typeof open !== 'boolean') return null;
  if (!isSecond(openedAt) || !isSecond(endsAt)) return null;
  if (!Array.isArray(choices) || !Array.isArray(votes)) return null;
  if (choices.length < VOTE_LIMITS.fewestChoices || choices.length > VOTE_LIMITS.mostChoices) return null;
  if (votes.length !== choices.length) return null;
  if (!choices.every((choice) => typeof choice === 'string')) return null;
  if (!votes.every(isU32)) return null;
  return Object.freeze({
    id,
    text,
    choices: Object.freeze([...(choices as string[])]),
    openedAt,
    endsAt,
    votes: Object.freeze([...(votes as number[])]),
    open,
  });
}

/* ------------------------------------------------------------------------ */
/* Reading                                                                  */
/* ------------------------------------------------------------------------ */

/** The wallet that opens questions. */
export async function readOwner(contractId: string, endpoints?: Endpoints) {
  const reading = await readContract(contractId, 'owner', [], endpoints);
  if (!reading.ok) return failed(reading);
  if (!isAccountAddress(reading.value) && !isContractAddress(reading.value)) return UNEXPECTED;
  return { ok: true, ownerWallet: reading.value } as const;
}

/** How many questions have been opened; the newest has this number. */
export async function readQuestionCount(contractId: string, endpoints?: Endpoints) {
  const reading = await readContract(contractId, 'question_count', [], endpoints);
  if (!reading.ok) return failed(reading);
  if (!isU32(reading.value)) return UNEXPECTED;
  return { ok: true, count: reading.value } as const;
}

/** Question number `questionId`, its counts so far and whether voting is open. */
export async function readQuestion(contractId: string, questionId: number, endpoints?: Endpoints) {
  if (!isU32(questionId) || questionId === 0) return { ok: false, reason: 'invalid-value' } as const;
  const reading = await readContract(contractId, 'question', [{ type: 'u32', value: String(questionId) }], endpoints);
  if (!reading.ok) return failed(reading);
  const question = questionFromAnswer(questionId, reading.value);
  if (question === null) return UNEXPECTED;
  return { ok: true, question } as const;
}

/** The choice number `voter` voted for on `questionId` (1 is the first), or `null` before it votes. */
export async function readBallot(contractId: string, questionId: number, voter: string, endpoints?: Endpoints) {
  if (!isU32(questionId) || questionId === 0) return { ok: false, reason: 'invalid-value' } as const;
  if (!isAccountAddress(voter)) return { ok: false, reason: 'invalid-address' } as const;
  const args: ContractArgument[] = [
    { type: 'u32', value: String(questionId) },
    { type: 'address', value: voter },
  ];
  const reading = await readContract(contractId, 'ballot', args, endpoints);
  if (!reading.ok) return failed(reading);
  if (reading.value === null) return { ok: true, choice: null } as const;
  if (!isU32(reading.value) || reading.value === 0) return UNEXPECTED;
  return { ok: true, choice: reading.value } as const;
}

export type VoteSummary =
  | {
      readonly ok: true;
      readonly ownerWallet: string;
      readonly count: number;
      /** The newest question, or `null` while none has been opened. */
      readonly newest: VoteQuestion | null;
    }
  | Failure;

/** What a page reads as it loads: the owner, how many questions, and the newest one. */
export async function readVoteSummary(contractId: string, endpoints?: Endpoints): Promise<VoteSummary> {
  const [count, owner] = await Promise.all([readQuestionCount(contractId, endpoints), readOwner(contractId, endpoints)]);
  if (!count.ok) return count;
  if (!owner.ok) return owner;
  if (count.count === 0) return { ok: true, ownerWallet: owner.ownerWallet, count: 0, newest: null };
  const newest = await readQuestion(contractId, count.count, endpoints);
  if (!newest.ok) return newest;
  return { ok: true, ownerWallet: owner.ownerWallet, count: count.count, newest: newest.question };
}

/* ------------------------------------------------------------------------ */
/* Changing                                                                 */
/* ------------------------------------------------------------------------ */

/** A question ready to open: checked words, the end in seconds, and exactly six choices with the unused ones `""` at the end. */
export type OpenQuestionCall = {
  readonly question: string;
  readonly endsAt: bigint;
  readonly choices: readonly string[];
};

/** `open_question`, prepared for the owner's wallet to sign. */
export async function prepareOpenQuestion(
  contractId: string,
  ownerWallet: string,
  call: OpenQuestionCall,
  endpoints?: Endpoints,
): Promise<PreparedContractCall> {
  if (call.choices.length !== VOTE_LIMITS.mostChoices) return { ok: false, reason: 'invalid-value' };
  const args: ContractArgument[] = [
    { type: 'string', value: call.question },
    { type: 'u64', value: call.endsAt },
    ...call.choices.map((choice): ContractArgument => ({ type: 'string', value: choice })),
  ];
  return prepareCall(contractId, 'open_question', args, ownerWallet, endpoints);
}

/** `vote` for choice number `choice` (1 is the first), prepared for the voter's own wallet to sign. */
export async function prepareVote(
  contractId: string,
  voter: string,
  questionId: number,
  choice: number,
  endpoints?: Endpoints,
): Promise<PreparedContractCall> {
  if (!isU32(questionId) || questionId === 0 || !isU32(choice) || choice === 0) return { ok: false, reason: 'invalid-value' };
  const args: ContractArgument[] = [
    { type: 'address', value: voter },
    { type: 'u32', value: String(questionId) },
    { type: 'u32', value: String(choice) },
  ];
  return prepareCall(contractId, 'vote', args, voter, endpoints);
}

/** The step a signed change has reached. */
export type VoteStage = 'preparing' | 'approving' | 'sending';

/**
 * How a signed change ended. `hash` is set when the change is, or may be, on
 * the network (it went through, it failed there, or it may still go through),
 * so the page can link to it on Stellar Expert.
 */
export type VoteSent =
  | { readonly ok: true; readonly hash: string }
  | { readonly ok: false; readonly reason: StellarProblem; readonly code?: number; readonly hash: string | null };

const NO_STAGE = (): void => {};

/** Prepares, has the wallet sign, then sends: the same three steps for every change. */
async function signAndSend(
  wallet: string,
  prepare: () => Promise<PreparedContractCall>,
  onStage: (stage: VoteStage) => void,
  endpoints?: Endpoints,
): Promise<VoteSent> {
  onStage('preparing');
  const prepared = await prepare();
  if (!prepared.ok) return { ...failed(prepared), hash: null };
  onStage('approving');
  const signed = await signWithWallet(prepared.xdr, wallet);
  if (!signed.ok) return { ok: false, reason: signed.reason, hash: null };
  onStage('sending');
  const sent = await sendCall(signed.signedXdr, endpoints);
  if (sent.ok) return { ok: true, hash: sent.hash };
  // Sent and not confirmed yet: it may still go through, so it is never offered again straight away.
  if (sent.status === 'pending') return { ok: false, reason: 'still-pending', hash: sent.hash ?? null };
  return { ...failed(sent), hash: sent.status === 'failed' ? (sent.hash ?? null) : null };
}

/** The owner opens a question: prepared, signed in the owner's wallet, sent. */
export function openQuestion(
  contractId: string,
  ownerWallet: string,
  call: OpenQuestionCall,
  onStage: (stage: VoteStage) => void = NO_STAGE,
  endpoints?: Endpoints,
): Promise<VoteSent> {
  return signAndSend(ownerWallet, () => prepareOpenQuestion(contractId, ownerWallet, call, endpoints), onStage, endpoints);
}

/** A wallet votes: prepared, signed in that wallet, sent. */
export function castVote(
  contractId: string,
  voter: string,
  questionId: number,
  choice: number,
  onStage: (stage: VoteStage) => void = NO_STAGE,
  endpoints?: Endpoints,
): Promise<VoteSent> {
  return signAndSend(voter, () => prepareVote(contractId, voter, questionId, choice, endpoints), onStage, endpoints);
}
