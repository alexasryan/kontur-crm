import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,cpSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
test('Pages versions HTML and every imported module; source edits invalidate browser cache',()=>{
 const dir=mkdtempSync(join(tmpdir(),'crm-build-'));
 try{
  mkdirSync(join(dir,'scripts'));mkdirSync(join(dir,'public'));
  cpSync(new URL('../scripts/build-pages.mjs',import.meta.url),join(dir,'scripts/build-pages.mjs'));
  writeFileSync(join(dir,'public/index.html'),'<head></head><link href="./style.css"><script src="./app.js"></script>');
  writeFileSync(join(dir,'public/app.js'),"import {x} from './transport.js';");
  writeFileSync(join(dir,'public/transport.js'),"import {platformConfig} from './platform-config.js'; export const x=1;");
  writeFileSync(join(dir,'public/style.css'),'body{}');
  const run=()=>execFileSync(process.execPath,[join(dir,'scripts/build-pages.mjs')],{env:{...process.env,SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture'},stdio:'pipe'});
  run();const index=readFileSync(join(dir,'index.html'),'utf8'),version=index.match(/app\.js\?v=([a-f0-9]+)/)[1];
  assert.match(index,new RegExp('style.css\\?v='+version));
  assert.ok(readFileSync(join(dir,'app.js'),'utf8').includes('transport.js?v='+version));
  assert.ok(readFileSync(join(dir,'transport.js'),'utf8').includes('platform-config.js?v='+version));
  run();assert.equal(readFileSync(join(dir,'index.html'),'utf8'),index);
  writeFileSync(join(dir,'public/transport.js'),'export const x=2;');run();
  assert.notEqual(readFileSync(join(dir,'index.html'),'utf8'),index);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
