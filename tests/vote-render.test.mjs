/**
 * The vote's screens drawn by React itself, on the server, from the real
 * components and the real locale files: the sample shown before publishing,
 * the first paint of a published vote, and the owner's form.
 *
 * Held here: each draws without a word written to the console (React's own
 * warnings included); no bare message key reaches the page; the sample is
 * marked as one and its bars carry the chart marks; the first paint of a
 * published vote is only "reading", the same on the server and in the browser,
 * and asks the network nothing; and the form starts with two choices, the end
 * day and the test network's reset note.
 *
 * The `.tsx` and `.jsx` files are turned into plain JavaScript here with
 * Next's own compiler, as `tests/chart.test.mjs` does. Nothing reaches the
 * network.
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { captureConsole, installFakeNetwork } from './fixtures/stellar/fake-network.mjs';

const require = createRequire(import.meta.url);
const root = new URL('../', import.meta.url);
const swc = require('next/dist/build/swc/index.js');
await swc.loadBindings();

registerHooks({
  resolve(specifier, context, nextResolve) {
    // `@/` is the app's own folder; the kit's pieces are `.jsx`, its plain modules `.js`.
    if (specifier.startsWith('@/')) {
      for (const ending of ['.jsx', '.js', '/index.js']) {
        const candidate = new URL(`${specifier.slice(2)}${ending}`, root);
        if (existsSync(fileURLToPath(candidate))) return nextResolve(candidate.href, context);
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    const typed = url.endsWith('.tsx');
    if (!typed && !url.endsWith('.jsx')) return nextLoad(url, context);
    const { code } = swc.transformSync(readFileSync(fileURLToPath(url), 'utf8'), {
      filename: fileURLToPath(url),
      jsc: {
        parser: typed ? { syntax: 'typescript', tsx: true } : { syntax: 'ecmascript', jsx: true },
        transform: { react: { runtime: 'automatic' } },
        target: 'es2022',
      },
      module: { type: 'es6' },
    });
    return { format: 'module', source: code, shortCircuit: true };
  },
});

const { createElement } = await import('react');
const { renderToString } = await import('react-dom/server');
const { VoteSample } = await import('../app/vote-sample.tsx');
const { VotePanel } = await import('../app/vote-panel.tsx');
const { OpenQuestionForm } = await import('../app/vote-open-form.tsx');
const { MESSAGES, t } = await import('../lib/i18n/index.js');
const { CONTRACT_ID, FRIEND } = await import('./fixtures/stellar/fake-network.mjs');

/** Draws `element` with the network replaced and the console watched; both must stay untouched. */
function draw(element) {
  const network = installFakeNetwork();
  const quiet = captureConsole();
  let page;
  try {
    page = renderToString(element);
  } finally {
    quiet.restore();
    network.restore();
  }
  assert.deepEqual(quiet.seen, [], 'nothing was written to the console');
  assert.deepEqual(network.requests, [], 'nothing was asked of the network');
  return page;
}

/** The page's words, as a reader gets them: tags out, the few entities React writes turned back. */
function wordsOf(page) {
  return page
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}

/** A message key left on the page: a word that was never found shows as its own key. */
function bareKeys(page) {
  return [...wordsOf(page).matchAll(/\b(?:vote|wallet|error|stellar|fundraiser)\.[A-Za-z][\w.]*/g)].map((match) => match[0]);
}

test('the check for a bare key does catch one', () => {
  // Without this, a check that could never fire would pass as well as one that works.
  assert.deepEqual(bareKeys(`<p>${t('vote.noSuchWord', 'en')}</p><a href="https://stellar.expert/x">x</a>`), ['vote.noSuchWord']);
  assert.equal(Object.hasOwn(MESSAGES.en, 'vote.noSuchWord'), false);
});

test('before publishing, the sample is drawn whole, marked as a sample, with a bar in a chart mark for each choice', () => {
  for (const locale of ['en', 'tr']) {
    const page = draw(createElement(VoteSample, { locale }));
    const words = wordsOf(page);
    assert.deepEqual(bareKeys(page), []);
    for (const key of [
      'vote.notPublishedTitle',
      'vote.sample.badge',
      'vote.sample.note',
      'vote.sample.question',
      'vote.sample.choiceOne',
      'vote.sample.choiceTwo',
      'vote.sample.choiceThree',
      'vote.sample.ends',
      'vote.public',
    ]) {
      assert.ok(words.includes(t(key, locale)), `${locale} ${key}`);
    }
    assert.ok(words.includes(t('vote.total', locale, { count: '24' })), `${locale} total`);
    assert.deepEqual([...page.matchAll(/data-mark="(\d)"/g)].map((match) => match[1]), ['1', '2', '3']);
    assert.equal(page.split('data-slot="progress-indicator"').length - 1, 3);
    // No date: one drawn on the server would be in the server's time, not the reader's.
    assert.equal(/\b20\d\d\b/.test(words), false, words);
  }
});

test('a published vote first paints only "reading", so the server and the browser draw the same, and nothing is asked yet', () => {
  for (const locale of ['en', 'tr']) {
    const page = draw(createElement(VotePanel, { contractId: CONTRACT_ID, locale }));
    assert.deepEqual(bareKeys(page), []);
    assert.equal(wordsOf(page).trim(), t('vote.reading', locale));
    assert.equal(page.includes('stellar.expert'), false, 'no link to Stellar Expert before the page knows where it shows');
  }
});

test('the owner’s form starts with the question, two choices, the end day and the reset note, and no way below two', () => {
  for (const locale of ['en', 'tr']) {
    const page = draw(
      createElement(OpenQuestionForm, {
        busy: false,
        contractId: CONTRACT_ID,
        locale,
        onBusy: () => {},
        onOpened: () => {},
        ownerWallet: FRIEND.publicKey(),
      }),
    );
    const words = wordsOf(page);
    assert.deepEqual(bareKeys(page), []);
    for (const key of ['vote.form.question', 'vote.form.addChoice', 'vote.form.endDay', 'vote.form.endHint', 'vote.form.resetNote', 'vote.form.submit']) {
      assert.ok(words.includes(t(key, locale)), `${locale} ${key}`);
    }
    assert.ok(words.includes(t('vote.form.choice', locale, { number: '1' })) && words.includes(t('vote.form.choice', locale, { number: '2' })));
    assert.equal(words.includes(t('vote.form.choice', locale, { number: '3' })), false);
    // Two choices are the fewest, so neither has a remove button yet; the form never offers a cancel it was not given.
    assert.equal(page.includes(t('vote.form.removeChoice', locale, { number: '1' })), false);
    assert.equal(words.includes(t('vote.form.cancel', locale)), false);
    // Every control is a kit piece: none of the browser's own.
    assert.equal(/<(?:button|input)(?![^>]*data-slot)/.test(page), false, 'a control without the kit’s mark');
  }
});
