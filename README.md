# Reservas: plataforma multi-tenant para restaurantes

[![CI](https://github.com/Johan2418/MVP---Manejo-de-Restaurantes/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Johan2418/MVP---Manejo-de-Restaurantes/actions/workflows/ci.yml)

MVP que reúne en una sola agenda las reservas que llegan por la web, SMS y
WhatsApp. Cada organización ve solo sus propios datos.

**Stack:** NestJS · Next.js · PostgreSQL · Prisma · Redis · BullMQ · Twilio

![Agenda del día con reservas confirmadas y solicitadas](docs/images/agenda.png)

| Página pública de reservas | Conversaciones por SMS y WhatsApp |
|---|---|
| ![Elección de fecha, hora y datos de contacto](docs/images/reserva-publica.png) | ![Conversación de WhatsApp con una clienta](docs/images/conversaciones.png) |

_Capturas con datos de ejemplo._

## Decisiones técnicas

- **Sin doble reserva, aunque dos solicitudes lleguen a la vez.** PostgreSQL
  rechaza las reservas activas que se superponen en la misma mesa, con una
  restricción `EXCLUDE`. Lo cubre una
  [prueba de concurrencia](apps/api/test/reservation-concurrency.e2e-spec.ts).
- **Reintentos seguros en la página pública.** Cada intento lleva una clave de
  idempotencia: repetir el mismo envío no crea otra reserva.
  [Pruebas](apps/api/test/public-booking.e2e-spec.ts).
- **Aislamiento entre organizaciones.** La API compara la organización y el rol
  de la sesión con los de cada ruta.
  [Pruebas](apps/api/test/auth-tenant-isolation.e2e-spec.ts).
- **Sesiones en el servidor.** La cookie es `HttpOnly`, y las escrituras que
  llegan desde otro sitio se rechazan.
  [Pruebas](apps/api/test/auth-session.e2e-spec.ts).
- **Recordatorios que no se pierden.** Cada cambio de una reserva guarda en la
  misma transacción la tarea de actualizar su recordatorio (patrón outbox), y un
  worker la procesa con reintentos.
- **Webhooks y credenciales protegidos.** Se verifica la firma de Twilio, y las
  credenciales de las integraciones se guardan cifradas con AES-256-GCM.

## Estado (2026-08)

| | |
|---|---|
| ✅ Funciona | Reservas con prevención de doble booking a nivel de base de datos, agenda día/semana, panel con sesión, página pública de reservas, SMS/WhatsApp entrante y saliente, chatbot de reserva en español, recordatorios automáticos con confirmación por respuesta, espejo a Google Calendar, CRM propio y analítica |
| ❌ No funciona | **El canal de voz**: las rutas de llamada devuelven 404 y el agente de voz con IA no está conectado. Tampoco hay email, HubSpot ni sincronización de entrada de calendario |

El detalle verificado contra el código está en
[PLAN.md § Estado real](PLAN.md#estado-real-2026-08). Las secciones 1 y 2 de
`PLAN.md` describen la visión y el stack objetivo, no lo ya construido.

## Requisitos

- Node.js 22 (la versión que usa el CI)
- Docker, para PostgreSQL y Redis

## Puesta en marcha

1. Instalar las dependencias y crear la configuración local:

   ```bash
   npm install
   cp .env.example apps/api/.env
   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   ```

   Copiar el valor que imprime el último comando en `CREDENTIAL_ENCRYPTION_KEY`,
   dentro de `apps/api/.env`. Sin esa clave la API no arranca.

2. Levantar PostgreSQL (puerto 5433) y Redis (6379), y preparar la base:

   ```bash
   npm run db:up
   npm run prisma:deploy --workspace api
   npm run db:generate
   ```

3. Iniciar la API y la web, cada una en su terminal:

   ```bash
   npm run dev:api   # http://localhost:3001/api
   npm run dev:web   # http://localhost:3000
   ```

4. Abrir <http://localhost:3000/registro> y crear la organización.

Twilio y Google Calendar son opcionales y requieren credenciales propias. Los
recordatorios necesitan además el proceso `worker`: ver [Despliegue](#despliegue).

## Scripts principales

| Script | Descripción |
|---|---|
| `npm run dev:api` / `dev:web` | Servidores de desarrollo |
| `npm run build` | Build de todos los workspaces |
| `npm run typecheck` | Typecheck de todos los workspaces |
| `npm run db:up` / `db:down` | Levantar la infraestructura Docker / pararla **y borrar sus datos** |
| `npm run db:migrate` | Nueva migración Prisma (dev) |
| `npm run db:seed` | Datos demo (tenant, restaurante, mesas, reservas). No crea ningún usuario |
| `npm run db:studio` | Prisma Studio (navegador de datos) |
| `npm run db:deploy` | Aplica migraciones versionadas (producción; requiere `DATABASE_URL` en el entorno) |

## API

Todas las rutas de negocio están aisladas por tenant
(`/api/tenants/:tenantId/...`) y exigen sesión: `SessionGuard` resuelve la
cookie y `TenantRoleGuard` compara el tenant del principal con el `:tenantId`
de la URL. No exigen sesión `/api/public/...`, el registro, el login y el logout,
`/api/health...` ni el webhook de Twilio (verifica la firma).

| Endpoint | Descripción |
|---|---|
| `GET /api/tenants` | Organización activa (se crean con `POST /api/auth/register`) |
| `GET/POST/PATCH/DELETE /api/tenants/:tenantId/restaurants[/:id]` | CRUD restaurantes |
| `GET/POST/PATCH/DELETE .../restaurants/:restaurantId/tables[/:tableId]` | CRUD mesas |
| `GET/POST/PATCH .../tenants/:tenantId/guests[/:guestId]` | Comensales (búsqueda `?q=`) |
| `GET .../restaurants/:restaurantId/guests` + `GET .../guests/:guestId` | CRM propio: comensales del restaurante y perfil completo (historial) |
| `GET/POST/PATCH .../restaurants/:restaurantId/reservations[/:id]` | Reservas del día (`?date=YYYY-MM-DD`) y CRUD |
| `POST .../reservations/:id/transition` | Cambio de estado (solicitada→confirmada→completada/cancelada/no-show) |
| `GET/PATCH .../restaurants/:restaurantId/reservation-policy` | Reglas de reserva y horarios (PATCH solo ADMIN) |
| `GET .../availability?date=&partySize=&duration=` | Franjas libres por mesa |
| `GET/POST .../restaurants/:restaurantId/conversations[/:id/...]` | Hilos de conversación, mensajes, marcar leído, responder |
| `POST /api/channels/twilio/messages` | Webhook Twilio: SMS/WhatsApp entrante → conversación + evento `guest.replied` |
| `GET/POST .../integrations` | Integraciones del restaurante (listar, sync manual) |
| `POST .../integrations/google/connect` + `GET /api/integrations/google/callback` | OAuth de Google Calendar (conectar calendario) |
| `POST .../integrations/google/disconnect` | Desconectar Google Calendar |
| `GET .../analytics/overview?days=14` | Analítica: previsión de ocupación + informe de canales |
| `POST /api/tenants/:tenantId/outbox/dlq/:eventId/replay` | Reprocesar un evento de la DLQ |
| `POST /api/auth/register` · `/login` · `/logout` · `/tenant` | Alta, sesión y cambio de organización |
| `GET /api/auth/me` | Identidad de la sesión actual (401 si no hay) |
| `GET /api/public/restaurants/:slug` + `/availability` | Página pública: perfil y franjas libres |
| `POST /api/public/restaurants/:slug/reservations` | Reserva pública (requiere cabecera `Idempotency-Key`) |
| `GET /api/health` · `/api/health/worker` | Estado de PostgreSQL, Redis, DLQ y latido del worker |

Comportamiento clave: las reservas activas (solicitada/confirmada) bloquean su mesa;
intentar asignar una mesa ocupada devuelve **409** con el detalle del conflicto.

## Canales (Fase 2)

El webhook de mensajería de Twilio convierte cada interacción en una
`Conversation` + `Message` persistidas y emite el evento de dominio
`guest.replied`. El panel de conversaciones vive en
`/tenants/:tenantId/restaurants/:restaurantId/conversaciones`.

- Cada restaurante tiene un `twilioPhoneNumber` (número Twilio) y un `phone`
  (teléfono real del local).
- Webhook a configurar en Twilio → `POST {API_PUBLIC_URL}/api/channels/twilio/messages`.
  Las rutas de voz **responden 404**: ver "Canal de voz: deshabilitado".
- La firma de cada webhook se verifica contra `API_PUBLIC_URL` + la ruta
  original. Si esa URL no coincide exactamente con la que Twilio invoca, todos
  los webhooks se rechazan como falsificados.
- El envío saliente (responder desde el panel) requiere `TWILIO_ACCOUNT_SID` +
  `TWILIO_AUTH_TOKEN`; sin ellas la respuesta se registra como `FAILED` y el API
  responde 503.
- **Idempotencia**: los webhooks se deduplican por `providerSid` (MessageSid),
  así los reintentos de Twilio no procesan dos veces el mismo mensaje.
- Los eventos `call.received` y `call.ended` existen en el contrato compartido,
  pero solo se emiten desde código de voz hoy inalcanzable.

## Automatización (Fase 3)

- **Recordatorios programados**: al crear/confirmar/reprogramar una reserva se
  programa un recordatorio `reminderHoursBefore` horas antes (por defecto 2,
  configurable por restaurante) en la cola BullMQ `reminders`, con reintentos y
  backoff exponencial.
- **Canal del recordatorio**: `reminderChannel` del restaurante. Con el canal de
  voz deshabilitado, `PHONE` **se degrada a mensaje** — una llamada saliente se
  realizaría igual, pero sus callbacks devuelven 404 y el cliente marcaría "1"
  contra el vacío, con la reserva ya marcada como recordada.
- **Confirmación/cancelación por respuesta del cliente**: "1" confirma
  (`REQUESTED → CONFIRMED`) y "2" cancela, por SMS/WhatsApp. El sistema responde
  automáticamente por el mismo canal.
- **Auto no-show / auto-cancelación**: al final del turno (+30 min) un trabajo
  marca `NO_SHOW` la reserva confirmada que no se presentó o auto-cancela la
  que seguía sin confirmar.
- **Outbox**: cada mutación de reserva escribe su evento en `outbox_events`
  **dentro de la misma transacción** que el cambio, que es lo único que impide
  que el estado y el evento diverjan. Con reintentos, DLQ y endpoint de
  reproceso. El bus en memoria (`DomainEventsService`) no persiste nada.

## Integraciones (Fase 4)

- **Google Calendar — espejo de salida**: las reservas **confirmadas** se
  reflejan como eventos en el calendario del restaurante (upsert por
  `reservationId` en `extendedProperties`), y los eventos de reservas
  canceladas o completadas se limpian.
  **No hay sincronización de entrada**: un cambio hecho en Google no vuelve a la
  agenda (`calendar-sync.service.ts` devuelve `pulled: 0` fijo).
- Se sincroniza ante cada evento de reserva (confirmada/reprogramada/cancelada)
  vía BullMQ (cola `calendar-sync`, job deduplicado por restaurante) y con un
  barrido periódico cada 15 minutos (Job Scheduler). Los tokens OAuth se
  renuevan automáticamente y las credenciales se guardan cifradas, nunca
  expuestas por la API.
- El OAuth usa un `state` firmado, de un solo uso y con expiración, y el callback
  exige que el usuario autenticado coincida con quien inició el flujo.
- Conectar desde el panel: `.../integraciones`. Requiere `GOOGLE_CLIENT_ID`,
  `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` registrada en Google Cloud
  Console y `GOOGLE_OAUTH_STATE_SECRET`, con `GOOGLE_CALENDAR_ENABLED=true`.
- **CalDAV: retirado.** El adaptador sigue en el repositorio pero está
  desconectado del módulo, la fábrica lanza 503 para ese proveedor y hay un test
  e2e (`caldav-containment.e2e-spec.ts`) que garantiza que siga así.
- **HubSpot: no implementado.** Existen el valor del enum, las variables de
  entorno y los tipos compartidos; no hay código.
- Los adaptadores viven en `apps/api/src/integrations/calendar/` tras la
  interfaz `CalendarAdapter`, así que Outlook se enchufa implementándola.

## CRM propio (Fase 4)

El adaptador CRM del plan se resuelve hoy con el **CRM propio**: el perfil del
comensal vive en `Guest` (nombre, teléfono, email, notas, preferencias,
`visits`, consentimiento LOPDP) y se consume desde el panel:

- `.../comensales`: listado del restaurante con búsqueda (`?q=`), visitas,
  última reserva y badge de consentimiento.
- Perfil completo: historial de reservas, conversaciones recientes y edición de
  notas/preferencias/consentimiento (PATCH `/api/tenants/:tenantId/guests/:id`).
- El contrato `CrmAdapter` (`apps/api/src/crm/crm.adapter.ts`) deja la puerta
  abierta a HubSpot/Zoho: el token `CRM_ADAPTER` se resuelve hoy a
  `GuestsService` (el CRM propio); una implementación nueva basta para
  cambiar de proveedor sin tocar el panel.

## Analítica (Fase 5)

- **Previsión de ocupación**: comensales reservados por día (próximos 14 días)
  frente a la capacidad total de mesas, en `.../analitica`.
- **Informe de canales**: reservas por canal de origen (últimos 30 días) con
  desglose por estado y conversaciones por canal, más tasas de confirmación,
  cancelación y no-show.

## Agentes IA (Fase 5)

**Chatbot WhatsApp/SMS** — bot conversacional en español integrado al webhook de
mensajería: saludos, horarios de apertura, y un flujo de reserva guiado
(comensales → fecha → hora → nombre) que crea la reserva como `REQUESTED` en el
canal de origen. El estado del flujo vive en `Conversation.metadata`, así que
sobrevive reinicios. Las respuestas "1"/"2"/confirmar/cancelar siguen
gestionando la confirmación de reservas existentes.

**Agente de voz con IA — escrito pero NO conectado.**
`apps/api/src/channels/voice-ai.service.ts` implementa el puente completo entre
Twilio Media Streams y la Realtime API de OpenAI (g711_ulaw a 8 kHz, con el
prompt construido a partir de los horarios reales del restaurante), pero su
`attach(server)` **nunca se invoca** en `main.ts`: el WebSocket
`/api/channels/twilio/voice/ai-stream` no existe en tiempo de ejecución. Definir
`OPENAI_API_KEY` no lo habilita.

## Canal de voz: deshabilitado

Las cuatro rutas `POST /api/channels/twilio/voice*` **responden 404 a
propósito**. La lógica de servicio (`handleInboundCall`, `recordVoiceMenu`,
`handleReminderMenu`, `handleCallStatus`) está escrita y sin usar.

El interruptor único es `TWILIO_VOICE_ENABLED` en
`apps/api/src/channels/voice-availability.ts`. Mientras sea `false`, la selección
de canal de recordatorio **degrada `PHONE` a mensaje**: una llamada saliente se
realizaría igual, pero sus callbacks devuelven 404, así que el cliente marcaría
"1" para confirmar sin que nada lo escuche — con la reserva ya marcada como
recordada.

Reactivarlo es sobre todo cablear: volver a exponer las rutas del controlador,
invocar `attach(server)` en el arranque y poner el interruptor en `true`.

## Asignación de mesas (Fase 1)

- Al **crear** una reserva se le asigna la mesa más pequeña que quepa al grupo y
  esté libre en su horario, con la fila bloqueada (`SELECT … FOR UPDATE`).
- Ante conflicto, la respuesta trae **franjas alternativas** en vez de un error.
- Un constraint `EXCLUDE USING gist` en PostgreSQL hace el doble booking
  imposible a nivel de base de datos, no solo de aplicación.
- **Una mesa por reserva**: no se combinan mesas para grupos grandes, y no hay
  barrido de recolocación ni endpoint de auto-asignación.

## Agenda (Fase 1)

- Vista **día** (lista de reservas ordenada por hora) y vista **semana**
  (rejilla lunes a domingo) con el conmutador en la cabecera.
- Panel de detalle con las transiciones de estado (confirmar, completar,
  cancelar).
- No hay drag & drop: reprogramar se hace desde el formulario.

## Estructura

```
apps/
  api/          # NestJS — módulos: prisma, health, domain-events, restaurants,
                #   tables, guests (CRM propio), reservations, channels, reminders,
                #   integrations (Google Calendar), analytics, outbox, audit, auth
  web/          # Next.js — login, agenda, conversaciones, comensales, analítica,
                #   integraciones y página pública de reservas (/r/:slug)
packages/
  shared/       # @reservas/shared — tipos de dominio, etiquetas UI y contrato de eventos
docs/runbooks/  # Procedimientos operativos (despliegue, migración de exclusión)
docker-compose.yml
PLAN.md         # Plan, estado real verificado y decisiones
```

## Despliegue

Son **tres procesos** desde este repositorio: `web`, `api` y `worker`. El
worker es quien corre los recordatorios y la sincronización de calendario — sin
él las reservas se crean pero ningún recordatorio sale nunca.

Procedimiento completo, variables por servicio, orden de despliegue y
healthchecks: [docs/runbooks/deployment.md](docs/runbooks/deployment.md).

## Notas de entorno

Las variables se validan al arrancar en `apps/api/src/config/env.validation.ts`:
si falta una obligatoria o una opcional tiene un valor inválido, la API no
levanta. `.env.example` es la lista completa y autoritativa.

- PostgreSQL de Docker usa el puerto **5433** (el 5432 suele estar ocupado por un
  PostgreSQL local). Ajusta `apps/api/.env` si lo necesitas.
- `PUBLIC_APP_URL` y `API_PUBLIC_URL`: URLs públicas del frontend y de la API.
  En producción ambas deben ser HTTPS. `API_PUBLIC_URL` es la que usa la
  verificación de firma de los webhooks de Twilio, así que en desarrollo con
  Twilio real hace falta un túnel tipo ngrok. `PUBLIC_APP_URL` es adonde vuelve
  el usuario tras conectar Google Calendar.
- `GOOGLE_REDIRECT_URI`: callback OAuth registrado en Google, obligatorio con
  `GOOGLE_CALENDAR_ENABLED=true`.
- `CORS_ORIGINS`: orígenes del frontend separados por coma.
- `SESSION_COOKIE_SAMESITE` (`lax` por defecto): la cookie de sesión siempre se
  emite con `HttpOnly` y `Secure`. `lax` alcanza mientras web y API compartan
  site — `localhost:3000` y `localhost:3001` lo hacen, porque el puerto no
  cuenta. **Al desplegarlos en dominios distintos hay que poner `none`**, o el
  navegador dejará de enviar la cookie y el panel no podrá autenticarse.
- `SESSION_COOKIE_DOMAIN` (opcional): host desnudo, sin esquema ni puerto, para
  compartir la cookie entre subdominios (`app.example.com` y `api.example.com`
  → `example.com`).
- `NEXT_PUBLIC_API_URL` (workspace `web`, por defecto
  `http://localhost:3001/api`): base de la API que usa el frontend.
- Cada integración se activa con su flag (`TWILIO_ENABLED`,
  `GOOGLE_CALENDAR_ENABLED`, `HUBSPOT_ENABLED`). Con el flag en `true`, sus
  credenciales pasan a ser obligatorias.

## Acceso y páginas

| Ruta (web) | Acceso | Para qué |
|---|---|---|
| `/registro` | Pública | Crea la organización y su primer administrador |
| `/login` | Pública | Inicio de sesión |
| `/` y `/tenants/...` | Requiere sesión | Panel de gestión |
| `/r/:slug` | Pública | Página de reservas del restaurante |

El panel resuelve la sesión contra `GET /api/auth/me` al montar cada página; un
401 redirige a `/login`. Un usuario con varias organizaciones las cambia desde
la cabecera: `POST /api/auth/tenant` emite una sesión nueva y revoca la anterior.

**La página pública no está activa por defecto.** Se publica desde
*Reglas de reserva → Página pública de reservas*, poniendo un identificador
(`bookingSlug`). Mientras no lo tenga, `/r/:slug` y los endpoints
`/api/public/restaurants/:slug` responden 404. Solo un administrador puede
publicarla o despublicarla, y ambas acciones quedan en la traza de auditoría.
