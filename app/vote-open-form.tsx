'use client';

import { useId, useState } from 'react';
import type { FormEvent } from 'react';

import { tr as turkishCalendar } from 'date-fns/locale/tr';
import { Plus, X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { DateField } from '@/components/ui/date-field';
import { Field, FieldDescription, FieldError, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

import { formatDate, formatTime } from '../lib/format.js';
import { t } from '../lib/i18n/index.js';
import type { Locale } from '../lib/i18n/index.js';
import { openQuestion } from '../lib/stellar/vote.ts';

import { ChangeButton, useWait } from './wallet-actions.tsx';
import {
  FIRST_CHOICE_FIELDS,
  canAddChoice,
  canRemoveChoice,
  checkDraft,
  choiceCountWords,
  choiceProblemWords,
  endOfDay,
  endProblemWords,
  questionProblemWords,
} from './vote-form.ts';
import type { DraftProblems } from './vote-form.ts';
import { VoteOutcomeLine } from './vote-outcome.tsx';
import type { VoteOutcome } from './vote-outcome.tsx';

/** One choice field: its own key, so removing one never moves another's words. */
type ChoiceField = { readonly key: number; readonly text: string };

let nextKey = 0;
const newField = (): ChoiceField => ({ key: (nextKey += 1), text: '' });

/**
 * The owner's form to open a new question: the question, two to six choices,
 * the last day of voting, and "Open the question", signed in the owner's
 * Varial wallet.
 *
 * Everything is checked here first, with the contract's own limits
 * (`vote-form.ts`), so the owner is asked to sign only a question the contract
 * can take. The form says the question is open only once the network confirms
 * it (`onOpened`); on any failure the owner's words stay, with the reason.
 * Closing the form forgets its draft: it lives only while the form is shown.
 */
export function OpenQuestionForm(props: {
  readonly locale: Locale;
  readonly contractId: string;
  readonly ownerWallet: string;
  readonly busy: boolean;
  readonly onBusy: (busy: boolean) => void;
  /** The question went through: `hash` is the change's reference on the network. */
  readonly onOpened: (hash: string) => void;
  /** Shown only while a question is already open, to close the form unused. */
  readonly onCancel?: () => void;
}) {
  const { locale, busy } = props;
  const ids = useId();
  const [question, setQuestion] = useState('');
  const [choices, setChoices] = useState<readonly ChoiceField[]>(() => Array.from({ length: FIRST_CHOICE_FIELDS }, newField));
  const [endDay, setEndDay] = useState<string | null>(null);
  const [problems, setProblems] = useState<DraftProblems | null>(null);
  const [failure, setFailure] = useState<VoteOutcome | null>(null);
  const { wait, run } = useWait();

  const setChoice = (key: number, text: string) => setChoices((fields) => fields.map((field) => (field.key === key ? { key, text } : field)));
  const addChoice = () => setChoices((fields) => (canAddChoice(fields.length) ? [...fields, newField()] : fields));
  const removeChoice = (key: number) =>
    setChoices((fields) => (canRemoveChoice(fields.length) ? fields.filter((field) => field.key !== key) : fields));

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setFailure(null);
    const checked = checkDraft({ question, choices: choices.map((field) => field.text), endDay }, Date.now());
    setProblems(checked.ok ? null : checked.problems);
    if (!checked.ok) return;
    const sent = await run((onStage) => openQuestion(props.contractId, props.ownerWallet, checked.call, onStage), props.onBusy);
    if (sent.ok) props.onOpened(sent.hash);
    else setFailure(sent);
  };

  const endsAt = endDay === null ? null : endOfDay(endDay);
  const working = wait !== null;

  return (
    <form className="mt-0 flex flex-col flex-nowrap items-stretch gap-5" noValidate onSubmit={submit}>
      <Field data-invalid={problems?.question != null}>
        <FieldLabel htmlFor={`${ids}-question`}>{t('vote.form.question', locale)}</FieldLabel>
        <Input
          aria-invalid={problems?.question != null}
          autoComplete="off"
          disabled={working}
          id={`${ids}-question`}
          onChange={(event) => setQuestion(event.target.value)}
          value={question}
        />
        <FieldDescription>{t('vote.form.questionHint', locale)}</FieldDescription>
        {problems?.question == null ? null : <FieldError>{questionProblemWords(problems.question, locale)}</FieldError>}
      </Field>

      <FieldSet className="min-w-0 gap-3">
        <FieldLegend variant="label">{t('vote.form.choices', locale)}</FieldLegend>
        {choices.map((field, index) => {
          const problem = problems?.choices[index] ?? null;
          const label = t('vote.form.choice', locale, { number: String(index + 1) });
          return (
            <Field data-invalid={problem !== null} key={field.key}>
              <FieldLabel htmlFor={`${ids}-choice-${field.key}`}>{label}</FieldLabel>
              <div className="flex items-center gap-2">
                <Input
                  aria-invalid={problem !== null}
                  autoComplete="off"
                  disabled={working}
                  id={`${ids}-choice-${field.key}`}
                  onChange={(event) => setChoice(field.key, event.target.value)}
                  value={field.text}
                />
                {canRemoveChoice(choices.length) ? (
                  <Button
                    aria-label={t('vote.form.removeChoice', locale, { number: String(index + 1) })}
                    disabled={working}
                    onClick={() => removeChoice(field.key)}
                    size="icon"
                    type="button"
                    variant="ghost"
                  >
                    <X aria-hidden="true" />
                  </Button>
                ) : null}
              </div>
              {problem === null ? null : <FieldError>{choiceProblemWords(problem, locale)}</FieldError>}
            </Field>
          );
        })}
        <p className="m-0 text-sm text-muted-foreground">{t('vote.form.choiceHint', locale)}</p>
        {problems?.choiceCount == null ? null : (
          <p className="m-0 text-sm text-destructive" role="alert">
            {choiceCountWords(problems.choiceCount, locale)}
          </p>
        )}
        {canAddChoice(choices.length) ? (
          <div>
            <Button disabled={working} onClick={addChoice} type="button" variant="outline">
              <Plus aria-hidden="true" data-icon="inline-start" />
              {t('vote.form.addChoice', locale)}
            </Button>
          </div>
        ) : null}
      </FieldSet>

      <div className="flex flex-col gap-2">
        <DateField
          calendarLocale={locale === 'tr' ? turkishCalendar : undefined}
          className="flex flex-col gap-2 text-sm font-medium"
          disabled={working}
          label={t('vote.form.endDay', locale)}
          onSave={(day: string) => {
            setEndDay(day);
            return day;
          }}
          value={endDay ?? undefined}
          words={{
            choose: t('vote.form.dayChoose', locale),
            invalid: t('vote.form.dayInvalid', locale),
            failed: t('vote.form.dayFailed', locale),
            saved: t('vote.form.dayPicked', locale),
          }}
        />
        <p className="m-0 text-sm text-muted-foreground">{t('vote.form.endHint', locale)}</p>
        <p className="m-0 text-sm text-muted-foreground">{t('vote.form.resetNote', locale)}</p>
        {endsAt === null || problems?.endDay != null ? null : (
          <p className="m-0 text-sm">
            {t('vote.form.endsPreview', locale, {
              date: formatDate(new Date(endsAt * 1000), locale),
              time: formatTime(new Date(endsAt * 1000), locale),
            })}
          </p>
        )}
        {problems?.endDay == null ? null : (
          <p className="m-0 text-sm text-destructive" role="alert">
            {endProblemWords(problems.endDay, locale)}
          </p>
        )}
      </div>

      <VoteOutcomeLine contractId={props.contractId} locale={locale} outcome={failure} />

      <div className="flex flex-wrap items-start gap-3">
        <ChangeButton busy={busy} locale={locale} type="submit" wait={wait}>
          {t('vote.form.submit', locale)}
        </ChangeButton>
        {props.onCancel === undefined ? null : (
          <Button disabled={working} onClick={props.onCancel} type="button" variant="ghost">
            {t('vote.form.cancel', locale)}
          </Button>
        )}
      </div>
    </form>
  );
}
