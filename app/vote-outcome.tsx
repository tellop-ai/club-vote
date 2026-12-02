'use client';

import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';
import { insideTellopPreview } from '../lib/stellar/freighter.ts';
import { explorerContractUrl, explorerTxUrl } from '../lib/stellar/network.ts';

import { failureWords } from './vote-view.ts';
import type { VoteFailure } from './vote-view.ts';

/** How a signed step ended. `hash` is set when the change is, or may be, on the network. */
export type VoteOutcome =
  | { readonly ok: true; readonly hash: string; readonly words: string }
  | ({ readonly ok: false; readonly hash: string | null } & VoteFailure);

/**
 * How a signed step ended, in words. Outside Tellop's preview, a change that
 * went through (or failed on the network, or may still go through) gets its
 * link to Stellar Expert, and a change that went through also links to the
 * vote's contract there. The preview refuses new windows, and no wallet runs
 * there to make a change anyway, so it shows no links.
 */
export function VoteOutcomeLine(props: {
  readonly outcome: VoteOutcome | null;
  readonly contractId: string;
  readonly locale: Locale;
}) {
  const { outcome, locale } = props;
  if (outcome === null) return null;
  const linksShown = !insideTellopPreview();
  const changeLink = linksShown && outcome.hash !== null ? explorerTxUrl(outcome.hash) : null;
  const contractLink = linksShown && outcome.ok ? explorerContractUrl(props.contractId) : null;
  return (
    <div className="flex flex-col items-start gap-1">
      {outcome.ok ? (
        <p className="m-0 text-sm" role="status">
          {outcome.words}
        </p>
      ) : (
        <p className="m-0 text-sm text-destructive" role="alert">
          {failureWords(outcome, locale)}
        </p>
      )}
      {changeLink === null ? null : (
        <a className="text-sm underline underline-offset-4" href={changeLink} rel="noopener noreferrer" target="_blank">
          {t('vote.seeChange', locale)}
        </a>
      )}
      {contractLink === null ? null : (
        <a className="text-sm underline underline-offset-4" href={contractLink} rel="noopener noreferrer" target="_blank">
          {t('vote.seeContract', locale)}
        </a>
      )}
    </div>
  );
}
