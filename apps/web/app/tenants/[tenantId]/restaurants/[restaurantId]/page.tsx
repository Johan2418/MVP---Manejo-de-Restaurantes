"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { CHANNEL_LABELS, RESERVATION_STATUS_LABELS } from "@reservas/shared";
import { api } from "../../../../../lib/api";
import {
  localDayLabel,
  reservationDateKey,
  reservationTimeLabel,
  restaurantTodayKey,
  shiftDateKey,
  weekDateKeys,
} from "../../../../../lib/restaurant-time";
import type { Reservation, ReservationPolicy, Table } from "../../../../../lib/types";

type Availability = {
  slots: Array<{ startsAt: string }>;
};

const CARD_STYLES: Record<Reservation["status"], string> = {
  REQUESTED: "border-amber-300 bg-amber-50 text-amber-900",
  CONFIRMED: "border-emerald-300 bg-emerald-50 text-emerald-900",
  CANCELLED: "border-gray-300 bg-gray-50 text-gray-500",
  NO_SHOW: "border-gray-400 bg-gray-100 text-gray-600",
  COMPLETED: "border-sky-300 bg-sky-50 text-sky-900",
};

export default function AgendaPage() {
  const { tenantId, restaurantId } = useParams<{ tenantId: string; restaurantId: string }>();
  const base = `/tenants/${tenantId}/restaurants/${restaurantId}`;
  const [policy, setPolicy] = useState<ReservationPolicy | null>(null);
  const [date, setDate] = useState<string | null>(null);
  const [view, setView] = useState<"day" | "week">("day");
  const [tables, setTables] = useState<Table[]>([]);
  const [reservations, setReservations] = useState<Reservation[]>([]);
  const [weekReservations, setWeekReservations] = useState<Reservation[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const week = useMemo(() => (date ? weekDateKeys(date) : []), [date]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const loadedPolicy = await api<ReservationPolicy>(`${base}/reservation-policy`);
      const currentDate = date ?? restaurantTodayKey(loadedPolicy.timezone);
      // Los otros días solo se piden en vista semana, y nunca el día actual:
      // ya viene en su propia petición. En vista día esto ahorra 7 de las 9
      // peticiones que la agenda hacía en cada carga.
      const days =
        view === "week"
          ? weekDateKeys(currentDate).filter((day) => day !== currentDate)
          : [];
      const [loadedTables, dailyReservations, ...weeklyReservations] = await Promise.all([
        api<Table[]>(`${base}/tables`),
        api<Reservation[]>(`${base}/reservations?date=${currentDate}`),
        ...days.map((day) => api<Reservation[]>(`${base}/reservations?date=${day}`)),
      ]);
      setPolicy(loadedPolicy);
      setDate(currentDate);
      setTables(loadedTables);
      setReservations(dailyReservations);
      setWeekReservations(weeklyReservations.flat());
    } catch (reason) {
      setError((reason as Error).message || "No se pudo cargar la agenda.");
    } finally {
      setLoading(false);
    }
  }, [base, date, view]);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) void load();
    });
    return () => { active = false; };
  }, [load]);

  const allReservations = useMemo(
    () => [...reservations, ...weekReservations],
    [reservations, weekReservations],
  );
  const selected = allReservations.find((reservation) => reservation.id === selectedId) ?? null;
  const timezone = policy?.timezone ?? "America/Guayaquil";

  async function transition(reservation: Reservation, status: Reservation["status"]) {
    setError(null);
    try {
      await api(`${base}/reservations/${reservation.id}/transition`, {
        method: "POST",
        body: JSON.stringify({ status }),
      });
      setSelectedId(null);
      await load();
    } catch (reason) {
      setError((reason as Error).message || "No se pudo actualizar la reserva.");
    }
  }

  return (
    <main className="flex w-full flex-1 flex-col gap-5 p-8" aria-busy={loading}>
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Link href={`/tenants/${tenantId}`} className="text-sm text-gray-600 underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-900">← Restaurantes</Link>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">Agenda</h1>
          {policy && <p className="text-sm text-gray-600">Horario del restaurante: {policy.timezone}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex overflow-hidden rounded-md border border-gray-300" aria-label="Vista de agenda">
            {(["day", "week"] as const).map((option) => <button key={option} type="button" onClick={() => setView(option)} aria-pressed={view === option} className={`px-3 py-1.5 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-900 ${view === option ? "bg-gray-900 text-white" : "bg-white text-gray-700 hover:bg-gray-50"}`}>{option === "day" ? "Día" : "Semana"}</button>)}
          </div>
          <button type="button" aria-label={view === "week" ? "Semana anterior" : "Día anterior"} onClick={() => setDate((current) => current && shiftDateKey(current, view === "week" ? -7 : -1))} className="rounded-md border border-gray-300 px-3 py-1.5 text-sm hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-900">←</button>
          <label className="sr-only" htmlFor="agenda-date">Fecha de la agenda</label>
          <input id="agenda-date" type="date" value={date ?? ""} onChange={(event) => setDate(event.target.value)} className="rounded-md border border-gray-300 px-3 py-1.5 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-900" />
          <button type="button" aria-label={view === "week" ? "Semana siguiente" : "Día siguiente"} onClick={() => setDate((current) => current && shiftDateKey(current, view === "week" ? 7 : 1))} className="rounded-md border border-gray-300 px-3 py-1.5 text-sm hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-900">→</button>
          <button type="button" onClick={() => { setError(null); setNotice(null); setShowForm((current) => !current); }} className="rounded-md bg-gray-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-gray-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-900">Nueva reserva</button>
          <Link href={`${base}/settings`} className="rounded-md border border-gray-300 px-4 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-900">Reglas</Link>
          <Link href={`${base}/conversaciones`} className="rounded-md border border-gray-300 px-4 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-900">Conversaciones</Link>
        </div>
      </header>

      {notice && <p role="status" className="rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-900">{notice}</p>}
      {error && <div role="alert" aria-live="assertive" className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800"><span>{error}</span><button type="button" onClick={() => void load()} className="font-medium underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-800">Reintentar</button></div>}

      {showForm && policy && date && <CreateReservationForm base={base} date={date} timezone={timezone} onDone={async () => { setShowForm(false); setNotice("La reserva se creó."); await load(); }} onError={setError} />}

      {loading ? <div className="min-h-80 animate-pulse rounded-lg border border-gray-200 bg-gray-50 p-4 text-sm text-gray-600" role="status" aria-live="polite">Cargando agenda…</div> : tables.length === 0 ? <p className="rounded-lg border border-gray-200 bg-gray-50 p-4 text-sm text-gray-700">Este restaurante no tiene mesas activas.</p> : view === "day" ? <DayView reservations={reservations} timezone={timezone} onSelect={setSelectedId} selectedId={selectedId} /> : <WeekView week={week} reservations={allReservations} timezone={timezone} onSelect={setSelectedId} selectedId={selectedId} />}

      {selected && <section aria-label="Detalle de reserva" className="rounded-lg border border-gray-200 p-4"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="font-medium">{selected.guest?.name ?? "Comensal desconocido"}</p><p className="mt-0.5 text-sm text-gray-700">{reservationTimeLabel(selected.startsAt, timezone)} · {selected.partySize} comensales · {RESERVATION_STATUS_LABELS[selected.status]} · vía {CHANNEL_LABELS[selected.channel] ?? selected.channel}{selected.table ? ` · ${selected.table.name}` : ""}</p></div><div className="flex gap-2">{selected.status === "REQUESTED" && <ActionButton onClick={() => void transition(selected, "CONFIRMED")}>Confirmar</ActionButton>}{selected.status === "CONFIRMED" && <ActionButton onClick={() => void transition(selected, "COMPLETED")}>Completar</ActionButton>}{(selected.status === "REQUESTED" || selected.status === "CONFIRMED") && <ActionButton onClick={() => void transition(selected, "CANCELLED")} tone="danger">Cancelar</ActionButton>}<ActionButton onClick={() => setSelectedId(null)} tone="neutral">Cerrar</ActionButton></div></div></section>}
    </main>
  );
}

function DayView({ reservations, timezone, onSelect, selectedId }: { reservations: Reservation[]; timezone: string; onSelect: (id: string) => void; selectedId: string | null }) {
  const ordered = [...reservations].sort((left, right) => left.startsAt.localeCompare(right.startsAt));
  return <section aria-label="Reservas del día" className="overflow-hidden rounded-lg border border-gray-200"><div className="grid grid-cols-[5rem_minmax(0,1fr)_auto] gap-3 border-b border-gray-200 bg-gray-50 px-3 py-2 text-xs font-medium text-gray-700"><span>Hora</span><span>Reserva</span><span>Estado</span></div><div className="min-h-80 divide-y divide-gray-100">{ordered.length === 0 ? <p className="p-4 text-sm text-gray-600">Sin reservas para esta fecha.</p> : ordered.map((reservation) => <ReservationCard key={reservation.id} reservation={reservation} timezone={timezone} onSelect={onSelect} selectedId={selectedId} compact />)}</div></section>;
}

function WeekView({ week, reservations, timezone, onSelect, selectedId }: { week: string[]; reservations: Reservation[]; timezone: string; onSelect: (id: string) => void; selectedId: string | null }) {
  const today = restaurantTodayKey(timezone);
  return <section aria-label="Reservas de la semana" className="overflow-x-auto rounded-lg border border-gray-200"><div className="grid min-w-max grid-cols-7 divide-x divide-gray-200">{week.map((day) => { const dayReservations = reservations.filter((reservation) => reservationDateKey(reservation.startsAt, timezone) === day).sort((left, right) => left.startsAt.localeCompare(right.startsAt)); const isToday = day === today; return <div key={day} className={`min-w-40 ${isToday ? "bg-emerald-50/40" : ""}`}><div className={`sticky top-0 border-b border-gray-200 px-3 py-2 text-sm font-semibold capitalize ${isToday ? "bg-emerald-100/70 text-emerald-900" : "bg-gray-50"}`}>{localDayLabel(day)}</div><div className="flex min-h-80 flex-col gap-1.5 p-2">{dayReservations.length === 0 ? <p className="text-xs text-gray-500">Sin reservas</p> : dayReservations.map((reservation) => <ReservationCard key={reservation.id} reservation={reservation} timezone={timezone} onSelect={onSelect} selectedId={selectedId} />)}</div></div>; })}</div></section>;
}

function ReservationCard({ reservation, timezone, onSelect, selectedId, compact = false }: { reservation: Reservation; timezone: string; onSelect: (id: string) => void; selectedId: string | null; compact?: boolean }) {
  return <button type="button" onClick={() => onSelect(reservation.id)} className={`${compact ? "grid w-full grid-cols-[5rem_minmax(0,1fr)_auto] items-center gap-3 px-3 py-2" : "flex flex-col gap-0.5 rounded border px-2 py-1.5 text-xs"} text-left ${CARD_STYLES[reservation.status]} ${selectedId === reservation.id ? "ring-2 ring-gray-800" : ""} focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-900`}><span className="font-medium">{reservationTimeLabel(reservation.startsAt, timezone)}</span>{" "}<span className="min-w-0 truncate">{reservation.guest?.name ?? "Comensal desconocido"} · {reservation.partySize}p{reservation.table ? ` · ${reservation.table.name}` : ""}</span>{" "}<span className="text-xs">{RESERVATION_STATUS_LABELS[reservation.status]}</span></button>;
}

function ActionButton({ children, onClick, tone = "primary" }: { children: string; onClick: () => void; tone?: "primary" | "neutral" | "danger" }) {
  const styles = tone === "primary" ? "bg-emerald-700 text-white hover:bg-emerald-600" : tone === "danger" ? "border border-red-300 text-red-800 hover:bg-red-50" : "border border-gray-300 text-gray-700 hover:bg-gray-50";
  return <button type="button" onClick={onClick} className={`rounded-md px-3 py-1.5 text-sm font-medium ${styles} focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-900`}>{children}</button>;
}

function CreateReservationForm({ base, date, timezone, onDone, onError }: { base: string; date: string; timezone: string; onDone: () => Promise<void>; onError: (message: string) => void }) {
  const [guestName, setGuestName] = useState("");
  const [guestPhone, setGuestPhone] = useState("");
  const [partySize, setPartySize] = useState("2");
  const [availability, setAvailability] = useState<Availability | null>(null);
  const [startsAt, setStartsAt] = useState("");
  const [loadingAvailability, setLoadingAvailability] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const parsedPartySize = Number(partySize);
    if (!Number.isInteger(parsedPartySize) || parsedPartySize < 1) return;
    setLoadingAvailability(true);
    api<Availability>(`${base}/availability?date=${date}&partySize=${parsedPartySize}`).then((result) => { if (!cancelled) { setAvailability(result); setStartsAt((current) => result.slots.some((slot) => slot.startsAt === current) ? current : result.slots[0]?.startsAt ?? ""); } }).catch((reason) => !cancelled && onError((reason as Error).message || "No se pudo consultar la disponibilidad.")).finally(() => !cancelled && setLoadingAvailability(false));
    return () => { cancelled = true; };
  }, [base, date, onError, partySize]);

  const validPartySize = Number.isInteger(Number(partySize)) && Number(partySize) > 0;
  const slots = useMemo(() => validPartySize ? Array.from(new Map((availability?.slots ?? []).map((slot) => [slot.startsAt, slot])).values()) : [], [availability, validPartySize]);
  async function submit(event: FormEvent) { event.preventDefault(); if (!startsAt) return; if (!guestPhone.trim()) { onError("El teléfono es obligatorio."); return; } setSubmitting(true); onError(""); try { await api(`${base}/reservations`, { method: "POST", body: JSON.stringify({ guestName, guestPhone: guestPhone.trim(), startsAt, partySize: Number(partySize) }) }); await onDone(); } catch (reason) { onError((reason as Error).message || "No se pudo crear la reserva."); } finally { setSubmitting(false); } }

  return <form noValidate onSubmit={(event) => void submit(event)} className="grid gap-3 rounded-lg border border-gray-200 bg-gray-50 p-4 sm:grid-cols-2 lg:grid-cols-4"><label className="flex flex-col gap-1 text-xs font-medium text-gray-700">Nombre<input required value={guestName} onChange={(event) => setGuestName(event.target.value)} className="rounded-md border border-gray-300 px-2 py-1.5 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-900" /></label><label className="flex flex-col gap-1 text-xs font-medium text-gray-700">Teléfono <span className="text-red-700">(obligatorio)</span><input required aria-required="true" value={guestPhone} onChange={(event) => setGuestPhone(event.target.value)} className="rounded-md border border-gray-300 px-2 py-1.5 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-900" /></label><label className="flex flex-col gap-1 text-xs font-medium text-gray-700">Comensales<input required min="1" inputMode="numeric" type="number" value={partySize} onChange={(event) => setPartySize(event.target.value)} className="rounded-md border border-gray-300 px-2 py-1.5 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-900" /></label><label className="flex flex-col gap-1 text-xs font-medium text-gray-700">Hora disponible<select required disabled={!validPartySize || loadingAvailability || slots.length === 0} value={startsAt} onChange={(event) => setStartsAt(event.target.value)} className="rounded-md border border-gray-300 px-2 py-1.5 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-900"><option value="">{loadingAvailability ? "Buscando disponibilidad…" : slots.length === 0 ? "No hay horarios disponibles" : "Elige un horario"}</option>{slots.map((slot) => <option key={slot.startsAt} value={slot.startsAt}>{reservationTimeLabel(slot.startsAt, timezone)}</option>)}</select></label><p className="text-xs text-gray-600 sm:col-span-2 lg:col-span-3">Los horarios y la mesa se determinan con la disponibilidad actual del restaurante.</p><button type="submit" disabled={!validPartySize || submitting || loadingAvailability || !startsAt} className="rounded-md bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-700 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-900">{submitting ? "Creando…" : "Crear reserva"}</button></form>;
}
