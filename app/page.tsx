import { Badge } from '@/components/ui/badge';

import { getLocale, t } from '../lib/i18n/index.js';
import { loadContractRecord } from '../lib/stellar/server.ts';

import { VotePanel } from './vote-panel.tsx';
import { VoteSample } from './vote-sample.tsx';

/**
 * The starting page: a vote on Stellar's test network.
 *
 * `data-tellop-app-marker` is what Tellop's health probe looks for: a page that
 * renders it has really mounted, which is the difference between "ready" and the
 * white-screen state. Keep it on the outermost
 * element of the first page.
 *
 * The vote is this app's own contract, `contracts/vote/`. Tellop writes its
 * record, `stellar/contracts/vote.json`, when the person publishes it, so this
 * page reads that record on every request (`loadContractRecord`, never an
 * import: it is not there until then) and hands the contract's address to the
 * browser. Until then the page shows a sample question, marked as one, and
 * asks the network nothing. After, the browser reads the vote itself
 * (`vote-panel.tsx`): the server reaches no network. The line saying the contract
 * works only on the test network and has had no independent audit stays as
 * long as the page uses it; no line calls the contract checked, reviewed or safe.
 *
 * A vote app shows no notes and no fundraiser, so the kit's notes demo and
 * its fundraiser example are not on this page.
 *
 * Every piece here comes from the component kit under `components/ui/`, which
 * names no colour, corner or face of its own. The vote's look (glass panels,
 * capsule buttons; light, like the kit) is `vote-look.css`,
 * switched on by the `vote-look` class below.
 */
export const dynamic = 'force-dynamic';

export default async function Page() {
  const locale = getLocale();
  const record = await loadContractRecord('vote');
  const contractId = record.published ? record.contractId : null;

  return (
    <main className="starting-page vote-look" data-tellop-app-marker="ok">
      <h1>{t('app.title', locale)}</h1>
      <p className="tagline">{t('app.tagline', locale)}</p>

      <section aria-labelledby="vote-title" className="mt-9 flex flex-col gap-6">
        <header className="vote-head flex flex-col items-start gap-3">
          <Badge variant="outline">{t('stellar.testNetwork', locale)}</Badge>
          <h2 className="m-0 text-2xl" id="vote-title">
            {t('vote.title', locale)}
          </h2>
          <p className="vote-lead m-0">{t('vote.intro', locale)}</p>
          <p className="m-0 text-sm text-muted-foreground">{t('vote.testOnly', locale)}</p>
          <p className="m-0 text-sm text-muted-foreground">{t('vote.notAudited', locale)}</p>
        </header>

        {contractId === null ? <VoteSample locale={locale} /> : <VotePanel contractId={contractId} locale={locale} />}
      </section>
    </main>
  );
}
