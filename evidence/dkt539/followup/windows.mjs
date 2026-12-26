// Run with Node 22.23 from repository root. Compare selected boundaries only.
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {stripTypeScriptTypes} from 'node:module';
const q=900000;
const source=readFileSync('server/src/domain/notices/rule.ts','utf8')
  .replace(/^import .*usage-slots.js';/,'const QUARTER_MS=900000;');
const {measure,compare}=await import('data:text/javascript,'+encodeURIComponent(stripTypeScriptTypes(source)));
const dir='server/tests/fixtures/usage-replay/';
const observed=new Map();
function add(ms,session_id,responses,values){
  const at=Math.floor(ms/q)*q;
  if(!observed.has(at)) observed.set(at,{slots:[],limits:new Map()});
  observed.get(at).slots.push({session_id,responses,ambiguous_tokens:0,
    confident_tokens:values.slice(0,4).reduce((sum,x)=>sum+Number(x),0)});
}
for(const line of gunzipSync(readFileSync(dir+'turns.csv.gz')).toString().trim().split('\n')){
  const [ms,id,model,...values]=line.split(',');
  add(+ms,id,1,values);
}
for(const line of readFileSync(dir+'coordinator-logs.csv','utf8').trim().split('\n')){
  const [time,id,model,workspace,n,...values]=line.split(',');
  add(Date.parse(time),id,+n,values);
}
const filled=new Map(observed);
for(let t=Math.min(...observed.keys()),end=Math.max(...observed.keys());t<=end;t+=q)
  if(!filled.has(t)) filled.set(t,{slots:[],limits:new Map()});
for(const time of ['01:45','02:00','02:15','02:30','02:45','03:00','07:00','07:15']){
  const at=Date.parse('2026-12-13T'+time+'Z');
  for(const data of [filled,observed]){
    const s=compare(t=>measure(data,t),at);
    console.log(time,data===filled?'filled':'observed',s.status,s.tokens,s.busy*1.5,s.sessions);
  }
}
