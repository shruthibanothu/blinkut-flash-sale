const {redis,h,app}=require('./lib');
const a=app('catalog'),r=redis();
a.get('/stores/:id',h(async(req,res)=>{
  const all=await r.hgetall('cat:'+req.params.id);
  res.json({products:Object.entries(all).map(([product_id,v])=>({product_id,available:JSON.parse(v).available}))});
}));
a.listen(3000);
