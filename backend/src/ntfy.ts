import { randomInt } from 'node:crypto';
import { config } from './config.js';

// ntfy (https://ntfy.sh) puts reminders in the ntfy app. Rhythm is only a client
// of an ntfy server that runs on its own, shared with other apps or ntfy.sh
// itself (NTFY_URL): the worker publishes each reminder to the person's private
// topic, with Done and Snooze buttons that call Rhythm back over HTTPS
// (api/notifications/reminder-actions.controller.ts).

/** Topic names ntfy accepts. */
export const TOPIC_PATTERN = /^[-_A-Za-z0-9]{1,64}$/;
const TOPIC_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
// A topic's name is all that protects it from being read, like a secret
// calendar link: 24 random characters is about 124 bits, far beyond guessing.
const TOPIC_RANDOM_LENGTH = 24;

/** How long a reminder's Done and Snooze buttons keep working. */
export const ACTION_LINK_TTL_HOURS = 24;

/** A new private topic: the prefix plus 24 random lowercase letters and digits. */
export function newTopic(prefix: string): string {
  let suffix = '';
  for (let i = 0; i < TOPIC_RANDOM_LENGTH; i += 1) suffix += TOPIC_ALPHABET[randomInt(TOPIC_ALPHABET.length)];
  return `${prefix}${suffix}`;
}

/**
 * The ntfy:// link that opens the Android app on a topic and subscribes to it.
 * iPhones don't follow these links; there the topic is added by hand.
 */
export function subscribeLink(serverUrl: string, topic: string, displayName = 'Rhythm'): string {
  const server = new URL(serverUrl);
  const params = new URLSearchParams({ display: displayName });
  if (server.protocol === 'http:') params.set('secure', 'false');
  return `ntfy://${server.host}/${topic}?${params}`;
}

export interface NtfyMessage {
  id: string;
  kind: string;
  title: string;
  body: string;
  /** Path in the app, e.g. /today. */
  url: string;
}

export interface ActionLinks {
  done: string;
  snooze: string;
  labels: { done: string; snooze: string };
}

/** The URLs a reminder's buttons call: one random token per reminder. */
export function actionLinks(token: string, labels: ActionLinks['labels']): ActionLinks {
  const base = `${config.APP_URL}/api/reminder-actions/${token}`;
  return { done: `${base}/done`, snooze: `${base}/snooze`, labels };
}

/** The JSON message ntfy publishes (https://docs.ntfy.sh/publish/#publish-as-json). */
export function ntfyPayload(topic: string, message: NtfyMessage, links?: ActionLinks) {
  return {
    topic,
    title: message.title,
    message: message.body,
    click: `${config.APP_URL}${message.url}`,
    // A retried delivery replaces the first notification instead of adding a
    // second one, like the push tag (Android and the web app; iPhones ignore it).
    sequence_id: message.id,
    // "Papa hasn't taken his tablet" is the one that should get through.
    ...(message.kind === 'task_escalated' && { priority: 4 }),
    ...(links && {
      actions: [
        { action: 'http', label: links.labels.done, url: links.done, method: 'POST', clear: true },
        { action: 'http', label: links.labels.snooze, url: links.snooze, method: 'POST', clear: true },
      ],
    }),
  };
}

/** Publishes one message. Throws on anything but a 2xx, so the worker counts it as failed. */
export async function publish(payload: ReturnType<typeof ntfyPayload>): Promise<void> {
  if (!config.NTFY_URL) throw new Error('NTFY_URL is not set');
  const res = await fetch(`${config.NTFY_URL.replace(/\/+$/, '')}/`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(config.NTFY_TOKEN ? { authorization: `Bearer ${config.NTFY_TOKEN}` } : {}),
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    // ntfy explains itself in JSON, e.g. {"code":40301,"error":"forbidden"}.
    const detail = (await res.text().catch(() => '')).trim().slice(0, 200);
    throw new Error(`HTTP ${res.status}${detail ? ` ${detail}` : ''}`);
  }
}
