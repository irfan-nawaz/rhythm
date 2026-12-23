import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { getConnectRequest, getMe } from '@/lib/server-api';
import { ConnectButtons } from './connect-buttons';

export const metadata: Metadata = { title: 'Connect an app', robots: { index: false, follow: false } };

/**
 * Another AI app, such as Claude, sends people here to sign in to Rhythm and
 * let it in. The API has checked who is asking and where it wants to go back
 * to; this page asks the person, and the buttons send their answer.
 */
export default async function ConnectPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) if (typeof value === 'string') query.set(key, value);

  const me = await getMe();
  if (!me) redirect(`/login?next=${encodeURIComponent(`/connect?${query}`)}`);

  const t = await getTranslations('connect');
  const request = await getConnectRequest(query);
  if (request && 'back' in request) redirect(request.back); // the app hears what's wrong with its link
  if (!request) {
    return (
      <Page>
        <h1 className="text-2xl font-bold">{t('invalidTitle')}</h1>
        <p className="mt-2 text-muted-foreground">{t('invalidBody')}</p>
        <Button asChild variant="secondary" className="mt-6 self-start">
          <Link href="/home">{t('goHome')}</Link>
        </Button>
      </Page>
    );
  }

  const { name, host } = request.app;
  return (
    <Page>
      <h1 className="text-2xl font-bold break-words">{t('title', { app: name })}</h1>
      <p className="mt-2 text-muted-foreground">{host ? t('goesTo', { host }) : t('onThisComputer')}</p>
      <h2 className="mt-6 font-semibold">{t('can')}</h2>
      <ul className="mt-1 list-disc space-y-1 pl-5">
        <li>{t('canSee')}</li>
        <li>{t('canPrepare')}</li>
      </ul>
      <h2 className="mt-4 font-semibold">{t('cannot')}</h2>
      <ul className="mt-1 list-disc space-y-1 pl-5">
        <li>{t('cannotChange')}</li>
        <li>{t('cannotSee')}</li>
      </ul>
      <p className="mt-4 text-muted-foreground">{t('sent', { app: name })}</p>
      <ConnectButtons request={Object.fromEntries(query)} />
      <p className="mt-6 text-sm text-muted-foreground">{t('signedInAs', { email: me.email })}</p>
    </Page>
  );
}

function Page({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center px-5 py-12">
      <p className="mb-8 text-4xl font-bold">Rhythm</p>
      {children}
    </main>
  );
}
