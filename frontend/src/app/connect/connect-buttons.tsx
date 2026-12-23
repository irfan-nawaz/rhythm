'use client';

import { useMutation } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { BusyButton } from '@/components/kit';
import { api, errorMessage } from '@/lib/api';

/** Sends the answer, then goes back to the app, which is told either way. */
export function ConnectButtons({ request }: { request: Record<string, string> }) {
  const t = useTranslations('connect');
  const answer = useMutation({
    mutationFn: (allow: boolean) => api.post<{ back: string }>('/api/oauth/authorize', { request, allow }),
    onSuccess: ({ back }) => window.location.assign(back),
    onError: (err) => toast.error(errorMessage(err)),
  });
  // Stays busy while the browser is on its way to the app.
  const waiting = answer.isPending || answer.isSuccess;
  return (
    <div className="mt-6 flex flex-col gap-3">
      <BusyButton busy={waiting && answer.variables} disabled={waiting} onClick={() => answer.mutate(true)}>
        {t('allow')}
      </BusyButton>
      <BusyButton variant="secondary" busy={waiting && !answer.variables} disabled={waiting} onClick={() => answer.mutate(false)}>
        {t('deny')}
      </BusyButton>
    </div>
  );
}
