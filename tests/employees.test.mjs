import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createHandler } from '../supabase/functions/kontur-crm/index.ts';

const base = 'https://employeeqatest.supabase.co';
const endpoint = base + '/functions/v1/kontur-crm';
const origin = 'https://alexasryan.github.io';
const serviceKey = 'qa-employee-service-key-not-real';
const bridgeToken = 'qa-employee-owner-bridge-token-not-real-secret';
const workspaceA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const workspaceB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const adminId = '11111111-1111-4111-8111-111111111111';
const employeeId = '22222222-2222-4222-8222-222222222222';
const foreignId = '33333333-3333-4333-8333-333333333333';
const ownLeadId = '44444444-4444-4444-8444-444444444444';
const foreignLeadId = '55555555-5555-4555-8555-555555555555';
const adminToken = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZG1pbiJ9.qaVerifiedAdminSignature';
const employeeToken = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJlbXBsb3llZSJ9.qaVerifiedEmployeeSignature';
const responseJson = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

function fixture() {
  const confirmed = { email_confirmed_at: '2026-12-01T10:00:00Z', is_anonymous: false };
  const owner = { ...confirmed, id: adminId, email: 'owner@example.invalid' };
  const employee = { ...confirmed, id: employeeId, email: 'employee@example.invalid', user_metadata: { role: 'admin' }, app_metadata: { role: 'admin' } };
  const foreign = { ...confirmed, id: foreignId, email: 'foreign@example.invalid' };
  const users = new Map([[adminId, owner], [employeeId, employee], [foreignId, foreign]]);
  const usersByToken = new Map([[adminToken, owner], [employeeToken, employee]]);
  const tables = {
    kontur_crm_bridge: [{ token_hash: createHash('sha256').update(bridgeToken).digest('hex'), workspace_id: workspaceA }],
    kontur_crm_pages_access: [
      { email: owner.email, workspace_id: workspaceA, auth_user_id: adminId, name: 'Owner', role: 'admin', active: true },
      { email: employee.email, workspace_id: workspaceA, auth_user_id: employeeId, name: 'Employee', role: 'employee', active: true },
      { email: foreign.email, workspace_id: workspaceB, auth_user_id: foreignId, name: 'Foreign', role: 'employee', active: true },
    ],
    kontur_crm_leads: [
      { id: ownLeadId, workspace_id: workspaceA, body: { id: ownLeadId, name: 'Own client', stage: 'new', source: 'manual', value: 100 } },
      { id: foreignLeadId, workspace_id: workspaceB, body: { id: foreignLeadId, name: 'Foreign client', stage: 'new', source: 'manual', value: 999 } },
    ],
    kontur_crm_tasks: [], kontur_crm_integrations: [],
  };
  const calls = [];
  const controls = { conflict: false };
  const fetcher = async (input, init = {}) => {
    const url = new URL(input);
    assert.equal(url.origin, base, 'employee tests may not call external services');
    const method = init.method || 'GET';
    const headers = new Headers(init.headers);
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ path: url.pathname, params: url.searchParams, method, headers, body });
    assert.equal(headers.get('apikey'), serviceKey);
    if (url.pathname === '/auth/v1/user') {
      const token = (headers.get('Authorization') || '').replace(/^Bearer /, '');
      const user = usersByToken.get(token);
      return user ? responseJson(user) : responseJson({ error: 'Invalid fixture token' }, 401);
    }
    assert.equal(headers.get('Authorization'), 'Bearer ' + serviceKey);
    if (url.pathname.startsWith('/auth/v1/admin/users')) {
      const id = url.pathname.split('/')[5];
      if (method === 'POST' && !id) {
        if (controls.conflict || [...users.values()].some(user => user.email === body.email)) return responseJson({ code: 'email_exists' }, 422);
        const user = { ...confirmed, id: randomUUID(), email: body.email };
        users.set(user.id, user);
        return responseJson(user, 201);
      }
      if (method === 'GET') return responseJson(users.get(id));
      if (method === 'PUT') {
        assert.ok(users.has(id));
        return responseJson(users.get(id));
      }
      if (method === 'DELETE') { users.delete(id); return responseJson({}); }
      throw Error('Unexpected Auth admin request');
    }
    const table = url.pathname.replace('/rest/v1/', '');
    if (table.startsWith('rpc/')) {
      const collection = tables['kontur_crm_' + body.p_collection];
      const at = collection?.findIndex(row => row.workspace_id === body.p_workspace_id && row.id === body.p_id) ?? -1;
      if (table === 'rpc/kontur_crm_patch') {
        if (at < 0) return responseJson(null);
        collection[at].body = { ...collection[at].body, ...body.p_patch };
        return responseJson(collection[at].body);
      }
      if (table === 'rpc/kontur_crm_delete') {
        if (at < 0) return responseJson(false);
        collection.splice(at, 1);
        return responseJson(true);
      }
      throw Error('Unexpected RPC');
    }
    const rows = tables[table];
    assert.ok(rows, 'unexpected storage table ' + table);
    const matches = row => [...url.searchParams].every(([key, value]) => {
      if (value === 'is.null') return row[key] == null;
      if (value.startsWith('eq.')) return String(row[key]) === value.slice(3);
      if (value.startsWith('neq.')) return String(row[key]) !== value.slice(4);
      return true;
    });
    if (method === 'POST') {
      if (table === 'kontur_crm_pages_access' && rows.some(row => row.email === body.email)) return responseJson({ code: '23505' }, 409);
      rows.push(structuredClone(body));
      return responseJson([body], 201);
    }
    if (method === 'PATCH') { const selected = rows.filter(matches); selected.forEach(row => Object.assign(row, body)); return responseJson(selected); }
    if (method === 'DELETE') { const selected = rows.filter(matches); tables[table] = rows.filter(row => !matches(row)); return responseJson(selected); }
    const offset = Number(url.searchParams.get('offset')) || 0;
    const limit = Number(url.searchParams.get('limit')) || Infinity;
    return responseJson(rows.filter(matches).slice(offset, offset + limit).map(row => url.searchParams.get('select') === 'body' ? { body: row.body } : row));
  };
  const handler = createHandler({ env: { SUPABASE_URL: base, SUPABASE_SERVICE_ROLE_KEY: serviceKey }, fetch: fetcher });
  return { handler, calls, tables, users, usersByToken, controls };
}
function request(path, { method = 'GET', token = adminToken, body } = {}) {
  return new Request(endpoint + path, { method, headers: { Origin: origin,
    ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
  }, body: body === undefined ? undefined : JSON.stringify(body) });
}
const accessRow = (store, userId) => store.tables.kontur_crm_pages_access.find(row => row.auth_user_id === userId);

