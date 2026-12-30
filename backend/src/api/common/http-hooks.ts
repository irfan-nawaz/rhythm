import type { FastifyInstance } from 'fastify';
import { httpRequestDuration } from '../../metrics.js';

const PROBES = new Set(['/healthz', '/readyz']);

// The Done and Snooze buttons on ntfy reminders can be pressed in ntfy's web
// app, which runs on the ntfy server's address, not Rhythm's. Browsers only
// let that page read the answer if the API says any origin may. That's safe
// here because these routes use no cookie: the token in the URL is the only
// credential, so another site gains nothing it didn't already have.
const OPEN_TO_ANY_ORIGIN = new Set(['/api/reminder-actions/:token/:action']);

/**
 * Fastify-level hooks for every request:
 * - echo the request id back in an x-request-id header (pass one in from the
 *   load balancer and you can follow a request across every log line);
 * - record latency in a Prometheus histogram, labelled by route template
 *   (/api/tasks/:id, never the raw URL, which would create a new time series
 *   per task id);
 * - write one log line per request. Health probes are skipped: Kubernetes
 *   calls them every few seconds on every pod.
 */
export function registerHttpHooks(fastify: FastifyInstance): void {
  fastify.addHook('onSend', async (req, reply) => {
    reply.header('x-request-id', req.id);
    if (OPEN_TO_ANY_ORIGIN.has(req.routeOptions.url ?? '')) reply.header('access-control-allow-origin', '*');
  });

  fastify.addHook('onResponse', async (req, reply) => {
    const route = req.routeOptions.url ?? 'unmatched';
    const seconds = reply.elapsedTime / 1000;
    httpRequestDuration.observe({ method: req.method, route, status_code: String(reply.statusCode) }, seconds);
    if (PROBES.has(route)) return;
    req.log.info(
      {
        method: req.method,
        // Invite links and reminder buttons carry a secret token in the path:
        // log the template for those, so the logs can't be used to accept an
        // invite or tick something off.
        url: route.includes(':token') ? route : req.url,
        route,
        statusCode: reply.statusCode,
        durationMs: Math.round(reply.elapsedTime),
        userId: req.user?.id,
      },
      'request',
    );
  });
}
