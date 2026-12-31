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
  la firma de los webhooks de Twilio.
- Con `GOOGLE_CALENDAR_ENABLED=true`, `GOOGLE_REDIRECT_URI` debe ser el callback
  registrado en Google. No se deduce de `API_PUBLIC_URL`: si cambia el dominio,
  hay que actualizar ambas.
- `CORS_ORIGINS` debe incluir el origen del frontend desplegado.
- **`SESSION_COOKIE_SAMESITE=none` si web y API quedan en dominios distintos.**
  Con `lax` el navegador deja de enviar la cookie entre sites y el panel no
  puede autenticarse. Es el fallo que solo aparece al desplegar: en local
  `localhost:3000` y `localhost:3001` son el mismo site y `lax` funciona.
  La API rechaza con 403 las escrituras con sesión cuyo `Origin` no esté en
  `CORS_ORIGINS`: es lo que impide que otro sitio use la cookie.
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
solo en `push` a `main`. **Sin nada configurado termina en verde sin desplegar**,
para no dejar `main` en rojo en un repositorio todavía sin hosting. Con la
configuración incompleta falla.

Los despliegues corren de a uno, y se omite el de un commit que ya no es el
último de `main`. Al final, el job espera unos minutos a que la API nueva, el
worker y la web respondan.

Secretos de repositorio necesarios:

| Secreto | Para qué |
|---|---|
| `RAILWAY_TOKEN` | Autenticación de la CLI de Railway |
| `PRODUCTION_DATABASE_URL` | Aplicar migraciones antes de publicar la API |

Variables de repositorio necesarias:

| Variable | Para qué |
|---|---|
| `PRODUCTION_API_URL` | URL pública de la API, sin `/api` ni barra final |
| `PRODUCTION_WEB_URL` | URL pública de la web, sin barra final |

Variables de repositorio opcionales, si los servicios en Railway no se llaman
`api`, `worker` y `web`: `RAILWAY_API_SERVICE`, `RAILWAY_WORKER_SERVICE`,
`RAILWAY_WEB_SERVICE`.

El job usa el entorno `production` de GitHub: ahí se añade una regla de
aprobación manual si se quiere una puerta antes de cada despliegue.

## Si un despliegue falla

El job se detiene en el primer error y no deshace lo anterior. El paso que
falló indica qué quedó publicado:

| Falló | Estado | Qué hacer |
|---|---|---|
| Comprobar migración de exclusión | Nada cambió | Seguir [reservation-exclusion-deploy.md](reservation-exclusion-deploy.md) completo antes de reabrir las reservas. Si el error es por el esquema, corregir `PRODUCTION_DATABASE_URL`: solo se admite `public` |
| Aplicar migraciones | Código anterior; el esquema puede haber avanzado en parte | Ver "Migración fallida" |
| Desplegar API, worker o web | Esquema nuevo y servicios en versiones distintas | Corregir y relanzar el job: repetirlo es seguro. Si `main` avanzó, relanzar el del último commit: el viejo se omite |
| Comprobar servicios | Todo publicado, pero algo no responde | Revisar los logs en Railway y `GET /api/health`. Si hay eventos en la DLQ, reprocesarlos |

**Volver atrás.** En Railway, volver a publicar el despliegue anterior de los
tres servicios. Las migraciones no se revierten, así que antes hay que comprobar
que el código anterior funcione con el esquema nuevo. Si una migración eliminó o
renombró algo que ese código usa, corregir hacia adelante con un commit nuevo.

**Migración fallida.** Prisma la registra como fallida y bloquea las siguientes:

1. Ver cuál fue con `npx prisma migrate status --schema apps/api/prisma/schema.prisma`.
2. Comprobar en la base si dejó cambios a medias y corregir la causa.
3. Si no dejó cambios, marcarla con
   `npx prisma migrate resolve --rolled-back <migración> --schema apps/api/prisma/schema.prisma`
   y relanzar el job. Nunca usar `--applied` sin haber verificado el esquema.

El job no distingue un worker o una web nuevos de los anteriores que sigan
vivos: después de cambiarlos, confirmar su versión en Railway.

Si dos commits llegan casi juntos, GitHub puede cancelar el despliegue pendiente
del más nuevo. En ese caso, relanzar el job del último commit de `main`.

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
[reservation-exclusion-deploy.md](reservation-exclusion-deploy.md). En una base
con datos **no** se ejecuta desde el job de CI: si está pendiente, el job se
detiene. En una base vacía se aplica junto con las demás, sin backfill.
