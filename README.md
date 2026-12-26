# Blinkut Flash Sale

Services: gateway, catalog (read model), inventory, checkout (saga + mock payment), worker (outbox relay, projector, notifier). Broker: Redis Streams.

## Run
    cp .env.example .env   # change TOKEN_SECRET
    docker compose up -d --build
    k6 run -e BASE=http://localhost:8080 load/k6.js

## Event envelope (stream `events`)
`{id, type, key, data}`
- `stock.changed` (key `store:product`): `{store_id, product_id, available, version}`
- `order.created|confirmed|cancelled|refund_required` (key order id): `{order_id, user_id, status}`

## Payment webhook body
`{event_id, order_id, status: "succeeded"|"failed"}`

## Replay the read model
    docker compose stop worker
    docker compose exec redis redis-cli XGROUP SETID events projector 0
    docker compose exec redis sh -c "redis-cli --scan --pattern 'cat:*' | xargs redis-cli del"
    docker compose start worker

## Consistency
Inventory is strongly consistent (conditional update in Postgres). The catalog is eventually consistent. Delivery is at least once; consumers are idempotent.

## Not done yet
OpenAPI file, latency histograms and dashboard, AI ops/MCP server, a real waiting-room queue, DLQ replay tool, chaos test.
