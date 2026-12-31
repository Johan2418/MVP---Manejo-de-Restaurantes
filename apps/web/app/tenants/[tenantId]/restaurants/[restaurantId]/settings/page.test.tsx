import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "../../../../../../lib/api";
import SettingsPage from "./page";

vi.mock("next/navigation", () => ({
  useParams: () => ({ tenantId: "tenant-1", restaurantId: "restaurant-1" }),
}));

const policy = {
  timezone: "America/Guayaquil",
  defaultDurationMinutes: 90,
  minimumLeadMinutes: 60,
  maxPartySize: 12,
  reminderHoursBefore: 2,
  openingHours: [
    {
      id: "opening-1",
      dayOfWeek: 1,
      openTime: "12:00",
      closeTime: "15:00",
      enabled: true,
    },
  ],
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const restaurant = {
  id: "restaurant-1",
  name: "La Terraza",
  timezone: "America/Guayaquil",
  bookingSlug: null,
};

/**
 * Mock de fetch enrutado por URL y método.
 *
 * La página hace dos GET independientes al montar (la política de reservas y
 * el restaurante, para el estado de publicación). Encadenar
 * `mockResolvedValueOnce` ataría estos tests al orden en que se resuelvan esas
 * peticiones, que no es una garantía del componente.
 */
function routedFetch(overrides: {
  policyGet?: () => Response;
  policyPatch?: () => Response;
  restaurantGet?: () => Response;
}) {
  return vi.fn((url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (url.endsWith("/reservation-policy")) {
      const handler =
        method === "PATCH" ? overrides.policyPatch : overrides.policyGet;
      if (handler) return Promise.resolve(handler());
    }
    if (overrides.restaurantGet && method === "GET") {
      return Promise.resolve(overrides.restaurantGet());
    }
    return Promise.resolve(jsonResponse(restaurant));
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("reservation policy settings", () => {
  test("includes credentials while preserving object-form caller headers", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    await api("/policy", { headers: { "X-Trace-Id": "trace-1" } });

    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:3001/api/policy",
      expect.objectContaining({ credentials: "include" }),
    );
    const requestHeaders = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect(requestHeaders.get("Content-Type")).toBe("application/json");
    expect(requestHeaders.get("X-Trace-Id")).toBe("trace-1");
  });

  test("preserves Headers-instance caller headers without mutating them", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    const callerHeaders = new Headers({ "X-Trace-Id": "trace-headers" });
    vi.stubGlobal("fetch", fetchMock);

    await api("/policy", { headers: callerHeaders });

    const requestHeaders = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect(requestHeaders.get("Content-Type")).toBe("application/json");
    expect(requestHeaders.get("X-Trace-Id")).toBe("trace-headers");
    expect(callerHeaders.has("Content-Type")).toBe(false);
  });

  test("preserves tuple-array caller headers without mutating them", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    const callerHeaders: [string, string][] = [["X-Trace-Id", "trace-tuples"]];
    vi.stubGlobal("fetch", fetchMock);

    await api("/policy", { headers: callerHeaders });

    const requestHeaders = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect(requestHeaders.get("Content-Type")).toBe("application/json");
    expect(requestHeaders.get("X-Trace-Id")).toBe("trace-tuples");
    expect(callerHeaders).toEqual([["X-Trace-Id", "trace-tuples"]]);
  });

  test("shows STAFF the current policy without save controls", async () => {
    vi.stubGlobal(
      "fetch",
      routedFetch({ policyGet: () => jsonResponse({ ...policy, canEdit: false }) }),
    );

    render(<SettingsPage />);

    expect(await screen.findByRole("heading", { name: "Reglas de reserva" })).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith(
      "http://localhost:3001/api/tenants/tenant-1/restaurants/restaurant-1/reservation-policy",
      expect.objectContaining({ method: "GET", credentials: "include" }),
    );
    expect(screen.getByDisplayValue("America/Guayaquil")).toBeDisabled();
    expect(screen.getByDisplayValue("90")).toBeDisabled();
    expect(screen.getByText("Solo lectura: tu rol no puede modificar estas reglas.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Guardar cambios" })).not.toBeInTheDocument();
  });

  test("lets ADMIN update the complete policy and confirms it in Spanish", async () => {
    const fetchMock = routedFetch({
      policyGet: () => jsonResponse({ ...policy, canEdit: true }),
      policyPatch: () =>
        jsonResponse({ ...policy, defaultDurationMinutes: 75, canEdit: true }),
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<SettingsPage />);

    const duration = await screen.findByLabelText("Duración predeterminada (minutos)");
    fireEvent.change(duration, { target: { value: "75" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar cambios" }));

    expect(screen.getByRole("button", { name: "Guardando cambios…" })).toBeDisabled();
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Las reglas de reserva se guardaron."));
    expect(fetchMock).toHaveBeenLastCalledWith(
      "http://localhost:3001/api/tenants/tenant-1/restaurants/restaurant-1/reservation-policy",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({
          timezone: "America/Guayaquil",
          defaultDurationMinutes: 75,
          minimumLeadMinutes: 60,
          maxPartySize: 12,
          reminderHoursBefore: 2,
          openingHours: [
            { dayOfWeek: 1, openTime: "12:00", closeTime: "15:00", enabled: true },
          ],
        }),
      }),
    );
  });

  test("does not claim the booking page is unpublished when loading fails", async () => {
    vi.stubGlobal(
      "fetch",
      routedFetch({
        policyGet: () => jsonResponse({ ...policy, canEdit: true }),
        restaurantGet: () => jsonResponse({ message: "Boom" }, 500),
      }),
    );

    render(<SettingsPage />);

    expect(await screen.findByRole("alert")).toHaveTextContent(/No se pudo comprobar.*Boom/);
    expect(screen.queryByText("Sin publicar")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Publicar" })).not.toBeInTheDocument();
  });

  test("shows server errors and preserves entered values", async () => {
    const fetchMock = routedFetch({
      policyGet: () => jsonResponse({ ...policy, canEdit: true }),
      policyPatch: () =>
        jsonResponse({ message: "El máximo permitido es 50." }, 400),
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<SettingsPage />);

    const capacity = await screen.findByLabelText("Máximo de comensales por reserva");
    fireEvent.change(capacity, { target: { value: "51" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar cambios" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("El máximo permitido es 50.");
    expect(screen.getByLabelText("Máximo de comensales por reserva")).toHaveValue(51);
  });
});
