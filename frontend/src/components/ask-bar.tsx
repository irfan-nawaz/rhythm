'use client';

import { MessageCircle } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useMe } from '@/components/me';
import { cn } from '@/lib/utils';

/**
 * The way to Ask Rhythm from a page: looks like the box you're about to type
 * in. Nothing on a server without an assistant.
 */
export function AskBar({ about, className }: { about: 'home' | 'fitness'; className?: string }) {
  const t = useTranslations('ask.pill');
  const { assistant } = useMe();
  if (!assistant) return null;
  return (
    <Link
      href={about === 'home' ? '/ask' : `/ask?about=${about}`}
      className={cn('flex min-h-12 items-center gap-3 rounded-full px-4 text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring', className)}
    >
      <MessageCircle size={20} aria-hidden className="shrink-0" />
      <span className="truncate">{t(about)}</span>
    </Link>
  );
}
