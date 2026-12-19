/**
 * Kontur CRM production API. Deploy with verify_jwt=false: Sites requests use
 * a revocable bridge bearer; GitHub Pages uses verified, explicitly allowlisted
 * Supabase Auth users. Public provider callbacks verify provider secrets.
 * No Supabase key or bridge bearer is ever returned to a visitor.
 */
type Json = Record<string, any>;
type Dependencies = { env: Record<string, string | undefined>; fetch?: typeof fetch };
const PROVIDERS: Record<string, string> = { telegram: 'Telegram', whatsapp: 'WhatsApp', avito: 'Avito', vk: 'ВКонтакте', instagram: 'Instagram', tiktok: 'TikTok', custom: 'Webhook / другая площадка' };
const STAGES = ['new', 'contact', 'proposal', 'negotiation', 'won', 'lost'];
const UUID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const PAGES_ORIGIN = 'https://alexasryan.github.io';
type AuthContext = { workspaceId: string; kind: 'bridge' | 'pages'; role: 'admin' | 'employee'; email: string; name: string; userId: string | null };
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const isoNow = () => new Date().toISOString();
class ApiError extends Error { status: number; constructor(message: string, status = 400) { super(message); this.status = status; } }
function fail(message: string, status = 400): never { throw new ApiError(message, status); }
function text(value: unknown, limit = 500): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') fail('Ожидалась строка');
  return value.trim().slice(0, limit);
}
function passwordInput(value: unknown): string {
  if (typeof value !== 'string' || value.length < 8 || encoder.encode(value).length > 72) fail('Пароль должен содержать от 8 символов и не больше 72 байт');
  return value;
}
function identifier(value: string): string { if (!UUID.test(value)) fail('Некорректный идентификатор', 400); return value; }
function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}
function plain(value: string, status = 200): Response {
  return new Response(value, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}
function hex(bytes: ArrayBuffer | Uint8Array): string { return Array.from(new Uint8Array(bytes)).map(b => b.toString(16).padStart(2, '0')).join(''); }
function base64(bytes: Uint8Array): string { let output = ''; for (const byte of bytes) output += String.fromCharCode(byte); return btoa(output); }
function unbase64(value: string): Uint8Array { return Uint8Array.from(atob(value), char => char.charCodeAt(0)); }
async function sha256(value: string): Promise<string> { return hex(await crypto.subtle.digest('SHA-256', encoder.encode(value))); }
async function equalSecret(a: unknown, b: unknown): Promise<boolean> {
  const [aa, bb] = await Promise.all([crypto.subtle.digest('SHA-256', encoder.encode(typeof a === 'string' ? a : '')), crypto.subtle.digest('SHA-256', encoder.encode(typeof b === 'string' ? b : ''))]);
  const x = new Uint8Array(aa), y = new Uint8Array(bb); let different = 0;
  for (let index = 0; index < x.length; index++) different |= x[index] ^ y[index];
  return different === 0;
}
async function readJson(req: Request): Promise<{ input: Json; raw: Uint8Array }> {
  const limit = 262144;
  if (Number(req.headers.get('content-length')) > limit) fail('Запрос превышает 256 КБ', 413);
  const chunks: Uint8Array[] = []; let size = 0;
  const reader = req.body?.getReader();
  if (reader) {
    while (true) {
      const part = await reader.read(); if (part.done) break;
      size += part.value.length;
      if (size > limit) { await reader.cancel(); fail('Запрос превышает 256 КБ', 413); }
      chunks.push(part.value);
    }
  }
  const raw = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { raw.set(chunk, offset); offset += chunk.length; }
  try {
    const input = JSON.parse(decoder.decode(raw) || '{}');
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail('Некорректный JSON: ожидается объект');
    return { input, raw };
  } catch { fail('Некорректный JSON: ожидается объект'); }
}
function leadInput(input: Json, previous: Json = {}): Json {
  const item: Json = { ...previous };
  for (const key of ['name', 'company', 'title', 'email', 'phone', 'owner', 'notes']) if (key in input) item[key] = text(input[key], key === 'notes' ? 10000 : 500);
  if (!item.name) fail('Укажите имя лида');
  if ('value' in input) {
    if (!Number.isFinite(Number(input.value)) || Number(input.value) < 0 || Number(input.value) > 1e12) fail('Некорректная сумма');
    item.value = Number(input.value);
  }
  item.value ??= 0; item.stage = input.stage ?? item.stage ?? 'new'; item.source = input.source ?? item.source ?? 'manual';
  if (!STAGES.includes(item.stage) || ![...Object.keys(PROVIDERS), 'manual'].includes(item.source)) fail('Некорректный этап или источник');
  return { ...item, id: previous.id || crypto.randomUUID(), createdAt: previous.createdAt || isoNow(), updatedAt: isoNow() };
}
function taskInput(input: Json, previous: Json = {}): Json {
  const item: Json = { ...previous };
  if ('title' in input) item.title = text(input.title, 500);
  if (!item.title) fail('Укажите название задачи');
  if ('due' in input) {
    item.due = text(input.due, 10);
    if (item.due && (!/^\d{4}-\d{2}-\d{2}$/.test(item.due) || !Number.isFinite(Date.parse(item.due)) || new Date(item.due).toISOString().slice(0, 10) !== item.due)) fail('Некорректная дата');
  }
  if ('done' in input) { if (typeof input.done !== 'boolean') fail('done должен быть boolean'); item.done = input.done; }
  item.done ??= false;
  if ('leadId' in input) { item.leadId = text(input.leadId, 100); if (item.leadId) identifier(item.leadId); }
  return { ...item, id: previous.id || crypto.randomUUID(), createdAt: previous.createdAt || isoNow(), updatedAt: isoNow() };
}
function list(value: unknown): Json[] { if (value === undefined || value === null) return []; if (!Array.isArray(value)) fail('Некорректное событие площадки'); return value; }

export function createHandler(dependencies: Dependencies): (request: Request) => Promise<Response> {
  const env = dependencies.env;
  const fetcher = dependencies.fetch || fetch;
  const supabase = (env.SUPABASE_URL || '').replace(/\/$/, '');
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY || '';
  const functionUrl = `${supabase}/functions/v1/kontur-crm`;
  let encryptionKey: Promise<CryptoKey> | undefined;
  function key(): Promise<CryptoKey> {
    encryptionKey ||= crypto.subtle.digest('SHA-256', encoder.encode(`${serviceKey}\0kontur-crm:integration-secrets:v1`)).then(bytes => crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']));
    return encryptionKey;
  }
  async function encrypt(value: Json, integrationId: string, workspaceId: string): Promise<string> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(`${workspaceId}:${integrationId}`) }, await key(), encoder.encode(JSON.stringify(value)));
    return JSON.stringify({ v: 1, iv: base64(iv), data: base64(new Uint8Array(ciphertext)) });
  }
  async function decrypt(row: Json): Promise<Json> {
    try {
      const value = JSON.parse(row.secret);
      if (value.v !== 1) throw new Error('Unsupported secret format');
      const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unbase64(value.iv), additionalData: encoder.encode(`${row.workspace_id}:${row.id}`) }, await key(), unbase64(value.data));
      return JSON.parse(decoder.decode(plaintext));
    } catch { fail('Не удалось расшифровать настройки интеграции. Обновите её ключи.', 503); }
  }
  async function rest(table: string, params: Record<string, string> = {}, options: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<any> {
    const url = new URL(`${supabase}/rest/v1/${table}`);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    let response: Response;
    try {
      response = await fetcher(url.toString(), { method: options.method || 'GET', headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json', Prefer: 'return=representation', ...options.headers }, body: options.body === undefined ? undefined : JSON.stringify(options.body), signal: AbortSignal.timeout(15000) });
    } catch { fail('База данных временно недоступна', 503); }
    if (!response.ok) {
      // Do not forward PostgREST errors: they can contain SQL or credential data.
      if (response.status === 409) fail('Запись уже существует. Обновите страницу.', 409);
      fail('Не удалось сохранить или прочитать данные', 503);
    }
    if (response.status === 204) return null;
    const content = await response.text();
    return content ? JSON.parse(content) : null;
  }
  const rpc = (name: string, args: Json) => rest(`rpc/kontur_crm_${name}`, {}, { method: 'POST', body: args });
  async function authRequest(path: string, method: string, body?: Json, accessToken = serviceKey): Promise<Json> {
    let response: Response;
    try {
      response = await fetcher(`${supabase}/auth/v1/${path}`, { method, headers: { apikey: serviceKey, Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000) });
    } catch { fail('Сервис входа временно недоступен', 503); }
    let data: Json = {};
    try { data = await response.json(); } catch { /* Do not forward upstream bodies. */ }
    if (!response.ok) {
      if (path === 'user') fail('Сессия истекла. Войдите снова.', 401);
      if (response.status === 409 || ['email_exists', 'user_already_exists'].includes(data.code || data.error_code) || /already.*(?:registered|exists)/i.test(String(data.msg || data.message || data.error_description || ''))) fail('Для этого email уже существует аккаунт Supabase. Он не был изменён. Требуется проверить привязку аккаунта.', 409);
      if (response.status === 429) fail('Слишком много попыток. Попробуйте позже.', 429);
      if (response.status === 422 || response.status === 400) fail('Supabase отклонил email или пароль. Используйте другой надёжный пароль.', 400);
      fail('Не удалось настроить вход. Повторите попытку.', 503);
    }
    return data.user || data;
  }
  async function getAuth(req: Request): Promise<AuthContext> {
    const match = /^Bearer ([^\s]+)$/i.exec(req.headers.get('authorization') || '');
    if (!match || match[1].length < 32 || match[1].length > 16384) fail('Требуется вход в CRM', 401);
    const token = match[1];
    // JWT claims are never trusted locally: Auth must verify the live session.
    if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) {
      const user = await authRequest('user', 'GET', undefined, token);
      if (!UUID.test(user.id || '') || user.is_anonymous || typeof user.email !== 'string' || typeof user.email_confirmed_at !== 'string' || !Number.isFinite(Date.parse(user.email_confirmed_at))) fail('Нужен подтверждённый аккаунт CRM', 403);
      const email = user.email.trim().toLowerCase();
      const allowed = await rest('kontur_crm_pages_access', { email: `eq.${email}`, auth_user_id: `eq.${user.id}`, select: 'workspace_id,auth_user_id,role,active,name', limit: '1' });
      if (!allowed?.[0] || allowed[0].auth_user_id !== user.id || !UUID.test(allowed[0].workspace_id || '') || allowed[0].active !== true || !['admin', 'employee'].includes(allowed[0].role)) fail('Этот аккаунт не имеет доступа к CRM или отключён', 403);
      return { workspaceId: allowed[0].workspace_id, kind: 'pages', role: allowed[0].role, email, name: typeof allowed[0].name === 'string' ? allowed[0].name : '', userId: user.id };
    }
    if (token.length > 512) fail('Требуется вход в CRM', 401);
    const allowed = await rest('kontur_crm_bridge', { token_hash: `eq.${await sha256(token)}`, select: 'workspace_id', limit: '1' });
    if (!allowed?.[0]?.workspace_id || !UUID.test(allowed[0].workspace_id)) fail('Доступ CRM отозван или не настроен', 401);
    return { workspaceId: allowed[0].workspace_id, kind: 'bridge', role: 'admin', email: '', name: 'Владелец', userId: null };
  }
  async function setupPages(req: Request, auth: AuthContext): Promise<Response> {
    if (auth.kind !== 'bridge') fail('Настройка входа доступна только через приватный сайт владельца', 403);
    if (req.method === 'GET') {
      const allowed = await rest('kontur_crm_pages_access', { workspace_id: `eq.${auth.workspaceId}`, role: 'eq.admin', select: 'email,auth_user_id', order: 'email.asc' });
      const accounts = allowed.map((row: Json) => ({ email: row.email, configured: !!row.auth_user_id }));
      return json({ configured: accounts.some((account: Json) => account.configured), accounts, ...(accounts.length === 1 ? { email: accounts[0].email } : {}) });
    }
    if (req.method !== 'POST') fail('Метод не поддерживается', 405);
    const { input } = await readJson(req);
    const email = text(input.email, 320).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('Укажите корректный email');
    const password = passwordInput(input.password);
    const allowed = await rest('kontur_crm_pages_access', { workspace_id: `eq.${auth.workspaceId}`, email: `eq.${email}`, role: 'eq.admin', select: 'email,auth_user_id', limit: '1' });
    if (!allowed[0]) fail('Этот email не добавлен владельцем в список доступа', 403);
    let user: Json;
    const existingId = allowed[0].auth_user_id;
    if (existingId) {
      identifier(existingId);
      const current = await authRequest(`admin/users/${existingId}`, 'GET');
      if (current.id !== existingId || typeof current.email !== 'string' || current.email.trim().toLowerCase() !== email || current.is_anonymous) fail('Привязка аккаунта требует проверки владельцем', 409);
      user = await authRequest(`admin/users/${existingId}`, 'PUT', { password, email_confirm: true });
      if (user.id !== existingId) fail('Не удалось подтвердить обновление аккаунта', 503);
    } else {
      user = await authRequest('admin/users', 'POST', { email, password, email_confirm: true });
      if (!UUID.test(user.id || '') || typeof user.email !== 'string' || user.email.trim().toLowerCase() !== email) fail('Не удалось подтвердить созданный аккаунт', 503);
      // A stale/concurrent setup cannot overwrite an existing user binding.
      const bound = await rest('kontur_crm_pages_access', { workspace_id: `eq.${auth.workspaceId}`, email: `eq.${email}`, role: 'eq.admin', auth_user_id: 'is.null' }, { method: 'PATCH', body: { auth_user_id: user.id } });
      if (!bound?.length || bound[0].auth_user_id !== user.id) fail('Аккаунт создан, но привязка требует проверки владельцем. Пароль не был показан или сохранён в CRM.', 409);
    }
    return json({ ok: true, email, configured: true, updated: !!existingId });
  }
  function requireAdmin(auth: AuthContext): void {
    if (auth.role !== 'admin') fail('Это действие доступно только администратору', 403);
  }
  function publicEmployee(row: Json): Json {
    return { id: row.auth_user_id || null, email: row.email, name: typeof row.name === 'string' ? row.name : '', role: row.role, active: row.active === true };
  }
  async function employees(req: Request, auth: AuthContext, id?: string): Promise<Response> {
    requireAdmin(auth);
    if (!id && req.method === 'GET') {
      const result: Json[] = [];
      for (let offset = 0; ; offset += 1000) {
        const chunk = await rest('kontur_crm_pages_access', { workspace_id: `eq.${auth.workspaceId}`, select: 'email,auth_user_id,name,role,active', order: 'email.asc', limit: '1000', offset: String(offset) });
        result.push(...chunk.map(publicEmployee));
        if (chunk.length < 1000) return json(result);
      }
    }
    if (!id && req.method === 'POST') {
      const { input } = await readJson(req);
      const email = text(input.email, 320).toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('Укажите корректный email');
      const password = passwordInput(input.password);
      const name = text(input.name, 200);
      // Email is a global unique key. Read only its existence: never disclose
      // another workspace, reuse its binding, or reset an existing Auth user.
      const conflict = await rest('kontur_crm_pages_access', { email: `eq.${email}`, select: 'email', limit: '1' });
      if (conflict?.length) fail('Этот email уже используется. Существующий аккаунт не был изменён.', 409);
      const user = await authRequest('admin/users', 'POST', { email, password, email_confirm: true });
      if (!UUID.test(user.id || '') || typeof user.email !== 'string' || user.email.trim().toLowerCase() !== email) fail('Не удалось подтвердить созданный аккаунт', 503);
      const row = { email, workspace_id: auth.workspaceId, auth_user_id: user.id, role: 'employee', active: true, name };
      try {
        await rest('kontur_crm_pages_access', {}, { method: 'POST', body: row });
      } catch (error) {
        // A confirmed conflict means this insert never committed. Clean up only
        // the Auth user freshly created by this request, never existing users.
        if (error instanceof ApiError && error.status === 409) {
          try { await authRequest(`admin/users/${user.id}`, 'DELETE'); } catch { /* No credential or upstream error logging. */ }
          fail('Email был занят одновременно другим запросом. Доступ сотруднику не выдан.', 409);
        }
        // On an ambiguous network error do not delete: the insert may have
        // committed. Its mapping remains the sole authority for CRM access.
        throw error;
      }
      return json(publicEmployee(row), 201);
    }
    if (id && req.method === 'PATCH') {
      identifier(id);
      const found = await rest('kontur_crm_pages_access', { workspace_id: `eq.${auth.workspaceId}`, auth_user_id: `eq.${id}`, select: 'email,auth_user_id,name,role,active', limit: '1' });
      const target = found[0];
      if (!target) fail('Сотрудник не найден', 404);
      if (target.role !== 'employee' || auth.userId === id) fail('Нельзя изменять собственный аккаунт или администратора через управление сотрудниками', 403);
      const { input } = await readJson(req);
      const changes: Json = {};
      if ('active' in input) { if (typeof input.active !== 'boolean') fail('active должен быть boolean'); changes.active = input.active; }
      if ('name' in input) changes.name = text(input.name, 200);
      const password = 'password' in input ? passwordInput(input.password) : null;
      if (!Object.keys(changes).length && password === null) fail('Укажите имя, статус или новый пароль');
      if (password !== null) {
        const current = await authRequest(`admin/users/${id}`, 'GET');
        if (current.id !== id || typeof current.email !== 'string' || current.email.trim().toLowerCase() !== target.email || current.is_anonymous) fail('Привязка аккаунта требует проверки владельцем', 409);
        const updated = await authRequest(`admin/users/${id}`, 'PUT', { password });
        if (updated.id !== id) fail('Не удалось подтвердить обновление аккаунта', 503);
      }
      if (Object.keys(changes).length) {
        const saved = await rest('kontur_crm_pages_access', { workspace_id: `eq.${auth.workspaceId}`, auth_user_id: `eq.${id}`, role: 'eq.employee' }, { method: 'PATCH', body: changes });
        if (!saved?.[0]) fail('Сотрудник был изменён другим запросом. Обновите список.', 409);
        return json(publicEmployee(saved[0]));
      }
      return json(publicEmployee(target));
    }
    fail('Метод не поддерживается', 405);
  }
  async function rows(collection: string, workspaceId: string): Promise<Json[]> {
    const result: Json[] = [];
    for (let offset = 0; ; offset += 1000) {
      const chunk = await rest(`kontur_crm_${collection}`, { workspace_id: `eq.${workspaceId}`, select: 'body', order: 'id.asc', limit: '1000', offset: String(offset) });
      result.push(...chunk.map((row: Json) => row.body));
      if (chunk.length < 1000) return result;
    }
  }
  async function record(collection: string, workspaceId: string, id: string): Promise<Json | null> {
    const found = await rest(`kontur_crm_${collection}`, { workspace_id: `eq.${workspaceId}`, id: `eq.${identifier(id)}`, select: 'body', limit: '1' });
    return found[0]?.body || null;
  }
  async function integration(workspaceId: string, provider: string): Promise<Json | null> {
    const found = await rest('kontur_crm_integrations', { workspace_id: `eq.${workspaceId}`, provider: `eq.${provider}`, select: '*', limit: '1' });
    return found[0] || null;
  }
  const webhookUrl = (row: Json) => `${functionUrl}/webhooks/${row.id}`;
  async function publicIntegration(row: Json | null, provider: string): Promise<Json> {
    const config = row ? await decrypt(row) : {};
    const publicConfig: Json = {};
    for (const field of ['accountId', 'phoneNumberId', 'appId']) if (config[field]) publicConfig[field] = config[field];
    return { id: provider, name: PROVIDERS[provider], integrationId: row?.id || null, configured: !!row, canReply: canReply(provider,config), status: row ? 'configured' : 'disconnected', updatedAt: row?.updated_at || null, webhookUrl: row ? webhookUrl(row) : null, config: publicConfig, capability: provider === 'telegram' ? 'native' : ['whatsapp', 'instagram', 'vk'].includes(provider) ? 'native_inbound' : 'normalized_webhook' };
  }
  async function integrations(workspaceId: string): Promise<Json[]> {
    const found = await rest('kontur_crm_integrations', { workspace_id: `eq.${workspaceId}`, select: '*' });
    return Promise.all(Object.keys(PROVIDERS).map(provider => publicIntegration(found.find((row: Json) => row.provider === provider) || null, provider)));
  }
  function botToken(raw: unknown): string {
    const matches = String(raw || '').match(/\d{5,}:[A-Za-z0-9_-]{20,}/g);
    if (matches?.length !== 1) fail('Нужен действующий токен Telegram. Получите его у @BotFather в разделе API Token.',422);
    return matches[0];
  }
  async function telegram(token: string, method: string, payload: Json = {}): Promise<Json> {
    token = botToken(token);
    let response: Response;
    try { response = await fetcher(`https://api.telegram.org/bot${token}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(10000) }); }
    catch { fail('Telegram временно недоступен. Повторите запрос.', 502); }
    let data: Json; try { data = await response.json(); } catch { fail('Некорректный ответ Telegram', 502); }
    if (!response.ok || !data?.ok) {
      if (response.status === 429) fail('Telegram ограничил частоту запросов. Повторите проверку позже.',429);
      if (response.status === 401 || response.status === 404) fail('Telegram не принял токен бота. Проверьте действующий токен в @BotFather.',422);
      if (response.status === 403) fail('Telegram запретил действие. Проверьте доступ бота к чату.',403);
      if (response.status === 400) fail(method === 'setWebhook' ? 'Telegram отклонил адрес webhook или секрет.' : 'Telegram отклонил параметры запроса.',422);
      fail('Telegram отклонил запрос. Проверьте токен и разрешения.', 502);
    }
    return data.result;
  }

  const outbound = ['telegram','whatsapp','instagram','vk'];
  function canReply(provider: string, config: Json) {
    return outbound.includes(provider) && !!config.token &&
      (provider === 'telegram' || /^\d+$/.test(provider === 'whatsapp' ? config.phoneNumberId : config.accountId));
  }
  async function providerApi(provider: string, config: Json, to?: string, message?: string) {
    if (!canReply(provider, config)) fail('Для ответов нужен токен и числовой ID канала.');
    const vk = provider === 'vk', wa = provider === 'whatsapp';
    const id = wa ? config.phoneNumberId : config.accountId;
    const url = vk ? 'https://api.vk.com/method/' + (to ? 'messages.send' : 'groups.getById')
      : 'https://graph.' + (wa ? 'facebook' : 'instagram') + '.com/v24.0/' + id + (to ? '/messages' : '?fields=id');
    const body = vk ? new URLSearchParams({access_token:config.token, v:'5.199', ...(to
      ? {peer_id:to, message:message!, random_id:String(crypto.getRandomValues(new Uint32Array(1))[0] % 2147483646 + 1)}
      : {group_id:id})})
      : to ? JSON.stringify(wa ? {messaging_product:'whatsapp',to,type:'text',text:{body:message}}
        : {recipient:{id:to},message:{text:message}}) : undefined;
    let result: Json, response: Response;
    try {
      response = await fetcher(url,{method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(12000),
        headers:vk ? {} : {Authorization:'Bearer '+config.token,'Content-Type':'application/json'},body});
      result = await response.json();
    } catch { fail('Нет подтверждения от площадки. Проверьте историю перед повторной отправкой.',502); }
    if (!response.ok || !result || result.error) fail('Площадка отклонила запрос. Проверьте права токена, ID и доступность диалога.',502);
    if (to) {
      if (!(vk ? Number(result.response)>0 : wa ? result.messages?.[0]?.id : result.message_id)) fail('Площадка не вернула ID сообщения. Проверьте диалог.',502);
    } else if (String(vk ? result.response?.groups?.[0]?.id : result.id) !== id) fail('Площадка не подтвердила ID канала.',502);
  }
  async function webhook(req: Request, id: string, url: URL): Promise<Response> {
    const found = await rest('kontur_crm_integrations', { id: `eq.${identifier(id)}`, select: '*', limit: '1' });
    const row = found[0];
    if (!row) fail('Интеграция не найдена', 404);
    const provider = row.provider;
    const config = await decrypt(row);
    if (!config.webhookSecret) fail('Webhook не настроен', 503);
    if (req.method === 'GET') {
      if (!['whatsapp', 'instagram'].includes(provider) || url.searchParams.get('hub.mode') !== 'subscribe' || !config.verifyToken || !await equalSecret(url.searchParams.get('hub.verify_token'), config.verifyToken)) fail('Проверка webhook не пройдена', 403);
      const challenge = url.searchParams.get('hub.challenge'); if (!challenge) fail('Отсутствует hub.challenge');
      return plain(challenge);
    }
    if (req.method !== 'POST') fail('Метод не поддерживается', 405);
    const { input, raw } = await readJson(req);
    let events: Json[] = []; let native = false;
    if (['whatsapp', 'instagram'].includes(provider) && req.headers.has('x-hub-signature-256')) {
      if (!config.appSecret) fail('Задайте App Secret для проверки подписи Meta', 503);
      const hmacKey = await crypto.subtle.importKey('raw', encoder.encode(config.appSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      const signature = `sha256=${hex(await crypto.subtle.sign('HMAC', hmacKey, raw))}`;
      if (!await equalSecret(req.headers.get('x-hub-signature-256'), signature)) fail('Неверная подпись Meta', 401);
      native = true;
      if (provider === 'whatsapp') {
        if (input.object !== 'whatsapp_business_account') fail('Ожидался WhatsApp Cloud API webhook');
        for (const entry of list(input.entry)) for (const change of list(entry.changes)) {
          const value = change.value || {};
          if (config.phoneNumberId && value.metadata?.phone_number_id !== config.phoneNumberId) continue;
          for (const message of list(value.messages)) {
            if (!message.id || !message.from) continue;
            const content = message.text?.body || message.button?.text || message.interactive?.button_reply?.title || message.interactive?.list_reply?.title || message.image?.caption || message.video?.caption || `[${message.type || 'Сообщение'}]`;
            const contact = list(value.contacts).find(item => item.wa_id === message.from);
            events.push({ eventId: String(message.id), name: contact?.profile?.name || String(message.from), title: String(content).slice(0, 100), notes: String(content), phone: String(message.from), externalContactId: String(message.from) });
          }
        }
      } else {
        if (!['instagram', 'page'].includes(input.object)) fail('Ожидался Instagram webhook');
        for (const entry of list(input.entry)) {
          if (config.accountId && String(entry.id) !== config.accountId) continue;
          for (const event of list(entry.messaging)) {
            if (event.message?.is_echo || !event.message?.mid || !event.sender?.id) continue;
            const content = event.message.text || '[Вложение Instagram]';
            events.push({ eventId: String(event.message.mid), name: `Instagram ${event.sender.id}`, title: String(content).slice(0, 100), notes: String(content), externalContactId: String(event.sender.id) });
          }
        }
      }
    } else if (provider === 'vk' && typeof input.type === 'string') {
      if (!await equalSecret(input.secret, config.webhookSecret)) fail('Неверный секрет VK Callback', 401);
      if (config.accountId && String(input.group_id) !== config.accountId) fail('Неверное сообщество VK', 403);
      if (input.type === 'confirmation') { if (!config.confirmationCode) fail('Задайте код подтверждения VK', 503); return plain(config.confirmationCode); }
      native = true;
      if (input.type === 'message_new') {
        const message = input.object?.message || input.object;
        if (message?.id !== undefined && message?.from_id) {
          const content = message.text || '[Вложение VK]';
          events = [{ eventId: String(input.event_id || `${input.group_id || ''}:${message.peer_id || message.from_id}:${message.id}`), name: `VK ${message.from_id}`, title: String(content).slice(0, 100), notes: String(content), externalContactId: String(message.peer_id || message.from_id) }];
        }
      }
    } else {
      const supplied = req.headers.get(provider === 'telegram' ? 'x-telegram-bot-api-secret-token' : 'x-webhook-secret');
      if (!await equalSecret(supplied, config.webhookSecret)) fail('Неверный секрет вебхука', 401);
      if (provider === 'telegram') {
        const message = input.message || input.edited_message;
        if (message && !message.text) message.text = message.caption || (message.photo ? '[Фото]' : message.voice ? '[Голосовое сообщение]' : message.document ? '[Документ]' : message.video ? '[Видео]' : '');
        if (!message?.text) return json({ ok: true, ignored: true });
        if (input.update_id === undefined || !message.chat?.id) fail('Некорректное событие Telegram');
        events = [{ eventId: String(input.update_id), name: [message.from?.first_name, message.from?.last_name].filter(Boolean).join(' ') || 'Telegram контакт', title: String(message.text).slice(0, 100), notes: String(message.text), externalContactId: String(message.chat.id) }];
      } else events = [input];
    }
    const results: Json[] = [];
    for (const event of events) {
      if (!['string', 'number'].includes(typeof event.eventId) || String(event.eventId).length === 0 || String(event.eventId).length > 256) fail('Обязателен уникальный eventId до 256 символов');
      const lead = leadInput({ ...event, source: provider, stage: 'new' });
      lead.externalContactId = text(String(event.externalContactId || ''), 200);
      results.push(await rpc('ingest', { p_integration_id: row.id, p_event_id: String(event.eventId), p_lead: lead }));
    }
    if (provider === 'vk' && native) return plain('ok');
    if (native) return json({ ok: true, processed: results.length });
    return json({ ok: true, ...results[0] }, results[0]?.duplicate ? 200 : 201);
  }

  async function handle(req: Request): Promise<Response> {
    try {
      if (!supabase.startsWith('https://') || !serviceKey) fail('Сервер CRM ещё не настроен', 503);
      const url = new URL(req.url);
      let path = url.pathname;
      // Supabase gateways may preserve either the full prefix or function name.
      const functionPrefix = path.indexOf('/kontur-crm');
      if (functionPrefix >= 0) path = path.slice(functionPrefix + '/kontur-crm'.length) || '/';
      if (path === '/api/health' && req.method === 'GET') return json({ ok: true, service: 'kontur-crm', storage: 'supabase' });
      const publicCallback = /^\/webhooks\/([a-f\d-]+)$/i.exec(path);
      if (publicCallback) return await webhook(req, publicCallback[1], url);
      if (!path.startsWith('/api/')) fail('Маршрут не найден', 404);
      const auth = await getAuth(req);
      const workspaceId = auth.workspaceId;
      if (path === '/api/pages/status' && req.method === 'GET') return await setupPages(req, auth);
      if (path === '/api/pages/setup' && req.method === 'POST') return await setupPages(req, auth);
      if (path.startsWith('/api/pages/')) fail('Маршрут не найден', 404);
      if (path === '/api/auth' && req.method === 'GET') return json({ required: false, authenticated: true, demo: false, authMode: auth.kind === 'pages' ? 'supabase' : 'sites' });
      if (path === '/api/logout' && req.method === 'POST') return json({ ok: true, delegated: true });
      if (path === '/api/state' && req.method === 'GET') {
        const [leads, tasks, channels] = await Promise.all([rows('leads', workspaceId), rows('tasks', workspaceId), integrations(workspaceId)]);
        return json({ leads, tasks, integrations: auth.role === "admin" ? channels : channels.map(({id,configured,canReply})=>({id,configured,canReply})), demo: false, authenticated: true, currentUser: { role: auth.role, email: auth.email, name: auth.name } });
      }
      if (path === '/api/employees') return await employees(req, auth);
      const employeeRoute = /^\/api\/employees\/([a-f\d-]+)$/i.exec(path);
      if (employeeRoute) return await employees(req, auth, employeeRoute[1]);
      if (path.startsWith('/api/employees/')) { requireAdmin(auth); fail('Маршрут не найден', 404); }
      if (path === '/api/integrations' && req.method === 'GET') { requireAdmin(auth); return json(await integrations(workspaceId)); }
      const channel = /^\/api\/integrations\/([a-z]+)(?:\/(test|send|webhook))?$/.exec(path);
      if (channel) {
        const [, provider, action] = channel;
        if (!PROVIDERS[provider]) fail('Площадка не найдена', 404);
        if (auth.role !== 'admin' && !(req.method === 'POST' && outbound.includes(provider) && action === 'send')) requireAdmin(auth);
        const old = await integration(workspaceId, provider);
        if (req.method === 'DELETE' && !action) {
          if (old) await rest('kontur_crm_integrations', { workspace_id: `eq.${workspaceId}`, id: `eq.${old.id}` }, { method: 'DELETE' });
          return json({ ok: true });
        }
        if (req.method === 'POST' && !action) {
          const { input } = await readJson(req);
          const config = old ? await decrypt(old) : {};
          for (const field of ['token', 'webhookSecret', 'accountId', 'phoneNumberId', 'verifyToken', 'appId', 'appSecret', 'confirmationCode']) {
            if (input[field] !== undefined && input[field] !== null) { const value = text(input[field], 4096); if (value) config[field] = value; }
          }
          if (!config.webhookSecret && ['vk','avito','tiktok','custom'].includes(provider)) fail('Задайте общий секрет webhook для площадки');
          if (input.webhookSecret && config.webhookSecret.length < 16) fail('Минимум 16 символов для секрета webhook');
          if (['whatsapp','instagram'].includes(provider) && (!config.appSecret || !config.verifyToken)) fail('Нужны App Secret и Verify Token');
          if (provider === 'vk' && !config.confirmationCode) fail('Нужен код подтверждения VK');
          config.webhookSecret ||= hex(crypto.getRandomValues(new Uint8Array(24)));
          if (provider === 'telegram' && !/^[A-Za-z0-9_-]{1,256}$/.test(config.webhookSecret)) fail('Секрет Telegram: от 1 до 256 символов A–Z, a–z, 0–9, _ или -');
          if (provider === 'telegram') {
            config.token = botToken(config.token);
            if (input.token || !old) await telegram(config.token, 'getMe');
          }
          const id = old?.id || crypto.randomUUID();
          const row = { id, workspace_id: workspaceId, provider, secret: await encrypt(config, id, workspaceId), updated_at: isoNow() };
          if (old) await rest('kontur_crm_integrations', { workspace_id: `eq.${workspaceId}`, id: `eq.${old.id}` }, { method: 'PATCH', body: { secret: row.secret, updated_at: row.updated_at } });
          else await rest('kontur_crm_integrations', {}, { method: 'POST', body: row });
          return json({ ok: true, ...await publicIntegration(row, provider), notice: provider === 'telegram' ? 'Токен сохранён. Проверьте подключение и установите webhook.' : ['whatsapp', 'instagram', 'vk'].includes(provider) ? 'Настройте этот Callback URL и секреты в кабинете площадки.' : 'Настройте внешний адаптер официального API площадки с этим webhook.' });
        }
        if (req.method === 'POST' && ['test', 'send', 'webhook'].includes(action)) {
          if (!old) fail('Сначала сохраните настройки');
          const config = await decrypt(old);
          if (action === 'test') {
            if (provider === 'telegram') {
              const bot = await telegram(config.token, 'getMe');
              const info = await telegram(config.token, 'getWebhookInfo');
              const matched = info.url === webhookUrl(old);
              return json({ok:true, verified:true, webhookMatched:matched, name:bot.username,
                message:'@'+bot.username+' · '+(matched?'Адрес CRM подтверждён':'Нажмите «Подключить бота» для установки адреса CRM')+
                  '. В очереди: '+Number(info.pending_update_count||0)+(info.last_error_date?'. Последняя ошибка доставки: '+new Date(info.last_error_date*1000).toISOString():'')});
            }
            if (canReply(provider,config)) {
              await providerApi(provider,config);
              return json({ok:true,verified:true,message:'API подтвердил доступ к ID канала. Для проверки доставки отправьте входящее сообщение.'});
            }
            const events = await rest('kontur_crm_events',{integration_id:'eq.'+old.id,select:'integration_id',limit:'1'});
            return json({ok:true,verified:false,message:events.length?'Для этого подключения уже получали события.':'Событий ещё нет. Передайте обращение на сохранённый адрес.'});
          }
          if (action === 'webhook' && provider !== 'telegram') fail('Автоустановка доступна только для Telegram');
          if (action === 'webhook') {
            await telegram(config.token, 'setWebhook', { url: webhookUrl(old), secret_token: config.webhookSecret, allowed_updates: ['message'] });
            return json({ ok: true, webhookUrl: webhookUrl(old) });
          }
          const { input } = await readJson(req);
          const chatId = text(String(input.chatId || ''), 100), message = text(input.text, 4096);
          if (!chatId || !message) fail('Укажите chatId и text');
          const leadId = input.leadId ? identifier(text(input.leadId, 100)) : '';
          if (!leadId || !canReply(provider, config)) fail('Нужен связанный лид и настроенный канал');
          if (leadId) {
            const lead = await record('leads', workspaceId, leadId);
            if (!lead) fail('Лид не найден', 404);
            if (lead.source !== provider || lead.externalContactId !== chatId) fail('Лид не связан с указанным чатом');
          }
          if (provider === 'telegram') await telegram(config.token, 'sendMessage', { chat_id: chatId, text: message });
          else await providerApi(provider,config,chatId,message);
          let historySaved = false;
          try { historySaved = await rpc('append_note', { p_workspace_id: workspaceId, p_lead_id: leadId, p_note: `Исходящее · ${isoNow()}\n${message}` });
          } catch { historySaved = false; }
          return json({ ok: true, historySaved });
        }
        fail('Метод не поддерживается', 405);
      }
      const collectionRoute = /^\/api\/(leads|tasks)(?:\/([a-f\d-]+))?$/i.exec(path);
      if (collectionRoute) {
        const [, collection, id] = collectionRoute;
        const previous = id ? await record(collection, workspaceId, id) : null;
        if (id && !previous) fail('Запись не найдена', 404);
        if (req.method === 'GET') return json(id ? previous : await rows(collection, workspaceId));
        if ((req.method === 'POST' && !id) || (['PATCH', 'PUT'].includes(req.method) && id)) {
          const { input } = await readJson(req);
          if (previous?.externalContactId && 'source' in input && input.source !== previous.source) fail('Нельзя менять канал привязанного диалога');
          if (previous && input.expectedUpdatedAt && previous.updatedAt !== input.expectedUpdatedAt) fail('Карточка обновилась. Откройте её заново перед сохранением.',409);
          const item = collection === 'leads' ? leadInput(input, previous || {}) : taskInput(input, previous || {});
          if (collection === 'tasks' && item.leadId && !await record('leads', workspaceId, item.leadId)) fail('Лид не найден');
          if (id) {
            const patch: Json = { updatedAt: item.updatedAt };
            const editable = collection === 'leads' ? ['name', 'company', 'title', 'email', 'phone', 'owner', 'notes', 'value', 'stage', 'source'] : ['title', 'due', 'done', 'leadId'];
            for (const field of editable) if (field in input) patch[field] = item[field];
            const saved = await rpc('patch', { p_workspace_id: workspaceId, p_collection: collection, p_id: id, p_patch: patch });
            if (!saved) fail('Запись не найдена', 404);
            return json(saved);
          }
          await rest(`kontur_crm_${collection}`, {}, { method: 'POST', body: { id: item.id, workspace_id: workspaceId, body: item } });
          return json(item, 201);
        }
        if (req.method === 'DELETE' && id) {
          const removed = await rpc('delete', { p_workspace_id: workspaceId, p_collection: collection, p_id: id });
          if (!removed) fail('Запись не найдена', 404);
          return json({ ok: true });
        }
        fail('Метод не поддерживается', 405);
      }
      fail('Маршрут не найден', 404);
    } catch (error) {
      if (error instanceof ApiError) return json({ error: error.message }, error.status);
      // Never log headers, tokens, raw provider payloads or database errors.
      return json({ error: 'Ошибка сервера CRM' }, 500);
    }
  }
  return async function handler(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const marker = url.pathname.indexOf('/kontur-crm');
    const path = marker >= 0 ? url.pathname.slice(marker + '/kontur-crm'.length) : url.pathname;
    const isApi = path.startsWith('/api/');
    const requestOrigin = req.headers.get('origin');
    // Sites server-to-server requests have no Origin. Browser API requests are
    // allowed from this exact GitHub Pages origin, without cookie credentials.
    if (isApi && requestOrigin && requestOrigin !== PAGES_ORIGIN) return json({ error: 'Недопустимый источник запроса' }, 403);
    let response: Response;
    if (isApi && req.method === 'OPTIONS') {
      if (requestOrigin !== PAGES_ORIGIN) return json({ error: 'Недопустимый источник запроса' }, 403);
      const method = req.headers.get('access-control-request-method') || '';
      const headers = (req.headers.get('access-control-request-headers') || '').toLowerCase().split(',').map(value => value.trim()).filter(Boolean);
      if (!['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'].includes(method) || headers.some(value => !['authorization', 'content-type', 'apikey'].includes(value))) response = json({ error: 'Недопустимый preflight-запрос' }, 403);
      else response = new Response(null, { status: 204, headers: { 'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS', 'Access-Control-Allow-Headers': 'Authorization, Content-Type, apikey', 'Access-Control-Max-Age': '600' } });
    } else response = await handle(req);
    if (isApi && requestOrigin === PAGES_ORIGIN) {
      const headers = new Headers(response.headers);
      headers.set('Access-Control-Allow-Origin', PAGES_ORIGIN);
      headers.append('Vary', 'Origin');
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    }
    return response;
  };
}

// Node can import createHandler for offline tests without starting a server.
const runtime = (globalThis as any).Deno;
if (runtime && (import.meta as any).main) runtime.serve(createHandler({ env: runtime.env.toObject() }));
