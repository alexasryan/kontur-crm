import http from 'node:http';
import {createHash,timingSafeEqual} from 'node:crypto';
import {Readable} from 'node:stream';
import worker from '../dist/server/index.js';
const password=process.env.DEV_PASSWORD;
if(!password||password.length<16)throw Error('Set DEV_PASSWORD (at least 16 characters) for standalone access, username crm. Hosted Sites uses ChatGPT sign-in instead.');
if(!process.env.KONTUR_EDGE_URL||!process.env.KONTUR_BRIDGE_TOKEN)throw Error('KONTUR_EDGE_URL and KONTUR_BRIDGE_TOKEN required');
const digest=s=>createHash('sha256').update(s).digest();
const expected=digest('Basic '+Buffer.from('crm:'+password).toString('base64'));
http.createServer(async(req,res)=>{
 try{
  if(!timingSafeEqual(digest(req.headers.authorization||''),expected)){res.writeHead(401,{'WWW-Authenticate':'Basic realm="Kontur CRM", charset="UTF-8"'});res.end('Требуется вход');return;}
  const headers=new Headers();for(const [k,v]of Object.entries(req.headers))if(v&&!k.startsWith('oai-')&&!['authorization','cookie','host'].includes(k))headers.set(k,Array.isArray(v)?v.join(','):v);
  headers.set('oai-authenticated-user-id','standalone-owner');
  const origin=process.env.PUBLIC_ORIGIN||'http://'+(req.headers.host||'localhost:3000');
  const options={method:req.method,headers};
  if(!['GET','HEAD'].includes(req.method)){options.body=Readable.toWeb(req);options.duplex='half';}
  const result=await worker.fetch(new Request(new URL(req.url,origin),options),process.env);
  res.writeHead(result.status,Object.fromEntries(result.headers));res.end(Buffer.from(await result.arrayBuffer()));
 }catch{res.writeHead(500);res.end('Ошибка сервера');}
}).listen(Number(process.env.PORT)||3000,process.env.HOST||'0.0.0.0',()=>console.log('Kontur CRM standalone listening on port '+(process.env.PORT||3000)));
