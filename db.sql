CREATE SCHEMA inv; CREATE SCHEMA co;
CREATE TABLE inv.stock(store_id text, product_id text, available int NOT NULL CHECK(available>=0), version bigint NOT NULL DEFAULT 1, PRIMARY KEY(store_id,product_id));
CREATE TABLE inv.reservations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), store_id text, product_id text, user_id text, qty int CHECK(qty>0), status text NOT NULL DEFAULT 'HELD', expires_at timestamptz);
CREATE INDEX ON inv.reservations(expires_at) WHERE status='HELD';
CREATE TABLE co.orders(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id text, reservation_id uuid UNIQUE, idem_key text, status text NOT NULL, created_at timestamptz DEFAULT now(), UNIQUE(user_id,idem_key));
CREATE TABLE inv.outbox(id bigserial PRIMARY KEY, key text, type text, payload jsonb, sent boolean DEFAULT false);
CREATE TABLE co.outbox(LIKE inv.outbox INCLUDING ALL);
INSERT INTO inv.stock SELECT 's'||s,'p'||p,5,1 FROM generate_series(1,500) s, generate_series(1,20) p;
INSERT INTO inv.outbox(key,type,payload) SELECT store_id||':'||product_id,'stock.changed',jsonb_build_object('store_id',store_id,'product_id',product_id,'available',available,'version',version) FROM inv.stock;
