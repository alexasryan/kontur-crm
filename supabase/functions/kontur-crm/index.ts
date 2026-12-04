/**
 * Kontur CRM production API. Deploy with verify_jwt=false: Sites requests use
 * a revocable bridge bearer; public provider callbacks verify provider secrets.
 * No Supabase key or bridge bearer is ever returned to a visitor.
 */
type Json = Record<string, any>;
type Dependencies = { env: Record<string, string | undefined>; fetch?: typeof fetch };
const PROVIDERS: Record<string, string> = { telegram: 'Telegram', whatsapp: 'WhatsApp', avito: 'Avito', vk: 'ВКонтакте', instagram: 'Instagram', tiktok: 'TikTok', custom: 'Webhook / другая площадка' };
const STAGES = ['new', 'contact', 'proposal', 'negotiation', 'won', 'lost'];
const UUID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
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
  async function workspace(req: Request): Promise<string> {
    const match = /^Bearer ([^\s]+)$/i.exec(req.headers.get('authorization') || '');
    if (!match || match[1].length < 32 || match[1].length > 512) fail('Требуется вход через сайт CRM', 401);
    const rows = await rest('kontur_crm_bridge', { token_hash: `eq.${await sha256(match[1])}`, select: 'workspace_id', limit: '1' });
    if (!rows?.[0]?.workspace_id || !UUID.test(rows[0].workspace_id)) fail('Доступ CRM отозван или не настроен', 401);
    return rows[0].workspace_id;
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
    return { id: provider, name: PROVIDERS[provider], integrationId: row?.id || null, configured: !!row, status: row ? 'configured' : 'disconnected', updatedAt: row?.updated_at || null, webhookUrl: row ? webhookUrl(row) : null, config: publicConfig, capability: provider === 'telegram' ? 'native' : ['whatsapp', 'instagram', 'vk'].includes(provider) ? 'native_inbound' : 'normalized_webhook' };
  }
  async function integrations(workspaceId: string): Promise<Json[]> {
    const found = await rest('kontur_crm_integrations', { workspace_id: `eq.${workspaceId}`, select: '*' });
    return Promise.all(Object.keys(PROVIDERS).map(provider => publicIntegration(found.find((row: Json) => row.provider === provider) || null, provider)));
  }
  async function telegram(token: string, method: string, payload: Json = {}): Promise<Json> {
    let response: Response;
    try { response = await fetcher(`https://api.telegram.org/bot${token}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(10000) }); }
    catch { fail('Telegram временно недоступен. Повторите запрос.', 502); }
    let data: Json; try { data = await response.json(); } catch { fail('Некорректный ответ Telegram', 502); }
    if (!response.ok || !data.ok) fail('Telegram отклонил запрос. Проверьте токен и разрешения.', 502);
    return data.result;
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
          events = [{ eventId: String(input.event_id || `${input.group_id || ''}:${message.peer_id || message.from_id}:${message.id}`), name: `VK ${message.from_id}`, title: String(content).slice(0, 100), notes: String(content), externalContactId: String(message.from_id) }];
        }
      }
    } else {
      const supplied = req.headers.get(provider === 'telegram' ? 'x-telegram-bot-api-secret-token' : 'x-webhook-secret');
      if (!await equalSecret(supplied, config.webhookSecret)) fail('Неверный секрет вебхука', 401);
      if (provider === 'telegram') {
        const message = input.message || input.edited_message;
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

  return async function handler(req: Request): Promise<Response> {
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
      const workspaceId = await workspace(req);
      if (path === '/api/auth' && req.method === 'GET') return json({ required: false, authenticated: true, demo: false, authMode: 'sites' });
      if (path === '/api/logout' && req.method === 'POST') return json({ ok: true, delegated: true });
      if (path === '/api/state' && req.method === 'GET') {
        const [leads, tasks, channels] = await Promise.all([rows('leads', workspaceId), rows('tasks', workspaceId), integrations(workspaceId)]);
        return json({ leads, tasks, integrations: channels, demo: false, authenticated: true });
      }
      if (path === '/api/integrations' && req.method === 'GET') return json(await integrations(workspaceId));
      const channel = /^\/api\/integrations\/([a-z]+)(?:\/(test|send|webhook))?$/.exec(path);
      if (channel) {
        const [, provider, action] = channel;
        if (!PROVIDERS[provider]) fail('Площадка не найдена', 404);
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
          config.webhookSecret ||= hex(crypto.getRandomValues(new Uint8Array(24)));
          if (provider === 'telegram' && !/^[A-Za-z0-9_-]{1,256}$/.test(config.webhookSecret)) fail('Секрет Telegram: от 1 до 256 символов A–Z, a–z, 0–9, _ или -');
          if (provider === 'telegram' && !config.token) fail('Укажите токен Telegram');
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
            if (provider !== 'telegram') return json({ ok: true, status: 'configured', verified: false, message: 'Настройки сохранены. Проверка внешнего API не выполнялась. Настройте webhook в кабинете площадки.' });
            const bot = await telegram(config.token, 'getMe');
            return json({ ok: true, verified: true, name: bot.username });
          }
          if (provider !== 'telegram') fail('Это действие доступно для Telegram');
          if (action === 'webhook') {
            await telegram(config.token, 'setWebhook', { url: webhookUrl(old), secret_token: config.webhookSecret, allowed_updates: ['message'] });
            return json({ ok: true, webhookUrl: webhookUrl(old) });
          }
          const { input } = await readJson(req);
          const chatId = text(String(input.chatId || ''), 100), message = text(input.text, 4096);
          if (!chatId || !message) fail('Укажите chatId и text');
          const leadId = input.leadId ? identifier(text(input.leadId, 100)) : '';
          if (leadId) {
            const lead = await record('leads', workspaceId, leadId);
            if (!lead) fail('Лид не найден', 404);
            if (lead.source !== 'telegram' || lead.externalContactId !== chatId) fail('Лид не связан с указанным Telegram-чатом');
          }
          await telegram(config.token, 'sendMessage', { chat_id: chatId, text: message });
          let historySaved = false;
          if (leadId) historySaved = await rpc('append_note', { p_workspace_id: workspaceId, p_lead_id: leadId, p_note: `Исходящее · ${isoNow()}\n${message}` });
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
  };
}

// Node can import createHandler for offline tests without starting a server.
const runtime = (globalThis as any).Deno;
if (runtime && (import.meta as any).main) runtime.serve(createHandler({ env: runtime.env.toObject() }));
