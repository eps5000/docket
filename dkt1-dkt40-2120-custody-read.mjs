const response=await fetch('http://127.0.0.1:7420/api/agents');
if(!response.ok)throw new Error(`agents ${response.status}`);
const body=await response.json();
const expected={
  'DKT-1':'run_01M8HJMPE8B0S5ZPB2NMRNT2NS',
  'DKT-40':'run_01M8HJMPFY0BJ78RQ6VZA6FTB0',
  'DKT-10':'run_01M8FDM10JXDHBJMD0WXDWV5MW',
  'DKT-35':'run_01M8FV1RJW32485TSJ7YTRQ4WE',
  'DKT-3':'run_01M8HKHGWXKYB753AFDEAV2A0N',
};
const rows={};
for(const [id,runId] of Object.entries(expected)){
  const row=body.rows?.find(x=>x.run_id===runId);
  if(row?.item_id!==id)throw new Error(`${id} exact run missing`);
  if(id==='DKT-1'||id==='DKT-3'){
    if(!['live','reported'].includes(row.run_state)||Date.parse(row.lease_expires_at)<=Date.parse('2026-11-28T21:50:00Z'))throw new Error(`${id} active lease drift: ${JSON.stringify(row)}`);
  }else{
    const due=id==='DKT-40'?'2026-11-28T22:00:00Z':'2026-11-28T21:00:00Z';
    if(row.run_state!=='parked'||row.lead_parked?.resume_ready!==false||row.lead_parked?.waiting_on?.wake?.due_at!==due)throw new Error(`${id} exact park/wake drift: ${JSON.stringify(row)}`);
  }
  rows[id]={run_id:row.run_id,run_state:row.run_state,lease_expires_at:row.lease_expires_at??null,resume_ready:row.lead_parked?.resume_ready??null,waiting_on:row.lead_parked?.waiting_on??null};
}
console.log(JSON.stringify({checked_at:new Date().toISOString(),candidate:'2026-11-28T21:20:00Z–21:40:00Z',E:'actual START+30m, nominal21:50Z',rows}));
