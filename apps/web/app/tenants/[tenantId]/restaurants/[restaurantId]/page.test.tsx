import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import AgendaPage from "./page";

vi.mock("next/navigation", () => ({
  useParams: () => ({ tenantId: "tenant-1", restaurantId: "restaurant-1" }),
}));

const reservation = {
  id: "reservation-1",
  tableId: "table-1",
  startsAt: "2031-08-21T00:30:00.000Z",
  durationMinutes: 90,
  partySize: 2,
  status: "CONFIRMED",
  channel: "INTERNAL",
  customerNotes: null,
  reminderSentAt: null,
  guest: { id: "guest-1", name: "Ana", phone: "+593999999999" },
  table: { id: "table-1", name: "Terraza 1", capacity: 4, zone: "Terraza", isActive: true },
};

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("agenda de reservas", () => {
  test("agrupa instantes UTC en la fecha local del restaurante y usa disponibilidad del servidor", async () => {
    const fetchMock = vi.fn((...args: [RequestInfo | URL, RequestInit?]) => {
      const [input] = args;
      const url = String(input);

      if (url.endsWith("/reservation-policy")) {
        return Promise.resolve(
          jsonResponse({
            timezone: "America/Guayaquil",
            defaultDurationMinutes: 90,
            minimumLeadMinutes: 60,
            maxPartySize: 12,
            reminderHoursBefore: 2,
            openingHours: [],
            canEdit: true,
          }),
        );
      }
      if (url.includes("/availability?")) {
        return Promise.resolve(
          jsonResponse({
            date: "2031-08-20",
            partySize: 2,
            durationMinutes: 90,
            slots: [
              {
                tableId: "table-1",
                tableName: "Terraza 1",
                zone: "Terraza",
                capacity: 4,
                startsAt: "2031-08-21T00:30:00.000Z",
              },
            ],
          }),
        );
      }
      if (url.endsWith("/tables")) {
        return Promise.resolve(jsonResponse([reservation.table]));
      }
      if (url.includes("/reservations?date=")) {
        return Promise.resolve(
          jsonResponse(url.endsWith("date=2031-08-20") ? [reservation] : []),
        );
      }
      return Promise.resolve(jsonResponse({}));
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<AgendaPage />);

    const date = await screen.findByLabelText("Fecha de la agenda");
    fireEvent.change(date, { target: { value: "2031-08-20" } });
    fireEvent.click(screen.getByRole("button", { name: "Semana" }));

    expect(await screen.findByRole("button", { name: "19:30 Ana · 2p · Terraza 1 Confirmada" })).toBeInTheDocument();
    expect(screen.getByText(/mié,? 20/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Auto-asignar" })).not.toBeInTheDocument();
    expect(screen.queryByText("Sin asignar")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Nueva reserva" }));
    expect(await screen.findByRole("option", { name: "19:30" })).toBeInTheDocument();
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "http://localhost:3001/api/tenants/tenant-1/restaurants/restaurant-1/availability?date=2031-08-20&partySize=2",
        expect.objectContaining({ credentials: "include" }),
      ),
    );
  });

  test("requires a phone before posting a server-returned availability slot", async () => {
    const fetchMock = vi.fn((...args: [RequestInfo | URL, RequestInit?]) => {
      const [input] = args;
      const url = String(input);

      if (url.endsWith("/reservation-policy")) {
        return Promise.resolve(
          jsonResponse({
            timezone: "America/Guayaquil",
            defaultDurationMinutes: 90,
            minimumLeadMinutes: 60,
            maxPartySize: 12,
            reminderHoursBefore: 2,
            openingHours: [],
            canEdit: true,
          }),
        );
      }
      if (url.includes("/availability?")) {
        return Promise.resolve(
          jsonResponse({ slots: [{ startsAt: "2031-08-21T00:30:00.000Z" }] }),
        );
      }
      if (url.endsWith("/tables")) return Promise.resolve(jsonResponse([reservation.table]));
      if (url.includes("/reservations?date=")) return Promise.resolve(jsonResponse([]));
      if (url.endsWith("/reservations")) return Promise.resolve(jsonResponse(reservation));
      return Promise.resolve(jsonResponse({}));
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<AgendaPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Nueva reserva" }));
    expect(await screen.findByRole("option", { name: "19:30" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Nombre"), { target: { value: "Ana" } });
    fireEvent.click(screen.getByRole("button", { name: "Crear reserva" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("El teléfono es obligatorio.");
    const createCalls = fetchMock.mock.calls.filter(([url, init]) =>
      String(url).endsWith("/reservations") && init?.method === "POST",
    );
    expect(createCalls).toHaveLength(0);

    const phone = screen.getByLabelText(/Teléfono/);
    expect(phone).toBeRequired();
    fireEvent.change(phone, { target: { value: "+593999999999" } });
    fireEvent.click(screen.getByRole("button", { name: "Crear reserva" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "http://localhost:3001/api/tenants/tenant-1/restaurants/restaurant-1/reservations",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            guestName: "Ana",
            guestPhone: "+593999999999",
            startsAt: "2031-08-21T00:30:00.000Z",
            partySize: 2,
          }),
        }),
      ),
    );
  });
});
