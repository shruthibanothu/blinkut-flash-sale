const {db,h,app,tx,emit,log}=require('./lib');
const a=app('inventory');
// stock delta; the WHERE clause makes overselling impossible
async function move(c,r,delta){
  const {rows:[s]}=await c.query(`UPDATE inv.stock SET available=available+$3,version=version+1
    WHERE store_id=$1 AND product_id=$2 AND available+$3>=0 RETURNING store_id,product_id,available,version::int`,[r.store_id,r.product_id,delta]);
  if(s) await emit(c,'inv',`${s.store_id}:${s.product_id}`,'stock.changed',s);
  return !!s;
}
a.post('/reserve',h(async(req,res)=>{
  const b=req.body;
  const id=await tx(async c=>{
    if(!await move(c,b,-b.qty)) return null;
    const {rows:[r]}=await c.query(`INSERT INTO inv.reservations(store_id,product_id,user_id,qty,expires_at)
      VALUES($1,$2,$3,$4,now()+interval '2 minutes') RETURNING id`,[b.store_id,b.product_id,b.user_id,b.qty]);
    return r.id;
  });
  id?res.status(201).json({reservation_id:id}):res.status(409).json({error:'sold out'});
}));
a.get('/reservations/:id',h(async(req,res)=>{
  const {rows:[r]}=await db.query('SELECT * FROM inv.reservations WHERE id=$1',[req.params.id]);
  r?res.json(r):res.status(404).json({error:'not found'});
}));
const lock=async(c,id)=>(await c.query('SELECT * FROM inv.reservations WHERE id=$1 FOR UPDATE',[id])).rows[0];
const set=(c,id,s)=>c.query('UPDATE inv.reservations SET status=$2 WHERE id=$1',[id,s]);
const release=(id,status)=>tx(async c=>{const r=await lock(c,id);if(r?.status==='HELD'){await move(c,r,r.qty);await set(c,id,status)}});
a.post('/release',h(async(req,res)=>{await release(req.body.id,'RELEASED');res.json({ok:true})}));
a.post('/confirm',h(async(req,res)=>{
  const ok=await tx(async c=>{
    const r=await lock(c,req.body.id);
    if(!r) return false;
    if(r.status==='CONFIRMED') return true;
    // paid after expiry or release: take the stock again, if any is left
    if(r.status!=='HELD'&&!await move(c,r,-r.qty)) return false;
    await set(c,r.id,'CONFIRMED');return true;
  });
  res.status(ok?200:409).json({ok});
}));
a.post('/setup',h(async(req,res)=>{
  const {store_id,product_id,stock}=req.body;
  await tx(async c=>{
    await c.query('DELETE FROM inv.reservations WHERE store_id=$1 AND product_id=$2',[store_id,product_id]);
    const {rows:[s]}=await c.query(`INSERT INTO inv.stock VALUES($1,$2,$3,1) ON CONFLICT(store_id,product_id)
      DO UPDATE SET available=$3,version=inv.stock.version+1 RETURNING store_id,product_id,available,version::int`,[store_id,product_id,stock]);
    await emit(c,'inv',`${store_id}:${product_id}`,'stock.changed',s);
  });
  res.json({ok:true});
}));
setInterval(async()=>{try{
  const {rows}=await db.query("SELECT id FROM inv.reservations WHERE status='HELD' AND expires_at<now() LIMIT 200");
  for(const r of rows) await release(r.id,'EXPIRED');
}catch(e){log({level:'error',err:e.message})}},2000);
a.listen(3000);
