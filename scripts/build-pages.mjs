import {mkdirSync,rmSync,readdirSync,cpSync,writeFileSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve,dirname} from 'node:path';import {fileURLToPath} from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..'),out=root+'/pages-dist';
const key=process.env.SUPABASE_PUBLISHABLE_KEY;
if(!key?.startsWith('sb_publishable_'))throw Error('Set SUPABASE_PUBLISHABLE_KEY (public key only)');
rmSync(out,{recursive:true,force:true});mkdirSync(out,{recursive:true});
for(const file of readdirSync(root+'/public'))if(!file.startsWith('pages-setup')&&!['platform-config.js','demo-data.js','runtime-config.js'].includes(file))cpSync(root+'/public/'+file,out+'/'+file);
writeFileSync(out+'/platform-config.js','export const platformConfig='+JSON.stringify({mode:'pages',supabaseUrl:'https://mzcdiazfsmcwhjqiqvtj.supabase.co',publishableKey:key,setupUrl:'https://kontur-crm-workspace.warmmacaron4.chatgpt.site/pages-setup'})+';\n');
const index=readFileSync(out+'/index.html','utf8').replace('<head>','<head><meta http-equiv="Content-Security-Policy" content="default-src &#39;self&#39;; script-src &#39;self&#39;; style-src &#39;self&#39; &#39;unsafe-inline&#39;; connect-src &#39;self&#39; https://mzcdiazfsmcwhjqiqvtj.supabase.co; img-src &#39;self&#39; data:; base-uri &#39;self&#39;; form-action &#39;self&#39;">');writeFileSync(out+'/index.html',index);
const version=createHash('sha256');
for(const file of readdirSync(out).sort())version.update(file).update(readFileSync(out+'/'+file));
const revision=version.digest('hex').slice(0,12);
for(const file of readdirSync(out)){
 if(file.endsWith('.js')){const js=readFileSync(out+'/'+file,'utf8').replace(/((?:from\s*|import\s*)['"])(\.\/[^'"]+\.js)(['"])/g,(_,a,b,c)=>a+b+'?v='+revision+c);writeFileSync(out+'/'+file,js);}
 if(file.endsWith('.html')){const html=readFileSync(out+'/'+file,'utf8').replace(/((?:src|href)=['"])(\.\/[^'"]+\.(?:js|css))(['"])/g,(_,a,b,c)=>a+b+'?v='+revision+c);writeFileSync(out+'/'+file,html);}
}
writeFileSync(out+'/.nojekyll','');
// Keep the configured main/root Pages source identical to the Actions artifact.
for(const file of readdirSync(out))cpSync(out+'/'+file,root+'/'+file);
console.log('GitHub Pages build ready in pages-dist/. Data remains in Supabase; only public configuration embedded.');
