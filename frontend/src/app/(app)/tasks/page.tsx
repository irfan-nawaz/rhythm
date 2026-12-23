'use client';

import { useQuery } from '@tanstack/react-query';
import { BellOff, BellRing, Dumbbell, Plus, Scale, UtensilsCrossed } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { EmptyState, ErrorNote, Loading, PageHeader } from '@/components/kit';
import { useMe } from '@/components/me';
import { useScheduleText } from '@/components/schedule-text';
import { TaskEditor } from '@/components/task-editor';
import { Button } from '@/components/ui/button';
import { api, errorMessage, type AutoComplete, type Group, type Task } from '@/lib/api';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/utils';

export default function TasksPage() {
  const t = useTranslations('tasks');
  const locale = useLocale();
  const me = useMe();
  const [editing, setEditing] = useState<Task | null>(null);
  const [open, setOpen] = useState(false);
  const tasks = useQuery({ queryKey: ['tasks'], queryFn: () => api.get<{ tasks: Task[] }>('/api/tasks') });
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => api.get<{ groups: Group[] }>('/api/groups') });
  const scheduleText = useScheduleText();

  const openEditor = (task: Task | null) => {
    setEditing(task);
    setOpen(true);
  };

  if (tasks.isPending || groups.isPending) return <Loading />;
  if (tasks.isError) return <ErrorNote message={errorMessage(tasks.error)} onRetry={() => tasks.refetch()} />;
  if (groups.isError) return <ErrorNote message={errorMessage(groups.error)} onRetry={() => groups.refetch()} />;

  const byGroup = groups.data.groups
    .map((g) => ({ group: g, tasks: tasks.data.tasks.filter((task) => task.groupId === g.id) }))
    .filter((entry) => entry.tasks.length > 0);

  return (
    <>
      <PageHeader
        title={t('title')}
        action={
          <Button onClick={() => openEditor(null)}>
            <Plus aria-hidden />
            {t('newTask')}
          </Button>
        }
      />

      {byGroup.length === 0 ? (
        <EmptyState title={t('emptyTitle')} description={t('emptyBody')} />
      ) : (
        byGroup.map(({ group, tasks: list }) => (
          <section key={group.id} aria-labelledby={`g-${group.id}`} className="mb-8">
            <h2 id={`g-${group.id}`} className="mb-2 font-bold text-muted-foreground">
              {group.name}
            </h2>
            <ul className="divide-y">
              {list.map((task) => (
                <li key={task.id}>
                  <button
                    type="button"
                    onClick={() => openEditor(task)}
                    className={cn('flex min-h-16 w-full items-center gap-3 rounded-xl px-2 py-3 text-left hover:bg-muted', !task.active && 'opacity-60')}
                  >
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-xl" aria-hidden>
                      {task.emoji || '•'}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">{task.title}</span>
                      <span className="block truncate text-sm text-muted-foreground">
                        {scheduleText(task)}
                        {task.amount ? `, ${formatMoney(task.amount, me.currency ?? 'INR', locale)}` : ''}
                        {task.assigneeName ? `, ${task.assigneeName}` : ''}
                      </span>
                    </span>
                    {!task.active ? <span className="text-sm font-semibold text-muted-foreground">{t('paused')}</span> : null}
                    {task.active && task.autoComplete ? <TicksWith kind={task.autoComplete} /> : null}
                    {task.active && task.notify && task.escalateName ? (
                      <BellRing size={18} className="shrink-0 text-muted-foreground" aria-label={t('tells', { name: task.escalateName })} />
                    ) : null}
                    {task.active && !task.notify ? <BellOff size={18} className="text-muted-foreground" aria-label={t('noReminder')} /> : null}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))
      )}

      <TaskEditor open={open} onOpenChange={setOpen} task={editing} groups={groups.data.groups} />
    </>
  );
}

/** What logging ticks this task off: a workout, your weight or a meal. */
function TicksWith({ kind }: { kind: AutoComplete }) {
  const t = useTranslations('tasks');
  const Icon = kind === 'workout' ? Dumbbell : kind === 'weight' ? Scale : UtensilsCrossed;
  return <Icon size={18} className="shrink-0 text-muted-foreground" aria-label={t('ticksWith', { thing: t(`things.${kind}`) })} />;
}
