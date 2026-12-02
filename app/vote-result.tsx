import type { ReactNode } from 'react';

import { Progress, ProgressLabel, ProgressValue } from '@/components/ui/progress';

import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';

import { tally, votesWords } from './vote-view.ts';

/**
 * One question's result: each choice with its count and a bar, and the total.
 *
 * Drawn the same way for the sample question (before the contract is
 * published) and for a question read from the test network, so the two can
 * never look different. A bar is the kit's `Progress`, told the page's
 * language. `vote-look.css` draws it: the choice with the most votes
 * (`data-leading`, every one tied for most) fills in the accent, the others in
 * its soft shade, and every word beside a bar stays in the foreground colour.
 * `data-mark` names the choice's chart mark, for a look that colours each
 * choice its own way.
 *
 * Choices are the owner's own words and show as plain text.
 */
export function QuestionResult(props: {
  readonly text: string;
  readonly choices: readonly string[];
  readonly votes: readonly number[];
  readonly locale: Locale;
  /** Under each bar, where a choice can be picked. */
  readonly children?: ReactNode;
}) {
  const { locale } = props;
  const result = tally(props.choices, props.votes);
  const most = Math.max(0, ...result.rows.map((row) => row.count));
  return (
    <div className="flex flex-col gap-5">
      <p className="vote-question m-0 text-lg font-medium">{props.text}</p>
      <ol className="vote-results m-0 flex list-none flex-col gap-4 p-0">
        {result.rows.map((row) => (
          <li key={row.number}>
            <Progress
              className="vote-bar"
              data-leading={String(most > 0 && row.count === most)}
              data-mark={String(row.mark)}
              locale={locale}
              value={row.percent}
            >
              <ProgressLabel className="min-w-0 break-words text-foreground">
                {row.choice}
                <span className="ml-2 font-normal text-muted-foreground">{votesWords(row.count, locale)}</span>
              </ProgressLabel>
              <ProgressValue className="text-foreground" />
            </Progress>
          </li>
        ))}
      </ol>
      <p className="vote-total m-0 text-sm">{t('vote.total', locale, { count: String(result.total) })}</p>
      {props.children}
    </div>
  );
}
