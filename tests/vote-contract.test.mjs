/**
 * The app's calls to its `vote` contract (`lib/stellar/vote.ts`), against the
 * same stand-in RPC service as `tests/stellar-contract.test.mjs`.
 *
 * Held here: the page's first reading is two reads (how many questions, the
 * owner) and, once a question exists, a third (the newest); every answer's
 * shape is checked before use (a `u64` as a `bigint`, a `u32` as a whole
 * number, two to six choices with one count each), and anything else is
 * `unexpected-answer`; a wallet's vote reads as its choice or nothing; opening
 * a question and voting are prepared as exactly the contract's calls, with
 * their arguments in order, and a bad one is refused before the service is
 * asked; the contract's numbered refusals come back with their number; and a
 * change with no wallet to sign it stops before anything is sent.
 *
 * Nothing reaches the network.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { xdr } from '@stellar/stellar-sdk';

import {
  castVote,
  openQuestion,
  prepareOpenQuestion,
  prepareVote,
  questionFromAnswer,
  readBallot,
  readOwner,
  readQuestion,
  readQuestionCount,
  readVoteSummary,
} from '../lib/stellar/vote.ts';
import {
  CONTRACT_ID,
  ENDPOINTS,
  FRIEND,
  WALLET,
  captureConsole,
  installFakeNetwork,
  invocationOf,
  ledgerEntriesForAccount,
  readBack,
  scAddress,
  scU64,
  simulationError,
  simulationSuccess,
  sourceAccountSignatureEntry,
} from './fixtures/stellar/fake-network.mjs';

const ME = WALLET.publicKey();
const OWNER = FRIEND.publicKey();

async function withNetwork(check) {
  const network = installFakeNetwork();
  const quiet = captureConsole();
  try {
    await check(network);
  } finally {
    quiet.restore();
    network.restore();
  }
  assert.deepEqual(quiet.seen, [], 'nothing was written to the console');
  assert.deepEqual(network.unexpected, [], 'every request went to an address the stand-in answers');
}

const entry = (key, val) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val });

/** A question as the contract's `question` answers it: a map with its field names, in their sorted order. */
function questionValue({ text = 'Where to?', choices = ['Sea', 'Hills'], votes = [3, 1], openedAt = 1_790_000_000, endsAt = 1_790_600_000, open = true } = {}) {
  return xdr.ScVal.scvMap([
    entry('choices', xdr.ScVal.scvVec(choices.map((choice) => xdr.ScVal.scvString(choice)))),
    entry('ends_at', scU64(endsAt)),
    entry('open', xdr.ScVal.scvBool(open)),
    entry('opened_at', scU64(openedAt)),
    entry('text', xdr.ScVal.scvString(text)),
    entry('votes', xdr.ScVal.scvVec(votes.map((count) => xdr.ScVal.scvU32(count)))),
  ]);
}

/** Answers each simulation by the call it carries. */
function answerReads(network, answers) {
  const calls = [];
  network.rpc('simulateTransaction', (params) => {
    const { name, args } = invocationOf(readBack(params.transaction));
    calls.push({ name, args: args.map((arg) => arg.toXDR('base64')) });
    return answers[name](args);
  });
  return calls;
}

const u32 = (value) => xdr.ScVal.scvU32(value).toXDR('base64');

/* ------------------------------------------------------------------------ */
/* Reading                                                                  */
/* ------------------------------------------------------------------------ */

test('with no question yet, the first reading is the count and the owner, and nothing more', async () => {
  await withNetwork(async (network) => {
    const calls = answerReads(network, {
      question_count: () => simulationSuccess(xdr.ScVal.scvU32(0)),
      owner: () => simulationSuccess(scAddress(OWNER)),
    });
    assert.deepEqual(await readVoteSummary(CONTRACT_ID, ENDPOINTS), { ok: true, ownerWallet: OWNER, count: 0, newest: null });
    assert.deepEqual(calls.map((call) => call.name).sort(), ['owner', 'question_count']);
  });
});

