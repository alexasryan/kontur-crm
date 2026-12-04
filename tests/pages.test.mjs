import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createHandler } from '../supabase/functions/kontur-crm/index.ts';
import { handleRequest } from '../server/worker.mjs';

const origin = 'https://alexasryan.github.io';
const base = 'https://pagesqatest.supabase.co';
const edge = base + '/functions/v1/kontur-crm';
const serviceKey = 'qa-pages-service-role-not-a-real-key';
const bridgeToken = 'qa-pages-owner-bridge-token-not-a-real-secret';
const workspaceA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const workspaceB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ownerId = '11111111-1111-4111-8111-111111111111';
const foreignId = '22222222-2222-4222-8222-222222222222';
const unmappedId = '33333333-3333-4333-8333-333333333333';
const createdId = '44444444-4444-4444-8444-444444444444';
const foreignLeadId = '55555555-5555-4555-8555-555555555555';
const jwt = suffix => `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJxYS1maXh0dXJlIn0.${suffix}`;
const tokens = {
  owner: jwt('verifiedOwnerFixture'), foreign: jwt('verifiedForeignFixture'),
  unconfirmed: jwt('verifiedUnconfirmedFixture'), unmapped: jwt('verifiedUnmappedFixture'),
  wrongId: jwt('verifiedDifferentIdFixture'), changedEmail: jwt('verifiedChangedEmailFixture'),
  anonymous: jwt('verifiedAnonymousFixture'), expired: jwt('expiredFixture'),
};
const hash = value => createHash('sha256').update(value).digest('hex');
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function fixture() {
  const confirmed = { email_confirmed_at: '2026-12-01T10:00:00Z', is_anonymous: false };
  const owner = { ...confirmed, id: ownerId, email: 'owner@example.invalid' };
  const usersByToken = new Map([
    [tokens.owner, owner],
    [tokens.foreign, { ...confirmed, id: foreignId, email: 'foreign@example.invalid' }],
    [tokens.unconfirmed, { ...owner, email_confirmed_at: null }],
    [tokens.unmapped, { ...confirmed, id: unmappedId, email: 'unmapped@example.invalid' }],
    [tokens.wrongId, { ...owner, id: unmappedId }],
    [tokens.changedEmail, { ...owner, email: 'changed@example.invalid' }],
    [tokens.anonymous, { ...owner, is_anonymous: true }],
  ]);
  const tables = {
    kontur_crm_bridge: [{ token_hash: hash(bridgeToken), workspace_id: workspaceA }],
    kontur_crm_pages_access: [
      { email: owner.email, workspace_id: workspaceA, auth_user_id: ownerId, role: 'admin', active: true, name: 'Owner' },
      { email: 'new@example.invalid', workspace_id: workspaceA, auth_user_id: null, role: 'admin', active: true, name: 'New owner' },
      { email: 'foreign@example.invalid', workspace_id: workspaceB, auth_user_id: foreignId, role: 'employee', active: true, name: 'Foreign' },
    ],
    kontur_crm_leads: [
      { id: '66666666-6666-4666-8666-666666666666', workspace_id: workspaceA, body: { id: '66666666-6666-4666-8666-666666666666', name: 'Owner client', source: 'manual', stage: 'new', value: 100 } },
      { id: foreignLeadId, workspace_id: workspaceB, body: { id: foreignLeadId, name: 'Foreign client', source: 'manual', stage: 'new', value: 999 } },
    ],
    kontur_crm_tasks: [], kontur_crm_integrations: [],
  };
  const calls = [];
  const adminUsers = new Map([[ownerId, owner], [foreignId, usersByToken.get(tokens.foreign)]]);
  const controls = { createConflict: false, adminLookupMismatch: false, bindingRace: false };
  const fetcher = async (input, init = {}) => {
    const url = new URL(input);
    assert.equal(url.origin, base, 'fixture must never contact another service');
    const method = init.method || 'GET';
    const headers = new Headers(init.headers);
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ path: url.pathname, params: url.searchParams, method, headers, body });
    assert.equal(headers.get('apikey'), serviceKey);
    if (url.pathname === '/auth/v1/user') {
      const token = (headers.get('Authorization') || '').replace(/^Bearer /, '');
      const user = usersByToken.get(token);
      return user ? json(user) : json({ error: 'invalid session fixture' }, 401);
    }
    assert.equal(headers.get('Authorization'), 'Bearer ' + serviceKey);
    if (url.pathname.startsWith('/auth/v1/admin/users')) {
      const userId = url.pathname.split('/')[5];
      if (method === 'POST' && !userId) {
        if (controls.createConflict) return json({ code: 'email_exists', msg: 'This account already exists; internal details ' + serviceKey }, 422);
        assert.equal(body.email_confirm, true);
        const user = { ...confirmed, id: createdId, email: body.email };
        adminUsers.set(createdId, user);
        return json(user, 201);
      }
      if (method === 'GET') return controls.adminLookupMismatch ? json({ ...owner, email: 'wrong@example.invalid' }) : json(adminUsers.get(userId));
      if (method === 'PUT') {
        assert.deepEqual(Object.keys(body).sort(), ['email_confirm', 'password']);
        return json(adminUsers.get(userId));
      }
      throw Error('Unexpected Auth admin request');
    }
    const table = url.pathname.replace('/rest/v1/', '');
    const rows = tables[table];
    assert.ok(rows, 'unexpected storage table ' + table);
    const matches = row => [...url.searchParams].every(([key, value]) => {
      if (value === 'is.null') return row[key] == null;
      if (value.startsWith('eq.')) return String(row[key]) === value.slice(3);
      return true;
    });
    if (method === 'PATCH') {
      if (controls.bindingRace && table === 'kontur_crm_pages_access') return json([]);
      const selected = rows.filter(matches);
      selected.forEach(row => Object.assign(row, body));
      return json(selected);
    }
    if (method === 'POST') { rows.push(structuredClone(body)); return json([body], 201); }
    assert.equal(method, 'GET');
    const offset = Number(url.searchParams.get('offset')) || 0;
    const limit = Number(url.searchParams.get('limit')) || Infinity;
    return json(rows.filter(matches).slice(offset, offset + limit).map(row => url.searchParams.get('select') === 'body' ? { body: row.body } : row));
  };
  const handler = createHandler({ env: { SUPABASE_URL: base, SUPABASE_SERVICE_ROLE_KEY: serviceKey }, fetch: fetcher });
  return { handler, calls, tables, usersByToken, controls };
}
function request(path, { method = 'GET', token = tokens.owner, body, requestOrigin = origin, headers = {} } = {}) {
  return new Request(edge + path, { method, headers: {
    ...(token ? { Authorization: 'Bearer ' + token } : {}),
    ...(requestOrigin ? { Origin: requestOrigin } : {}),
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers,
  }, body: body === undefined ? undefined : JSON.stringify(body) });
}

