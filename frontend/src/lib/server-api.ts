import { cookies, headers } from 'next/headers';
import type { ConnectRequest, Me } from './api';

/**
 * Server-side calls from this Next.js server to the API. They go over the
 * private network (API_INTERNAL_URL, e.g. http://api:4000 inside Kubernetes),
 * not through the public load balancer, and forward the visitor's cookie.
 *
 * process.env is read here at request time, not at build time, so the same
 * build can point at a different API in each environment.
 */
function apiUrl(): string {
  return process.env.API_INTERNAL_URL ?? 'http://localhost:4000';
}

async function get(path: string): Promise<Response> {
  // Pass the load balancer's request id along, so one id follows the request
  // through the Next.js logs and the API logs.
  const requestId = (await headers()).get('x-request-id');
  return fetch(`${apiUrl()}${path}`, {
    headers: { cookie: (await cookies()).toString(), ...(requestId ? { 'x-request-id': requestId } : {}) },
    cache: 'no-store',
    signal: AbortSignal.timeout(5000),
  });
}

/** What another AI app asks for on /connect, or null when nobody can tell who is asking. */
export async function getConnectRequest(query: URLSearchParams): Promise<ConnectRequest | null> {
  const res = await get(`/api/oauth/request?${query}`);
  if (res.status === 400) return null;
  if (!res.ok) throw new Error(`The API answered ${res.status}`);
  return (await res.json()) as ConnectRequest;
}

/** The signed-in user, or null if signed out. Throws if the API can't be reached. */
export async function getMe(): Promise<Me | null> {
  if (!(await cookies()).has('rhythm_sid')) return null;
  const res = await get('/api/me');
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`The API answered ${res.status}`);
  const body = (await res.json()) as { user: Me };
  return body.user;
}
