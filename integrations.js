const channels = [
  { id: 'telegram', name: 'Telegram', mark: '↗', color: '#269ed5', category: 'messengers', description: 'Заявки и сообщения вашего Telegram-бота.', requirement: 'В BotFather настраивать webhook не нужно. 1. Откройте @BotFather → /mybots → ваш бот → API Token (для нового бота — /newbot). 2. Вставьте токен ниже и сохраните. 3. Нажмите «Подключить бота» в этом окне, затем напишите своему боту /start. Обращение появится в CRM.', kind: 'Bot API', fields: [] },
  { id: 'whatsapp', name: 'WhatsApp', mark: 'W', color: '#21ad71', category: 'messengers', description: 'Обращения из WhatsApp Business.', requirement: 'Нужны бизнес-аккаунт Meta, приложение и доступ к WhatsApp Cloud API. Укажите App Secret и свой Verify Token, затем добавьте Callback URL и тот же Verify Token в кабинете Meta и подпишитесь на сообщения. Для ответов укажите токен и числовой ID канала.', kind: 'Cloud API', fields: ['accountId', 'phoneNumberId', 'appSecret', 'verifyToken'] },
  { id: 'avito', name: 'Avito', mark: 'a', color: '#8359dd', category: 'marketplaces', description: 'Лиды с объявлений и диалоги покупателей.', requirement: 'Доступ к API зависит от аккаунта и условий Avito. Для приёма событий настройте внешний адаптер, который преобразует их в формат CRM. Прямой обмен с Avito API не реализован.', kind: 'Webhook-адаптер', fields: ['appId', 'accountId'] },
  { id: 'vk', name: 'ВКонтакте', mark: 'vk', color: '#087df0', category: 'social', description: 'Заявки и обращения из сообщества.', requirement: 'Нужны права администратора сообщества. В настройках Callback API укажите адрес обработчика, код подтверждения и такой же секрет, как ниже. Включите событие message_new. Для ответов укажите токен и числовой ID канала.', kind: 'Callback API', fields: ['accountId', 'confirmationCode'] },
  { id: 'instagram', name: 'Instagram', mark: '◎', color: '#d34a93', category: 'social', description: 'Заявки из профессионального аккаунта.', requirement: 'Нужны профессиональный аккаунт, приложение Meta и одобренные разрешения на сообщения. Укажите App Secret и свой Verify Token; в кабинете Meta добавьте Callback URL и такой же Verify Token, подпишитесь на события сообщений Instagram. Для ответов через Instagram Login укажите токен Instagram и числовой ID аккаунта.', kind: 'Meta API', fields: ['appId', 'accountId', 'appSecret', 'verifyToken'] },
  { id: 'tiktok', name: 'TikTok', mark: '♪', color: '#242635', category: 'social', description: 'Лиды из доступных вашему бизнесу API.', requirement: 'Доступность Lead Generation API зависит от региона, бизнес-аккаунта и одобрения TikTok. Для передачи лидов потребуется внешний адаптер. Доступ к личным сообщениям не предполагается.', kind: 'Webhook-адаптер', fields: ['appId', 'accountId'] },
  { id: 'custom', name: 'Другой сервис', mark: '{}', color: '#7b859d', category: 'other', description: 'Сайты, формы и собственные приложения.', requirement: 'Отправляйте нормализованные события на серверный webhook CRM. Укажите уникальный eventId для защиты от повторной обработки и секрет в заголовке запроса.', kind: 'Универсальный webhook', fields: [] }
];
let selectedFilter = 'all';
let search = '';
const callbackUrl = state => typeof state.webhookUrl === 'string' && state.webhookUrl.startsWith('https://') ? state.webhookUrl : '';
async function copyWebhook(url, ctx) { if (!url) return; try { await navigator.clipboard.writeText(url); ctx.toast?.('Адрес webhook скопирован'); } catch { ctx.toast?.('Не удалось скопировать. Выделите адрес и скопируйте вручную.'); } }
const filters = [['all', 'Все каналы'], ['messengers', 'Мессенджеры'], ['social', 'Соцсети'], ['marketplaces', 'Площадки']];
const styles = `<style>
.integration-toolbar{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;margin:24px 0}.integration-filters{display:flex;gap:6px;flex-wrap:wrap}.integration-filters button{border:0;border-radius:8px;padding:9px 13px;background:transparent;color:#738095;font:inherit;font-size:14px;cursor:pointer}.integration-filters button[aria-pressed=true]{background:#eeeafb;color:#7057ce;font-weight:600}.integration-search{border:1px solid #e6e8ef;border-radius:9px;background:#fff;padding:10px 13px;font:inherit;font-size:14px;min-width:220px}.integrations-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:18px}.integration-card{padding:24px;display:flex;flex-direction:column;min-height:235px;box-shadow:none}.integration-card-head{display:flex;align-items:center;justify-content:space-between;gap:12px}.integration-logo{width:44px;height:44px;display:grid;place-items:center;border-radius:13px;font-size:24px;font-weight:700;letter-spacing:-1px;line-height:1}.integration-status{font-size:13px;color:#687086;background:#f4f5f8;border-radius:5px;padding:5px 8px;white-space:nowrap}.integration-status.configured{background:#e8f7ef;color:#22875a}.integration-card h3{margin:19px 0 7px;font-size:17px;font-weight:650}.integration-card p{color:#687086;font-size:14px;line-height:1.55;margin:0 0 14px;min-height:44px}.integration-card-foot{margin-top:auto;display:flex;align-items:center;justify-content:space-between;gap:10px}.integration-type{font-size:13px;color:#687086}.integration-note{margin-top:24px;border:1px solid #e5e2f4;border-radius:12px;padding:18px 20px;background:#f8f6ff;color:#79718c;font-size:14px;line-height:1.65}.integration-note strong{color:#61547d}.integration-dialog{width:min(540px,calc(100vw - 32px));border:0;border-radius:18px;padding:0;color:#253047;box-shadow:0 24px 90px #20203933}.integration-dialog::backdrop{background:#19213955}.integration-dialog-head{display:flex;align-items:center;justify-content:space-between;padding:24px 26px 0}.integration-dialog-head h2{margin:0;font-size:21px}.integration-dialog-close{border:0;background:#f4f5f8;border-radius:8px;font-size:23px;width:32px;height:32px;cursor:pointer;color:#70798e}.integration-dialog-content{padding:20px 26px 26px}.integration-dialog-content p{font-size:14px;line-height:1.65;color:#7a8497}.integration-field{display:block;font-size:14px;font-weight:500;margin-top:16px}.integration-field input{display:block;margin-top:7px;box-sizing:border-box;width:100%;border:1px solid #e0e4ed;border-radius:8px;padding:11px 12px;font:inherit;color:#253047;background:white}.integration-dialog-actions{display:flex;gap:10px;justify-content:flex-end;margin-top:24px;flex-wrap:wrap}.integration-code{display:block;white-space:pre-wrap;word-break:break-all;border:1px solid #e7e9ef;border-radius:8px;padding:12px;background:#f7f8fb;font-size:12px;line-height:1.6;color:#677187}.integration-error{color:#c24e62!important;min-height:20px}.integration-empty{grid-column:1/-1;padding:48px;text-align:center;color:#687086}.integration-field small{display:block;font-size:12px;font-weight:400;color:#687086;margin-top:6px}.integration-summary{display:flex;gap:8px;align-items:center;color:#687086;font-size:14px}.integration-summary b{color:#6e5aca}.integration-callback{margin:0 0 16px}.integration-callback code{display:block;font-size:12px;line-height:1.55;overflow-wrap:anywhere;color:#687086;margin-bottom:8px}.integration-error.is-success{color:#22875a!important}.integration-dialog button:disabled{opacity:.55;cursor:not-allowed}@media(max-width:1100px){.integrations-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:650px){.integrations-grid{grid-template-columns:1fr}.integration-search{width:100%;box-sizing:border-box}.integration-card{min-height:210px}.integration-dialog-content{padding:16px 20px 20px}.integration-dialog-head{padding:20px 20px 0}}
</style>`;
const escape = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function stateFor(ctx, id) { return (ctx.integrations || []).find(x => x.id === id) || {}; }
function card(channel, ctx) {
  const state = stateFor(ctx, channel.id);
  const configured = !!state.configured;
  const status = configured ? (channel.id === 'telegram' && state.status === 'connected' ? 'Проверен' : 'Настроен') : 'Не подключён';
  return `<article class="card integration-card"><div class="integration-card-head"><span class="integration-logo" style="background:${channel.color}13;color:${channel.color}" aria-hidden="true">${channel.mark}</span><span class="integration-status ${configured ? 'configured' : ''}">${status}</span></div><h3>${channel.name}</h3><p>${channel.description}</p>${callbackUrl(state)?`<div class="integration-callback"><code>${escape(callbackUrl(state))}</code><button class="btn" type="button" data-copy-webhook="${escape(callbackUrl(state))}" aria-label="Скопировать webhook ${channel.name}">Скопировать webhook</button></div>`:''}<div class="integration-card-foot"><span class="integration-type">${channel.kind}</span><button class="btn ${configured ? '' : 'btn-primary'}" type="button" data-configure="${channel.id}">${configured ? 'Настроить' : 'Подключить'}</button></div></article>`;
}
export function renderIntegrations(ctx) {
  const count = (ctx.integrations || []).filter(x => x.configured).length;
  const visible = channels.filter(x => (selectedFilter === 'all' || x.category === selectedFilter) && `${x.name} ${x.description}`.toLocaleLowerCase('ru').includes(search.toLocaleLowerCase('ru')));
  return `${styles}<section class="integration-page"><div class="section-heading"><div><h2>Все каналы в одном месте</h2><p class="muted">Подключайте источники и собирайте обращения в CRM</p></div><span class="integration-summary"><b>${count}</b> настроено</span></div><div class="integration-toolbar"><div class="integration-filters" aria-label="Категория интеграций">${filters.map(([id,label]) => `<button type="button" data-integration-filter="${id}" aria-pressed="${selectedFilter === id}">${label}</button>`).join('')}</div><input class="integration-search" type="search" aria-label="Поиск интеграции" placeholder="Поиск интеграции…" value="${escape(search)}"></div><div class="integrations-grid">${visible.length ? visible.map(x => card(x,ctx)).join('') : '<div class="card integration-empty">По вашему запросу ничего не найдено</div>'}</div><div class="integration-note"><strong>Подключение через официальные API.</strong> Telegram поддерживает проверку токена и регистрацию webhook. WhatsApp, Instagram и ВКонтакте принимают официальные входящие webhook после настройки в кабинете площадки. Avito и TikTok требуют внешнего адаптера. Сохранение токена само по себе не подключает канал. Ключи сохраняются только на сервере в зашифрованном виде.</div></section>`;
}
export function bindIntegrations(ctx) {
  const page = document.querySelector('.integration-page');
  if (!page) return;
  const repaint = () => {
    const section = document.createElement('div');
    section.innerHTML = renderIntegrations(ctx);
    // Replace the local section while leaving the application's page shell intact.
    page.replaceWith(section.querySelector('.integration-page'));
    bindIntegrations(ctx);
  };
  page.querySelectorAll('[data-integration-filter]').forEach(btn => btn.addEventListener('click', () => { selectedFilter = btn.dataset.integrationFilter; repaint(); }));
  page.querySelector('.integration-search').addEventListener('input', e => {
    search = e.target.value;
    const visible = channels.filter(x => (selectedFilter === 'all' || x.category === selectedFilter) && `${x.name} ${x.description}`.toLocaleLowerCase('ru').includes(search.toLocaleLowerCase('ru')));
    page.querySelector('.integrations-grid').innerHTML = visible.length ? visible.map(x => card(x,ctx)).join('') : '<div class="card integration-empty">По вашему запросу ничего не найдено</div>';
  });
  page.addEventListener('click', e => {
    const btn = e.target.closest('[data-configure]');
    if (btn) openConfiguration(channels.find(c => c.id === btn.dataset.configure), ctx);
    const copy = e.target.closest('[data-copy-webhook]');
    if (copy) copyWebhook(copy.dataset.copyWebhook, ctx);
  });
}
const fieldLabels = {appId:'ID приложения', accountId:'ID аккаунта / сообщества', phoneNumberId:'Phone Number ID', appSecret:'App Secret приложения Meta', verifyToken:'Verify Token для подтверждения Meta', confirmationCode:'Код подтверждения Callback API VK'};
function channelField(field,current,disabled) {
  const secret = ['appSecret','verifyToken','confirmationCode'].includes(field);
  return `<label class="integration-field">${fieldLabels[field] || field}<input name="${field}" type="${secret ? 'password' : 'text'}" autocomplete="${secret ? 'new-password' : 'off'}" value="${secret ? '' : escape(current.config?.[field] || current[field] || '')}" placeholder="${secret && current.configured ? 'Оставьте пустым, чтобы не менять' : field}" ${disabled ? 'disabled' : ''}></label>`;
}
function webhookHelp(id) {
  if (id === 'telegram') return 'Нажмите «Подключить бота»: CRM сама передаст этот адрес и секрет в Telegram. В BotFather ничего вводить не нужно. У бота может быть только один webhook: подключение CRM заменит прежний обработчик.';
  if (['whatsapp','instagram'].includes(id)) return 'В кабинете Meta используйте этот Callback URL и указанный выше Verify Token. Подпись X-Hub-Signature-256 проверяется по App Secret на сервере. Нужен публичный HTTPS-адрес.';
  if (id === 'vk') return 'Вставьте URL в Callback API сообщества. Секрет должен совпадать с секретным ключом в кабинете VK; он проверяется в поле secret входящего события.';
  return 'Передайте секрет в заголовке X-Webhook-Secret. Внешний адаптер должен преобразовывать события площадки в формат ниже.';
}
function openConfiguration(channel, ctx) {
  if (!channel) return;
  document.querySelector('.integration-dialog')?.remove();
  const current = stateFor(ctx,channel.id);
  const dialog = document.createElement('dialog');
  dialog.className = 'integration-dialog';
  dialog.setAttribute('aria-labelledby','integration-dialog-title');
  const webhookUrl = callbackUrl(current);
  dialog.innerHTML = `<form><div class="integration-dialog-head"><h2 id="integration-dialog-title">${channel.name}</h2><button class="integration-dialog-close" type="button" aria-label="Закрыть">×</button></div><div class="integration-dialog-content"><p>${channel.requirement}</p>${['telegram','vk','whatsapp','instagram'].includes(channel.id)?`<label class="integration-field">${channel.id === 'telegram' ? 'Токен бота' : 'Токен доступа для ответов'}<input name="token" type="password" autocomplete="new-password" placeholder="${current.configured ? 'Оставьте пустым, чтобы не менять' : 'Вставьте токен'}"><small>Токен не будет отображаться после сохранения.</small></label>` : ''}${channel.fields.map(field => channelField(field,current,false)).join('')}<label class="integration-field">${['whatsapp','instagram'].includes(channel.id) ? 'Секрет внешнего адаптера (необязательно)' : 'Секрет webhook'}<input name="webhookSecret" type="password" minlength="16" autocomplete="new-password" placeholder="${current.configured ? 'Оставьте пустым, чтобы сохранить' : 'Случайная строка от 16 символов'}"><small>${['vk','custom','avito','tiktok'].includes(channel.id)?'При первом подключении задайте общий секрет от 16 символов. Сохраните его также у отправителя.':'Оставьте пустым для автоматической настройки.'}</small></label><p>Публичный адрес для входящих обращений:</p><code class="integration-code" data-callback-url>${webhookUrl?escape(webhookUrl):'Сохраните настройки — сервер создаст персональный адрес webhook.'}</code>${webhookUrl?`<button class="btn" type="button" style="margin-top:10px" data-copy-callback>Скопировать адрес</button>`:''}<p class="integration-webhook-help">${webhookHelp(channel.id)}</p>${['avito','tiktok','custom'].includes(channel.id) ? '<details><summary style="font-size:14px;color:#7563bb;cursor:pointer">Формат события адаптера</summary><code class="integration-code" style="margin-top:10px">{\n  "eventId": "unique-event-123",\n  "name": "Анна Иванова",\n  "phone": "+79990000000",\n  "notes": "Хочу узнать стоимость"\n}</code></details>' : ''}<p class="integration-error" role="status" aria-live="polite"></p><div class="integration-dialog-actions">${current.configured ? `<button type="button" class="btn" data-disconnect-integration>Отключить</button>` : ''}${channel.id === 'telegram' && current.configured ? `<button type="button" class="btn" data-register-webhook>Подключить бота</button>` : ''}${current.configured ? `<button type="button" class="btn" data-test-integration>Проверить связь</button>` : ''}<button class="btn" type="button" data-cancel-integration>Отмена</button><button class="btn btn-primary" type="submit">Сохранить</button></div></div></form>`;
  document.body.append(dialog);
  dialog.showModal();
  const close = () => { dialog.close(); dialog.remove(); };
  dialog.querySelector('.integration-dialog-close').onclick = close;
  dialog.querySelector('[data-cancel-integration]').onclick = close;
  dialog.addEventListener('click', e => { if (e.target === dialog) { const r = dialog.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close(); } });
  dialog.addEventListener('close', () => dialog.remove(), {once:true});
  const error = dialog.querySelector('.integration-error');
  dialog.querySelector('[data-copy-callback]')?.addEventListener('click', () => copyWebhook(webhookUrl, ctx));
  const disconnect = dialog.querySelector('[data-disconnect-integration]');
  if (disconnect) disconnect.onclick = async () => {
    if (!window.confirm(`Отключить ${channel.name}? Сохранённые ключи будут удалены с сервера.`)) return;
    disconnect.disabled = true;
    try {
      await ctx.api(`/api/integrations/${channel.id}`, {method:'DELETE'});
      close();
      ctx.toast?.('Интеграция отключена');
      await ctx.refresh?.();
    } catch (e) { error.textContent = e.message || 'Не удалось отключить канал'; disconnect.disabled = false; }
  };
  const test = dialog.querySelector('[data-test-integration]');
  if (test) test.onclick = async () => {
    test.disabled = true; error.textContent = '';
    try {
      const result = await ctx.api('/api/integrations/'+channel.id+'/test', {method:'POST'});
      error.classList.add('is-success');
      error.textContent = result.message || 'Telegram подтвердил токен бота.';
      if (result.verified) ctx.toast?.('API ответил');
      await ctx.refresh?.();
    } catch (e) { error.classList.remove('is-success'); error.textContent = e.message || 'Не удалось проверить токен'; }
    finally { test.disabled = false; }
  };
  const register = dialog.querySelector('[data-register-webhook]');
  if (register) register.onclick = async () => {
    register.disabled = true; error.textContent = '';
    try {
      const result = await ctx.api('/api/integrations/telegram/webhook', {method:'POST'});
      error.classList.add('is-success');
      error.textContent = result.message || 'Webhook зарегистрирован в Telegram.';
      ctx.toast?.('Webhook Telegram установлен');
    } catch (e) { error.classList.remove('is-success'); error.textContent = e.message || 'Не удалось установить webhook'; }
    finally { register.disabled = false; }
  };
  dialog.querySelector('form').addEventListener('submit',async e => {
    e.preventDefault();
    const values = new FormData(e.target);
    const body = {};
    for (const [key,value] of values) { if (String(value).trim()) body[key] = String(value).trim(); }
    if (!body.webhookSecret && !current.configured && ['vk','avito','tiktok','custom'].includes(channel.id)) { error.textContent='Введите общий секрет webhook.'; return; }
    if (body.webhookSecret && body.webhookSecret.length < 16) { error.textContent = 'Если вводите секрет вручную, используйте от 16 символов. Или оставьте поле пустым.'; return; }
    if (channel.id === 'telegram' && !current.configured && !body.token) { error.textContent = 'Укажите токен Telegram-бота.'; return; }
    if (!current.configured && ['whatsapp','instagram'].includes(channel.id) && (!body.appSecret || !body.verifyToken)) { error.textContent = 'Для Meta укажите App Secret и Verify Token.'; return; }
    if (!current.configured && channel.id === 'vk' && !body.confirmationCode) { error.textContent = 'Укажите код подтверждения из Callback API сообщества VK.'; return; }
    const save = dialog.querySelector('button[type=submit]');
    save.disabled = true; error.textContent = ''; error.classList.remove('is-success');
    try {
      const saved = await ctx.api(`/api/integrations/${channel.id}`,{method:'POST',body:JSON.stringify(body)});
      const entries = ctx.integrations || [];
      const config = {...current.config,...Object.fromEntries(['appId','accountId','phoneNumberId'].filter(key => body[key]).map(key => [key,body[key]]))};
      const entry = {...current,...saved,config,id:channel.id,configured:true};
      const index = entries.findIndex(item => item.id === channel.id);
      if (index >= 0) entries[index] = entry; else entries.push(entry);
      close();
      ctx.toast?.('Настройки сохранены. Скопируйте персональный адрес webhook.');
      const refreshed = await ctx.refresh?.();
      if (refreshed !== false) openConfiguration(channel,{...ctx,integrations:entries});
    } catch (e) { error.textContent = e.message || 'Не удалось сохранить настройки'; save.disabled = false; }
  });
}
