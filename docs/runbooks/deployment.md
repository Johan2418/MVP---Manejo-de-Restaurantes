# Runbook: despliegue

El sistema son **tres procesos** desde este mismo repositorio, no uno.

| Servicio | Comando de arranque | Qué pasa si falta |
|---|---|---|
| `web` | `npm run start --workspace web` | No hay panel ni página pública de reservas |
| `api` | `npm run start:api --workspace api` | No hay API: nada funciona |
| `worker` | `npm run start:worker --workspace api` | **Las reservas se crean pero ningún recordatorio sale nunca**, y el calendario deja de sincronizarse |

El worker es el error más fácil de cometer: la aplicación parece sana, la agenda
responde, y los recordatorios simplemente no existen. `GET /api/health/worker`
es lo que delata su ausencia.

**Comando de build (los tres servicios):** `npm ci && npm run build`

`prebuild` genera el cliente de Prisma y compila `@reservas/shared` antes de
compilar los workspaces, así que el build es autosuficiente. No hace falta un
paso previo de `prisma generate` en la plataforma.

## Variables de entorno

`.env.example` es la lista autoritativa y `apps/api/src/config/env.validation.ts`
la valida al arrancar: si falta una obligatoria o una opcional trae un valor
inválido, **el proceso no levanta**. Eso es deliberado — es preferible un
despliegue que no arranca a uno que arranca a medias.

`api` y `worker` comparten exactamente la misma configuración: ambos construyen
el mismo `AppModule`.

Lo que hay que revisar antes del primer despliegue:

- `PUBLIC_APP_URL` y `API_PUBLIC_URL` deben ser **HTTPS** en producción, y
  `API_PUBLIC_URL` debe ser la URL pública real: es contra ella que se verifica
  la firma de los webhooks de Twilio y a ella vuelve el callback OAuth de Google.
- `CORS_ORIGINS` debe incluir el origen del frontend desplegado.
- **`SESSION_COOKIE_SAMESITE=none` si web y API quedan en dominios distintos.**
  Con `lax` el navegador deja de enviar la cookie entre sites y el panel no
  puede autenticarse. Es el fallo que solo aparece al desplegar: en local
  `localhost:3000` y `localhost:3001` son el mismo site y `lax` funciona.
- `CREDENTIAL_ENCRYPTION_KEY` es base64 de exactamente 32 bytes:
  `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`.
  Rotarla deja ilegibles las credenciales de integración ya guardadas.
- `SESSION_SECRET` de 32+ caracteres. Cambiarla invalida todas las sesiones
  activas.
- `NEXT_PUBLIC_API_URL` en el servicio `web`. Se hornea en el build del
  frontend, así que cambiarla exige **reconstruir**, no solo reiniciar.

## Orden de despliegue

1. **Migraciones primero**: `npm run db:deploy` (`prisma migrate deploy`), que
   solo aplica migraciones ya versionadas y nunca genera una nueva.
2. **API**, luego **worker**, luego **web**.

El orden importa en una dirección: el código nuevo puede depender de columnas
nuevas, nunca al revés.

## Healthchecks

| Endpoint | Qué comprueba |
|---|---|
| `GET /api/health` | PostgreSQL, Redis y la cola DLQ del outbox |
| `GET /api/health/worker` | Latido del worker en Redis |

`/api/health` se degrada cuando la DLQ no está vacía. No es un fallo de
infraestructura: hay eventos que agotaron sus reintentos. Se inspeccionan y se
reprocesan con `POST /api/tenants/:tenantId/outbox/dlq/:eventId/replay`.

## Despliegue automático

`.github/workflows/ci.yml` tiene un job `deploy` que corre después de `verify`,
solo en `push` a `main`. **Sin los secretos configurados termina en verde sin
desplegar nada**, para no dejar `main` en rojo en un repositorio todavía sin
hosting.

Secretos de repositorio necesarios:

| Secreto | Para qué |
|---|---|
| `RAILWAY_TOKEN` | Autenticación de la CLI de Railway |
| `PRODUCTION_DATABASE_URL` | Aplicar migraciones antes de publicar la API |

Variables de repositorio opcionales, si los servicios en Railway no se llaman
`api`, `worker` y `web`: `RAILWAY_API_SERVICE`, `RAILWAY_WORKER_SERVICE`,
`RAILWAY_WEB_SERVICE`.

El job usa el entorno `production` de GitHub: ahí se añade una regla de
aprobación manual si se quiere una puerta antes de cada despliegue.

## Antes de habilitar Twilio o Google Calendar

Cada integración se activa con su flag (`TWILIO_ENABLED`,
`GOOGLE_CALENDAR_ENABLED`, `HUBSPOT_ENABLED`). Con el flag en `true`, sus
credenciales pasan a ser obligatorias y el proceso no arranca sin ellas.

- **Twilio**: la verificación de firma usa `API_PUBLIC_URL` + la ruta original.
  Si la URL configurada no coincide exactamente con la que Twilio invoca, todos
  los webhooks se rechazan como falsificados. Los webhooks de voz siguen
  respondiendo 404 a propósito (ver `voice-availability.ts`).
- **Google Calendar**: `GOOGLE_REDIRECT_URI` debe estar registrada como redirect
  URI autorizada en Google Cloud Console, y `GOOGLE_OAUTH_STATE_SECRET` necesita
  32+ bytes.

## Migración de exclusión de reservas

El constraint `EXCLUDE` que impide el doble booking tiene su propio
procedimiento, con backfill y ventana de mantenimiento: ver
[reservation-exclusion-deploy.md](reservation-exclusion-deploy.md). **No** se
ejecuta desde el job de CI.
