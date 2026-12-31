"use client";

import { useParams } from "next/navigation";
import { FormEvent, useEffect, useMemo, useState } from "react";
import { ApiError, api } from "@/lib/api";
import type {
  PublicAvailability,
  PublicReservation,
  PublicRestaurant,
  PublicSlot,
} from "@/lib/types";

/** Fecha de hoy en la zona horaria del restaurante, como YYYY-MM-DD. */
function todayIn(timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/** Hora local del restaurante para una franja ISO. */
function formatSlot(startsAt: string, timezone: string): string {
  // hour12 explícito: es-EC formatea en 12 horas por defecto y una carta de
  // horarios de restaurante se lee mucho mejor en 24.
  return new Intl.DateTimeFormat("es-EC", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(startsAt));
}

/** Día local del restaurante para una franja ISO. */
function formatDay(startsAt: string, timezone: string): string {
  return new Intl.DateTimeFormat("es-EC", {
    timeZone: timezone,
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(new Date(startsAt));
}

/**
 * `startsAtLocal` viaja como YYYY-MM-DDTHH:MM en la zona del restaurante, que
 * es lo que espera el DTO publico. Se deriva de la franja ISO reformateandola
 * en esa zona, nunca en la del navegador del visitante.
 */
function toLocalInput(startsAt: string, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date(startsAt));
  const get = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}

function newIdempotencyKey(): string {
  return `web-${crypto.randomUUID()}`;
}

/** Extrae las alternativas del 409 de "sin disponibilidad". */
function noAvailability(reason: unknown): PublicSlot[] | null {
  if (!(reason instanceof ApiError) || reason.status !== 409) return null;
  const body = reason.body as
    | { error?: string; alternatives?: PublicSlot[] }
    | undefined;
  if (body?.error !== "NO_AVAILABILITY") return null;
  return body.alternatives ?? [];
}

function isKeyReused(reason: unknown): boolean {
  return (
    reason instanceof ApiError &&
    (reason.body as { error?: string } | undefined)?.error ===
      "IDEMPOTENCY_KEY_REUSED"
  );
}

function describe(reason: unknown): string {
  if (reason instanceof ApiError && reason.status === 429) {
    return "Demasiadas solicitudes seguidas. Espera un momento y vuelve a intentarlo.";
  }
  return (reason as Error).message;
}

function SlotList({
  heading,
  slots,
  selected,
  timezone,
  onSelect,
}: {
  heading: string;
  slots: PublicSlot[] | null;
  selected: PublicSlot | null;
  timezone: string;
  onSelect: (slot: PublicSlot) => void;
}) {
  if (slots === null) return null;

  if (slots.length === 0) {
    return (
      <p className="text-sm text-gray-500">
        No quedan horarios para esa fecha. Prueba con otro día.
      </p>
    );
  }

  return (
    <section aria-label={heading} className="flex flex-col gap-2">
      <h2 className="text-sm font-medium text-gray-700">{heading}</h2>
      <div className="flex flex-wrap gap-2">
        {slots.map((slot) => {
          const active = selected?.startsAt === slot.startsAt;
          return (
            <button
              key={slot.startsAt}
              type="button"
              onClick={() => onSelect(slot)}
              aria-pressed={active}
              className={`rounded-md border px-3 py-2 text-sm transition ${
                active
                  ? "border-gray-900 bg-gray-900 text-white"
                  : "border-gray-300 hover:border-gray-500"
              }`}
            >
              {formatSlot(slot.startsAt, timezone)}
            </button>
          );
        })}
      </div>
    </section>
  );
}

export default function PublicBookingPage() {
  const { slug } = useParams<{ slug: string }>();

  const [restaurant, setRestaurant] = useState<PublicRestaurant | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [date, setDate] = useState("");
  const [partySize, setPartySize] = useState(2);
  const [slots, setSlots] = useState<PublicSlot[] | null>(null);
  const [selected, setSelected] = useState<PublicSlot | null>(null);
  const [searching, setSearching] = useState(false);

  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [alternatives, setAlternatives] = useState<PublicSlot[]>([]);
  const [confirmed, setConfirmed] = useState<PublicReservation | null>(null);

  // La clave de idempotencia se genera una sola vez por intento y se reutiliza
  // en los reintentos. Si se regenerara en cada clic, un doble envío crearía
  // dos reservas y la idempotencia del endpoint no serviría de nada.
  const [idempotencyKey, setIdempotencyKey] = useState(newIdempotencyKey);

  useEffect(() => {
    let active = true;

    api<PublicRestaurant>(`/public/restaurants/${slug}`)
      .then((found) => {
        if (!active) return;
        setRestaurant(found);
        setDate(todayIn(found.timezone));
      })
      .catch((reason: unknown) => {
        if (!active) return;
        setLoadError(
          reason instanceof ApiError && reason.status === 404
            ? "Esta página de reservas no existe o no está publicada."
            : describe(reason),
        );
      });

    return () => {
      active = false;
    };
  }, [slug]);

  const timezone = restaurant?.timezone ?? "UTC";
  const partySizes = useMemo(
    () =>
      Array.from({ length: restaurant?.maxPartySize ?? 12 }, (_, i) => i + 1),
    [restaurant?.maxPartySize],
  );

  // Las franjas valen solo para la fecha y el grupo con que se buscaron. Si
  // sobrevivieran al cambio, se reservaría el día anterior sin avisar.
  function clearSlots() {
    setSlots(null);
    setSelected(null);
    setAlternatives([]);
  }

  async function search(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setAlternatives([]);
    setSelected(null);
    setSearching(true);
    try {
      const availability = await api<PublicAvailability>(
        `/public/restaurants/${slug}/availability?date=${date}&partySize=${partySize}`,
      );
      setSlots(availability.slots);
    } catch (reason) {
      setSlots(null);
      setError(describe(reason));
    } finally {
      setSearching(false);
    }
  }

  async function book(event: FormEvent) {
    event.preventDefault();
    if (!selected) return;
    setError(null);
    setAlternatives([]);
    setSubmitting(true);
    try {
      const reservation = await api<PublicReservation>(
        `/public/restaurants/${slug}/reservations`,
        {
          method: "POST",
          headers: { "Idempotency-Key": idempotencyKey },
          body: JSON.stringify({
            name,
            phone,
            email: email || undefined,
            startsAtLocal: toLocalInput(selected.startsAt, timezone),
            partySize,
            durationMinutes: selected.durationMinutes,
          }),
        },
      );
      setConfirmed(reservation);
    } catch (reason) {
      const conflict = noAvailability(reason);
      if (conflict) {
        setAlternatives(conflict);
        setSlots(
          (current) =>
            current?.filter((slot) => slot.startsAt !== selected.startsAt) ??
            null,
        );
        setSelected(null);
        setError(
          conflict.length > 0
            ? "Esa hora se acaba de ocupar. Elige una de las alternativas disponibles."
            : "Esa hora se acaba de ocupar. Elige otro horario o prueba con otro día.",
        );
        // La clave anterior quedó ligada a esos datos: reintentar con la misma
        // y otra franja daría 409 por reutilización, no por falta de mesa.
        setIdempotencyKey(newIdempotencyKey());
      } else if (isKeyReused(reason)) {
        // El intento anterior llegó al servidor aunque su respuesta se perdió, y
        // el cliente cambió algún dato. No se reenvía solo: podría crear una
        // segunda reserva sin que el cliente lo sepa.
        setError(
          "Es posible que tu solicitud anterior ya esté registrada con otros datos. Consulta con el restaurante antes de repetirla. Si quieres enviar esta como una reserva nueva, confirma otra vez.",
        );
        setIdempotencyKey(newIdempotencyKey());
      } else {
        setError(describe(reason));
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (loadError) {
    return (
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col justify-center gap-3 p-8">
        <h1 className="text-2xl font-semibold tracking-tight">Reservas</h1>
        <p
          role="alert"
          className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700"
        >
          {loadError}
        </p>
      </main>
    );
  }

  if (!restaurant) {
    return (
      <main className="flex flex-1 items-center justify-center p-8 text-sm text-gray-500">
        Cargando…
      </main>
    );
  }

  if (confirmed) {
    return (
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col justify-center gap-3 p-8">
        <h1 className="text-2xl font-semibold tracking-tight">
          ¡Reserva solicitada!
        </h1>
        <p className="text-sm text-gray-600">
          {restaurant.name} recibió tu solicitud para {partySize} persona(s). Te
          confirmaremos por mensaje.
        </p>
        {selected && (
          <p className="text-sm text-gray-600">
            <strong>
              {formatDay(selected.startsAt, timezone)},{" "}
              {formatSlot(selected.startsAt, timezone)}
            </strong>
          </p>
        )}
        <p className="text-sm text-gray-500">
          Referencia:{" "}
          <span className="font-mono">{confirmed.reservationId}</span>
        </p>
      </main>
    );
  }

  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-6 p-8">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">
          {restaurant.name}
        </h1>
        <p className="mt-1 text-sm text-gray-500">
          Reserva tu mesa en línea. Horario en {restaurant.timezone}.
        </p>
      </header>

      {error && (
        <p
          role="alert"
          className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700"
        >
          {error}
        </p>
      )}

      <form onSubmit={search} className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Fecha</span>
          <input
            type="date"
            required
            value={date}
            min={todayIn(timezone)}
            disabled={searching || submitting}
            onChange={(e) => {
              setDate(e.target.value);
              clearSlots();
            }}
            className="rounded-md border border-gray-300 px-3 py-2 outline-none focus:border-gray-500"
          />
        </label>

        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Personas</span>
          <select
            value={partySize}
            disabled={searching || submitting}
            onChange={(e) => {
              setPartySize(Number(e.target.value));
              clearSlots();
            }}
            className="rounded-md border border-gray-300 px-3 py-2 outline-none focus:border-gray-500"
          >
            {partySizes.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>

        <button
          type="submit"
          disabled={searching}
          className="rounded-md bg-gray-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-gray-700 disabled:opacity-50"
        >
          {searching ? "Buscando…" : "Ver horarios"}
        </button>
      </form>

      <SlotList
        heading={alternatives.length > 0 ? "Otras horas" : "Horarios disponibles"}
        slots={alternatives.length > 0 ? alternatives : slots}
        selected={selected}
        timezone={timezone}
        onSelect={setSelected}
      />

      {selected && (
        <form
          onSubmit={book}
          className="flex flex-col gap-4 border-t border-gray-200 pt-5"
        >
          <p className="text-sm text-gray-600">
            Reservando para el{" "}
            <strong>{formatDay(selected.startsAt, timezone)}</strong> a las{" "}
            <strong>{formatSlot(selected.startsAt, timezone)}</strong>,{" "}
            {partySize} persona(s).
          </p>

          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Nombre</span>
            <input
              required
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="rounded-md border border-gray-300 px-3 py-2 outline-none focus:border-gray-500"
            />
          </label>

          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Teléfono</span>
            <input
              required
              inputMode="tel"
              placeholder="+593999999999"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="rounded-md border border-gray-300 px-3 py-2 outline-none focus:border-gray-500"
            />
          </label>

          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">
              Correo <span className="text-gray-400">(opcional)</span>
            </span>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="rounded-md border border-gray-300 px-3 py-2 outline-none focus:border-gray-500"
            />
          </label>

          <button
            type="submit"
            disabled={submitting}
            className="rounded-md bg-gray-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-gray-700 disabled:opacity-50"
          >
            {submitting ? "Enviando…" : "Confirmar reserva"}
          </button>
        </form>
      )}
    </main>
  );
}
