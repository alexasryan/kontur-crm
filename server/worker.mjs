import {assets} from './assets.mjs';
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
export async function handleRequest(request,env={},fetcher=globalThis.fetch.bind(globalThis)){
 const url=new URL(request.url);
 if(url.pathname==='/pages-setup'){
  if(!request.headers.get('oai-authenticated-user-id'))return Response.redirect(url.origin+'/signin-with-chatgpt?returnTo=%2Fpages-setup',302);
  url.pathname='/pages-setup.html';
 }
 if(url.pathname.startsWith('/api/')){
  const user=request.headers.get('oai-authenticated-user-id');
  if(!user&&url.pathname!=='/api/health')return json({error:'Войдите через ChatGPT',signInUrl:'/signin-with-chatgpt?returnTo=%2F'},401);
  if(!env.KONTUR_EDGE_URL||!env.KONTUR_BRIDGE_TOKEN)return json({error:'Сервер CRM ещё не настроен'},503);
  if(!/^https:\/\/[a-z0-9]+\.supabase\.co\/functions\/v1\/kontur-crm$/.test(env.KONTUR_EDGE_URL))return json({error:'Некорректная конфигурация сервера'},503);
  if(!['GET','POST','PATCH','DELETE','PUT'].includes(request.method))return json({error:'Метод не поддерживается'},405);
  const origin=request.headers.get('origin');
  if(!['GET','HEAD'].includes(request.method)&&origin&&origin!==url.origin)return json({error:'Запрос с другого сайта запрещён'},403);
  if(request.headers.get('content-length')&&Number(request.headers.get('content-length'))>262144)return json({error:'Запрос превышает 256 КБ'},413);
  let body;
  if(!['GET','HEAD'].includes(request.method)){body=await request.arrayBuffer();if(body.byteLength>262144)return json({error:'Запрос превышает 256 КБ'},413);}
  try{
   const upstream=await fetcher(env.KONTUR_EDGE_URL+url.pathname+url.search,{method:request.method,headers:{'Authorization':'Bearer '+env.KONTUR_BRIDGE_TOKEN,'Content-Type':'application/json'},body,redirect:'manual',signal:AbortSignal.timeout(20000)});
   // Return only our API's JSON, never upstream authentication/configuration headers.
   if(upstream.status>=300&&upstream.status<400)return json({error:'Сервис CRM вернул неподдерживаемое перенаправление'},502);
   const text=await upstream.text();let data;try{data=JSON.parse(text)}catch{return json({error:'Сервис базы данных вернул некорректный ответ'},502)}
   if(upstream.status>=500)return json({error:'Сервис CRM временно недоступен'},502);
   return json(data,upstream.status);
  }catch(error){const detail=String(error?.message||'').replaceAll(env.KONTUR_BRIDGE_TOKEN,'[redacted]').slice(0,300);console.error('CRM upstream failed',error?.name,detail);return json({error:'Не удалось связаться с базой данных. Повторите запрос.'},502)}
 }
 if(!['GET','HEAD'].includes(request.method))return json({error:'Метод не поддерживается'},405);
 let path;try{path=decodeURIComponent(url.pathname)}catch{return json({error:'Некорректный адрес'},400)}
 if(path==='/pages-setup.html'&&!request.headers.get('oai-authenticated-user-id'))return json({error:'Требуется вход'},401);
 const asset=assets[path==='/'?'/index.html':path];
 if(!asset)return new Response('Не найдено',{status:404});
 return new Response(request.method==='HEAD'?null:asset.content,{headers:{'Content-Type':asset.type,'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",'Referrer-Policy':'same-origin'}});
}
export default {fetch(request,env){return handleRequest(request,env)}};
