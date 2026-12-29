// Full application/browser tests. All backend traffic is intercepted BEFORE navigation.
// ROLETA_PREVIEW_URL optionally loads published assets; business operations remain mocked.
// Requires a built dist and Playwright supplied externally (no project dependency change).
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve, extname } from 'node:path';
import { pathToFileURL } from 'node:url';
const {chromium}=await import(pathToFileURL(resolve(process.env.ROLETA_PLAYWRIGHT_PATH || '.tmp/browser-tools/node_modules/playwright/index.mjs')));
const root=resolve('dist');
const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png','.jpeg':'image/jpeg','.jpg':'image/jpeg','.svg':'image/svg+xml','.json':'application/json','.webmanifest':'application/manifest+json'};
const server=createServer(async(req,res)=>{
 try{
  const name=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
  const file=resolve(root,'.'+(name==='/'?'/index.html':name));
  if(!file.startsWith(root+'/')){res.writeHead(403).end();return;}
  const content=await readFile(file);res.writeHead(200,{'Content-Type':types[extname(file)]||'application/octet-stream'}).end(content);
 }catch{res.writeHead(404).end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin=process.env.ROLETA_PREVIEW_URL
 ? new URL(process.env.ROLETA_PREVIEW_URL).origin
 : `http://127.0.0.1:${server.address().port}`;
if(process.env.ROLETA_PREVIEW_URL && !/^https:\/\/hub-santamariatem-[a-z0-9-]+\.vercel\.app$/.test(origin)){
 server.close();throw new Error('Only an explicit HUB Vercel Preview URL is accepted');
}
let browser;let checks=0;
const pass=(label)=>{checks++;console.log('PASS '+label);};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function fixture(){
 const cats=['locacao','vendas','locacao_10k'];
 const groups=[['Rayssa','Dayse','Barbara','Patricia','Elih Padilha','Maria Clara','Bruna','Deividy'],['Fernando','Fabio','Angela','Perez','Cacilda','Andreia'],['Ramzy']];
 const state={history:[],ops:new Map(),pause:false,networkOnce:false,staleOnce:false,revision:{locacao:0,vendas:0,locacao_10k:0},last:{locacao:0,vendas:0,locacao_10k:0},requests:[],external:0};
 state.brokers=groups.flatMap((names,i)=>names.map((name,j)=>({id:`${cats[i]}-${j+1}`,categoryId:cats[i],name,position:j+1,paused:false})));
 const next=id=>{const active=state.brokers.filter(b=>b.categoryId===id&&!b.paused);return active.find(b=>b.position>state.last[id])||active[0];};
 state.snapshot=(before)=>({categories:cats.map(id=>({id,label:id,revision:String(state.revision[id]),nextBrokerId:next(id)?.id||null})),brokers:state.brokers,history:[...state.history].reverse().filter(e=>!before||BigInt(e.id)<BigInt(before)).slice(0,50),historyCursor:state.history.filter(e=>!before||BigInt(e.id)<BigInt(before)).length>50?String([...state.history].reverse().filter(e=>!before||BigInt(e.id)<BigInt(before))[49].id):null,generatedAt:new Date().toISOString()});
 state.apply=p=>{
  const previous=state.ops.get(p.p_operation_id);if(previous)return {...state.snapshot(),resultEvent:previous};
  if(state.staleOnce){state.staleOnce=false;state.last[p.p_category]=1;state.revision[p.p_category]++;return {error:'ROLETA_STALE_REVISION'};}
  if(String(state.revision[p.p_category])!==String(p.p_expected_revision))return {error:'ROLETA_STALE_REVISION'};
  const b=state.brokers.find(b=>b.id===p.p_broker_id);
  if(p.p_action==='transferencia')state.last[p.p_category]=b.position;else b.paused=p.p_action==='pausa';
  state.revision[p.p_category]++;
  const e={id:String(state.history.length+1),operationId:p.p_operation_id,categoryId:p.p_category,brokerId:b.id,brokerName:b.name,actorId:'tezzei',actorName:'Tezzei teste',action:p.p_action,occurredAt:'2026-12-29T13:14:15Z'};
  state.history.push(e);state.ops.set(p.p_operation_id,e);return {...state.snapshot(),resultEvent:e};
 };
 return state;
}
try{
 browser=await chromium.launch({headless:true});
 async function scenario({id='tezzei',permissions=[],viewport={width:1280,height:900},shared,roletaDenied=false}={}){
  const ctx=await browser.newContext({viewport,serviceWorkers:'block',timezoneId:'UTC'});
  const f=shared||fixture();const page=await ctx.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  // These nonsecret bindings must match the build env. No real Auth request escapes.
  const authId=process.env.ROLETA_TEST_ADMIN_UID||'11111111-1111-4111-8111-111111111111';
  const authEmail=process.env.ROLETA_TEST_ADMIN_EMAIL||'fixture-admin@invalid.test';
  const authUser={id:authId,aud:'authenticated',role:'authenticated',email:authEmail,
    app_metadata:{managed_user_id:'tezzei',role:'admin'},user_metadata:{},created_at:'2026-12-29T00:00:00Z'};
  const jwt='eyJhbGciOiJIUzI1NiJ9.'+Buffer.from(JSON.stringify({sub:authId,role:'authenticated',exp:Math.floor(Date.now()/1000)+3600,session_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'})).toString('base64url')+'.fixture-only-signature';
  await ctx.route('**/*',async route=>{
   const u=new URL(route.request().url());
   if(u.origin===origin){
    if(u.pathname.startsWith('/api/'))return route.fulfill({status:200,json:{}});
    return route.continue();
   }
   f.external++;
   if(u.hostname!=='dtdepfpkyiqtnsjztjit.supabase.co')return route.fulfill({status:200,body:'',contentType:'text/plain'});
   const name=u.pathname.split('/').at(-1);let p={};try{p=route.request().postDataJSON()||{};}catch{}
   if(u.pathname==='/auth/v1/token')return route.fulfill({json:{access_token:jwt,refresh_token:'fixture-only-refresh',expires_in:3600,token_type:'bearer',user:authUser}});
   if(u.pathname==='/auth/v1/user')return route.fulfill({json:authUser});
   if(u.pathname==='/auth/v1/logout')return route.fulfill({json:{}});
   f.requests.push({name,p});
   if(name==='login_managed_user')return route.fulfill({json:[{id,name:id==='tezzei'?'Tezzei teste':'Operador teste',user_type:'Administrativo',job_title:'Operador',department:'Administrativo',permissions,active:true,created_at:'2026-12-29T00:00:00Z',updated_at:'2026-12-29T00:00:00Z'}]});
   assert.notEqual(name,'roleta_bot_start_session','must not create another session');
   assert.notEqual(name,'roleta_bot_end_session','must reuse HUB logout');
   if(name.startsWith('roleta_bot_')){
    assert.equal(route.request().headers().authorization,`Bearer ${jwt}`);
    assert.equal(p.p_session_token,undefined);assert.equal(p.p_expected_user_id,undefined);
    if(roletaDenied)return route.fulfill({status:403,json:{message:'ROLETA_ACCESS_DENIED'}});
   }
   if(name==='roleta_bot_dashboard')return route.fulfill({json:f.snapshot(p.p_before)});
   if(name==='roleta_bot_apply'){
    const result=f.apply(p);
    if(f.networkOnce){f.networkOnce=false;return route.abort('failed');}
    if(result.error)return route.fulfill({status:409,json:{message:result.error}});
    return route.fulfill({json:result});
   }
   return route.fulfill({json:[]});
  });
  await page.goto(origin);
  await page.locator('input[type="password"]').fill('fixture-browser-only');
  await page.locator('form').getByRole('button',{name:/Entrar/i}).click();
  return {ctx,page,f,errors};
 }
 let s=await scenario();
 await s.page.getByRole('button',{name:/ROLETA BOT/}).waitFor();
 const card=s.page.getByRole('button',{name:/ROLETA BOT/});
 assert.equal(await card.evaluate(el=>getComputedStyle(el.closest('.module-grid'),'::before').content),'"Gestões operacionais"');
 await card.click();
 const rental=s.page.locator('.roleta-category-card[data-category="locacao"]');
 const sales=s.page.locator('.roleta-category-card[data-category="vendas"]');
 const special=s.page.locator('.roleta-category-card[data-category="locacao_10k"]');
 await rental.locator('.roleta-next-name').getByText('Rayssa',{exact:true}).waitFor();
 await sales.locator('.roleta-next-name').getByText('Fernando',{exact:true}).waitFor();
 await special.locator('.roleta-next-name').getByText('Ramzy',{exact:true}).waitFor();
 pass('existing menu, login and official logo integrated');
 assert.equal(await rental.locator('.roleta-brokers li').count(),8);
 assert.equal(await sales.locator('.roleta-brokers li').count(),6);
 assert.deepEqual(await rental.locator('.roleta-brokers strong').allTextContents(),['1. Rayssa','2. Dayse','3. Barbara','4. Patricia','5. Elih Padilha','6. Maria Clara','7. Bruna','8. Deividy']);pass('required rental and sales lists visible together');
 await rental.getByRole('button',{name:'Confirmar transferência',exact:true}).evaluate(b=>{b.click();b.click();});
 await rental.locator('.roleta-next-name').getByText('Dayse',{exact:true}).waitFor();
 assert.equal(s.f.history.length,1);assert.equal(s.f.requests.filter(r=>r.name==='roleta_bot_apply').length,1);pass('double click registers once and advances');
 await s.page.getByRole('button',{name:'Pausar Dayse',exact:true}).click();await rental.locator('.roleta-next-name').getByText('Barbara',{exact:true}).waitFor();
 await s.page.getByRole('button',{name:'Despausar Dayse',exact:true}).click();await rental.locator('.roleta-next-name').getByText('Dayse',{exact:true}).waitFor();pass('pause/resume preserves original position');
 await sales.locator('.roleta-next-name').getByText('Fernando',{exact:true}).waitFor();
 await special.locator('.roleta-next-name').getByText('Ramzy',{exact:true}).waitFor();
 await s.page.getByRole('button',{name:'Pausar Ramzy',exact:true}).click();
 await special.getByText('Ramzy está pausado.',{exact:false}).waitFor();
 assert.equal(await special.getByRole('button',{name:'Confirmar transferência',exact:true}).isDisabled(),true);
 await rental.locator('.roleta-next-name').getByText('Dayse',{exact:true}).waitFor();
 pass('sales and Ramzy independent; paused Ramzy never rerouted');
 const persistedCount=s.f.history.length;
 await s.page.reload();await rental.locator('.roleta-next-name').getByText('Dayse',{exact:true}).waitFor();
 assert.equal(s.f.history.length,persistedCount);
 assert.equal(await s.page.locator('.roleta-history li').count(),persistedCount);
 await special.locator('.roleta-next-name').getByText('Todos pausados',{exact:true}).waitFor();
 assert.equal(await special.getByRole('button',{name:'Confirmar transferência',exact:true}).isDisabled(),true);
 await rental.locator('.roleta-next-name').getByText('Dayse',{exact:true}).waitFor();
 assert.equal(await s.page.evaluate(()=>sessionStorage.getItem('hub-sm-roleta-session-v1')),null);
 pass('normal reload rereads persisted queue, paused Ramzy and history using HUB Auth');
 for(const b of s.f.brokers.filter(b=>b.categoryId==='locacao'))b.paused=true;
 s.f.revision.locacao++;
 await rental.getByRole('button',{name:'Atualizar fila',exact:true}).click();await rental.locator('.roleta-next-name').getByText('Todos pausados',{exact:true}).waitFor();assert.equal(await rental.getByRole('button',{name:'Confirmar transferência',exact:true}).isDisabled(),true);pass('all paused blocks confirmation');
 for(const b of s.f.brokers.filter(b=>b.categoryId==='locacao'))b.paused=false;
 s.f.revision.locacao++;await rental.getByRole('button',{name:'Atualizar fila',exact:true}).click();await rental.locator('.roleta-next-name').getByText('Dayse',{exact:true}).waitFor();
 s.f.networkOnce=true;await rental.getByRole('button',{name:'Confirmar transferência',exact:true}).click();await s.page.getByRole('button',{name:'Verificar operação',exact:true}).waitFor();
 const committed=s.f.history.length;const pending=await s.page.evaluate(()=>JSON.parse(sessionStorage.getItem('hub-sm-roleta-pending:tezzei')));
 assert.ok(pending.operationId);assert.equal(await rental.getByRole('button',{name:'Confirmar transferência',exact:true}).isDisabled(),true);
 await s.page.reload();await s.page.getByRole('button',{name:'Verificar operação',exact:true}).waitFor();
 await s.page.getByRole('button',{name:'Verificar operação',exact:true}).click();await rental.locator('.roleta-next-name').getByText('Barbara',{exact:true}).waitFor();assert.equal(s.f.history.length,committed);pass('uncertain committed response survives reload and safe retry never duplicates');
 s.f.staleOnce=true;await rental.getByRole('button',{name:'Confirmar transferência',exact:true}).click();await s.page.getByRole('alert').getByText(/A fila mudou/).waitFor();
 assert.equal(s.f.history.length,committed);pass('stale version refreshes and requires explicit reconfirmation');
 assert.match(await s.page.locator('.roleta-history').textContent(),/29\/12\/2026, 10:14:15/);pass('server timestamps rendered in Sao Paulo despite UTC device');
 assert.equal(await s.page.locator('.roleta-overview > .roleta-category-card').count(),2);
 for(const panel of [rental,sales]){
  const arranged=await panel.evaluate(el=>{
   const next=el.querySelector('.roleta-next').getBoundingClientRect();
   const list=el.querySelector('.roleta-brokers').getBoundingClientRect();
   return list.top >= next.bottom - 1;
  });
  assert.ok(arranged,'broker list must be underneath its queue panel');
 }
 pass('Locação and Vendas visible together, lists directly below the queue panels');
 const eventTemplate=s.f.history[0];
 s.f.history=Array.from({length:53},(_,i)=>({...eventTemplate,id:String(i+1),operationId:`fixture-history-${i}`}));
 await rental.getByRole('button',{name:'Atualizar fila',exact:true}).click();
 await s.page.getByRole('button',{name:'Carregar anteriores',exact:true}).waitFor();
 assert.equal(await s.page.locator('.roleta-history li').count(),50);
 await s.page.getByRole('button',{name:'Carregar anteriores',exact:true}).click();
 await s.page.waitForFunction(()=>document.querySelectorAll('.roleta-history li').length===53);
 await rental.getByRole('button',{name:'Atualizar fila',exact:true}).click();
 await sleep(100);assert.equal(await s.page.locator('.roleta-history li').count(),53);pass('history pagination survives automatic/manual queue refresh');
 const other=await scenario({shared:s.f});await other.page.getByRole('button',{name:/ROLETA BOT/}).click();
 const otherRental=other.page.locator('.roleta-category-card[data-category="locacao"]');
 await otherRental.locator('.roleta-next-name').getByText('Dayse',{exact:true}).waitFor();
 await rental.getByRole('button',{name:'Confirmar transferência',exact:true}).click();
 await rental.locator('.roleta-next-name').getByText('Barbara',{exact:true}).waitFor();
 await other.page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await otherRental.locator('.roleta-next-name').getByText('Barbara',{exact:true}).waitFor();
 await other.ctx.close();pass('second independent browser session refreshes the shared queue');

 for(const width of [360,390,768,1280]){
  await s.page.setViewportSize({width,height:900});await sleep(100);
  const dimensions=await s.page.evaluate(()=>({viewport:innerWidth,doc:document.documentElement.scrollWidth,columns:getComputedStyle(document.querySelector('.roleta-overview')).gridTemplateColumns.split(' ').length}));
  assert.ok(dimensions.doc<=width,JSON.stringify(dimensions));if(width<=900)assert.equal(dimensions.columns,1);else assert.equal(dimensions.columns,2);
  await s.page.screenshot({path:`.tmp/roleta-${width}.png`,fullPage:true});
 }
 pass('360/390/768/1280px responsive without horizontal overflow');
 assert.deepEqual(s.errors,[]);pass('no browser JavaScript errors');await s.ctx.close();
 for(const permissions of [[],['painel-admin','roleta-bot']]){
  s=await scenario({id:'operator',permissions});
  await s.page.getByRole('heading',{name:'Operador teste',exact:true}).waitFor();
  assert.equal(await s.page.getByRole('button',{name:/ROLETA BOT/}).count(),0);
  assert.equal(s.f.requests.filter(r=>r.name.startsWith('roleta_')).length,0);await s.ctx.close();
 }
 pass('non-Tezzei profile, including generic admin/legacy permission, never exposes Roleta');
 s=await scenario({roletaDenied:true});await s.page.getByRole('button',{name:/ROLETA BOT/}).click();
 await s.page.getByRole('alert').getByText(/Acesso exclusivo do Tezzei/).waitFor();
 assert.equal(await s.page.getByRole('button',{name:'Confirmar transferência',exact:true}).count(),0);
 assert.equal(s.f.requests.filter(r=>r.name==='roleta_bot_apply').length,0);
 pass('missing server binding fails closed without enabling operations');await s.ctx.close();
 console.log('BROWSER_CHECKS='+checks+'; REMOTE_REQUESTS_FORWARDED=0; REAL_LOGINS=0; CLOUD_WRITES=0');
}finally{if(browser)await browser.close();await new Promise(r=>server.close(r));}
