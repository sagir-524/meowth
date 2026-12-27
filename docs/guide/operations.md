# Docker image and logs

## Docker image

`Dockerfile` builds one image for the web server and the worker; `README.md` has the commands. Deployment is not set up yet (see [HANDOFF.md](../HANDOFF.md)), and `compose.yaml` stays for local services only.

- `.dockerignore` is an allow-list, so add any new top-level file or folder that the build needs. `tests/` and `bin/test.ts` stay out.
- In production `SMTP_HOST`, `SMTP_PORT` and `MAIL_FROM_ADDRESS` are required (`start/env.ts`): the app refuses to start without them. The worker runs with `--no-healthcheck`, since the image's health check needs an HTTP server.
- The build needs no `.env`, but it does need the committed `.adonisjs/`: it cannot remake the route list.
- The app folder belongs to root, so the running app can only write to the attachments folder and `/tmp`. Production never generates `database/schema.ts`.
- `GET /health` is a server middleware (`health_middleware.ts`), not a route, so that it sets no cookie and saves no session. Keep PostgreSQL and Redis out of it.
- To try an image, run it with `--network meowth_default` against a test database and a Redis prefix of its own.

## Logs

- Logs are structured (pino): JSON lines on stdout in production, the same fields printed for people elsewhere. Pass details as an object, not inside the message: `logger.error({ err, limitCheckId }, 'Could not check limits')`.
- Every line logged while a request is handled has its `request_id`, from `ctx.logger` and from the shared `logger` service alike (`mixin` in `config/logger.ts`, which needs `useAsyncLocalStorage`). The response carries it as `X-Request-Id`. An id that arrives in that header is kept.
- `start/logging.ts` logs finished requests (`info`), and in development also queries (`debug`), for the web server and the worker. Outside development the URL is logged without its query string, which can hold search text. A new column or table with secrets must be added to `SECRET` in `app/services/query_log.ts`.
