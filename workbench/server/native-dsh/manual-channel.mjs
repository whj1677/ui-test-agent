import http from 'node:http';
import {randomUUID} from 'node:crypto';

export async function openManualChannel(requestCheck) {
  const token=randomUUID();
  const server=http.createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    if(req.method!=='POST'||req.url!=='/'||req.headers.origin||req.headers.authorization!==`Bearer ${token}`){res.writeHead(403).end();return;}
    try{
      let body='';for await(const chunk of req){body+=chunk;if(body.length>512)throw Error('MANUAL_CHECK_REQUEST_INVALID');}
      const {order,phase}=JSON.parse(body);
      const check=await requestCheck(order,phase);
      res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(check));
    }catch{res.writeHead(409).end(JSON.stringify({error:'MANUAL_CHECK_UNAVAILABLE'}));}
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  return {env:{WORKBENCH_MANUAL_PORT:String(server.address().port),WORKBENCH_MANUAL_ACCESS:token},close:()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();})};
}

export async function requestManualCheck(order,phase) {
  const port=process.env.WORKBENCH_MANUAL_PORT,token=process.env.WORKBENCH_MANUAL_ACCESS;
  if(!/^\d+$/.test(port||'')||!token)throw Error('MANUAL_CHECK_CHANNEL_REQUIRED');
  const response=await fetch(`http://127.0.0.1:${port}/`,{method:'POST',headers:{Authorization:`Bearer ${token}`},body:JSON.stringify({order,phase}),signal:AbortSignal.timeout(310000)});
  if(!response.ok)throw Error('MANUAL_CHECK_UNAVAILABLE');
  return response.json();
}
