'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { toast } from 'sonner';

/**
 * Live updates over Server-Sent Events. When someone in your family ticks off
 * a shared task, or a reminder goes out, the API sends an event on this
 * connection and the affected data is refetched.
 *
 * EventSource reconnects by itself, so a deploy that closes the connection
 * (or a phone going offline) needs no special handling here.
 */
export function useLiveUpdates(): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    const source = new EventSource('/api/events', { withCredentials: true });

    const refresh = (...keys: string[]) => keys.forEach((key) => queryClient.invalidateQueries({ queryKey: [key] }));

    // A paid bill changes money too.
    source.addEventListener('task.changed', () => refresh('today', 'tasks', 'calendar', 'money', 'dashboard'));
    source.addEventListener('money.changed', () => refresh('money', 'dashboard'));
    // Someone in the family changed the plan, a recipe, or ticked something at the shop.
    source.addEventListener('kitchen.changed', () => refresh('kitchen', 'dashboard'));
    // Private to one person: their weight or a workout, saved on another device.
    source.addEventListener('fitness.changed', () => refresh('weight', 'workouts', 'workout', 'routines', 'dashboard'));
    // Ask Rhythm took a step, answered, or an AI app prepared a change.
    source.addEventListener('assistant.changed', () => refresh('assistant', 'dashboard'));
    source.addEventListener('group.changed', () => refresh('groups', 'group', 'today', 'dashboard'));
    source.addEventListener('notification', (event) => {
      try {
        const data = JSON.parse((event as MessageEvent<string>).data) as { title?: string; body?: string };
        toast(data.title ?? 'Rhythm', { description: data.body });
      } catch {
        // ignore malformed events
      }
      refresh('notifications', 'dashboard');
    });

    return () => source.close();
  }, [queryClient]);
}