test('with questions, the first reading adds the newest one, by its number, with every value in its own shape', async () => {
  await withNetwork(async (network) => {
    const calls = answerReads(network, {
      question_count: () => simulationSuccess(xdr.ScVal.scvU32(3)),
      owner: () => simulationSuccess(scAddress(OWNER)),
      question: () => simulationSuccess(questionValue({ text: 'Nereye gidelim?', choices: ['Deniz', 'Dağ', 'Müze'], votes: [4, 0, 2] })),
    });
    const summary = await readVoteSummary(CONTRACT_ID, ENDPOINTS);
    assert.deepEqual(summary, {
      ok: true,
      ownerWallet: OWNER,
      count: 3,
      newest: {
        id: 3,
        text: 'Nereye gidelim?',
        choices: ['Deniz', 'Dağ', 'Müze'],
        openedAt: BigInt(1_790_000_000),
        endsAt: BigInt(1_790_600_000),
        votes: [4, 0, 2],
        open: true,
      },
    });
    assert.equal(calls.length, 3);
    assert.deepEqual(calls.find((call) => call.name === 'question').args, [u32(3)]);
  });
});

test('a reading that fails anywhere is that failure, with the contract’s number when it refused', async () => {
  await withNetwork(async (network) => {
    answerReads(network, {
      question_count: () => simulationSuccess(xdr.ScVal.scvU32(2)),
      owner: () => simulationSuccess(scAddress(OWNER)),
      question: () => simulationError('Error(Contract, #909)'),
    });
    assert.deepEqual(await readVoteSummary(CONTRACT_ID, ENDPOINTS), { ok: false, reason: 'call-refused', code: 909 });
  });
  await withNetwork(async (network) => {
    answerReads(network, {
      question_count: () => simulationError('Error(Storage, MissingValue)'),
      owner: () => simulationError('Error(Storage, MissingValue)'),
    });
    assert.deepEqual(await readVoteSummary(CONTRACT_ID, ENDPOINTS), { ok: false, reason: 'contract-not-found' });
  });
});

test('a count, an owner or a vote of another shape is an unexpected answer, never used', async () => {
  const cases = [
    [() => readQuestionCount(CONTRACT_ID, ENDPOINTS), 'question_count', scU64(3)],
    [() => readQuestionCount(CONTRACT_ID, ENDPOINTS), 'question_count', xdr.ScVal.scvString('3')],
    // The SDK hands an address and a text alike as text, so the text must be an address.
    [() => readOwner(CONTRACT_ID, ENDPOINTS), 'owner', xdr.ScVal.scvString('the club')],
    [() => readOwner(CONTRACT_ID, ENDPOINTS), 'owner', xdr.ScVal.scvU32(1)],
    [() => readOwner(CONTRACT_ID, ENDPOINTS), 'owner', xdr.ScVal.scvVoid()],
    [() => readBallot(CONTRACT_ID, 1, ME, ENDPOINTS), 'ballot', xdr.ScVal.scvU32(0)],
    [() => readBallot(CONTRACT_ID, 1, ME, ENDPOINTS), 'ballot', scU64(2)],
    [() => readBallot(CONTRACT_ID, 1, ME, ENDPOINTS), 'ballot', xdr.ScVal.scvBool(true)],
  ];
  for (const [read, name, value] of cases) {
    await withNetwork(async (network) => {
      answerReads(network, { [name]: () => simulationSuccess(value) });
      assert.deepEqual(await read(), { ok: false, reason: 'unexpected-answer' }, name);
    });
  }
});

test('a wallet’s vote reads as its choice number, or nothing before it votes', async () => {
  for (const [value, choice] of [
    [xdr.ScVal.scvVoid(), null],
    [xdr.ScVal.scvU32(1), 1],
    [xdr.ScVal.scvU32(6), 6],
  ]) {
    await withNetwork(async (network) => {
      const calls = answerReads(network, { ballot: () => simulationSuccess(value) });
      assert.deepEqual(await readBallot(CONTRACT_ID, 4, ME, ENDPOINTS), { ok: true, choice });
      assert.deepEqual(calls[0].args, [u32(4), scAddress(ME).toXDR('base64')]);
    });
  }
});

