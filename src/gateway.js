const {redis,h,app,call,hmac,same,crypto}=require('./lib');
const a=app('gateway'),r=redis(),S=process.env.TOKEN_SECRET;
const send=(res,x)=>{if(x.retry)res.set('retry-after',x.retry);res.status(x.status).json(x.body)};
const shed=(res,s)=>res.set('retry-after',String(s)).status(429).json({error:'busy, retry'});
const count=async k=>{const [[,n]]=await r.multi().incr(k).expire(k,5).exec();return n};
const auth=h(async(req,res)=>{
  const [id,sig]=(req.get('authorization')||'').replace('Bearer ','').split('.');
  if(!sig||!same(sig,hmac(S,id))) return res.status(401).json({error:'unauthorized'});
  req.user=id;
  if(await count(`rl:${id}:${Math.floor(Date.now()/1000)}`)>10) return shed(res,1);
  req.next();
});
const guard=(req,res,next)=>{req.next=next;auth(req,res)};
a.get('/api/stores/:storeId/products',h(async(req,res)=>send(res,await call(`http://catalog:3000/stores/${encodeURIComponent(req.params.storeId)}`,req.cid))));
a.post('/api/cart/reserve',guard,h(async(req,res)=>{
  const {store_id,product_id,qty}=req.body;
  if(!store_id||!product_id||!Number.isInteger(qty)||qty<1||qty>5) return res.status(400).json({error:'invalid input'});
  const k=`${store_id}:${product_id}`;
  if(await r.exists('soldout:'+k)) return res.status(409).json({error:'sold out'});
  // admission gate: cap attempts per product per second
  if(await count(`gate:${k}:${Math.floor(Date.now()/1000)}`)>500) return shed(res,1+Math.floor(Math.random()*3));
  const x=await call('http://inventory:3000/reserve',req.cid,{store_id,product_id,qty,user_id:req.user}).catch(()=>null);
  if(!x) return shed(res,2);
  if(x.status===409&&qty===1) await r.set('soldout:'+k,1,'PX',500);
  send(res,x);
}));
a.post('/api/checkout',guard,h(async(req,res)=>send(res,await call('http://checkout:3000/checkout',req.cid,{reservation_id:req.body.reservation_id,user_id:req.user},{'idempotency-key':req.get('idempotency-key')||''}))));
a.get('/api/orders/:id',guard,h(async(req,res)=>send(res,await call('http://checkout:3000/orders/'+encodeURIComponent(req.params.id),req.cid,undefined,{'x-user-id':req.user}))));
a.post('/api/payments/webhook',h(async(req,res)=>send(res,await call('http://checkout:3000/webhook',req.cid,req.raw,{'x-signature':req.get('x-signature')||''}))));
if(process.env.EVAL_ENABLED==='true') a.post('/api/eval/setup',h(async(req,res)=>{
  const x=await call('http://inventory:3000/setup',req.cid,req.body);
  if(x.status!==200) return send(res,x);
  await r.del(`soldout:${req.body.store_id}:${req.body.product_id}`);
  res.json({users:Array.from({length:Math.min(req.body.users||1,10000)},()=>{const id=crypto.randomUUID();return {id,token:`${id}.${hmac(S,id)}`}})});
}));
a.listen(3000);