test('GitHub Pages authentication verifies live sessions and explicit workspace membership', async t => {
  await t.test('missing, expired and unconfirmed sessions do not expose CRM records', async () => {
    for (const [token, expected] of [[null, 401], [tokens.expired, 401], [tokens.unconfirmed, 403], [tokens.anonymous, 403]]) {
      const { handler, calls } = fixture();
      const response = await handler(request('/api/state', { token }));
      assert.equal(response.status, expected);
      assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
      assert.equal(calls.some(call => call.path.includes('kontur_crm_leads')), false);
      if (token) assert.equal(calls[0].path, '/auth/v1/user');
    }
  });

  await t.test('verified but unmapped users, changed email and reused email with a different ID are denied', async () => {
    for (const token of [tokens.unmapped, tokens.changedEmail, tokens.wrongId]) {
      const { handler, calls } = fixture();
      const response = await handler(request('/api/state', { token }));
      assert.equal(response.status, 403);
      assert.equal(calls.some(call => call.path.includes('kontur_crm_leads')), false);
      const mapping = calls.find(call => call.path.endsWith('/kontur_crm_pages_access'));
      assert.ok(mapping.params.get('email')?.startsWith('eq.'));
      assert.ok(mapping.params.get('auth_user_id')?.startsWith('eq.'));
    }
  });

  await t.test('confirmed mapped JWT reads only its workspace; query parameters cannot override it', async () => {
    const { handler, calls, usersByToken } = fixture();
    usersByToken.get(tokens.owner).email = ' OWNER@EXAMPLE.INVALID ';
    const response = await handler(request('/api/state?workspace_id=' + workspaceB));
    assert.equal(response.status, 200);
    const state = await response.json();
    assert.deepEqual(state.leads.map(lead => lead.name), ['Owner client']);
    assert.equal(state.demo, false);
    const dataCalls = calls.filter(call => ['/kontur_crm_leads', '/kontur_crm_tasks', '/kontur_crm_integrations'].some(name => call.path.endsWith(name)));
    assert.ok(dataCalls.length >= 3);
    for (const call of dataCalls) assert.equal(call.params.get('workspace_id'), 'eq.' + workspaceA);
    const foreign = await handler(request('/api/leads/' + foreignLeadId));
    assert.equal(foreign.status, 404);
    const foreignState = await (await handler(request('/api/state', { token: tokens.foreign }))).json();
    assert.deepEqual(foreignState.leads.map(lead => lead.name), ['Foreign client']);
  });

  await t.test('JWT sessions cannot read setup status or create/reset login accounts', async () => {
    const { handler, calls } = fixture();
    for (const [path, method, body] of [
      ['/api/pages/status', 'GET', undefined],
      ['/api/pages/setup', 'POST', { email: 'owner@example.invalid', password: 'a-strong-fixture-password-2026' }],
    ]) {
      const response = await handler(request(path, { method, body }));
      assert.equal(response.status, 403);
    }
    assert.equal(calls.some(call => call.path.startsWith('/auth/v1/admin/')), false);
  });
});

