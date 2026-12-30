'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUp, Check, ChevronLeft, CircleAlert, Dumbbell, LifeBuoy, ListChecks, PenLine, Square, SquarePen, Undo2, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { toast } from 'sonner';
import { DraftCard } from '@/components/draft-card';
import { BusyButton, EmptyState, ErrorNote, FormField, Loading, Sheet } from '@/components/kit';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { api, errorMessage, type AssistantDraft, type AssistantMessage, type AssistantResponse } from '@/lib/api';

const KEY = ['assistant'];
const MAX_LENGTH = 2000;
const isOpen = (m: AssistantMessage | undefined) => m?.status === 'queued' || m?.status === 'working';

/** Things to try. The ones with somebody's own numbers go into the box first, to change them. */
const SUGGESTIONS = {
  home: [
    { key: 'today', icon: ListChecks },
    { key: 'remind', icon: ListChecks, edit: true },
    { key: 'train', icon: Dumbbell },
    { key: 'reminder', icon: LifeBuoy },
  ],
  fitness: [
    { key: 'train', icon: Dumbbell },
    { key: 'bench', icon: Dumbbell, edit: true },
    { key: 'log', icon: Dumbbell, edit: true },
    { key: 'weight', icon: Dumbbell },
  ],
} as const satisfies Record<string, { key: string; icon: LucideIcon; edit?: boolean }[]>;

/**
 * Ask Rhythm: one conversation. The answer is worked out in the background, so
 * this page only shows what the server has: a live event says when to look
 * again, and leaving the page doesn't lose anything.
 */
export function AskView({ about }: { about: keyof typeof SUGGESTIONS }) {
  const t = useTranslations('ask');
  const tNav = useTranslations('nav');
  const queryClient = useQueryClient();
  const chat = useQuery({
    queryKey: KEY,
    queryFn: () => api.get<AssistantResponse>('/api/assistant'),
    // The live event is quicker; this is for when that connection is down.
    refetchInterval: ({ state }) => (isOpen(state.data?.chat?.messages.at(-1)) ? 3000 : false),
  });
  const [text, setText] = useState('');
  // "New chat" was tapped. The last one stays until the first question of the new one, so there's a way back.
  const [startedNew, setStartedNew] = useState(false);
  // Cards from other apps leave the list once they're answered; keep showing what became of them.
  const [answered, setAnswered] = useState<AssistantDraft[]>([]);
  const box = useRef<HTMLTextAreaElement>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: KEY });

  const messages = startedNew ? [] : (chat.data?.chat?.messages ?? []);
  const working = isOpen(messages.at(-1));

  const ask = useMutation({
    mutationFn: (question: string) => api.post<{ chatId: string }>('/api/assistant/messages', { text: question, chatId: startedNew ? null : chat.data?.chat?.id }),
    // Until the new messages are here, the question shows from memory.
    onSuccess: async () => {
      await refresh();
      setStartedNew(false);
    },
    onError: (err, question) => {
      toast.error(errorMessage(err));
      setText((current) => current || question);
      void refresh();
    },
  });
  const stop = useMutation({ mutationFn: () => api.post('/api/assistant/stop', {}), onSuccess: refresh, onError: (err) => toast.error(errorMessage(err)) });

  const send = (question: string) => {
    const trimmed = question.trim();
    if (!trimmed || working || ask.isPending) return;
    ask.mutate(trimmed);
    setText('');
  };
  const edit = (question: string) => {
    setText(question);
    box.current?.focus();
  };

  const end = useScrollToEnd(messages, ask.isPending);

  if (chat.isPending) return <Loading />;
  if (chat.isError) return <ErrorNote message={errorMessage(chat.error)} onRetry={() => chat.refetch()} />;

  const { available, fromApps } = chat.data;
  const cards = [...fromApps, ...answered.filter((a) => !fromApps.some((d) => d.id === a.id))];
  const empty = messages.length === 0 && !ask.isPending;

  return (
    // At least as tall as the window, so the box to write in sits at the bottom from the start.
    // The margins undo the room below that the other pages leave above the phone's bottom bar.
    <div className="-mb-[calc(3.25rem-env(safe-area-inset-bottom))] flex min-h-[calc(100dvh-3.75rem-env(safe-area-inset-bottom))] flex-col md:-mb-12 md:min-h-dvh">
      <header className="sticky top-0 z-20 -mx-2 mb-4 flex min-h-19 items-center gap-1 bg-background px-2 py-4 md:py-5">
        <Button asChild variant="ghost" size="icon" className="-ml-3 md:hidden">
          <Link href="/home" aria-label={tNav('home')}>
            <ChevronLeft aria-hidden className="size-5" />
          </Link>
        </Button>
        <h1 className="flex-1 text-[1.75rem] leading-tight font-bold">{t('title')}</h1>
        {!available || (empty && !startedNew) ? null : (
          <Button
            variant="secondary"
            disabled={working || ask.isPending}
            onClick={() => {
              setStartedNew(!startedNew);
              box.current?.focus();
            }}
          >
            {startedNew ? <Undo2 aria-hidden /> : <SquarePen aria-hidden />}
            {t(startedNew ? 'backToChat' : 'newChat')}
          </Button>
        )}
      </header>

      {cards.length > 0 ? (
        <section aria-labelledby="from-apps" className="mb-8">
          <h2 id="from-apps" className="text-lg font-bold">
            {t('card.waitingTitle')}
          </h2>
          <p className="mb-3 text-muted-foreground">{t('card.waitingBody')}</p>
          <div className="flex flex-col gap-3">
            {cards.map((d) => (
              <DraftCard key={d.id} draft={answered.find((a) => a.id === d.id) ?? d} onAnswered={(draft) => setAnswered((all) => [...all.filter((a) => a.id !== draft.id), draft])} />
            ))}
          </div>
        </section>
      ) : null}

      {!available ? (
        <EmptyState title={t('unavailableTitle')} description={t('unavailableBody')} />
      ) : (
        <>
          {empty ? (
            <Start about={about} onSend={send} onEdit={edit} />
          ) : (
            <div role="log" aria-label={t('conversation')} className="flex flex-1 flex-col gap-6 pb-6">
              {messages.map((m, i) => {
                const last = i === messages.length - 1 && !ask.isPending;
                return <Message key={m.id} message={m} last={last} onRetry={last ? () => send(messages[i - 1]?.text ?? '') : undefined} />;
              })}
              {ask.isPending ? (
                <>
                  <Question text={ask.variables} />
                  <Working />
                </>
              ) : null}
            </div>
          )}
          <Notes
            sentOut={chat.data.sentOut}
            days={chat.data.keptDays}
            replaces={startedNew && !ask.isPending}
            chatId={!empty && !working && !ask.isPending ? (chat.data.chat?.id ?? null) : null}
          />
          <div ref={end} />
          <Composer box={box} text={text} onText={setText} onSend={() => send(text)} working={working} stopping={stop.isPending} onStop={() => stop.mutate()} />
        </>
      )}
    </div>
  );
}

