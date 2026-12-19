import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import worker, { handleRequest } from '../server/worker.mjs';

const site = 'https://kontur-qa.chatgpt.site';
const bridgeToken = 'qa-bridge-server-secret-must-not-reach-browser';
const edgeURL = 'https://qatestproject.supabase.co/functions/v1/kontur-crm';
const workerEnv = { KONTUR_EDGE_URL: edgeURL, KONTUR_BRIDGE_TOKEN: bridgeToken };
const identity = { 'oai-authenticated-user-id': 'site-owner-user' };
const jsonResponse = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json', ...headers },
});
function siteRequest(path = '/api/state', options = {}) {
  return new Request(site + path, { ...options, headers: { ...identity, ...options.headers } });
}

test('private Sites Worker protects CRM data and isolates the bridge credential', async t => {
  await t.test('missing platform identity is rejected before contacting storage', async () => {
    let calls = 0;
    const response = await handleRequest(new Request(site + '/api/state'), workerEnv, async () => { calls++; return jsonResponse({}); });
    assert.equal(response.status, 401);
    assert.equal(calls, 0);
    assert.match((await response.json()).signInUrl, /^\/signin-with-chatgpt\?/);
  });

  await t.test('missing configuration and unsafe target URLs fail closed', async () => {
    let calls = 0;
    const stub = async () => { calls++; return jsonResponse({}); };
    for (const env of [{}, { ...workerEnv, KONTUR_BRIDGE_TOKEN: '' },
      { ...workerEnv, KONTUR_EDGE_URL: 'https://attacker.invalid/functions/v1/kontur-crm' },
      { ...workerEnv, KONTUR_EDGE_URL: 'http://qatestproject.supabase.co/functions/v1/kontur-crm' }]) {
      assert.equal((await handleRequest(siteRequest(), env, stub)).status, 503);
    }
    assert.equal(calls, 0);
  });

  await t.test('only the server bridge token reaches Edge; upstream headers stay private', async () => {
    let forwarded;
    const expected = { leads: [], tasks: [], integrations: [], demo: false };
    const request = siteRequest('/api/state?limit=100', { headers: {
      ...identity, Authorization: 'Bearer attacker-controlled', Cookie: 'personal-session=secret',
      'X-Api-Key': 'browser-key', 'oai-authenticated-user-email': 'private@example.invalid',
    } });
    const response = await handleRequest(request, workerEnv, async (url, init) => {
      forwarded = { url, init };
      return jsonResponse(expected, 200, { 'Set-Cookie': 'upstream=secret', Authorization: 'Bearer hidden', 'X-Api-Key': 'storage-key' });
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), expected);
    assert.equal(forwarded.url, edgeURL + '/api/state?limit=100');
    const headers = new Headers(forwarded.init.headers);
    assert.equal(headers.get('Authorization'), 'Bearer ' + bridgeToken);
    for (const name of ['Cookie', 'X-Api-Key', 'oai-authenticated-user-id', 'oai-authenticated-user-email']) assert.equal(headers.get(name), null);
    assert.equal(forwarded.init.redirect, 'manual');
    for (const name of ['Set-Cookie', 'Authorization', 'X-Api-Key']) assert.equal(response.headers.get(name), null);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
  });

  await t.test('redirects never forward bridge credentials to another location', async () => {
    for (const status of [301, 302, 307, 308]) {
      let calls = 0;
      const response = await handleRequest(siteRequest(), workerEnv, async (url, init) => {
        calls++;
        assert.equal(url, edgeURL + '/api/state');
        assert.equal(init.redirect, 'manual');
        return new Response('Do not return this body: ' + bridgeToken, {
          status, headers: { Location: 'https://attacker.invalid/steal', 'Set-Cookie': 'leak=secret' },
        });
      });
      assert.equal(calls, 1, 'redirect location must never be fetched');
      assert.equal(response.status, 502);
      assert.equal(response.headers.get('Location'), null);
      assert.equal(response.headers.get('Set-Cookie'), null);
      const body = await response.text();
      assert.equal(body.includes(bridgeToken), false);
      assert.equal(body.includes('attacker.invalid'), false);
    }
  });

  await t.test('cross-origin mutations and oversized payloads do not reach Edge', async () => {
    let calls = 0;
    const stub = async () => { calls++; return jsonResponse({}); };
    const wrongOrigin = siteRequest('/api/leads', { method: 'POST', headers: { Origin: 'https://attacker.invalid' }, body: '{}' });
    assert.equal((await handleRequest(wrongOrigin, workerEnv, stub)).status, 403);
    const largeBody = siteRequest('/api/leads', { method: 'POST', body: 'x'.repeat(262145) });
    assert.equal((await handleRequest(largeBody, workerEnv, stub)).status, 413);
    for (const method of ['OPTIONS', 'HEAD']) {
      const badMethod = siteRequest('/api/state', { method });
      assert.equal((await handleRequest(badMethod, workerEnv, stub)).status, 405);
    }
    assert.equal(calls, 0);
  });

  await t.test('valid JSON writes retain body without client-provided credentials', async () => {
    const value = { name: 'Производственный клиент', source: 'manual', stage: 'new', value: 500 };
    const request = siteRequest('/api/leads', { method: 'POST', headers: { Origin: site, 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
    const response = await handleRequest(request, workerEnv, async (_, init) => {
      assert.deepEqual(JSON.parse(new TextDecoder().decode(init.body)), value);
      return jsonResponse({ ...value, id: 'real-lead-id' }, 201);
    });
    assert.equal(response.status, 201);
    assert.equal((await response.json()).name, value.name);
  });

  await t.test('storage failure messages and non-JSON responses never reveal server details', async () => {
    const unavailable = await handleRequest(siteRequest(), workerEnv, async () => { throw new Error(bridgeToken); });
    assert.equal(unavailable.status, 502);
    assert.equal((await unavailable.text()).includes(bridgeToken), false);
    const html = await handleRequest(siteRequest(), workerEnv, async () => new Response('<html>' + bridgeToken + '</html>', { status: 502 }));
    assert.equal(html.status, 502);
    assert.equal((await html.text()).includes(bridgeToken), false);
    const backendError = await handleRequest(siteRequest(), workerEnv, async () => jsonResponse({ error: 'internal:' + bridgeToken }, 500));
    assert.equal(backendError.status, 502);
    assert.equal((await backendError.text()).includes(bridgeToken), false);
  });

  await t.test('Cloudflare default fetch ignores ExecutionContext as a fetch implementation', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => jsonResponse({ ok: true });
    try {
      const response = await worker.fetch(siteRequest('/api/health'), workerEnv, { waitUntil() {} });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { ok: true });
    } finally { globalThis.fetch = originalFetch; }
  });
});

// This fixture verifies HTTP authorization, scope propagation and encryption.
// Actual PostgreSQL transaction locking/RLS requires a live Supabase check.
import { createHandler } from '../supabase/functions/kontur-crm/index.ts';

const workspaceA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const workspaceB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const foreignLeadId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const secondBridgeToken = 'second-workspace-bridge-token-fixture-long';
const hash = value => createHash('sha256').update(value).digest('hex');

function fakeStorage() {
  const tables = {
    kontur_crm_bridge: [
      { token_hash: hash(bridgeToken), workspace_id: workspaceA },
      { token_hash: hash(secondBridgeToken), workspace_id: workspaceB },
    ],
    kontur_crm_leads: [{ id: foreignLeadId, workspace_id: workspaceB, body: {
      id: foreignLeadId, name: 'Чужой клиент', stage: 'new', source: 'manual', value: 999,
    } }],
    kontur_crm_tasks: [], kontur_crm_integrations: [],
  };
  const calls = [];
  const claimed = new Set();
  const fetcher = async (input, init = {}) => {
    const url = new URL(input);
    const table = url.pathname.replace('/rest/v1/', '');
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ table, method, params: url.searchParams, body, headers: new Headers(init.headers) });
    assert.equal(new Headers(init.headers).get('apikey'), 'qa-supabase-service-key');
    if (table.startsWith('rpc/')) {
      if (table === 'rpc/kontur_crm_patch') {
        const row = tables['kontur_crm_' + body.p_collection].find(row => row.workspace_id === body.p_workspace_id && row.id === body.p_id);
        if (!row) return jsonResponse(null);
        row.body = { ...row.body, ...body.p_patch };
        return jsonResponse(row.body);
      }
      if (table === 'rpc/kontur_crm_delete') {
        const rows = tables['kontur_crm_' + body.p_collection];
        const at = rows.findIndex(row => row.workspace_id === body.p_workspace_id && row.id === body.p_id);
        if (at < 0) return jsonResponse(false);
        rows.splice(at, 1);
        return jsonResponse(true);
      }
      if (table === 'rpc/kontur_crm_ingest') {
        const claim = body.p_integration_id + ':' + body.p_event_id;
        if (claimed.has(claim)) return jsonResponse({ duplicate: true });
        claimed.add(claim);
        return jsonResponse({ leadId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', updated: false });
      }
      throw Error('Unexpected RPC: ' + table);
    }
    const rows = tables[table];
    assert.ok(rows, 'unexpected storage table ' + table);
    const matches = row => [...url.searchParams].every(([key, value]) => {
      if (!value.startsWith('eq.')) return true;
      return String(row[key]) === value.slice(3);
    });
    if (method === 'POST') { rows.push(structuredClone(body)); return jsonResponse([body], 201); }
    if (method === 'PATCH') { const found = rows.filter(matches); for (const row of found) Object.assign(row, body); return jsonResponse(found); }
    if (method === 'DELETE') { const found = rows.filter(matches); tables[table] = rows.filter(row => !matches(row)); return jsonResponse(found); }
    const offset = Number(url.searchParams.get('offset')) || 0;
    const limit = Number(url.searchParams.get('limit')) || Infinity;
    const result = rows.filter(matches).slice(offset, offset + limit).map(row => url.searchParams.get('select') === 'body' ? { body: row.body } : row);
    return jsonResponse(result);
  };
  return { tables, calls, fetcher };
}
function edgeRequest(path, { method = 'GET', body, token = bridgeToken, headers = {} } = {}) {
  return new Request(edgeURL + path, { method, headers: {
    ...(token ? { Authorization: 'Bearer ' + token } : {}),
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers,
  }, body: body === undefined ? undefined : JSON.stringify(body) });
}

test('Supabase Edge enforces bridge authorization, workspace boundaries and protected callbacks', async t => {
  const store = fakeStorage();
  const handler = createHandler({ env: {
    SUPABASE_URL: 'https://qatestproject.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'qa-supabase-service-key',
  }, fetch: store.fetcher });

  await t.test('missing and revoked bridge credentials cannot read records', async () => {
    const noToken = await handler(edgeRequest('/api/state', { token: null }));
    assert.equal(noToken.status, 401);
    assert.equal(store.calls.length, 0);
    const unknownToken = await handler(edgeRequest('/api/state', { token: 'unrecognized-but-long-enough-bridge-token' }));
    assert.equal(unknownToken.status, 401);
    assert.deepEqual(store.calls.map(call => call.table), ['kontur_crm_bridge']);
    assert.equal(store.calls[0].params.get('token_hash'), 'eq.' + hash('unrecognized-but-long-enough-bridge-token'));
  });

  let lead;
  await t.test('empty own workspace contains no seeded records and cannot see another workspace', async () => {
    const response = await handler(edgeRequest('/api/state?workspace_id=' + workspaceB));
    assert.equal(response.status, 200);
    const state = await response.json();
    assert.deepEqual(state.leads, []);
    assert.deepEqual(state.tasks, []);
    assert.equal(state.demo, false);
    assert.equal(state.integrations.every(item => !item.configured), true);
    for (const call of store.calls.filter(call => ['kontur_crm_leads', 'kontur_crm_tasks', 'kontur_crm_integrations'].includes(call.table))) {
      assert.equal(call.params.get('workspace_id'), 'eq.' + workspaceA);
    }
    const otherState = await (await handler(edgeRequest('/api/state', { token: secondBridgeToken }))).json();
    assert.equal(otherState.leads.length, 1);
    assert.equal(otherState.leads[0].id, foreignLeadId);
  });

  await t.test('CRUD ignores submitted workspace identity and scopes reads and RPC mutations', async () => {
    const created = await handler(edgeRequest('/api/leads', { method: 'POST', body: {
      name: 'Собственный клиент', value: 1000, workspace_id: workspaceB, id: foreignLeadId,
    } }));
    assert.equal(created.status, 201);
    lead = await created.json();
    assert.notEqual(lead.id, foreignLeadId);
    assert.equal(store.tables.kontur_crm_leads.find(row => row.id === lead.id).workspace_id, workspaceA);
    const patched = await handler(edgeRequest('/api/leads/' + lead.id, { method: 'PATCH', body: { stage: 'won', workspace_id: workspaceB } }));
    assert.equal(patched.status, 200);
    assert.equal((await patched.json()).stage, 'won');
    const patchCall = store.calls.find(call => call.table === 'rpc/kontur_crm_patch');
    assert.equal(patchCall.body.p_workspace_id, workspaceA);
    assert.deepEqual(Object.keys(patchCall.body.p_patch).sort(), ['stage', 'updatedAt']);
    assert.equal((await handler(edgeRequest('/api/leads/' + foreignLeadId))).status, 404);
    assert.equal((await handler(edgeRequest('/api/leads/' + foreignLeadId, { method: 'PATCH', body: { stage: 'won' } }))).status, 404);
    assert.equal((await handler(edgeRequest('/api/leads/' + foreignLeadId, { method: 'DELETE' }))).status, 404);
    const foreignTask = await handler(edgeRequest('/api/tasks', { method: 'POST', body: { title: 'Forbidden link', leadId: foreignLeadId } }));
    assert.equal(foreignTask.status, 400);
    const state = await (await handler(edgeRequest('/api/state', { token: secondBridgeToken }))).json();
    assert.equal(state.leads[0].stage, 'new');
  });

  await t.test('invalid inputs are rejected without writes', async () => {
    for (const body of [null, [], 'invalid', { name: '' }, { name: 'Bad', stage: 'unknown' }]) {
      assert.equal((await handler(edgeRequest('/api/leads', { method: 'POST', body }))).status, 400);
    }
    assert.equal((await handler(edgeRequest('/api/tasks', { method: 'POST', body: { title: 'Bad date', due: '2026-99-99' } }))).status, 400);
    assert.equal((await handler(edgeRequest('/api/leads', { method: 'POST', body: { name: 'Large', notes: 'x'.repeat(270000) } }))).status, 413);
  });

  let integration;
  const webhookSecret = 'qa-production-callback-secret';
  const apiToken = 'qa-external-api-token-secret';
  await t.test('integration credentials are encrypted and never returned in API representations', async () => {
    const configured = await handler(edgeRequest('/api/integrations/custom', { method: 'POST', body: {
      token: apiToken, webhookSecret, accountId: 'public-account-id', workspace_id: workspaceB,
    } }));
    assert.equal(configured.status, 200);
    integration = await configured.json();
    assert.match(integration.webhookUrl, /\/webhooks\/[a-f0-9-]+$/);
    assert.equal(integration.config.accountId, 'public-account-id');
    const stored = store.tables.kontur_crm_integrations.find(row => row.id === integration.integrationId);
    assert.equal(stored.workspace_id, workspaceA);
    assert.equal(stored.secret.includes(apiToken), false);
    assert.equal(stored.secret.includes(webhookSecret), false);
    const storedCipher = JSON.parse(stored.secret);
    assert.equal(storedCipher.v, 1);
    for (const response of [integration, await (await handler(edgeRequest('/api/state'))).json(), await (await handler(edgeRequest('/api/integrations'))).json()]) {
      const serialized = JSON.stringify(response);
      for (const secret of [apiToken, webhookSecret, bridgeToken, 'qa-supabase-service-key']) assert.equal(serialized.includes(secret), false);
    }
  });

  await t.test('callback is public but requires its secret before invoking atomic ingestion', async () => {
    const path = '/webhooks/' + integration.integrationId;
    const payload = { eventId: 'production-qa-event-1', name: 'Внешняя заявка', externalContactId: 'contact-1', source: 'manual', workspace_id: workspaceB };
    const countBefore = store.calls.filter(call => call.table === 'rpc/kontur_crm_ingest').length;
    assert.equal((await handler(edgeRequest(path, { method: 'POST', token: null, body: payload }))).status, 401);
    assert.equal(store.calls.filter(call => call.table === 'rpc/kontur_crm_ingest').length, countBefore);
    const options = { method: 'POST', token: null, body: payload, headers: { 'X-Webhook-Secret': webhookSecret } };
    const accepted = await handler(edgeRequest(path, options));
    assert.equal(accepted.status, 201);
    const duplicate = await handler(edgeRequest(path, options));
    assert.equal(duplicate.status, 200);
    assert.equal((await duplicate.json()).duplicate, true);
    const calls = store.calls.filter(call => call.table === 'rpc/kontur_crm_ingest');
    assert.equal(calls.length, countBefore + 2);
    assert.equal(calls.at(-1).body.p_integration_id, integration.integrationId);
    assert.equal(calls.at(-1).body.p_lead.source, 'custom');
    assert.equal('workspace_id' in calls.at(-1).body.p_lead, false);
    assert.equal(calls.at(-1).body.p_event_id, payload.eventId);
  });

  await t.test('native WhatsApp callback verifies challenge/HMAC and filters the configured business number', async () => {
    const appSecret = 'qa-production-meta-app-secret';
    const verifyToken = 'qa-production-meta-verify';
    const response = await handler(edgeRequest('/api/integrations/whatsapp', { method: 'POST', body: {
      appSecret, verifyToken, phoneNumberId: 'business-phone-123', webhookSecret: 'wa-fallback-qa-secret',
    } }));
    assert.equal(response.status, 200);
    const channel = await response.json();
    assert.equal(JSON.stringify(channel).includes(appSecret), false);
    assert.equal(JSON.stringify(channel).includes(verifyToken), false);
    const path = '/webhooks/' + channel.integrationId;
    const verified = await handler(edgeRequest(path + '?hub.mode=subscribe&hub.verify_token=' + verifyToken + '&hub.challenge=12345', { token: null }));
    assert.equal(verified.status, 200);
    assert.equal(await verified.text(), '12345');
    const rejectedChallenge = await handler(edgeRequest(path + '?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=12345', { token: null }));
    assert.equal(rejectedChallenge.status, 403);
    const payload = { object: 'whatsapp_business_account', entry: [{ changes: [{ value: {
      metadata: { phone_number_id: 'business-phone-123' },
      contacts: [{ wa_id: '79991234567', profile: { name: 'WhatsApp клиент' } }],
      messages: [{ id: 'wamid.production.qa1', from: '79991234567', type: 'text', text: { body: 'Нативная заявка WhatsApp' } }],
    } }] }] };
    const callback = body => edgeRequest(path, { method: 'POST', token: null, body,
      headers: { 'X-Hub-Signature-256': 'sha256=' + createHmac('sha256', appSecret).update(JSON.stringify(body)).digest('hex') },
    });
    const before = store.calls.filter(call => call.table === 'rpc/kontur_crm_ingest').length;
    assert.equal((await handler(edgeRequest(path, { method: 'POST', token: null, body: payload,
      headers: { 'X-Hub-Signature-256': 'sha256=incorrect' } }))).status, 401);
    const wrongNumber = structuredClone(payload);
    wrongNumber.entry[0].changes[0].value.metadata.phone_number_id = 'other-business-phone';
    assert.equal((await handler(callback(wrongNumber))).status, 200);
    assert.equal(store.calls.filter(call => call.table === 'rpc/kontur_crm_ingest').length, before);
    assert.equal((await handler(callback(payload))).status, 200);
    const ingest = store.calls.filter(call => call.table === 'rpc/kontur_crm_ingest').at(-1).body;
    assert.equal(ingest.p_integration_id, channel.integrationId);
    assert.equal(ingest.p_event_id, 'wamid.production.qa1');
    assert.equal(ingest.p_lead.source, 'whatsapp');
    assert.equal(ingest.p_lead.name, 'WhatsApp клиент');
    assert.equal(ingest.p_lead.phone, '79991234567');
    assert.equal(ingest.p_lead.notes, 'Нативная заявка WhatsApp');
  });

  await t.test('native Instagram ignores echo events and other configured accounts', async () => {
    const appSecret = 'qa-instagram-app-secret';
    const response = await handler(edgeRequest('/api/integrations/instagram', { method: 'POST', body: {
      appSecret, accountId: 'ig-business-123', verifyToken: 'ig-verify-qa', webhookSecret: 'ig-fallback-qa-secret',
    } }));
    const channel = await response.json();
    assert.equal(response.status, 200);
    const payload = { object: 'instagram', entry: [
      { id: 'ig-business-123', messaging: [
        { sender: { id: 'ig-customer-1' }, message: { mid: 'ig.production.qa1', text: 'Instagram заявка' } },
        { sender: { id: 'echo-ignore' }, message: { mid: 'ig.echo.qa1', text: 'Outbound echo', is_echo: true } },
      ] },
      { id: 'other-ig-account', messaging: [{ sender: { id: 'wrong-account-user' }, message: { mid: 'ig.other-account.qa1', text: 'Wrong account' } }] },
    ] };
    const before = store.calls.filter(call => call.table === 'rpc/kontur_crm_ingest').length;
    const accepted = await handler(edgeRequest('/webhooks/' + channel.integrationId, { method: 'POST', token: null, body: payload,
      headers: { 'X-Hub-Signature-256': 'sha256=' + createHmac('sha256', appSecret).update(JSON.stringify(payload)).digest('hex') },
    }));
    assert.equal(accepted.status, 200);
    const calls = store.calls.filter(call => call.table === 'rpc/kontur_crm_ingest');
    assert.equal(calls.length, before + 1);
    assert.equal(calls.at(-1).body.p_lead.source, 'instagram');
    assert.equal(calls.at(-1).body.p_lead.externalContactId, 'ig-customer-1');
    assert.equal(calls.at(-1).body.p_event_id, 'ig.production.qa1');
  });

  await t.test('native VK callback requires the configured group, secret and confirmation code', async () => {
    const secret = 'qa-vk-native-secret';
    const confirmationCode = 'vk-production-qa-confirmation';
    const response = await handler(edgeRequest('/api/integrations/vk', { method: 'POST', body: {
      webhookSecret: secret, confirmationCode, accountId: '77',
    } }));
    const channel = await response.json();
    const path = '/webhooks/' + channel.integrationId;
    const confirm = body => edgeRequest(path, { method: 'POST', token: null, body });
    const accepted = await handler(confirm({ type: 'confirmation', group_id: 77, secret }));
    assert.equal(accepted.status, 200);
    assert.equal(await accepted.text(), confirmationCode);
    assert.equal((await handler(confirm({ type: 'confirmation', group_id: 77, secret: 'wrong' }))).status, 401);
    assert.equal((await handler(confirm({ type: 'confirmation', group_id: 78, secret }))).status, 403);
    const payload = { type: 'message_new', group_id: 77, secret, event_id: 'vk.production.qa1',
      object: { message: { id: 5, from_id: 7, text: 'Нативная VK заявка' } },
    };
    const posted = await handler(confirm(payload));
    assert.equal(posted.status, 200);
    assert.equal(await posted.text(), 'ok');
    const call = store.calls.filter(item => item.table === 'rpc/kontur_crm_ingest').at(-1).body;
    assert.equal(call.p_integration_id, channel.integrationId);
    assert.equal(call.p_lead.source, 'vk');
    assert.equal(call.p_lead.externalContactId, '7');
    assert.equal(call.p_lead.notes, 'Нативная VK заявка');
  });

  await t.test('ciphertext cannot be moved into a different workspace', async () => {
    const row = store.tables.kontur_crm_integrations.find(item => item.id === integration.integrationId);
    const copy = { ...row, id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', workspace_id: workspaceB };
    store.tables.kontur_crm_integrations.push(copy);
    const response = await handler(edgeRequest('/api/integrations', { token: secondBridgeToken }));
    assert.equal(response.status, 503);
    assert.equal((await response.text()).includes(apiToken), false);
    store.tables.kontur_crm_integrations.pop();
  });

  await t.test('deletion invokes the workspace-scoped RPC', async () => {
    assert.equal((await handler(edgeRequest('/api/leads/' + lead.id, { method: 'DELETE' }))).status, 200);
    const call = store.calls.filter(item => item.table === 'rpc/kontur_crm_delete').at(-1);
    assert.equal(call.body.p_workspace_id, workspaceA);
    assert.equal(call.body.p_id, lead.id);
    assert.equal(store.tables.kontur_crm_leads.find(row => row.id === foreignLeadId).workspace_id, workspaceB);
  });
});

for (const provider of ['telegram','whatsapp','instagram','vk']) {
  test(provider+' replies require the linked lead, acknowledgement and separate history outcome',async()=>{
    const store=fakeStorage();
    const sent=[];
    let reject=false;
    const handler=createHandler({env:{SUPABASE_URL:'https://qatestproject.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'qa-supabase-service-key'},
      fetch:async(input,init)=>{
        const url=new URL(input);
        if(url.pathname.endsWith('/kontur_crm_append_note'))throw Error('history unavailable');
        if(url.hostname==='qatestproject.supabase.co')return store.fetcher(input,init);
        if(url.hostname==='api.telegram.org' && url.pathname.endsWith('/getMe'))return jsonResponse({ok:true,result:{id:123456789}});
        sent.push(url.hostname);
        if(reject)return jsonResponse({error:'provider failed'},400);
        return jsonResponse({telegram:{ok:true,result:{message_id:1}},vk:{response:17},instagram:{message_id:'m'},whatsapp:{messages:[{id:'wamid.a'}]}}[provider]);
      }});
    const path='/api/integrations/'+provider;
    const post=(suffix,body)=>handler(edgeRequest(path+suffix,{method:'POST',body}));
    const saved=await post('',{token:'bot123456789:abcdefghijklmnopqrstuvwxyz012345678',accountId:'77',phoneNumberId:'88',appSecret:'test',webhookSecret:'abcdefghijklmnop',confirmationCode:'yes',verifyToken:'test'});
    assert.equal((await saved.json()).canReply,true);
    const leadId=crypto.randomUUID();
    store.tables.kontur_crm_leads.push({id:leadId,workspace_id:workspaceA,body:{id:leadId,externalContactId:'55',source:provider}});
    const body={leadId,chatId:'55',text:'Ответ'};
    assert.equal((await post('/send',{...body,chatId:'56'})).status,400);
    assert.equal((await post('/send',{...body,leadId:''})).status,400);
    assert.equal(sent.length,0);
    assert.deepEqual(await (await post('/send',body)).json(),{ok:true,historySaved:false});
    assert.deepEqual(sent,[{telegram:'api.telegram.org',vk:'api.vk.com',whatsapp:'graph.facebook.com',instagram:'graph.instagram.com'}[provider]]);
    reject=true;
    assert.equal((await post('/send',body)).status,provider==='telegram'?422:502);
  });
}

test('Telegram diagnostics distinguish bad credentials from a provider outage without exposing credentials',async()=>{
  const store=fakeStorage();
  const token='123456789:abcdefghijklmnopqrstuvwxyz012345678';
  const handler=createHandler({env:{SUPABASE_URL:'https://qatestproject.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'qa-supabase-service-key'},
    fetch:(url,init)=>new URL(url).hostname==='api.telegram.org'?jsonResponse({ok:false,description:token},401):store.fetcher(url,init)});
  const path='/api/integrations/telegram';
  const result=await handler(edgeRequest(path,{method:'POST',body:{token}}));
  assert.equal(store.tables.kontur_crm_integrations.length,0);
  assert.equal(result.status,422);
  const body=await result.text();
  assert.match(body,/BotFather/);
  assert.ok(!body.includes(token));
});