test('a wrong question number or wallet is refused before the service is asked', async () => {
  await withNetwork(async (network) => {
    for (const id of [0, -1, 1.5, 4_294_967_296, Number.NaN]) {
      assert.deepEqual(await readQuestion(CONTRACT_ID, id, ENDPOINTS), { ok: false, reason: 'invalid-value' }, String(id));
      assert.deepEqual(await readBallot(CONTRACT_ID, id, ME, ENDPOINTS), { ok: false, reason: 'invalid-value' }, String(id));
    }
    for (const voter of ['', ME.toLowerCase(), CONTRACT_ID]) {
      assert.deepEqual(await readBallot(CONTRACT_ID, 1, voter, ENDPOINTS), { ok: false, reason: 'invalid-address' });
    }
    assert.equal(network.requests.length, 0);
  });
});

test('a question of another shape is refused: each field’s kind, and two to six choices with one count each', () => {
  const good = { text: 'Q', choices: ['a', 'b'], votes: [0, 1], opened_at: BigInt(1), ends_at: BigInt(2), open: false };
  assert.notEqual(questionFromAnswer(1, good), null);
  assert.notEqual(questionFromAnswer(1, { ...good, choices: ['a', 'b', 'c', 'd', 'e', 'f'], votes: [0, 0, 0, 0, 0, 0] }), null);
  const bad = [
    [1, { ...good, ends_at: 2 }],
    [1, { ...good, opened_at: '1' }],
    [1, { ...good, ends_at: BigInt(-1) }],
    [1, { ...good, ends_at: BigInt('253402300800') }],
    [1, { ...good, votes: [0] }],
    [1, { ...good, votes: [0, -1] }],
    [1, { ...good, votes: [0, 1.5] }],
    [1, { ...good, votes: [0, BigInt(1)] }],
    [1, { ...good, choices: ['a'], votes: [0] }],
    [1, { ...good, choices: ['a', 'b', 'c', 'd', 'e', 'f', 'g'], votes: [0, 0, 0, 0, 0, 0, 0] }],
    [1, { ...good, choices: ['a', 2] }],
    [1, { ...good, text: 5 }],
    [1, { ...good, open: 'yes' }],
    [1, [good]],
    [1, null],
    [0, good],
  ];
  for (const [id, value] of bad) assert.equal(questionFromAnswer(id, value), null, JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? `${v}n` : v)));
});

/* ------------------------------------------------------------------------ */
/* Changing                                                                 */
/* ------------------------------------------------------------------------ */

/** Answers the account lookup and a simulation of any call, recording what was simulated. */
function answerPrepare(network, wallet = WALLET, simulate = (name, args) => simulationSuccess(xdr.ScVal.scvVoid(), { authEntries: [sourceAccountSignatureEntry(CONTRACT_ID, name, args)] })) {
  const simulated = [];
  network.rpc('getLedgerEntries', () => ledgerEntriesForAccount(wallet, '4294967296'));
  network.rpc('simulateTransaction', (params) => {
    const transaction = readBack(params.transaction);
    simulated.push(transaction);
    const { name, args } = invocationOf(transaction);
    return simulate(name, args);
  });
  return simulated;
}

const strings = (values) => values.map((value) => xdr.ScVal.scvString(value).toXDR('base64'));

