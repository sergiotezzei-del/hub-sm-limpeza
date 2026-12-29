import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const source=readFileSync(new URL('../src/modules/roleta-bot/roletaBotService.ts',import.meta.url),'utf8');
const compile=(s)=>ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
function client(){
 const requests=[],storage=new Map();let mode='ok';
 const exports={};
 vm.runInNewContext(compile(source),{exports,AbortController,Date,JSON,Error,window:{sessionStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},setTimeout,clearTimeout},require:()=>({SUPABASE_URL:'https://supabase.example.test',async authenticatedSupabaseFetch(url,init){
  if(mode==='no-auth'){const error=new Error('missing session');error.name='SupabaseAuthSessionRequiredError';throw error;}
  requests.push({url,...init,payload:JSON.parse(init.body)});
  if(mode==='network')throw new TypeError('offline');
  if(typeof mode==='number')return Response.json({code:'proxy_error'},{status:mode});
  if(mode==='missing')return Response.json({code:'PGRST202'},{status:404});
  if(mode==='stale')return Response.json({message:'ROLETA_STALE_REVISION'},{status:409});
  if(mode==='malformed')return new Response('unreadable',{status:200});
  return Response.json({categories:[],brokers:[],history:[],historyCursor:null});
 }})});
 return{api:exports,requests,storage,setMode:m=>{mode=m;}};
}
const operation={operationId:'11111111-1111-4111-8111-111111111111',categoryId:'locacao',expectedRevision:'3',action:'transferencia',brokerId:'locacao-1'};

test('Roleta uses shared authenticated transport without another login, token or stored session',async()=>{
 const c=client();await c.api.loadRoletaDashboard();
 assert.deepEqual(JSON.parse(JSON.stringify(c.requests[0].payload)),{p_before:null});
 assert.equal(c.storage.size,0);
 assert.equal(c.api.startRoletaSession,undefined);assert.equal(c.api.endRoletaSession,undefined);
 assert.doesNotMatch(source,/sessionAwareSupabaseFetch|accessCode|sessionStorage|localStorage/);
});
test('Roleta fails closed with no HUB Auth and never falls back to anonymous requests',async()=>{
 const c=client();c.setMode('no-auth');
 await assert.rejects(c.api.loadRoletaDashboard(),e=>e.code==='ROLETA_ACCESS_DENIED'&&!e.uncertain);
 await assert.rejects(c.api.applyRoletaOperation(operation),e=>e.code==='ROLETA_ACCESS_DENIED'&&!e.uncertain);
 assert.equal(c.requests.length,0);
 for(const status of [401,403]){c.setMode(status);const n=c.requests.length;
  await assert.rejects(c.api.applyRoletaOperation(operation),e=>e.code==='ROLETA_ACCESS_DENIED'&&!e.uncertain);
  assert.equal(c.requests.length,n+1);
 }
});
test('Roleta sends expected revision and operation ID but never an actor name or arbitrary next position',async()=>{
 const c=client();await c.api.applyRoletaOperation(operation);
 assert.deepEqual(JSON.parse(JSON.stringify(c.requests[0].payload)),{p_category:'locacao',p_expected_revision:'3',p_operation_id:operation.operationId,p_action:'transferencia',p_broker_id:'locacao-1'});
});
test('Roleta timeout/network results remain uncertain and can retry the identical operation',async()=>{
 const c=client();c.setMode('network');
 await assert.rejects(c.api.applyRoletaOperation(operation),e=>e.uncertain===true);
 c.setMode('ok');await c.api.applyRoletaOperation(operation);
 assert.deepEqual(c.requests[0].payload,c.requests[1].payload);
});
test('Roleta 5xx and malformed success remain uncertain; explicit stale revision is definitive',async()=>{
 const c=client();
 for(const mode of [503,'malformed']){c.setMode(mode);await assert.rejects(c.api.applyRoletaOperation(operation),e=>e.uncertain===true);}
 c.setMode('stale');await assert.rejects(c.api.applyRoletaOperation(operation),e=>e.code==='ROLETA_STALE_REVISION'&&!e.uncertain);
});
test('Roleta displays a safe not-installed state before approved migration',async()=>{
 const c=client();c.setMode('missing');
 await assert.rejects(c.api.loadRoletaDashboard(),e=>c.api.roletaErrorMessage(e).includes('ainda não ativado'));
});
test('Roleta paginates history by server cursor without client-side query construction',async()=>{
 const c=client();await c.api.loadRoletaDashboard('51');
 assert.equal(c.requests.at(-1).payload.p_before,'51');
});
test('Roleta times use Sao Paulo including seconds regardless of device timezone',()=>{
 const exports={};vm.runInNewContext(compile(readFileSync(new URL('../src/modules/roleta-bot/roletaBotTypes.ts',import.meta.url),'utf8')),{exports,Intl,Date});
 assert.equal(exports.formatRoletaDate('2026-12-29T13:14:15Z'),'29/12/2026, 10:14:15');
});
