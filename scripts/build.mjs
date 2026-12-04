import {readFileSync,readdirSync,mkdirSync,rmSync,writeFileSync,cpSync} from 'node:fs';
import {resolve,dirname,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const out=resolve(root,'dist');rmSync(out,{recursive:true,force:true});mkdirSync(out+'/server',{recursive:true});
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml'};
const assets={};for(const file of readdirSync(root+'/public')){if(['demo-data.js','runtime-config.js'].includes(file))continue;assets['/'+file]={content:readFileSync(root+'/public/'+file,'utf8'),type:types[extname(file)]||'text/plain'};}
writeFileSync(out+'/server/assets.mjs','export const assets='+JSON.stringify(assets)+';\n');
cpSync(root+'/server/worker.mjs',out+'/server/index.js');
console.log('Production Worker built. No demonstration records; persistent data via Supabase Edge.');
