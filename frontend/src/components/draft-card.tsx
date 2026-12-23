'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Check, CircleAlert, Info } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useId } from 'react';
import { toast } from 'sonner';
import { BusyButton } from '@/components/kit';
import { Button } from '@/components/ui/button';
import { api, errorMessage, type AssistantDraft } from '@/lib/api';

/**
 * A change the assistant, or an AI app, prepared. It says exactly what would
 * change, and nothing happens until its button is tapped: the server makes the
 * change then, with the rights of whoever is signed in.
 */
export function DraftCard({ draft, onAnswered }: { draft: AssistantDraft; onAnswered?: (draft: AssistantDraft) => void }) {
  const t = useTranslations('ask.card');
  const queryClient = useQueryClient();
  const titleId = useId();
  const answer = useMutation({
    mutationFn: (what: 'approve' | 'decline') => api.post<{ draft: AssistantDraft }>(`/api/assistant/drafts/${draft.id}/${what}`, {}),
    onSuccess: async ({ draft: answered }) => {
      onAnswered?.(answered);
      // It could have changed anything in the app, the theme and language included.
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(errorMessage(err));
      void queryClient.invalidateQueries({ queryKey: ['assistant'] });
    },
  });
  // A newer server may have a tool this page doesn't know yet.
  const label = (kind: 'yes' | 'done') => t(t.has(`${kind}.${draft.tool}` as 'yes.other') ? (`${kind}.${draft.tool}` as 'yes.other') : `${kind}.other`);
  const { title, lines, note } = draft.card;
  const open = draft.status === 'waiting';

  return (
    <section aria-labelledby={titleId} className="rounded-3xl border p-4">
      <header className="flex items-baseline justify-between gap-3">
        <h3 id={titleId} className="font-bold">
          {title}
        </h3>
        {draft.app ? <p className="text-sm text-muted-foreground">{t('from', { app: draft.app })}</p> : null}
      </header>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        {lines.map((line, i) => (
          <div key={i} className="col-span-2 grid grid-cols-subgrid items-baseline">
            <dt className="max-w-40 text-muted-foreground sm:max-w-56">{line.label}</dt>
            <dd className="min-w-0 break-words">
              {line.before ? (
                <>
                  <del className="text-muted-foreground">{line.before}</del>
                  <ArrowRight aria-hidden className="mx-1.5 inline size-3.5 text-muted-foreground" />
                </>
              ) : null}
              <span className="font-semibold">{line.value}</span>
            </dd>
          </div>
        ))}
      </dl>
      {note && open ? (
        <p className="mt-3 flex items-start gap-2 rounded-xl bg-late-soft px-3 py-2 text-sm text-late-ink">
          <Info size={16} aria-hidden className="mt-0.5 shrink-0" />
          {note}
        </p>
      ) : null}
      {open ? (
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <Button variant="ghost" disabled={answer.isPending} onClick={() => answer.mutate('decline')}>
            {t('no')}
          </Button>
          <BusyButton
            variant={draft.tool === 'delete_task' ? 'destructive' : 'default'}
            busy={answer.isPending && answer.variables === 'approve'}
            disabled={answer.isPending}
            onClick={() => answer.mutate('approve')}
          >
            {label('yes')}
          </BusyButton>
        </div>
      ) : (
        <p role="status" className="mt-3 flex items-start gap-2 border-t pt-3 text-sm font-semibold">
          {draft.status === 'approved' ? (
            <>
              <Check size={18} aria-hidden className="shrink-0 text-done" />
              <span className="flex-1">{label('done')}</span>
              {draft.href ? (
                <Link href={draft.href} className="underline underline-offset-4">
                  {t('see')}
                </Link>
              ) : null}
            </>
          ) : draft.status === 'failed' ? (
            <>
              <CircleAlert size={18} aria-hidden className="shrink-0 text-late-ink" />
              <span className="text-late-ink">{t('failed', { reason: draft.error ?? '' })}</span>
            </>
          ) : (
            <span className="font-normal text-muted-foreground">{t(draft.status === 'applying' ? 'saving' : 'declined')}</span>
          )}
        </p>
      )}
    </section>
  );
}
