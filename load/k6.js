import http from 'k6/http';
import {Counter} from 'k6/metrics';
const BASE=__ENV.BASE||'http://localhost:8080',STOCK=100;
const reserved=new Counter('reserved');
http.setResponseCallback(http.expectedStatuses(200,201,409,429));
export const options={scenarios:{spike:{executor:'constant-arrival-rate',rate:500,timeUnit:'1s',duration:'30s',preAllocatedVUs:500}},
  thresholds:{reserved:[`count<=${STOCK}`],http_req_failed:['rate<0.01']}};
const J={'content-type':'application/json'};
export function setup(){return http.post(`${BASE}/api/eval/setup`,JSON.stringify({store_id:'s1',product_id:'p1',stock:STOCK,users:2000}),{headers:J}).json()}
export default function(d){
  const u=d.users[Math.floor(Math.random()*d.users.length)],h={...J,authorization:`Bearer ${u.token}`};
  const r=http.post(`${BASE}/api/cart/reserve`,JSON.stringify({store_id:'s1',product_id:'p1',qty:1}),{headers:h});
  if(r.status!==201) return;
  reserved.add(1);
  http.post(`${BASE}/api/checkout`,JSON.stringify({reservation_id:r.json('reservation_id')}),{headers:{...h,'idempotency-key':r.json('reservation_id')}});
}
