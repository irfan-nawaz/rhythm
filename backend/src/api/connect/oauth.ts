import { createHash } from 'node:crypto';
import { z } from 'zod';
import { config } from '../../config.js';

// Signing in for other AI apps: OAuth 2.1 with PKCE, as MCP prescribes it.
//
//   1. The app calls /api/mcp, gets a 401 that says where to sign in, and
//      reads the two documents under /.well-known.
//   2. It registers itself. Rhythm keeps nothing: the client id it gets back
//      holds the app's name and addresses.
//   3. It sends the person's browser to /connect, a page of the web app that
//      asks "Let Claude use your Rhythm?".
//   4. "Allow" sends the browser back to the app with a code, which the app
//      exchanges for tokens at /api/oauth/token.
//
// This file has the rules without the database; connected-apps.service.ts
// keeps the apps and their tokens.

/** The address people see, and the name of this server in OAuth. */
export const ISSUER = new URL(config.APP_URL).origin;
export const MCP_URL = `${ISSUER}/api/mcp`;
export const RESOURCE_METADATA_PATH = '/.well-known/oauth-protected-resource/api/mcp';

/** What /api/mcp is, and who hands out the tokens for it (RFC 9728). */
export const resourceMetadata = {
  resource: MCP_URL,
  authorization_servers: [ISSUER],
  bearer_methods_supported: ['header'],
  resource_name: 'Rhythm',
};

/** How to get a token (RFC 8414). */
export const serverMetadata = {
  issuer: ISSUER,
  authorization_endpoint: `${ISSUER}/connect`,
  token_endpoint: `${ISSUER}/api/oauth/token`,
  registration_endpoint: `${ISSUER}/api/oauth/register`,
  revocation_endpoint: `${ISSUER}/api/oauth/revoke`,
  response_types_supported: ['code'],
  response_modes_supported: ['query'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none'],
  revocation_endpoint_auth_methods_supported: ['none'],
  authorization_response_iss_parameter_supported: true,
};

/** An error in the words OAuth has for it. */
export class OAuthError extends Error {
  constructor(
    readonly code: 'invalid_request' | 'invalid_client' | 'invalid_grant' | 'unsupported_grant_type' | 'invalid_target' | 'invalid_redirect_uri' | 'invalid_client_metadata',
    message: string,
  ) {
    super(message);
  }
}

// ------------------------------------------------------------------ apps

export interface ClientApp {
  name: string;
  redirectUris: string[];
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const isLoopback = (url: URL) => url.protocol === 'http:' && LOOPBACK.has(url.hostname);

/**
 * Where an app may send people back to with a code: an address on the list
 * (OAUTH_REDIRECT_HOSTS), or an app on their own computer. Without this,
 * anybody could register an app called "Claude" that sends the code to
 * themselves, and mail people the link.
 */
export function allowedRedirect(uri: string): URL | null {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return null;
  }
  if (url.hash || url.username || url.password) return null;
  if (isLoopback(url)) return url;
  return url.protocol === 'https:' && !url.port && config.oauthRedirectHosts.includes(url.hostname) ? url : null;
}

/** Names are typed by whoever made the app: one short line, nothing invisible. */
const cleanName = (name: string) =>
  name
    .replace(/[\p{C}\p{Z}\s]+/gu, ' ')
    .trim()
    .slice(0, 60);

const registration = z.object({
  client_name: z.string().max(200).optional(),
  redirect_uris: z.array(z.string().max(400)).min(1).max(5),
});

/** The app an app says it is, or an OAuthError. */
export function readRegistration(body: unknown): ClientApp {
  const parsed = registration.safeParse(body);
  if (!parsed.success) throw new OAuthError('invalid_client_metadata', 'redirect_uris is needed: a list of 1 to 5 addresses');
  const redirects = parsed.data.redirect_uris.map((uri) => ({ uri, url: allowedRedirect(uri) }));
  const refused = redirects.find((r) => !r.url);
  if (refused) throw new OAuthError('invalid_redirect_uri', `Rhythm doesn't send people to ${refused.uri}. The person who runs this server can allow more addresses with OAUTH_REDIRECT_HOSTS`);
  return { name: cleanName(parsed.data.client_name ?? '') || redirects[0]!.url!.hostname, redirectUris: redirects.map((r) => r.uri) };
}

/**
 * The client id is the registration itself. Nothing is stored, so registering
 * can't fill a table, and there's nothing to clean up. It isn't a secret and
 * proves nothing: every rule above is checked again when it comes back.
 */
export const clientIdOf = ({ name, redirectUris }: ClientApp) => Buffer.from(JSON.stringify([name, ...redirectUris])).toString('base64url');

export function readClientId(clientId: string): ClientApp | null {
  try {
    const [name, ...redirectUris] = z.array(z.string()).min(2).parse(JSON.parse(Buffer.from(clientId, 'base64url').toString('utf8')));
    return readRegistration({ client_name: name, redirect_uris: redirectUris });
  } catch {
    return null;
  }
}

/** The address has to be one the app registered. Only an app on the person's own computer may use another port each time (RFC 8252). */
export function matchRedirect(app: ClientApp, uri: string): URL | null {
  const url = allowedRedirect(uri);
  if (!url) return null;
  if (app.redirectUris.includes(uri)) return url;
  if (!isLoopback(url)) return null;
  const withoutPort = (u: URL) => `${u.hostname}${u.pathname}${u.search}`;
  return app.redirectUris.some((r) => isLoopback(new URL(r)) && withoutPort(new URL(r)) === withoutPort(url)) ? url : null;
}

// ------------------------------------------------------------------ the question to the person

const asked = z.object({
  client_id: z.string().max(4000),
  redirect_uri: z.string().max(400).optional(),
  response_type: z.string().max(100).optional(),
  code_challenge: z.string().max(200).optional(),
  code_challenge_method: z.string().max(20).optional(),
  state: z.string().max(4000).optional(),
  resource: z.string().max(400).optional(),
});

export interface ConnectRequest {
  app: ClientApp;
  clientId: string;
  /** Shown to the person: "claude.ai", or null for an app on their own computer. */
  host: string | null;
  redirectUri: string;
  codeChallenge: string;
  state?: string;
}

/** Sends the person's browser back to the app, with a code or with an error. */
export function backTo(redirectUri: string, state: string | undefined, result: { code: string } | { error: string; error_description?: string }): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries({ ...result, state, iss: ISSUER })) if (value !== undefined) url.searchParams.set(key, value);
  return url.toString();
}

