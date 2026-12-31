# Plan — Sistema de Automatización de Reservas para Restaurantes

> Documento vivo: definición del producto, stack tecnológico, arquitectura y roadmap.

> **Cómo leer este documento.** Las secciones 1 a 4 describen la **visión y el
> stack objetivo**: son el destino, no el inventario. Lo que existe hoy,
> verificado contra el código, está en
> [§ 5 — Estado real](#estado-real-2026-08).

## 1. Visión

Sistema integral que gestiona las reservas de un restaurante a través de múltiples canales
(llamadas telefónicas automatizadas, SMS/WhatsApp, formulario web), centraliza la agenda de
reservas, se integra con calendarios (Google Calendar, CalDAV/Outlook) y CRM, y reduce la
carga manual del personal. Arquitectura preparada desde el día 1 para incorporar agentes de
IA en el futuro (voz, chat, reasignación automática de mesas).

## 2. Stack tecnológico recomendado

| Capa | Tecnología | Justificación |
|---|---|---|
| Backend | NestJS (TypeScript) | Estructura modular (reservas, canales, automatizaciones, integraciones), DI, soporte nativo de WebSockets, integración BullMQ, manejo limpio de webhooks |
| Frontend | Next.js + React + Tailwind | Dashboard de agenda (día/semana), panel de conversaciones, configuración |
| Base de datos | PostgreSQL + Prisma ORM | Integridad relacional (mesas, franjas, reservas), JSONB para flexibilidad, Prisma acelera el desarrollo |
| Colas / jobs | Redis + BullMQ | Recordatorios, reintentos, flujos asíncronos de telefonía |
| Tiempo real | WebSockets (Socket.io) | Agenda en vivo en todos los dispositivos |
| Telefonía + mensajería | Twilio (Voz/IVR, SMS, WhatsApp Business API) | Un solo proveedor para los tres canales; soporta Media Streams (audio por WebSocket) para IA de voz futura |
| Calendario | Adaptador (`CalendarAdapter`) | Proveedor intercambiable. Construido: Google Calendar, solo de salida. CalDAV se implementó y luego se retiró |
| CRM | Adaptador (HubSpot / Zoho / CRM propio) | Misma interfaz, integración opcional |
| Infraestructura | Docker Compose (Postgres, Redis, app) | Entorno de desarrollo reproducible; despliegue posterior a Fly.io/Railway/VPS |

### Alternativas consideradas
- **Python (FastAPI):** ecosistema de IA más maduro, pero el sistema es intensivo en I/O y
  tiempo real (webhooks, WebSockets, colas) donde Node sobresale; mantener un solo lenguaje
  reduce la fricción del equipo. La IA futura se cubre con LangChain.js o, si hace falta
  algo muy pesado, un microservicio Python aislado.
- **Vite + React SPA** en vez de Next.js: válido si se quiere máxima simplicidad; Next.js
  añade estructura y rutas útiles a futuro.

## 3. Arquitectura

**Monolito modular** (no microservicios): bounded contexts bien separados en un solo
deployable. Extraer servicios después es posible sin reescritura si los módulos respetan
sus límites.

```
┌────────────────────────────────────────────────────────────┐
│  Clientes                                              UI   │
│  (llamada, SMS/WhatsApp, web)       Dashboard Next.js       │
└───────────────┬──────────────────────────────┬──────────────┘
                │                              │
┌───────────────▼──────────────────────────────▼──────────────┐
│                    NESTJS (monolito modular)                 │
│  ┌────────────┐ ┌────────────┐ ┌────────────┐ ┌───────────┐ │
│  │ Reservas   │ │ Canales    │ │ Automati-  │ │Integra-   │ │
│  │ (núcleo)   │ │ (voz/SMS/  │ │ zaciones   │ │ciones     │ │
│  │            │ │ WhatsApp)  │ │ (jobs)     │ │(Calendar/ │ │
│  └────────────┘ └────────────┘ └────────────┘ │ CRM)      │ │
│              Event Bus (dominio)              └───────────┘ │
└───────────────┬──────────────────────────────┬──────────────┘
                │                              │
      PostgreSQL + Prisma               Redis + BullMQ
                 (esquema Prisma)             (colas, cache, pub/sub)
```

### Principio clave: canales → eventos → (futuro) agentes IA

Todo canal (llamada, SMS, WhatsApp, web) emite **eventos de dominio** a un bus central:

- `reservation.requested`
- `reservation.confirmed` / `reservation.cancelled` / `reservation.rescheduled`
- `guest.replied` (con canal y contenido normalizado)
- `call.received` / `call.ended` (con transcripción/audio si aplica)
- `reservation.reminder.sent`
- `reservation.no_show`

Los agentes de IA del futuro serán **consumidores nuevos del bus** y productores de
acciones a través de los **mismos adaptadores de canal** (enviar SMS, hacer llamada, mover
una mesa). Esto convierte la incorporación de IA en un cambio incremental, no en un
rediseño.

La capa de voz se diseña desde el día 1 con **Twilio Media Streams** (audio en streaming
por WebSocket): es el punto exacto donde se enchufa un agente de voz con IA (p. ej. OpenAI
Realtime) más adelante.

## 4. Modelo de dominio inicial (Fase 1)

- **Restaurant:** datos del establecimiento, franjas de apertura, políticas de reserva
  (anticipación mínima, duración por defecto, tamaño máximo de grupo).
- **Table:** capacidad, zona, combinable.
- **TimeSlot / disponibilidad:** franjas generadas según apertura, duración y mesas libres.
- **Reservation:** estado (solicitada, confirmada, cancelada, reprogramada, no-show,
  completada), canal de origen, datos de contacto, notas, nº de comensales.
- **Guest:** perfil del cliente (teléfono, historial, preferencias, nº de visitas) —
  base para el CRM y para los agentes IA.
- **Channel / Conversation:** hilo de interacción por canal (registro de mensajes/llamadas).

## 5. Roadmap

| Fase | Alcance | Estado |
|---|---|---|
| **0 — Fundación** | Monorepo, NestJS + Next.js, Postgres + Prisma, Redis + BullMQ, Docker Compose, CI | ✅ Completa |
| **1 — Núcleo de reservas** | Modelo de dominio, CRUD de reservas, agenda día/semana, detección de conflictos, estados y transiciones | ✅ Completa |
| **2 — Canales** | SMS/WhatsApp bidireccional, webhooks → eventos de dominio, panel de conversaciones | 🟡 Parcial — mensajería sí, **voz no** |
| **3 — Automatización** | Recordatorios programados, confirmación por respuesta, no-shows, idempotencia y reintentos | ✅ Completa (por mensajería) |
| **4 — Integraciones** | Google Calendar, CRM propio | 🟡 Parcial — espejo **solo de salida**; CalDAV retirado; HubSpot no implementado |
| **5 — IA y analítica** | Analítica, chatbot de mensajería, agente de voz | 🟡 Parcial — analítica y chatbot sí, **agente de voz no conectado** |
| **6 — Acceso y publicación** | Login web, guardia de sesión, página pública de reservas, despliegue | ✅ Completa |

### Estado real (2026-08)

Verificado contra el código, no contra el plan.

**✅ Funciona de punta a punta**

- **Fundación**: monorepo (NestJS + Next.js + `@reservas/shared`), Prisma/PostgreSQL,
  Redis/BullMQ, Docker Compose, CI con lint, typecheck, unitarios, e2e y build.
- **Núcleo de reservas**: modelo multi-tenant (`Tenant` → `Restaurant` →
  `Table`/`OpeningHour`/`Guest`/`Reservation`). Toda mutación pasa por un único
  `ReservationApplicationService`, transaccional, con `SELECT … FOR UPDATE` y
  auditoría + outbox en la misma transacción. **El doble booking es imposible a
  nivel de base de datos** gracias a un constraint `EXCLUDE USING gist` sobre
  `(tableId, rango temporal)`. Al crear se asigna la mesa más pequeña que quepa
  al grupo; ante conflicto la respuesta trae franjas alternativas.
- **Política de reservas**: zona horaria real por restaurante, horarios de
  apertura, tiempo mínimo de antelación, tamaño máximo de grupo.
- **Canales de mensajería**: webhook Twilio de SMS/WhatsApp entrante →
  `Conversation`/`Message` con idempotencia por `providerSid`, respuestas
  "1"/"2" que confirman o cancelan, panel de conversaciones con respuesta
  saliente, y chatbot en español con flujo de reserva guiado.
- **Automatización**: recordatorios BullMQ con `reminderHoursBefore` por
  restaurante, auto no-show y auto-cancelación al final del turno, outbox con
  reintentos, backoff, DLQ y endpoint de reproceso.
- **Google Calendar**: OAuth con estado firmado de un solo uso, credenciales
  cifradas en reposo, y espejo de reservas confirmadas.
- **CRM propio**: perfil del comensal en `Guest` (preferencias, notas, visitas,
  consentimiento LOPDP) tras el contrato `CrmAdapter`.
- **Analítica**: previsión de ocupación e informe de canales, en la zona horaria
  del restaurante.
- **Acceso**: registro, login, guardia de sesión en el panel, cambio de
  organización con rotación de sesión, y página pública de reservas en `/r/:slug`
  con idempotencia y limitación de tasa.

**❌ No implementado — y el plan anterior lo daba por hecho**

| Lo que decía | La realidad |
|---|---|
| IVR de voz y recordatorios por llamada | Las cuatro rutas `/channels/twilio/voice*` **devuelven 404 a propósito**. La lógica de servicio existe pero está desconectada. Interruptor único: `apps/api/src/channels/voice-availability.ts` |
| Agente de voz con OpenAI Realtime | `voice-ai.service.ts` está completo (256 líneas) pero su `attach(server)` **nunca se invoca** en `main.ts`: el WebSocket no existe en tiempo de ejecución |
| Drag & drop en la agenda | No existe. La vista día es una lista ordenada por hora |
| Botón "Auto-asignar" y `POST .../auto-assign` | No existen. Hay un test que verifica que el botón **no** esté |
| CalDAV | Retirado. El adaptador está desconectado y hay un e2e que garantiza que siga así |
| Google Calendar "2-way sync" | Solo de salida. `calendar-sync.service.ts` tiene `pulled: 0` fijo |
| HubSpot | Solo el enum, las variables de entorno y los tipos. Cero código |
| Canal de email | No existe ninguna dependencia ni código de envío |
| Handoff a humano | `ConversationAutomationState.HUMAN_HANDOFF` está en el esquema y en los tipos, sin una sola referencia en código: **el bot no se puede pausar** |

**Limitaciones conocidas del motor**

- Una mesa por reserva: no se combinan mesas para grupos grandes.
- Sin lista de espera ni depósitos.
- Intervalo de franjas fijo en 30 minutos.
- Modelos `ProviderEvent`, `CallSession` y `CallEvent` existen en el esquema sin
  ningún uso.

**Suites en rojo heredadas** (preexistentes, no introducidas por el trabajo
reciente): 1 test unitario de arquitectura y 7 e2e, entre ellos dos de seguridad
del OAuth de Google que **nunca se han ejecutado en verde** porque el arnés de
pruebas fuerza la integración a apagada.

## 6. Consideraciones operativas

- **Costos de Twilio:** minutos de llamada y SMS tienen costo; definir presupuesto y umbrales
  (p. ej. límite de recordatorios por reserva). WhatsApp Business API requiere cuenta
  empresarial en Meta.
- **Twilio en Ecuador:** Twilio ofrece números locales y cobertura de voz en Ecuador (con
  guías de cumplimiento propias). En SMS, los sender IDs numéricos se sobrescriben con
  short/long codes, por lo que la vía confiable para mensajes es WhatsApp Business API o
  long codes.
- **Privacidad (Ecuador):** aplica la Ley Orgánica de Protección de Datos Personales (LOPDP,
  vigente desde 2023). Los datos de clientes (teléfonos, transcripciones de llamadas)
  requieren política de retención y consentimiento explícito; registrar el consentimiento
  en el modelo de Guest.
- **Fiabilidad:** los webhooks de Twilio reintentan; el sistema debe ser idempotente (clave
  de idempotencia por evento) y persistir eventos con patrón *outbox* para no perder
  reservas.
- **Multi-tenant:** si a futuro se vende el sistema a varios restaurantes, incluir `tenantId`
  desde el día 1 en el esquema.

## 7. Decisiones tomadas

- [x] **SaaS multi-tenant** — todo modelo de negocio lleva `tenantId`; el esquema Prisma ya
  incluye `Tenant` y `Restaurant`.
- [x] **País objetivo: Ecuador** — Twilio con cobertura de voz; SMS vía WhatsApp Business /
  long codes; privacidad según LOPDP.
- [x] **Identificadores de código en inglés**, UI en español.

## 8. Decisiones pendientes

- [x] **CRM propio integrado en Guest** — resuelto en Fase 4; HubSpot/Zoho
  quedan como integración opcional detrás del contrato `CrmAdapter`.
- [ ] ¿Pagos en línea para garantizar reservas (depósito/adelanto) en el alcance base?
  (Decisión de producto: implementar con Stripe/PayPal + gravity cuando se defina.)
- [x] **Despliegue inicial: Railway** — tres servicios (`web`, `api`, `worker`)
  desde este repositorio, con job de despliegue en CI tras `verify`.
  Procedimiento en [docs/runbooks/deployment.md](docs/runbooks/deployment.md).
- [ ] ¿Reactivar el canal de voz? La lógica de servicio y el puente con OpenAI
  Realtime ya están escritos; falta volver a cablear las rutas del webhook,
  invocar `attach(server)` en el arranque y poner `TWILIO_VOICE_ENABLED` en
  `true`. Hasta entonces los recordatorios por llamada se degradan a mensaje.
- [ ] ¿Canal de email? Hoy no existe ninguna dependencia de envío; el correo del
  comensal solo se espeja a Google Calendar.