// Auth fixtures deliberately claim admin in employee metadata. Only the DB role
// and active flag may grant privileges; no real user or Supabase project is used.
test('employee permissions come from active workspace membership, not JWT metadata', async t => {
  await t.test('current user role reflects the DB despite spoofed metadata', async () => {
    const store = fixture();
    const employee = await store.handler(request('/api/state', { token: employeeToken }));
    assert.equal(employee.status, 200);
    const state = await employee.json();
    assert.equal(state.currentUser.role, 'employee');
    assert.deepEqual(state.leads.map(item => item.name), ['Own client']);
    const admin = await (await store.handler(request('/api/state'))).json();
    assert.equal(admin.currentUser.role, 'admin');
  });

  await t.test('employees cannot administer staff, credentials or integration configuration', async () => {
    const store = fixture();
    for (const [path, method, body] of [
      ['/api/employees', 'GET'],
      ['/api/employees', 'POST', { email: 'new@example.invalid', name: 'New', password: '12345678', role: 'admin' }],
      ['/api/employees/' + employeeId, 'PATCH', { active: true, role: 'admin' }],
      ['/api/pages/status', 'GET'],
      ['/api/pages/setup', 'POST', { email: 'owner@example.invalid', password: '12345678' }],
      ['/api/integrations/custom', 'POST', { token: 'not-allowed-token' }],
      ['/api/integrations/custom', 'DELETE'],
      ['/api/integrations/telegram/test', 'POST'],
      ['/api/integrations/telegram/webhook', 'POST'],
    ]) {
      const response = await store.handler(request(path, { token: employeeToken, method, body }));
      assert.equal(response.status, 403, method + ' ' + path);
    }
    assert.equal(store.calls.some(call => call.path.startsWith('/auth/v1/admin/')), false);
    assert.equal(store.calls.some(call => call.method !== 'GET'), false);
  });

  await t.test('employees retain lead and task CRUD within their workspace', async () => {
    const store = fixture();
    const leadResponse = await store.handler(request('/api/leads', { token: employeeToken, method: 'POST', body: { name: 'Employee client', stage: 'new', workspace_id: workspaceB } }));
    assert.equal(leadResponse.status, 201);
    const lead = await leadResponse.json();
    assert.equal(store.tables.kontur_crm_leads.find(row => row.id === lead.id).workspace_id, workspaceA);
    const changed = await store.handler(request('/api/leads/' + lead.id, { token: employeeToken, method: 'PATCH', body: { stage: 'contact' } }));
    assert.equal(changed.status, 200);
    assert.equal((await changed.json()).stage, 'contact');
    const task = await store.handler(request('/api/tasks', { token: employeeToken, method: 'POST', body: { title: 'Follow up', leadId: lead.id } }));
    assert.equal(task.status, 201);
    assert.equal((await store.handler(request('/api/leads/' + foreignLeadId, { token: employeeToken, method: 'PATCH', body: { stage: 'won' } }))).status, 404);
    assert.equal((await store.handler(request('/api/leads/' + lead.id, { token: employeeToken, method: 'DELETE' }))).status, 200);
  });

  await t.test('missing, unknown and inactive DB roles fail closed on existing sessions', async () => {
    for (const change of [{ active: false }, { role: 'superadmin' }, { role: null }, { active: undefined }]) {
      const store = fixture();
      Object.assign(accessRow(store, employeeId), change);
      const response = await store.handler(request('/api/state', { token: employeeToken }));
      assert.equal(response.status, 403, JSON.stringify(change));
      assert.equal(store.calls.some(call => call.path.endsWith('/kontur_crm_leads')), false);
    }
  });
});

