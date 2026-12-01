# certs

`supabase-prod-ca-2021.crt` — Supabase Root 2021 CA (public certificate, safe to commit).

- Source: https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt
- SHA-256 fingerprint: `80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA`
- Expires: 2031-04-26
- Verified 2026-11-21 against the live pooler chain (leaf `*.pooler.supabase.com` → Supabase Intermediate 2021 CA → this root).

Use it for every direct Postgres connection:

```
sslmode=verify-full sslrootcert=certs/supabase-prod-ca-2021.crt
```

`sslmode=require` encrypts but does not check who is on the other end; do not use it.
