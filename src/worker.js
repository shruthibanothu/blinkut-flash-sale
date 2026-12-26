const {db,redis,log}=require('./lib');
const r=redis();
async function relay(){
  for(const s of ['inv','co']){
    const {rows}=await db.query(`SELECT * FROM ${s}.outbox WHERE NOT sent ORDER BY id LIMIT 500`);
    if(!rows.length) continue;
    const p=r.pipeline();
    rows.forEach(e=>p.xadd('events','*','e',JSON.stringify({id:`${s}:${e.id}`,type:e.type,key:e.key,data:e.payload})));
    for(const [err] of await p.exec()) if(err) throw err;
    await db.query(`UPDATE ${s}.outbox SET sent=true WHERE id=ANY($1)`,[rows.map(e=>e.id)]);
  }
}
// apply only newer versions, so duplicates and replays are harmless
r.defineCommand('project',{numberOfKeys:1,lua:`local c=redis.call('HGET',KEYS[1],ARGV[1])
if not c or cjson.decode(c).version<tonumber(ARGV[2]) then redis.call('HSET',KEYS[1],ARGV[1],ARGV[3]) end`});
const projector=async e=>{if(e.type==='stock.changed') await r.project('cat:'+e.data.store_id,e.data.product_id,e.data.version,JSON.stringify(e.data))};
const notifier=async e=>{if(e.type==='order.confirmed'&&await r.set('notified:'+e.id,1,'NX')) log({service:'notify',order_id:e.data.order_id,msg:'order confirmation sent'})};
async function consume(group,fn){
  const c=redis();
  await c.xgroup('CREATE','events',group,'0','MKSTREAM').catch(()=>{});
  let from='0'; // first finish anything left unacked by a crash
  for(;;){
    const out=await c.xreadgroup('GROUP',group,'c1','COUNT',200,'BLOCK',1000,'STREAMS','events',from);
    const msgs=out?.[0][1]||[];
    if(from==='0'&&!msgs.length){from='>';continue}
    for(const [id,f] of msgs){
      try{await fn(JSON.parse(f[1]))}catch(err){await c.xadd('dlq','*','group',group,'e',f[1],'err',err.message)}
      await c.xack('events',group,id);
    }
  }
}
consume('projector',projector);consume('notify',notifier);
(async()=>{for(;;){await relay().catch(e=>log({level:'error',err:e.message}));await new Promise(ok=>setTimeout(ok,200))}})();
