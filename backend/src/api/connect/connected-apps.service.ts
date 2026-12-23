import { Inject, Injectable } from '@nestjs/common';
import type { Sql } from '../../db.js';
import { SQL } from '../../infra.module.js';
import { hashToken, newToken } from '../../tokens.js';
import type { SessionUser } from '../common/session.js';
import { OAuthError, pkceMatches, type ConnectRequest } from './oauth.js';

// The apps people connected, and what those apps sign in with. A token is a
// random string that only the app knows; the database has its SHA-256.

const CODE_SECONDS = 60;
const ACCESS_SECONDS = 3600;
const REFRESH_DAYS = 90;
/**
 * A refresh token is replaced each time it's used. The old one keeps working
 * for a moment, for when the answer got lost on the way or two requests cross.
 * After that, somebody using it means it leaked: the app is disconnected.
 */
const REPLACED_GRACE_SECONDS = 120;

export interface ConnectedApp {
  id: string;
  name: string;
  /** Where it sends people back to, or null for an app on their own computer. */
  host: string | null;
  createdAt: Date;
  lastUsedAt: Date | null;
}

export interface Tokens {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
}

const LOCAL = 'localhost';

@Injectable()
export class ConnectedAppsService {
  constructor(@Inject(SQL) private readonly sql: Sql) {}

  /** The person said yes. Returns the code the app exchanges for tokens. */
  async allow(userId: string, request: ConnectRequest): Promise<string> {
    const code = newToken();
    await this.sql.begin(async (tx) => {
      const [app] = await tx<{ id: string }[]>`
        insert into connected_apps (user_id, name, host, client_id)
        values (${userId}, ${request.app.name}, ${request.host ?? LOCAL}, ${request.clientId}) returning id`;
      await tx`
        insert into app_tokens (hash, app_id, kind, redirect_uri, code_challenge, expires_at)
        values (${hashToken(code)}, ${app!.id}, 'code', ${request.redirectUri}, ${request.codeChallenge}, now() + make_interval(secs => ${CODE_SECONDS}))`;
    });
    return code;
  }

  async exchangeCode(input: { code: string; clientId: string; redirectUri?: string; verifier: string }): Promise<Tokens> {
    return this.use('code', input.code, input.clientId, 0, (token) => {
      if (input.redirectUri !== undefined && input.redirectUri !== token.redirectUri) return 'redirect_uri is not the one the code was made for';
      if (!pkceMatches(input.verifier, token.codeChallenge ?? '')) return 'code_verifier does not match';
      return null;
    });
  }

  refresh(refreshToken: string, clientId: string): Promise<Tokens> {
    return this.use('refresh', refreshToken, clientId, REPLACED_GRACE_SECONDS, () => null);
  }

  /** Trades a code or a refresh token for a new pair. Every refusal is the same "invalid_grant", so the app asks the person again. */
  private async use(
    kind: 'code' | 'refresh',
    secret: string,
    clientId: string,
    graceSeconds: number,
    check: (token: { redirectUri: string | null; codeChallenge: string | null }) => string | null,
  ): Promise<Tokens> {
    const hash = hashToken(secret);
    const name = kind === 'code' ? 'code' : 'refresh token';
    const outcome = await this.sql.begin(async (tx): Promise<Tokens | string> => {
      const [token] = await tx<{ appId: string; redirectUri: string | null; codeChallenge: string | null; expired: boolean; usedAgain: boolean }[]>`
        select t.app_id, t.redirect_uri, t.code_challenge, t.expires_at < now() as expired,
               coalesce(t.used_at <= now() - make_interval(secs => ${graceSeconds}), false) as used_again
        from app_tokens t join connected_apps a on a.id = t.app_id
        where t.hash = ${hash} and t.kind = ${kind} and a.client_id = ${clientId}
        for update of t`;
      if (!token) return `Unknown ${name}`;
      if (token.usedAgain) {
        // Two parties have it. Whoever is the wrong one, both are out.
        await tx`delete from connected_apps where id = ${token.appId}`;
        return `This ${name} was already used, so the app was disconnected`;
      }
      if (token.expired) return `This ${name} has expired`;
      const wrong = check(token);
      if (wrong) return wrong;
      await tx`update app_tokens set used_at = coalesce(used_at, now()) where hash = ${hash}`;
      const [access, refresh] = [newToken(), newToken()];
      await tx`
        insert into app_tokens (hash, app_id, kind, expires_at) values
          (${hashToken(access)}, ${token.appId}, 'access', now() + make_interval(secs => ${ACCESS_SECONDS})),
          (${hashToken(refresh)}, ${token.appId}, 'refresh', now() + make_interval(days => ${REFRESH_DAYS}))`;
      return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_SECONDS, refresh_token: refresh };
    });
    if (typeof outcome === 'string') throw new OAuthError('invalid_grant', outcome);
    return outcome;
  }

  /** Whose token it is. Read from the database every time, so "Disconnect" works at once. */
  async whoHas(accessToken: string): Promise<{ app: { id: string; name: string; clientId: string }; user: SessionUser } | null> {
    const [row] = await this.sql<(SessionUser & { appId: string; appName: string; clientId: string; stale: boolean })[]>`
      select a.id as app_id, a.name as app_name, a.client_id, u.id, u.email, u.name, u.timezone,
             coalesce(a.last_used_at < now() - interval '1 minute', true) as stale
      from app_tokens t
      join connected_apps a on a.id = t.app_id
      join users u on u.id = a.user_id
      where t.hash = ${hashToken(accessToken)} and t.kind = 'access' and t.expires_at > now()`;
    if (!row) return null;
    // Good enough for "last used", without a write on every request.
    if (row.stale) await this.sql`update connected_apps set last_used_at = now() where id = ${row.appId}`;
    const { appId, appName, clientId, stale: _, ...user } = row;
    return { app: { id: appId, name: appName, clientId }, user };
  }

  /** The app signs itself out (RFC 7009). An unknown token is fine too. */
  async revoke(token: string): Promise<void> {
    await this.sql`delete from connected_apps where id = (select app_id from app_tokens where hash = ${hashToken(token)} and kind in ('access', 'refresh'))`;
  }

  /** The ones that can still get in: not those that never came back with their code, or stayed away for 90 days. */
  async list(userId: string): Promise<ConnectedApp[]> {
    return this.sql<ConnectedApp[]>`
      select id, name, nullif(host, ${LOCAL}) as host, created_at, last_used_at from connected_apps a
      where user_id = ${userId}
        and exists (select 1 from app_tokens t where t.app_id = a.id and t.kind = 'refresh' and t.used_at is null and t.expires_at > now())
      order by created_at desc`;
  }

  async disconnect(userId: string, id: string): Promise<boolean> {
    const [gone] = await this.sql`delete from connected_apps where id = ${id} and user_id = ${userId} returning id`;
    return gone !== undefined;
  }
}

/** Tokens that are over, and apps that have none left. Run by the scheduler. */
export async function deleteOldTokens(db: Sql): Promise<void> {
  // A replaced refresh token stays a week, to notice when somebody uses it again.
  await db`delete from app_tokens where expires_at < now() - interval '1 day' or (kind = 'refresh' and used_at < now() - interval '7 days')`;
  await db`
    delete from connected_apps a
    where created_at < now() - interval '1 day' and not exists (select 1 from app_tokens t where t.app_id = a.id and t.kind = 'refresh' and t.used_at is null)`;
}