/** Keeps the end of the conversation in view, unless somebody scrolled up to read. */
function useScrollToEnd(messages: AssistantMessage[], sending: boolean): RefObject<HTMLDivElement | null> {
  const end = useRef<HTMLDivElement>(null);
  const last = messages.at(-1);
  const first = useRef(true);
  useEffect(() => {
    if (messages.length === 0 && !sending) return;
    const distance = document.documentElement.scrollHeight - window.scrollY - window.innerHeight;
    // A new answer with its cards adds a screenful at most; further away than that, they're reading.
    if (first.current || sending || distance < window.innerHeight) {
      const calm = first.current || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: calm ? 'instant' : 'smooth' });
    }
    first.current = false;
  }, [messages.length, last?.status, last?.steps.length, sending]);
  return end;
}

// ------------------------------------------------------------------ an empty chat

function Start({ about, onSend, onEdit }: { about: keyof typeof SUGGESTIONS; onSend: (text: string) => void; onEdit: (text: string) => void }) {
  const t = useTranslations('ask');
  return (
    <div className="flex flex-1 flex-col pb-6">
      <h2 className="text-2xl font-bold">{t('emptyTitle')}</h2>
      <p className="mt-1 max-w-prose text-muted-foreground">{t('emptyBody')}</p>
      <ul aria-label={t('suggestionsLabel')} className="mt-6 flex flex-col gap-2">
        {SUGGESTIONS[about].map((s) => {
          const Icon = s.icon;
          const text = t(`suggestions.${s.key}`);
          const edit = 'edit' in s;
          return (
            <li key={s.key}>
              <button
                type="button"
                onClick={() => (edit ? onEdit(text) : onSend(text))}
                className="flex min-h-14 w-full items-center gap-3 rounded-2xl bg-muted px-4 py-3 text-left font-semibold outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring"
              >
                <Icon size={20} aria-hidden className="shrink-0 text-muted-foreground" />
                <span className="flex-1">{text}</span>
                {edit ? <PenLine size={16} aria-hidden className="shrink-0 text-muted-foreground" /> : null}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ------------------------------------------------------------------ the conversation

function Question({ text }: { text: string }) {
  const t = useTranslations('ask');
  return (
    <p className="max-w-[85%] self-end rounded-3xl rounded-br-lg bg-muted px-4 py-2.5 break-words whitespace-pre-wrap">
      <span className="sr-only">{t('you')}: </span>
      {text}
    </p>
  );
}

function Message({ message: m, last, onRetry }: { message: AssistantMessage; last: boolean; onRetry?: () => void }) {
  const t = useTranslations('ask');
  if (m.role === 'person') return <Question text={m.text} />;
  const cards = m.drafts.map((d) => <DraftCard key={d.id} draft={d} />);
  return (
    <div className="flex flex-col gap-3">
      <span className="sr-only">Rhythm: </span>
      <Steps message={m} />
      {isOpen(m) ? <Working queued={m.status === 'queued'} /> : null}
      {m.text ? <Answer text={m.text} /> : null}
      {m.fallback && m.model ? <p className="text-sm text-muted-foreground">{t(m.model.startsWith('claude-') ? 'byClaude' : 'byOwn')}</p> : null}
      {m.status === 'stopped' ? <p className="text-muted-foreground">{t('stopped')}</p> : null}
      {m.status === 'failed' ? (
        <div role="alert" className="flex items-start gap-3 rounded-2xl bg-late-soft px-4 py-3 text-late-ink">
          <CircleAlert size={20} aria-hidden className="mt-0.5 shrink-0" />
          <div className="flex-1">
            <p>{t(`errors.${m.error ?? 'broken'}`)}</p>
            {onRetry ? (
              <Button variant="link" className="h-auto p-0 text-late-ink underline has-[>svg]:px-0" onClick={onRetry}>
                {t('tryAgain')}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
      {cards.length > 0 ? <div className="flex flex-col gap-3">{cards}</div> : null}
      {last && m.model && m.status === 'done' ? <Report answer={m} /> : null}
    </div>
  );
}

/** The way to say an answer was wrong. It shares this one answer with whoever runs the server, so it says so first. */
function Report({ answer }: { answer: AssistantMessage }) {
  const t = useTranslations('ask.report');
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [comment, setComment] = useState('');
  const report = useMutation({
    mutationFn: () => api.post(`/api/assistant/answers/${answer.id}/report`, { comment }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: KEY });
      setOpen(false);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  if (answer.reported && !open) return <p className="text-sm text-muted-foreground">{t('sent')}</p>;
  return (
    <>
      <Button variant="link" className="h-auto self-start p-0 text-sm text-muted-foreground underline" onClick={() => setOpen(true)}>
        {t('ask')}
      </Button>
      <Sheet open={open} onOpenChange={setOpen} title={t('title')} description={t('shares')}>
        <form
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            report.mutate();
          }}
        >
          <FormField label={t('comment')} hint={t('commentHint')}>
            {(id) => <Textarea id={id} value={comment} onChange={(e) => setComment(e.target.value)} maxLength={1000} rows={3} />}
          </FormField>
          <BusyButton type="submit" className="self-end" busy={report.isPending}>
            {t('send')}
          </BusyButton>
        </form>
      </Sheet>
    </>
  );
}

/** What it looked at, so an answer isn't a black box. Changes show up as cards instead. */
function Steps({ message }: { message: AssistantMessage }) {
  const t = useTranslations('ask');
  const looked = message.steps.filter((s) => s.ok && t.has(`steps.${s.tool}` as 'steps.look_at_day'));
  const titles = [...new Set(looked.map((s) => t(`steps.${s.tool}` as 'steps.look_at_day')))];
  if (titles.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1 text-sm text-muted-foreground">
      {titles.map((title) => (
        <li key={title} className="flex items-center gap-1.5">
          <Check size={14} aria-hidden className="shrink-0" />
          {title}
        </li>
      ))}
    </ul>
  );
}

/** Usually there within a second; "waiting" only shows when another question is in front. */
function Working({ queued = false }: { queued?: boolean }) {
  const t = useTranslations('ask');
  const [long, setLong] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setLong(true), 4000);
    return () => clearTimeout(id);
  }, []);
  return (
    <p className="flex items-center gap-2 text-muted-foreground">
      <Spinner />
      {t(queued && long ? 'waiting' : 'thinking')}
    </p>
  );
}

/** Plain text with "- " and "1. " lists, as the model writes it. */
function Answer({ text }: { text: string }) {
  const blocks: { list: 'ul' | 'ol' | null; lines: string[] }[] = [];
  for (const line of text.split('\n')) {
    const item = /^\s*(?:(-)|\d+[.)])\s+(.*)$/.exec(line);
    const list = item ? (item[1] ? 'ul' : 'ol') : null;
    const content = item ? item[2]! : line.trim();
    if (!content) continue;
    const last = blocks.at(-1);
    if (list && last?.list === list) last.lines.push(content);
    else blocks.push({ list, lines: [content] });
  }
  return (
    <div className="flex flex-col gap-2 break-words">
      {blocks.map(({ list: List, lines }, i) =>
        List ? (
          <List key={i} className={List === 'ul' ? 'list-disc space-y-1 pl-5' : 'list-decimal space-y-1 pl-5'}>
            {lines.map((line, n) => (
              <li key={n}>{line}</li>
            ))}
          </List>
        ) : (
          <p key={i}>{lines[0]}</p>
        ),
      )}
    </div>
  );
}

/** Where the words go, how long they're kept, and how to be rid of them now. */
function Notes({ sentOut, days, replaces, chatId }: { sentOut: AssistantResponse['sentOut']; days: number; replaces: boolean; chatId: string | null }) {
  const t = useTranslations('ask');
  const queryClient = useQueryClient();
  const [sure, setSure] = useState(false);
  // The question opens under the box to write in, so bring it into view.
  useEffect(() => {
    if (sure) window.scrollTo({ top: document.documentElement.scrollHeight });
  }, [sure]);
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/api/assistant/chats/${id}`),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: KEY });
      setSure(false);
      toast.success(t('deleted'));
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <div className="pb-4 text-sm text-muted-foreground">
      <p>
        {t(({ never: 'private', always: 'claude', when_down: 'whenDown' } as const)[sentOut])} {t('kept', { days })} {replaces ? t('replaces') : null}
      </p>
      {chatId && !sure ? (
        <Button variant="link" className="h-auto p-0 text-sm text-muted-foreground underline" onClick={() => setSure(true)}>
          {t('deleteChat')}
        </Button>
      ) : null}
      {chatId && sure ? (
        <div role="group" aria-label={t('deleteChat')} className="mt-3 flex flex-wrap items-center gap-2 text-foreground">
          <p className="w-full sm:w-auto sm:flex-1">{t('deleteConfirm')}</p>
          <Button size="sm" variant="secondary" onClick={() => setSure(false)}>
            {t('deleteNo')}
          </Button>
          <Button size="sm" variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate(chatId)}>
            {t('deleteYes')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function Composer({
  box,
  text,
  onText,
  onSend,
  working,
  stopping,
  onStop,
}: {
  box: RefObject<HTMLTextAreaElement | null>;
  text: string;
  onText: (text: string) => void;
  onSend: () => void;
  working: boolean;
  stopping: boolean;
  onStop: () => void;
}) {
  const t = useTranslations('ask');
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // While picking a word in a Hindi keyboard, Enter belongs to the keyboard.
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    onSend();
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSend();
      }}
      // Above the bottom bar on phones, at the bottom of the window elsewhere. The strip under it
      // hides what scrolls by between the two, whatever the text size.
      className="sticky bottom-[calc(3.75rem+env(safe-area-inset-bottom))] z-20 -mx-2 bg-background px-2 pt-1 pb-3 after:absolute after:inset-x-0 after:top-full after:h-3 after:bg-background md:bottom-0 md:pb-6 md:after:hidden"
    >
      <div className="flex items-end gap-2 rounded-3xl border border-input bg-background p-1.5 shadow-sm focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/40">
        <Textarea
          ref={box}
          value={text}
          onChange={(e) => onText(e.target.value)}
          onKeyDown={onKeyDown}
          maxLength={MAX_LENGTH}
          rows={1}
          enterKeyHint="send"
          aria-label={t('placeholder')}
          placeholder={t('placeholder')}
          className="max-h-40 min-h-11 flex-1 resize-none border-0 bg-transparent px-3 py-2.5 shadow-none focus-visible:ring-0 md:text-base dark:bg-transparent"
        />
        {working ? (
          <Button type="button" size="icon" variant="secondary" className="shrink-0 rounded-full" aria-label={t('stop')} disabled={stopping} onClick={onStop}>
            <Square aria-hidden fill="currentColor" className="size-3.5" />
          </Button>
        ) : (
          <Button type="submit" size="icon" className="shrink-0 rounded-full" aria-label={t('send')} disabled={!text.trim()}>
            <ArrowUp aria-hidden className="size-5" />
          </Button>
        )}
      </div>
    </form>
  );
}
