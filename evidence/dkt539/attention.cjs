const fs=require('fs'),{chromium}=require('../h539/web/node_modules/@playwright/test'),ts=require('../r539/node_modules/typescript')
const out=__dirname+'/'
const section=(file,start,end)=>{const s=fs.readFileSync('e2e/'+file+'.spec.ts','utf8');return ts.transpile(s.slice(s.indexOf(start),s.indexOf(end,s.indexOf(start))),{target:ts.ScriptTarget.ESNext})}
;(async()=>{
const browser=await chromium.launch({args:['--no-sandbox']})
try{
const page=await browser.newPage({baseURL:'http://127.0.0.1:7432',viewport:{width:1440,height:900}})
page.setDefaultTimeout(5000)
await page.route('**/*',route=>route.request().url().startsWith('http://127.0.0.1:7432/')&&route.request().method()==='GET'?route.continue():route.abort())
async function capture(name){
await page.waitForTimeout(650)
const body=await page.locator('body').innerText()
console.log(name,await page.title(),await page.locator('[data-needs-you-count]').allInnerTexts(),body.split('\n').filter(x=>/usage|learn|known since|noticed|not enough|same|measured|tokens|checked|last read|available/i.test(x)).slice(0,16))
await page.screenshot({path:out+name+'.png',fullPage:true})
}
for(const name of ['expected','unexpected','producer','repeat0']){
if(name!=='seed')await page.route('**/api/notices?*',r=>r.fulfill({json:JSON.parse(fs.readFileSync(out+name+'.json'))}))
await page.goto('/');await capture(name)
}
}finally{await browser.close()}})()