test('opening a question is prepared as open_question: the words, the end as a u64, then six choices', async () => {
  await withNetwork(async (network) => {
    answerPrepare(network, FRIEND);
    const call = { question: 'Nereye?', endsAt: BigInt(1_790_600_000), choices: ['Deniz', 'Dağ', '', '', '', ''] };
    const prepared = await prepareOpenQuestion(CONTRACT_ID, OWNER, call, ENDPOINTS);
    assert.equal(prepared.ok, true, JSON.stringify(prepared));
    const change = readBack(prepared.xdr);
    assert.equal(change.source, OWNER);
    const { contract, name, args } = invocationOf(change);
    assert.equal(contract, CONTRACT_ID);
    assert.equal(name, 'open_question');
    assert.deepEqual(
      args.map((arg) => arg.toXDR('base64')),
      [xdr.ScVal.scvString('Nereye?').toXDR('base64'), scU64(1_790_600_000).toXDR('base64'), ...strings(call.choices)],
    );
  });
});

test('a vote is prepared as vote: the voter, the question number and the choice number, signed by the voter', async () => {
  await withNetwork(async (network) => {
    answerPrepare(network);
    const prepared = await prepareVote(CONTRACT_ID, ME, 7, 2, ENDPOINTS);
    assert.equal(prepared.ok, true, JSON.stringify(prepared));
    const change = readBack(prepared.xdr);
    assert.equal(change.source, ME);
    const { name, args, authEntries } = invocationOf(change);
    assert.equal(name, 'vote');
    assert.deepEqual(args.map((arg) => arg.toXDR('base64')), [scAddress(ME).toXDR('base64'), u32(7), u32(2)]);
    assert.equal(authEntries[0].credentials().switch().name, 'sorobanCredentialsSourceAccount');
  });
});

test('a bad choice count, question number or choice number is refused before the service is asked', async () => {
  await withNetwork(async (network) => {
    for (const choices of [['a', 'b'], ['a', 'b', '', '', ''], ['a', 'b', '', '', '', '', '']]) {
      const call = { question: 'Q', endsAt: BigInt(1), choices };
      assert.deepEqual(await prepareOpenQuestion(CONTRACT_ID, OWNER, call, ENDPOINTS), { ok: false, reason: 'invalid-value' });
    }
    for (const [id, choice] of [[0, 1], [1, 0], [1, -1], [1.5, 1], [1, 4_294_967_296]]) {
      assert.deepEqual(await prepareVote(CONTRACT_ID, ME, id, choice, ENDPOINTS), { ok: false, reason: 'invalid-value' }, `${id} ${choice}`);
    }
    assert.equal(network.requests.length, 0);
  });
});

test('a vote the contract would refuse stops before anything is signed, with the contract’s number', async () => {
  for (const code of [910, 911, 912]) {
    await withNetwork(async (network) => {
      answerPrepare(network, WALLET, () => simulationError(`Error(Contract, #${code})`));
      const stages = [];
      const sent = await castVote(CONTRACT_ID, ME, 1, 1, (stage) => stages.push(stage), ENDPOINTS);
      assert.deepEqual(sent, { ok: false, reason: 'call-refused', code, hash: null });
      assert.deepEqual(stages, ['preparing']);
      assert.ok(!network.requests.some((request) => request.json?.method === 'sendTransaction'));
    });
  }
});

test('with no wallet to sign it, a prepared change goes no further than asking for the signature', async () => {
  // These checks run with no browser and so no wallet at all: the wallet answers "missing" and nothing is sent.
  await withNetwork(async (network) => {
    answerPrepare(network);
    const stages = [];
    const sent = await castVote(CONTRACT_ID, ME, 1, 2, (stage) => stages.push(stage), ENDPOINTS);
    assert.deepEqual(sent, { ok: false, reason: 'wallet-missing', hash: null });
    assert.deepEqual(stages, ['preparing', 'approving']);
    assert.ok(!network.requests.some((request) => request.json?.method === 'sendTransaction'));
  });
  await withNetwork(async (network) => {
    answerPrepare(network, FRIEND);
    const call = { question: 'Q', endsAt: BigInt(1_790_600_000), choices: ['a', 'b', '', '', '', ''] };
    const sent = await openQuestion(CONTRACT_ID, OWNER, call, undefined, ENDPOINTS);
    assert.deepEqual(sent, { ok: false, reason: 'wallet-missing', hash: null });
  });
});
