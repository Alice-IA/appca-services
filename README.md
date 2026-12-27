# Appca Services

Dashboard, Appca Scan and server-side application routes for Appca Loyalty. InsForge is an external backend and is not stored in this repository.

## Deployments

- Dashboard: `docker/dashboard.Dockerfile` → `dashboard.appca.app`
- Scan: `docker/scan.Dockerfile` → `scan.appca.app`

Inject private variables through Dockploy; never commit `.env.local`.
