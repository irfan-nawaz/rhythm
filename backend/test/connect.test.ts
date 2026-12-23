import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { allowedRedirect, backTo, clientIdOf, ISSUER, matchRedirect, MCP_URL, OAuthError, pkceMatches, readClientId, readConnectRequest, readRegistration, resourceMetadata, serverMetadata } from '../src/api/connect/oauth.js';

const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';
const claude = readRegistration({ client_name: 'Claude', redirect_uris: [CLAUDE] });
const challenge = createHash('sha256').update('v'.repeat(50)).digest('base64url');
const link = (over: Record<string, string | undefined> = {}) =>
  readConnectRequest(
    Object.fromEntries(
      Object.entries({ client_id: clientIdOf(claude), redirect_uri: CLAUDE, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 's 1', resource: MCP_URL, ...over }).filter(([, v]) => v !== undefined),
    ),
  );

describe('where an app may send people back to', () => {
  it('takes known addresses and apps on their own computer', () => {
    for (const uri of [CLAUDE, 'https://claude.com/api/mcp/auth_callback', 'http://localhost:53187/callback', 'http://127.0.0.1/cb', 'http://[::1]:9/cb']) assert.ok(allowedRedirect(uri), uri);
  });
  it('refuses everything else', () => {
    for (const uri of [
      'https://evil.example/callback',
      'https://claude.ai.evil.example/cb',
      'https://evil.example/claude.ai',
      'https://claude.ai:8443/cb',
      'https://me@claude.ai/cb',
      'http://claude.ai/cb',
      'https://localhost/cb',
      `${CLAUDE}#x`,
      'javascript:alert(1)',
      'myapp://callback',
      'not an address',
    ]) {
      assert.equal(allowedRedirect(uri), null, uri);
    }
  });
});

describe('registering an app', () => {
  it('keeps nothing: the id holds the registration', () => {
    assert.deepEqual(readClientId(clientIdOf(claude)), { name: 'Claude', redirectUris: [CLAUDE] });
  });
  it('cleans up the name', () => {
    assert.equal(readRegistration({ client_name: ' Cla\u202Eude\n\nCode\u0000 ', redirect_uris: [CLAUDE] }).name, 'Cla ude Code');
    assert.equal(readRegistration({ redirect_uris: ['http://localhost/cb'] }).name, 'localhost');
    assert.equal(readRegistration({ client_name: 'x'.repeat(150), redirect_uris: [CLAUDE] }).name.length, 60);
  });
  it('refuses a wrong address, in an id somebody made up too', () => {
    assert.throws(() => readRegistration({ client_name: 'Claude', redirect_uris: ['https://evil.example/cb'] }), (e: OAuthError) => e.code === 'invalid_redirect_uri');
    assert.throws(() => readRegistration({ client_name: 'Claude' }), (e: OAuthError) => e.code === 'invalid_client_metadata');
    assert.equal(readClientId(clientIdOf({ name: 'Claude', redirectUris: ['https://evil.example/cb'] })), null);
    for (const id of ['', 'abc', '%%%', Buffer.from('{"a":1}').toString('base64url'), Buffer.from('["only a name"]').toString('base64url')]) assert.equal(readClientId(id), null, id);
  });
  it('lets only an app on their own computer change the port', () => {
    const code = readRegistration({ client_name: 'Claude Code', redirect_uris: ['http://localhost:1/callback'] });
    assert.ok(matchRedirect(code, 'http://localhost:53187/callback'));
    assert.equal(matchRedirect(code, 'http://localhost:53187/other'), null);
    assert.equal(matchRedirect(code, 'http://127.0.0.1:1/callback'), null);
    assert.equal(matchRedirect(code, CLAUDE), null);
    assert.equal(matchRedirect(claude, `${CLAUDE}?x=1`), null);
  });
});

describe('the link to /connect', () => {
  it('is a question when all of it is right', () => {
    const request = link();
    assert.ok(request && 'app' in request);
    assert.deepEqual([request.app.name, request.host, request.redirectUri, request.state], ['Claude', 'claude.ai', CLAUDE, 's 1']);
    assert.ok('app' in link({ redirect_uri: undefined })!, 'the only registered address may be left out');
    assert.ok('app' in link({ resource: `${MCP_URL}/` })!, 'and a slash more is fine');
  });
  it('sends nobody anywhere when it is not clear who asks', () => {
    for (const over of [{ client_id: 'made-up' }, { client_id: undefined }, { redirect_uri: 'https://evil.example/cb' }, { redirect_uri: 'https://claude.ai/other' }]) assert.equal(link(over), null);
  });
  it('tells the app what is wrong with the rest', () => {
    const wrong = { unsupported_response_type: { response_type: 'token' }, invalid_request: { code_challenge_method: 'plain' }, invalid_target: { resource: 'https://other.example/mcp' } };
    for (const [error, over] of Object.entries(wrong)) {
      const request = link(over);
      assert.ok(request && 'back' in request, error);
      const back = new URL(request.back);
      assert.deepEqual([back.origin + back.pathname, back.searchParams.get('error'), back.searchParams.get('state'), back.searchParams.get('iss')], [CLAUDE, error, 's 1', ISSUER]);
    }
    assert.ok('back' in link({ code_challenge: undefined })!);
  });
  it('keeps what was in the address already', () => {
    assert.equal(backTo('http://localhost:1/cb?a=b', undefined, { code: 'x' }), `http://localhost:1/cb?a=b&code=x&iss=${encodeURIComponent(ISSUER)}`);
  });
});

describe('PKCE', () => {
  it('only fits the verifier it was made from', () => {
    assert.ok(pkceMatches('v'.repeat(50), challenge));
    assert.ok(!pkceMatches('w'.repeat(50), challenge));
    assert.ok(!pkceMatches('short', challenge));
    assert.ok(!pkceMatches('v'.repeat(50), 'v'.repeat(50)), 'a plain challenge is no challenge');
  });
});

describe('the documents under /.well-known', () => {
  it('agree with each other', () => {
    assert.equal(resourceMetadata.resource, MCP_URL);
    assert.deepEqual(resourceMetadata.authorization_servers, [serverMetadata.issuer]);
    assert.deepEqual(serverMetadata.code_challenge_methods_supported, ['S256']);
  });
});
