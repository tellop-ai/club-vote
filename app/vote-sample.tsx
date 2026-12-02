import { Badge } from '@/components/ui/badge';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';

import { QuestionResult } from './vote-result.tsx';

/** The sample's counts, fixed here: they are an example, never read from anywhere. */
const SAMPLE_VOTES: readonly number[] = Object.freeze([12, 7, 5]);

/**
 * Before the contract is published: a calm word on how the vote goes live, and
 * a sample question, clearly marked as one, so the page looks finished.
 * Nothing is asked of the network, and there is no wallet action to take yet.
 * The sample has no date of its own: a date would be drawn in the server's
 * time, not the reader's.
 */
export function VoteSample({ locale }: { readonly locale: Locale }) {
  const choices = [t('vote.sample.choiceOne', locale), t('vote.sample.choiceTwo', locale), t('vote.sample.choiceThree', locale)];
  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>{t('vote.notPublishedTitle', locale)}</CardTitle>
          <CardDescription>{t('vote.notPublished', locale)}</CardDescription>
        </CardHeader>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t('vote.currentTitle', locale)}</CardTitle>
          <CardAction>
            <Badge variant="secondary">{t('vote.sample.badge', locale)}</Badge>
          </CardAction>
          <CardDescription>{t('vote.sample.note', locale)}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          <QuestionResult choices={choices} locale={locale} text={t('vote.sample.question', locale)} votes={SAMPLE_VOTES}>
            <p className="m-0 text-sm text-muted-foreground">{t('vote.sample.ends', locale)}</p>
          </QuestionResult>
          <p className="m-0 text-sm text-muted-foreground">{t('vote.public', locale)}</p>
        </CardContent>
      </Card>
    </>
  );
}