test('GitHub Pages CORS permits only the selected account origin', async t => {
  await t.test('allowed preflight needs no auth and returns restricted methods/headers', async () => {
    const { handler, calls } = fixture();
    const response = await handler(request('/api/leads', { method: 'OPTIONS', token: null, headers: {
      'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization, content-type, apikey',
    } }));
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
    assert.match(response.headers.get('Vary'), /Origin/i);
    assert.match(response.headers.get('Access-Control-Allow-Headers'), /Authorization/i);
    assert.match(response.headers.get('Access-Control-Allow-Methods'), /POST/);
    assert.equal(response.headers.get('Access-Control-Allow-Credentials'), null);
    assert.equal(calls.length, 0);
  });

  await t.test('other, lookalike and null origins are rejected before authentication', async () => {
    for (const requestOrigin of ['https://other.github.io', origin + '.attacker.invalid', origin + ':443', 'null']) {
      const { handler, calls } = fixture();
      for (const method of ['GET', 'OPTIONS']) {
        const response = await handler(request('/api/state', { method, requestOrigin, headers: { 'Access-Control-Request-Method': 'GET' } }));
        assert.equal(response.status, 403);
        assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
      }
      assert.equal(calls.length, 0);
    }
  });

  await t.test('unapproved preflight headers and methods are rejected', async () => {
    const { handler, calls } = fixture();
    for (const headers of [
      { 'Access-Control-Request-Method': 'TRACE' },
      { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-admin-secret' },
    ]) {
      const response = await handler(request('/api/state', { method: 'OPTIONS', token: null, headers }));
      assert.equal(response.status, 403);
    }
    assert.equal(calls.length, 0);
  });
});

test('owner bridge can provision only explicitly approved Pages accounts', async t => {
  await t.test('status excludes foreign workspaces and does not expose Auth IDs or credentials', async () => {
    const { handler, calls } = fixture();
    const response = await handler(request('/api/pages/status', { token: bridgeToken, requestOrigin: null }));
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.deepEqual(data.accounts, [{ email: 'owner@example.invalid', configured: true }, { email: 'new@example.invalid', configured: false }]);
    assert.equal(JSON.stringify(data).includes(ownerId), false);
    assert.equal(JSON.stringify(data).includes('foreign@example.invalid'), false);
    const bridge = calls.find(call => call.path.endsWith('/kontur_crm_bridge'));
    assert.equal(bridge.params.get('token_hash'), 'eq.' + hash(bridgeToken));
    assert.equal(bridge.params.get('token_hash').includes(bridgeToken), false);
  });

  await t.test('foreign and unlisted emails cannot be provisioned; bad passwords never reach Auth admin', async () => {
    const { handler, calls } = fixture();
    for (const email of ['foreign@example.invalid', 'unlisted@example.invalid']) {
      const response = await handler(request('/api/pages/setup', { token: bridgeToken, requestOrigin: null, method: 'POST', body: {
        email, password: 'a-strong-fixture-password-2026', workspace_id: workspaceB,
      } }));
      assert.equal(response.status, 403);
    }
    for (const password of ['1234567', 'x'.repeat(73), 'я'.repeat(37)]) {
      const response = await handler(request('/api/pages/setup', { token: bridgeToken, requestOrigin: null, method: 'POST', body: { email: 'owner@example.invalid', password } }));
      assert.equal(response.status, 400);
    }
    assert.equal(calls.some(call => call.path.startsWith('/auth/v1/admin/')), false);
  });

  await t.test('new approved email creates confirmed Auth user and binds its ID atomically without storing password', async () => {
    const { handler, calls, tables } = fixture();
    const password = 'a-strong-fixture-password-2026';
    const response = await handler(request('/api/pages/setup', { token: bridgeToken, requestOrigin: null, method: 'POST', body: {
      email: ' NEW@EXAMPLE.INVALID ', password, workspace_id: workspaceB, auth_user_id: foreignId,
    } }));
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.deepEqual(data, { ok: true, email: 'new@example.invalid', configured: true, updated: false });
    const admin = calls.find(call => call.path === '/auth/v1/admin/users');
    assert.equal(admin.method, 'POST');
    assert.deepEqual(admin.body, { email: 'new@example.invalid', password, email_confirm: true });
    const binding = calls.find(call => call.path.endsWith('/kontur_crm_pages_access') && call.method === 'PATCH');
    assert.equal(binding.params.get('workspace_id'), 'eq.' + workspaceA);
    assert.equal(binding.params.get('auth_user_id'), 'is.null');
    assert.deepEqual(binding.body, { auth_user_id: createdId });
    assert.equal(tables.kontur_crm_pages_access.find(row => row.email === 'new@example.invalid').auth_user_id, createdId);
    for (const value of [data, tables, calls.filter(call => call.path.startsWith('/rest/'))]) {
      const serialized = JSON.stringify(value);
      assert.equal(serialized.includes(password), false);
    }
    for (const secret of [serviceKey, bridgeToken, ownerId, createdId]) assert.equal(JSON.stringify(data).includes(secret), false);
  });

  await t.test('existing mapped account is checked before updating its password', async () => {
    const { handler, calls } = fixture();
    const password = 'another-strong-fixture-password-2026';
    const response = await handler(request('/api/pages/setup', { token: bridgeToken, requestOrigin: null, method: 'POST', body: { email: 'owner@example.invalid', password } }));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).updated, true);
    const admin = calls.filter(call => call.path.startsWith('/auth/v1/admin/'));
    assert.deepEqual(admin.map(call => call.method), ['GET', 'PUT']);
    assert.equal(admin[0].path, '/auth/v1/admin/users/' + ownerId);
    assert.deepEqual(admin[1].body, { password, email_confirm: true });
  });

  await t.test('mismatched existing account, duplicate email and binding races fail without overwriting mappings', async () => {
    for (const mode of ['adminLookupMismatch', 'createConflict', 'bindingRace']) {
      const { handler, calls, tables, controls } = fixture();
      controls[mode] = true;
      const email = mode === 'adminLookupMismatch' ? 'owner@example.invalid' : 'new@example.invalid';
      const response = await handler(request('/api/pages/setup', { token: bridgeToken, requestOrigin: null, method: 'POST', body: { email, password: 'a-strong-fixture-password-2026' } }));
      assert.equal(response.status, 409, mode);
      assert.equal((await response.text()).includes(serviceKey), false);
      assert.equal(tables.kontur_crm_pages_access.find(row => row.email === 'new@example.invalid').auth_user_id, null);
      if (mode === 'adminLookupMismatch') assert.equal(calls.some(call => call.method === 'PUT'), false);
      if (mode === 'createConflict') assert.equal(calls.some(call => call.method === 'PATCH'), false);
    }
  });
});

test('Sites setup routes require trusted platform identity', async () => {
  const env = { KONTUR_EDGE_URL: edge, KONTUR_BRIDGE_TOKEN: bridgeToken };
  let calls = 0;
  const fetcher = async () => { calls++; return json({ ok: true }); };
  const privateRoute = await handleRequest(new Request('https://kontur-qa.chatgpt.site/pages-setup'), env, fetcher);
  assert.equal(privateRoute.status, 302);
  assert.match(privateRoute.headers.get('Location'), /\/signin-with-chatgpt\?returnTo=%2Fpages-setup$/);
  const directAsset = await handleRequest(new Request('https://kontur-qa.chatgpt.site/pages-setup.html'), env, fetcher);
  assert.equal(directAsset.status, 401);
  const proxy = await handleRequest(new Request('https://kontur-qa.chatgpt.site/api/pages/setup', { method: 'POST', body: '{}' }), env, fetcher);
  assert.equal(proxy.status, 401);
  assert.equal(calls, 0);
});