/**
 * Reads what the app put in the link to /connect. Three outcomes: a question to
 * ask, an error the app should hear about (`back`), or null when we can't tell
 * who is asking, and nobody may be sent anywhere.
 */
export function readConnectRequest(query: unknown): ConnectRequest | { back: string } | null {
  const parsed = asked.safeParse(query);
  if (!parsed.success) return null;
  const q = parsed.data;
  const app = readClientId(q.client_id);
  // The address may be left out when the app registered only one.
  const redirectUri = q.redirect_uri ?? (app?.redirectUris.length === 1 ? app.redirectUris[0] : undefined);
  const url = app && redirectUri ? matchRedirect(app, redirectUri) : null;
  if (!app || !redirectUri || !url) return null;

  const refuse = (error: string, error_description: string) => ({ back: backTo(redirectUri, q.state, { error, error_description }) });
  if (q.response_type !== 'code') return refuse('unsupported_response_type', 'Use response_type=code');
  if (q.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(q.code_challenge ?? '')) return refuse('invalid_request', 'PKCE with S256 is needed');
  if (q.resource !== undefined && !isThisServer(q.resource)) return refuse('invalid_target', `This server is ${MCP_URL}`);
  return { app, clientId: q.client_id, host: isLoopback(url) ? null : url.hostname, redirectUri, codeChallenge: q.code_challenge!, state: q.state };
}

/** Whether a token is asked for this server (RFC 8707). Some apps add a slash. */
export const isThisServer = (resource: string) => resource.replace(/\/$/, '') === MCP_URL;

/** PKCE: only the app that started can finish, because only it knows the verifier. */
export const pkceMatches = (verifier: string, challenge: string) =>
  /^[A-Za-z0-9._~-]{43,128}$/.test(verifier) && createHash('sha256').update(verifier).digest('base64url') === challenge;
