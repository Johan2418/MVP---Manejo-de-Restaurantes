"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { FormEvent, useEffect, useState } from "react";
import { api } from "../../../../../../lib/api";
import type { ReservationOpeningHour, ReservationPolicy } from "../../../../../../lib/types";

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
