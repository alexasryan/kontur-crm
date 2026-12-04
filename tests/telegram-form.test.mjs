import {test} from 'node:test';
import assert from 'node:assert/strict';
import {bindIntegrations} from '../public/integrations.js';
test('new Telegram form saves token with blank webhook secret',async()=>{
 const originalDocument=globalThis.document,originalFormData=globalThis.FormData;
 let click,submit;const calls=[];
 const noop=()=>{};const field={addEventListener:noop};const error={textContent:'',classList:{remove:noop}};
 const form={addEventListener:(name,fn)=>{if(name==='submit')submit=fn}};
 const dialog={setAttribute:noop,showModal:noop,close:noop,remove:noop,addEventListener:noop,querySelector(selector){if(selector==='form')return form;if(selector==='.integration-error')return error;if(['[data-copy-callback]','[data-disconnect-integration]','[data-test-integration]','[data-register-webhook]'].includes(selector))return null;return field;}};
 const page={querySelectorAll:()=>[],querySelector:()=>field,addEventListener:(name,fn)=>{if(name==='click')click=fn}};
 globalThis.document={querySelector:s=>s==='.integration-page'?page:null,createElement:()=>dialog,body:{append:noop}};
 globalThis.FormData=class{*[Symbol.iterator](){yield ['token','fixture-bot-token'];yield ['webhookSecret',''];}};
 try{
  bindIntegrations({integrations:[],api:async(path,options)=>{calls.push({path,body:JSON.parse(options.body)});return {configured:true};},refresh:async()=>false});
  click({target:{closest:()=>({dataset:{configure:'telegram'}})}});
  assert.equal(typeof submit,'function');await submit({preventDefault:noop,target:form});
  assert.deepEqual(calls,[{path:'/api/integrations/telegram',body:{token:'fixture-bot-token'}}]);assert.equal(error.textContent,'');
 }finally{globalThis.document=originalDocument;globalThis.FormData=originalFormData;}
});
