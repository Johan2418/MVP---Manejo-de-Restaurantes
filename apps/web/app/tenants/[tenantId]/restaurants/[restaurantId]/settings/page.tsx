"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { FormEvent, useEffect, useState } from "react";
import { api } from "../../../../../../lib/api";
import type {
  ReservationOpeningHour,
  ReservationPolicy,
  Restaurant,
} from "../../../../../../lib/types";

const WEEKDAYS = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];

type PolicyDraft = Omit<ReservationPolicy, "canEdit">;

function toDraft(policy: ReservationPolicy): PolicyDraft {
  return {
    timezone: policy.timezone,
    defaultDurationMinutes: policy.defaultDurationMinutes,
    minimumLeadMinutes: policy.minimumLeadMinutes,
    maxPartySize: policy.maxPartySize,
    reminderHoursBefore: policy.reminderHoursBefore,
    openingHours: policy.openingHours.map((openingHour) => ({
      dayOfWeek: openingHour.dayOfWeek,
      openTime: openingHour.openTime,
      closeTime: openingHour.closeTime,
      enabled: openingHour.enabled,
    })),
  };
}

export default function ReservationPolicySettingsPage() {
  const { tenantId, restaurantId } = useParams<{
    tenantId: string;
    restaurantId: string;
  }>();
  const base = `/tenants/${tenantId}/restaurants/${restaurantId}`;
  const [draft, setDraft] = useState<PolicyDraft | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    api<ReservationPolicy>(`${base}/reservation-policy`, { method: "GET" })
      .then((policy) => {
        if (!active) return;
        setDraft(toDraft(policy));
        setCanEdit(policy.canEdit);
      })
      .catch((reason: Error) => {
        if (active) setError(reason.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [base]);

  function updateNumber(field: Exclude<keyof PolicyDraft, "timezone" | "openingHours">, value: string) {
    setDraft((current) => (current ? { ...current, [field]: Number(value) } : current));
  }

  function updateOpeningHour(
    index: number,
    field: keyof ReservationOpeningHour,
    value: ReservationOpeningHour[keyof ReservationOpeningHour],
  ) {
    setDraft((current) => {
      if (!current) return current;
      const openingHours = current.openingHours.map((openingHour, openingIndex) =>
        openingIndex === index ? { ...openingHour, [field]: value } : openingHour,
      );
      return { ...current, openingHours };
    });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || !canEdit) return;

    setSaving(true);
    setError(null);
    setStatus(null);
    try {
      const policy = await api<ReservationPolicy>(`${base}/reservation-policy`, {
        method: "PATCH",
        body: JSON.stringify(draft),
      });
      setDraft(toDraft(policy));
      setCanEdit(policy.canEdit);
      setStatus("Las reglas de reserva se guardaron.");
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="flex w-full flex-1 flex-col gap-5 p-8">
      <header>
        <Link
          href={base}
          className="text-sm text-gray-500 underline-offset-2 hover:underline"
        >
          ← Agenda
        </Link>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">Reglas de reserva</h1>
        <p className="mt-1 max-w-2xl text-sm text-gray-600">
          Define el horario y los límites que usa el restaurante para aceptar reservas.
        </p>
      </header>

      {error && (
        <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}
      {status && (
        <p role="status" className="rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {status}
        </p>
      )}

      <BookingPagePublication base={base} canEdit={canEdit} />

      {loading ? (
        <p className="text-sm text-gray-400">Cargando reglas…</p>
      ) : !draft ? null : (
        <form onSubmit={save} className="max-w-3xl space-y-5">
          {!canEdit && (
            <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              Solo lectura: tu rol no puede modificar estas reglas.
            </p>
          )}

          <section className="rounded-lg border border-gray-200 p-4" aria-labelledby="schedule-heading">
            <h2 id="schedule-heading" className="font-medium">Horario de atención</h2>
            <div className="mt-3 space-y-3">
              {draft.openingHours.length === 0 ? (
                <p className="text-sm text-gray-500">No hay intervalos de atención configurados.</p>
              ) : (
                draft.openingHours.map((openingHour, index) => (
                  <fieldset key={`${openingHour.dayOfWeek}-${index}`} className="grid gap-3 border-t border-gray-100 pt-3 sm:grid-cols-4">
                    <legend className="sr-only">Horario {index + 1}</legend>
                    <label className="text-sm font-medium text-gray-700 sm:col-span-1">
                      Día
                      <select
                        aria-label={`Día del horario ${index + 1}`}
                        value={openingHour.dayOfWeek}
                        disabled={!canEdit || saving}
                        onChange={(event) => updateOpeningHour(index, "dayOfWeek", Number(event.target.value))}
                        className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm disabled:bg-gray-100"
                      >
                        {WEEKDAYS.map((day, dayOfWeek) => <option key={day} value={dayOfWeek}>{day}</option>)}
                      </select>
                    </label>
                    <label className="text-sm font-medium text-gray-700">
                      Apertura
                      <input
                        aria-label={`Apertura del horario ${index + 1}`}
                        type="time"
                        value={openingHour.openTime}
                        disabled={!canEdit || saving}
                        onChange={(event) => updateOpeningHour(index, "openTime", event.target.value)}
                        className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm disabled:bg-gray-100"
                      />
                    </label>
                    <label className="text-sm font-medium text-gray-700">
                      Cierre
                      <input
                        aria-label={`Cierre del horario ${index + 1}`}
                        type="time"
                        value={openingHour.closeTime}
                        disabled={!canEdit || saving}
                        onChange={(event) => updateOpeningHour(index, "closeTime", event.target.value)}
                        className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm disabled:bg-gray-100"
                      />
                    </label>
                    <label className="flex items-end gap-2 pb-2 text-sm text-gray-700">
                      <input
                        type="checkbox"
                        checked={openingHour.enabled}
                        disabled={!canEdit || saving}
                        onChange={(event) => updateOpeningHour(index, "enabled", event.target.checked)}
                      />
                      Habilitado
                    </label>
                  </fieldset>
                ))
              )}
            </div>
          </section>

          <section className="grid gap-4 rounded-lg border border-gray-200 p-4 sm:grid-cols-2" aria-label="Límites de reserva">
            <label className="text-sm font-medium text-gray-700">
              Zona horaria
              <input
                value={draft.timezone}
                disabled={!canEdit || saving}
                onChange={(event) => setDraft({ ...draft, timezone: event.target.value })}
                className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm disabled:bg-gray-100"
              />
            </label>
            <label className="text-sm font-medium text-gray-700">
              Duración predeterminada (minutos)
              <input type="number" value={draft.defaultDurationMinutes} disabled={!canEdit || saving} onChange={(event) => updateNumber("defaultDurationMinutes", event.target.value)} className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm disabled:bg-gray-100" />
            </label>
            <label className="text-sm font-medium text-gray-700">
              Anticipación mínima (minutos)
              <input type="number" value={draft.minimumLeadMinutes} disabled={!canEdit || saving} onChange={(event) => updateNumber("minimumLeadMinutes", event.target.value)} className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm disabled:bg-gray-100" />
            </label>
            <label className="text-sm font-medium text-gray-700">
              Máximo de comensales por reserva
              <input type="number" value={draft.maxPartySize} disabled={!canEdit || saving} onChange={(event) => updateNumber("maxPartySize", event.target.value)} className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm disabled:bg-gray-100" />
            </label>
            <label className="text-sm font-medium text-gray-700 sm:col-span-2">
              Recordatorio antes de la reserva (horas)
              <input type="number" value={draft.reminderHoursBefore} disabled={!canEdit || saving} onChange={(event) => updateNumber("reminderHoursBefore", event.target.value)} className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm disabled:bg-gray-100" />
            </label>
          </section>

          {canEdit && (
            <button type="submit" disabled={saving} className="rounded-md bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-60">
              {saving ? "Guardando cambios…" : "Guardar cambios"}
            </button>
          )}
        </form>
      )}
    </main>
  );
}

/**
 * Publicación de la página pública de reservas.
 *
 * Vive aparte del formulario de reglas porque `bookingSlug` es un campo del
 * restaurante (PATCH .../restaurants/:id), no de la política de reservas, y
 * mezclarlos en un solo submit obligaría a coordinar dos endpoints por guardado.
 */
function BookingPagePublication({
  base,
  canEdit,
}: {
  base: string;
  canEdit: boolean;
}) {
  const [slug, setSlug] = useState("");
  const [published, setPublished] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;

    api<Restaurant>(base)
      .then((restaurant) => {
        if (!active) return;
        setPublished(restaurant.bookingSlug ?? null);
        setSlug(restaurant.bookingSlug ?? "");
        setLoaded(true);
      })
      .catch((reason: Error) => {
        if (active) setError(reason.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [base]);

  async function save(bookingSlug: string | null) {
    setError(null);
    setSaving(true);
    try {
      const updated = await api<Restaurant>(base, {
        method: "PATCH",
        body: JSON.stringify({ bookingSlug }),
      });
      setPublished(updated.bookingSlug ?? null);
      setSlug(updated.bookingSlug ?? "");
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setSaving(false);
    }
  }

  if (loading) return null;

  // Sin el estado real no se ofrece publicar ni se afirma "Sin publicar": la
  // página podría estar abierta al público.
  if (!loaded) {
    return (
      <p
        role="alert"
        className="max-w-3xl rounded-md bg-red-50 px-3 py-2 text-sm text-red-700"
      >
        No se pudo comprobar si la página pública está publicada: {error}
      </p>
    );
  }

  return (
    <section
      className="max-w-3xl rounded-lg border border-gray-200 p-4"
      aria-labelledby="booking-page-heading"
    >
      <h2 id="booking-page-heading" className="font-medium">
        Página pública de reservas
      </h2>
      <p className="mt-1 text-sm text-gray-600">
        Mientras no publiques un identificador, la página pública responde 404 y
        nadie puede reservar sin iniciar sesión.
      </p>

      {error && (
        <p
          role="alert"
          className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700"
        >
          {error}
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-gray-700">Identificador</span>
          <input
            value={slug}
            disabled={!canEdit || saving}
            onChange={(e) => setSlug(e.target.value)}
            placeholder="la-terraza"
            className="rounded-md border border-gray-300 px-3 py-2 text-sm outline-none focus:border-gray-500 disabled:bg-gray-50"
          />
        </label>

        <button
          type="button"
          disabled={!canEdit || saving || slug.trim() === ""}
          onClick={() => void save(slug.trim())}
          className="rounded-md bg-gray-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-gray-700 disabled:opacity-50"
        >
          {published ? "Actualizar" : "Publicar"}
        </button>

        {published && (
          <button
            type="button"
            disabled={!canEdit || saving}
            onClick={() => void save(null)}
            className="rounded-md border border-gray-300 px-4 py-2 text-sm transition hover:border-gray-500 disabled:opacity-50"
          >
            Despublicar
          </button>
        )}
      </div>

      <p className="mt-3 flex flex-wrap items-center gap-2 text-sm">
        {published ? (
          <>
            <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs text-emerald-800">
              Publicada
            </span>
            <a
              href={`/r/${published}`}
              className="font-mono underline"
              target="_blank"
              rel="noreferrer"
            >
              /r/{published}
            </a>
            <button
              type="button"
              onClick={() => void copyLink(published, setCopied)}
              className="rounded-md border border-gray-300 px-2 py-1 text-xs transition hover:border-gray-500"
            >
              {copied ? "Enlace copiado" : "Copiar enlace"}
            </button>
          </>
        ) : (
          <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600">
            Sin publicar
          </span>
        )}
      </p>

      {!canEdit && (
        <p className="mt-2 text-xs text-gray-500">
          Solo un administrador puede publicar o despublicar esta página.
        </p>
      )}
    </section>
  );
}

/**
 * Copia la URL pública absoluta.
 *
 * El origen se lee aquí, en el handler, y no en un efecto: durante el render
 * del servidor `window` no existe, y leerlo en un efecto solo para guardarlo en
 * estado provoca un render extra sin aportar nada.
 */
async function copyLink(
  slug: string,
  setCopied: (value: boolean) => void,
): Promise<void> {
  try {
    await navigator.clipboard.writeText(`${window.location.origin}/r/${slug}`);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  } catch {
    // Sin permiso de portapapeles el enlace sigue visible y es clicable.
  }
}
