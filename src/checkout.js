const {db,h,app,call,tx,emit,hmac,same,log,crypto}=require('./lib');
const a=app('checkout'),INV='http://inventory:3000',SECRET=process.env.WEBHOOK_SECRET;
const view=o=>({id:o.id,status:o.status,reservation_id:o.reservation_id});
// changes status only from the allowed states, with its event in the same transaction
const move=(id,from,to)=>tx(async c=>{
  const {rows:[o]}=await c.query('UPDATE co.orders SET status=$3 WHERE id=$1 AND status=ANY($2) RETURNING *',[id,from,to]);
  if(o) await emit(c,'co',o.id,'order.'+to.toLowerCase(),{order_id:o.id,user_id:o.user_id,status:to});
  return o;
});
async function cancel(o,cid){await call(INV+'/release',cid,{id:o.reservation_id})}
// mock provider: delayed, signed, fails 10% of the time, retries delivery
function pay(order_id,cid){
  const body=JSON.stringify({event_id:crypto.randomUUID(),order_id,status:Math.random()<0.1?'failed':'succeeded'});
  const send=async n=>{
    const t=Math.floor(Date.now()/1000);
    const r=await call('http://localhost:3000/webhook',cid,body,{'x-signature':`t=${t},v1=${hmac(SECRET,`${t}.${body}`)}`}).catch(()=>null);
    if(r?.status!==200&&n<5) setTimeout(send,1000*2**n,n+1);
  };
  setTimeout(send,1000+Math.random()*2000,0);
}
a.post('/checkout',h(async(req,res)=>{
  const {reservation_id,user_id}=req.body,key=req.get('idempotency-key');
  if(!key||!reservation_id) return res.status(400).json({error:'Idempotency-Key and reservation_id required'});
  const find=async()=>(await db.query('SELECT * FROM co.orders WHERE user_id=$1 AND (idem_key=$2 OR reservation_id=$3) ORDER BY (idem_key=$2) DESC LIMIT 1',[user_id,key,reservation_id])).rows[0];
  const replay=o=>o.reservation_id===reservation_id?res.json(view(o)):res.status(422).json({error:'key reused'});
  const old=await find(); if(old) return replay(old);
  const r=await call(`${INV}/reservations/${encodeURIComponent(reservation_id)}`,req.cid);
  if(r.status!==200||r.body.user_id!==user_id) return res.status(404).json({error:'reservation not found'});
  if(r.body.status!=='HELD') return res.status(409).json({error:'reservation '+r.body.status});
  const o=await tx(async c=>{
    const {rows:[o]}=await c.query("INSERT INTO co.orders(user_id,reservation_id,idem_key,status) VALUES($1,$2,$3,'PENDING_PAYMENT') ON CONFLICT DO NOTHING RETURNING *",[user_id,reservation_id,key]);
    if(o) await emit(c,'co',o.id,'order.created',{order_id:o.id,user_id,status:o.status});
    return o;
  });
  if(!o) return replay(await find());
  pay(o.id,req.cid);res.status(201).json(view(o));
}));
a.post('/webhook',h(async(req,res)=>{
  const m=/^t=(\d+),v1=([0-9a-f]{64})$/.exec(req.get('x-signature')||'');
  if(!m||Math.abs(Date.now()/1000-m[1])>300||!same(m[2],hmac(SECRET,`${m[1]}.${req.raw}`))) return res.status(401).json({error:'bad signature'});
  const {order_id,status}=req.body;
  const {rows:[o]}=await db.query('SELECT * FROM co.orders WHERE id=$1',[order_id]);
  if(!o) return res.status(404).json({error:'no order'});
  if(status==='succeeded'&&!['CONFIRMED','REFUND_REQUIRED'].includes(o.status)){
    const c=await call(INV+'/confirm',req.cid,{id:o.reservation_id});
    if(c.status>=500) throw new Error('inventory unavailable');
    await move(o.id,['PENDING_PAYMENT','CANCELLED'],c.status===200?'CONFIRMED':'REFUND_REQUIRED');
  } else if(status==='failed'&&await move(o.id,['PENDING_PAYMENT'],'CANCELLED')) await cancel(o,req.cid);
  res.json({ok:true});
}));
a.get('/orders/:id',h(async(req,res)=>{
  const {rows:[o]}=await db.query('SELECT * FROM co.orders WHERE id=$1 AND user_id=$2',[req.params.id,req.get('x-user-id')]);
  o?res.json(view(o)):res.status(404).json({error:'not found'});
}));
// compensation for payments that never answer
setInterval(async()=>{try{
  const {rows}=await db.query("SELECT * FROM co.orders WHERE status='PENDING_PAYMENT' AND created_at<now()-interval '60 seconds' LIMIT 200");
  for(const o of rows) if(await move(o.id,['PENDING_PAYMENT'],'CANCELLED')) await cancel(o,'sweeper');
}catch(e){log({level:'error',err:e.message})}},5000);
a.listen(3000);
