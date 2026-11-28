# Life Plus Medical: platform backend

The single API and database behind the Life Plus Medical Equipments operations platform.

| Repo | What |
|---|---|
| **lifeplusmedical-platform-backend** (this) | API + DB + system docs |
| [lifeplusmedical-enquiry-client](https://github.com/Testorgsart/lifeplusmedical-enquiry-client) | Enquiry form |
| [lifeplusmedical-operations-client](https://github.com/Testorgsart/lifeplusmedical-operations-client) | Operations CRM: leads, tasks, payments, commission, refunds |
| [lifeplusmedical-marketing-client](https://github.com/Testorgsart/lifeplusmedical-marketing-client) | Marketing CRM |
| [lifeplusmedical-service-client](https://github.com/Testorgsart/lifeplusmedical-service-client) | Technical service |
| [lifeplusmedical-admin-interface](https://github.com/Testorgsart/lifeplusmedical-admin-interface) | Admin panel, users and roles, CXO dashboard |

**Project status:** [docs/STATUS.md](docs/STATUS.md) · **Architecture:** [docs/architecture.md](docs/architecture.md) · **Plan:** [PLAN.md](PLAN.md)

## Run locally

Requires Node 22+, pnpm, and a Postgres database (local, Docker, or a free Neon/Supabase dev database).

```
cp .env.example .env          # set DATABASE_URL and ADMIN_PASSWORD
pnpm install
pnpm db:migrate
pnpm db:seed                  # default roles + admin user
pnpm dev                      # http://localhost:3000/api/docs
```

Quick throwaway Postgres with Docker:
```
docker run -d --name lifeplus-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=lifeplus -p 5432:5432 postgres:17-alpine
```

Clone the interface repos **next to this one**. They generate their API types from `../lifeplusmedical-platform-backend/openapi.json`.
