import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { logger } from '../../logger.js';
import { CurrentUser, Public } from '../common/auth.js';
import { badRequest, notFound } from '../common/errors.js';
import type { SessionUser } from '../common/session.js';
import { uuid } from '../common/validation.js';
import { ConnectedAppsService } from './connected-apps.service.js';
import { backTo, clientIdOf, isThisServer, MCP_URL, OAuthError, readConnectRequest, readRegistration, resourceMetadata, serverMetadata } from './oauth.js';

/** The two documents an app reads to find out how to sign in. The paths are fixed by the standards. */
@Public()
@Controller('.well-known')
export class WellKnownController {
  @Get(['oauth-protected-resource', 'oauth-protected-resource/api/mcp'])
  resource() {
    return resourceMetadata;
  }

  @Get('oauth-authorization-server')
  server() {
    return serverMetadata;
  }
}

const answerBody = z.object({ request: z.record(z.string(), z.string()), allow: z.boolean() });

const tokenBody = z.object({
  grant_type: z.string(),
  client_id: z.string().max(4000).optional(),
  code: z.string().max(200).optional(),
  redirect_uri: z.string().max(400).optional(),
  code_verifier: z.string().max(200).optional(),
  refresh_token: z.string().max(200).optional(),
  resource: z.string().max(400).optional(),
});

const UNKNOWN_APP = "Rhythm doesn't know this app, or the address it wants to go back to. Start again from the app";

/** Signing in for other AI apps: the steps are in oauth.ts. */
@Controller('api/oauth')
export class OAuthController {
  constructor(private readonly apps: ConnectedAppsService) {}

  /** For the page /connect: who is asking. `back`: nothing to ask, send them back to the app. */
  @Get('request')
  request(@Query() query: Record<string, string>) {
    const request = readConnectRequest(query);
    if (!request) throw badRequest(UNKNOWN_APP);
    return 'back' in request ? request : { app: { name: request.app.name, host: request.host } };
  }

  /**
   * "Allow" or "Don't allow" on that page. The session cookie is SameSite=Lax,
   * so another site can't send this on the person's behalf.
   */
  @Post('authorize')
  @HttpCode(200)
  async authorize(@CurrentUser() user: SessionUser, @Body({ schema: answerBody }) { request: query, allow }: z.infer<typeof answerBody>) {
    const request = readConnectRequest(query);
    if (!request) throw badRequest(UNKNOWN_APP);
    if ('back' in request) return request;
    if (!allow) return { back: backTo(request.redirectUri, request.state, { error: 'access_denied' }) };
    const code = await this.apps.allow(user.id, request);
    logger.info({ userId: user.id, app: request.app.name, host: request.host }, 'app allowed');
    return { back: backTo(request.redirectUri, request.state, { code }) };
  }

  // The rest is called by apps, and answers the way OAuth says, not the way the
  // other routes do. The ordinary rate limit is enough: codes and tokens are 256
  // random bits, so there's nothing to guess.

  @Public()
  @Post('register')
  register(@Body() body: unknown, @Res() reply: FastifyReply) {
    return answer(reply, 201, () => {
      const app = readRegistration(body);
      return {
        client_id: clientIdOf(app),
        client_name: app.name,
        redirect_uris: app.redirectUris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      };
    });
  }

  @Public()
  @Post('token')
  token(@Body() body: unknown, @Res() reply: FastifyReply) {
    return answer(reply, 200, async () => {
      const parsed = tokenBody.safeParse(body);
      if (!parsed.success) throw new OAuthError('invalid_request', 'grant_type is needed, in a form');
      const b = parsed.data;
      if (!b.client_id) throw new OAuthError('invalid_client', 'client_id is needed');
      if (b.resource !== undefined && !isThisServer(b.resource)) throw new OAuthError('invalid_target', `This server is ${MCP_URL}`);
      if (b.grant_type === 'authorization_code') {
        if (!b.code || !b.code_verifier) throw new OAuthError('invalid_request', 'code and code_verifier are needed');
        return this.apps.exchangeCode({ code: b.code, clientId: b.client_id, redirectUri: b.redirect_uri, verifier: b.code_verifier });
      }
      if (b.grant_type === 'refresh_token') {
        if (!b.refresh_token) throw new OAuthError('invalid_request', 'refresh_token is needed');
        return this.apps.refresh(b.refresh_token, b.client_id);
      }
      throw new OAuthError('unsupported_grant_type', 'Use authorization_code or refresh_token');
    });
  }

  @Public()
  @Post('revoke')
  revoke(@Body() body: unknown, @Res() reply: FastifyReply) {
    return answer(reply, 200, async () => {
      const parsed = z.object({ token: z.string().max(200) }).safeParse(body);
      if (!parsed.success) throw new OAuthError('invalid_request', 'token is needed');
      await this.apps.revoke(parsed.data.token);
      return {};
    });
  }
}

/** Sends what `work` returns, or an OAuth error. Never cached: these answers hold tokens. */
async function answer(reply: FastifyReply, status: number, work: () => object | Promise<object>): Promise<void> {
  void reply.header('cache-control', 'no-store');
  try {
    await reply.status(status).send(await work());
  } catch (err) {
    if (!(err instanceof OAuthError)) throw err;
    await reply.status(err.code === 'invalid_client' ? 401 : 400).send({ error: err.code, error_description: err.message });
  }
}

/** Settings, Connected apps. */
@Controller('api/connected-apps')
export class ConnectedAppsController {
  constructor(private readonly apps: ConnectedAppsService) {}

  @Get()
  async list(@CurrentUser() user: SessionUser) {
    return { address: MCP_URL, apps: await this.apps.list(user.id) };
  }

  @Delete(':id')
  @HttpCode(204)
  async disconnect(@CurrentUser() user: SessionUser, @Param('id', { schema: uuid }) id: string) {
    if (!(await this.apps.disconnect(user.id, id))) throw notFound('App');
  }
}
