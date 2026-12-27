const {chromium}=require('../../web/node_modules/@playwright/test')
;(async()=>{
const base='http://127.0.0.1:7422'
const b=await chromium.launch()
try{
const p=await b.newPage({baseURL:base})
await p.goto('/')
await p.locator('[data-card="token-use"]').waitFor()
console.log(await p.locator('body').innerText().then(s=>s.split('\n').filter(x=>/health|usage|read |checked|limit|claude|available|codex/i.test(x)&&x.length<200)))
console.log(await p.locator('[data-card="token-use"]').innerText())
await p.screenshot({path:__dirname+'/health.png',fullPage:true})
const send=async(path,method,data)=>{const r=await fetch(base+path,{method,headers:{'content-type':'application/json'},body:JSON.stringify(data)});console.log(r.status,await r.text())}
await send('/api/usage/settings','PUT',{enabled:true,coordinator_folders:[{project:'RCP',path:'ws568'}]})
const records=require('fs').readFileSync('../server/tests/fixtures/usage-replay/coordinator-logs.csv','utf8').split('\n').filter(l=>l.startsWith('2026-12-13T04:00:00Z,s0806,')).map(l=>{
const [at,session_id,model,ws,count,f,c,w,o,h]=l.split(',')
return {key:'claude-code:msg_0',at,session_id,model,workspace:'ws'+ws,client:'claude-code',fresh_input:+f,cached_input:+c,cache_write:+w,output:+o,cache_write_1h:+h}})
console.log(records)
await send('/api/sync/usage','POST',{records,run:{ok:true,interval_ms:300000}})
}finally{await b.close()}
})()