test('employee administration is restricted to the owner workspace and safe account operations', async t => {
  await t.test('employee listing excludes foreign workspace and does not return credentials', async () => {
    const store = fixture();
    const response = await store.handler(request('/api/employees'));
    assert.equal(response.status, 200);
    const data = await response.json();
    const rows = data.employees || data;
    assert.ok(Array.isArray(rows));
    assert.ok(rows.some(row => row.email === 'employee@example.invalid'));
    assert.equal(rows.some(row => row.email === 'foreign@example.invalid'), false);
    for (const secret of [bridgeToken, serviceKey, 'password']) assert.equal(JSON.stringify(data).includes(secret), false);
    const query = store.calls.filter(call => call.path.endsWith('/kontur_crm_pages_access')).at(-1);
    assert.equal(query.params.get('workspace_id'), 'eq.' + workspaceA);
  });

  await t.test('password boundary rejects seven characters and accepts eight without storing or returning it', async () => {
    const store = fixture();
    const bad = await store.handler(request('/api/employees', { method: 'POST', body: { name: 'New employee', email: 'new@example.invalid', password: '1234567' } }));
    assert.equal(bad.status, 400);
    assert.equal(store.calls.some(call => call.path.startsWith('/auth/v1/admin/')), false);
    const password = '12345678';
    const created = await store.handler(request('/api/employees', { method: 'POST', body: { name: 'New employee', email: ' NEW@EXAMPLE.INVALID ', password } }));
    assert.ok([200, 201].includes(created.status), await created.clone().text());
    const row = store.tables.kontur_crm_pages_access.find(item => item.email === 'new@example.invalid');
    assert.ok(row.auth_user_id);
    assert.equal(row.workspace_id, workspaceA);
    assert.equal(row.role, 'employee');
    assert.equal(row.active, true);
    assert.equal(row.name, 'New employee');
    const output = await created.json();
    for (const value of [output, store.tables]) assert.equal(JSON.stringify(value).includes(password), false);
    const crmWrites = store.calls.filter(call => call.method !== 'GET' && call.path.startsWith('/rest/'));
    for (const write of crmWrites) assert.equal(JSON.stringify(write.body).includes(password), false);
    const authCreate = store.calls.find(call => call.path === '/auth/v1/admin/users' && call.method === 'POST');
    assert.equal(authCreate.body.password, password);
    assert.equal(authCreate.body.email_confirm, true);
  });

  await t.test('requested admin role or foreign workspace cannot elevate a newly created employee', async () => {
    const store = fixture();
    const response = await store.handler(request('/api/employees', { method: 'POST', body: {
      email: 'spoofed@example.invalid', name: 'Spoofed', password: '12345678', role: 'admin', workspace_id: workspaceB, active: false,
    } }));
    assert.ok([200, 201, 400].includes(response.status));
    if (response.status !== 400) {
      const row = store.tables.kontur_crm_pages_access.find(item => item.email === 'spoofed@example.invalid');
      assert.equal(row.role, 'employee');
      assert.equal(row.workspace_id, workspaceA);
    }
    assert.equal(store.tables.kontur_crm_pages_access.some(row => row.email === 'spoofed@example.invalid' && row.role === 'admin'), false);
  });

  await t.test('owner/self and foreign accounts cannot be disabled or have their password changed', async () => {
    const store = fixture();
    for (const id of [adminId, foreignId]) {
      const response = await store.handler(request('/api/employees/' + id, { method: 'PATCH', body: { active: false, password: '12345678', name: 'Changed' } }));
      assert.ok([403, 404].includes(response.status), String(response.status));
    }
    assert.equal(accessRow(store, adminId).active, true);
    assert.equal(accessRow(store, foreignId).active, true);
    assert.equal(store.calls.some(call => call.path.startsWith('/auth/v1/admin/')), false);
    assert.equal(store.calls.some(call => call.method === 'PATCH'), false);
  });

  await t.test('disable takes effect immediately for an existing JWT and can be reversed by an admin', async () => {
    const store = fixture();
    const disable = await store.handler(request('/api/employees/' + employeeId, { method: 'PATCH', body: { active: false } }));
    assert.equal(disable.status, 200);
    assert.equal(accessRow(store, employeeId).active, false);
    const denied = await store.handler(request('/api/state', { token: employeeToken }));
    assert.equal(denied.status, 403);
    const enable = await store.handler(request('/api/employees/' + employeeId, { method: 'PATCH', body: { active: true, name: 'Renamed' } }));
    assert.equal(enable.status, 200);
    assert.equal(accessRow(store, employeeId).name, 'Renamed');
    assert.equal((await store.handler(request('/api/state', { token: employeeToken }))).status, 200);
  });

  await t.test('password reset is limited to the mapped employee and does not leak the password', async () => {
    const store = fixture();
    const password = '87654321';
    assert.equal((await store.handler(request('/api/employees/' + employeeId, { method: 'PATCH', body: { password: '1234567' } }))).status, 400);
    const response = await store.handler(request('/api/employees/' + employeeId, { method: 'PATCH', body: { password } }));
    assert.equal(response.status, 200);
    assert.equal((await response.text()).includes(password), false);
    const writes = store.calls.filter(call => call.path.startsWith('/auth/v1/admin/') && call.method === 'PUT');
    assert.equal(writes.length, 1);
    assert.equal(writes[0].path, '/auth/v1/admin/users/' + employeeId);
    assert.equal(writes[0].body.password, password);
    assert.equal(JSON.stringify(store.tables).includes(password), false);
  });

  await t.test('existing Auth email conflict does not change or reassign another account', async () => {
    const store = fixture();
    store.controls.conflict = true;
    const response = await store.handler(request('/api/employees', { method: 'POST', body: { name: 'Existing', email: 'existing@example.invalid', password: '12345678' } }));
    assert.equal(response.status, 409);
    assert.equal(store.calls.some(call => call.path.startsWith('/auth/v1/admin/') && ['PUT', 'DELETE'].includes(call.method)), false);
    assert.equal(store.tables.kontur_crm_pages_access.some(row => row.email === 'existing@example.invalid'), false);
  });
});
