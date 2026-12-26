const express=require('express'),crypto=require('crypto'),{Pool}=require('pg'),Redis=require('ioredis');
const db=new Pool({connectionString:'postgres://postgres:pg@db/postgres',max:20});
const redis=()=>new Redis('redis://redis:6379');
const log=(o)=>console.log(JSON.stringify({ts:new Date().toISOString(),...o}));
const hmac=(secret,data)=>crypto.createHmac('sha256',secret).update(data).digest('hex');
const same=(a,b)=>a.length===b.length&&crypto.timingSafeEqual(Buffer.from(a),Buffer.from(b));
// wraps async handlers so errors become responses
const h=fn=>(req,res)=>fn(req,res).catch(e=>{log({level:'error',cid:req.cid,err:e.message});res.status(e.code==='22P02'?400:500).json({error:'request failed'})});
function app(service){
  const a=express(),m={requests:0,errors:0,duration_ms_sum:0};
  a.use(express.json({verify:(req,_res,buf)=>{req.raw=buf.toString()}}));
  a.use((req,res,next)=>{const t=Date.now();req.cid=req.get('x-correlation-id')||crypto.randomUUID();res.set('x-correlation-id',req.cid);
    res.on('finish',()=>{const ms=Date.now()-t;m.requests++;m.duration_ms_sum+=ms;if(res.statusCode>=500)m.errors++;
      log({service,cid:req.cid,method:req.method,path:req.path,status:res.statusCode,ms})});next()});
  a.get('/metrics',(_q,res)=>res.type('text').send(Object.entries(m).map(([k,v])=>`${k}_total{service="${service}"} ${v}`).join('\n')));
  return a;
}
async function call(url,cid,body,headers={}){
  const r=await fetch(url,{method:body===undefined?'GET':'POST',signal:AbortSignal.timeout(3000),
    headers:{'content-type':'application/json','x-correlation-id':cid,...headers},
    body:body===undefined?undefined:typeof body==='string'?body:JSON.stringify(body)});
  return {status:r.status,body:await r.json().catch(()=>({})),retry:r.headers.get('retry-after')};
}
async function tx(fn){const c=await db.connect();try{await c.query('BEGIN');const r=await fn(c);await c.query('COMMIT');return r}catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}}
// outbox row is written in the same transaction as the state change
const emit=(c,schema,key,type,payload)=>c.query(`INSERT INTO ${schema}.outbox(key,type,payload) VALUES($1,$2,$3)`,[key,type,payload]);
module.exports={db,redis,log,hmac,same,h,app,call,tx,emit,crypto};
