# GraphQL BFF

A backend-for-frontend: one GraphQL endpoint in front of several services, with a hand-written parser and executor (no GraphQL library). Node backend plus a static admin UI.

- **Live demo:** https://princ09.github.io/graphql-bff/ (pick "Live API" to use the Render backend)
- **API:** https://graphql-bff-83rw.onrender.com/health

## What it does
- **Parser and executor** for queries: fields, aliases, arguments, variables, nested selections, `__typename`. Unknown fields give a partial result with an error and a path instead of failing the whole request.
- **DataLoader batching:** loads requested in the same tick become one backend call, with per-request caching. The UI can turn it off to show the N+1 pattern: the deep demo query makes 1 users call, 1 orders call and 1 products call with the loader, and 1, 10 and 38 without it.
- **Persisted queries:** clients send the SHA-256 hash; unknown hashes return `PersistedQueryNotFound`, then the client resends the query once and it is registered (the hash is verified).
- **Response cache** keyed by query, variables and loader mode, with a TTL.
- **Limits:** depth 6, 300 fields per query, 20 KB body.

## API
`POST /graphql` `{query, variables, extensions}` (header `x-loader: off` disables batching), `GET /stats`, `POST /admin` `{ttlMs, clearCache}`.

## Run
    npm test
    npm start

## Honest limits
- Only the query operation is implemented: no mutations, subscriptions, fragments, directives, introspection or type validation beyond what the resolvers do. The schema is a plain JS object, not SDL.
- The "services" are in-memory fakes with call counters, not network calls, so latency is not modeled; the call counts are the point.
- Persisted queries are stored in memory (max 500) and lost on restart. The cache is not invalidated by writes (there are none). No auth or per-client rate limits. Render free sleeps when idle (about 50 s to wake).
