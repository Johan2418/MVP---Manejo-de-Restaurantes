import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import PublicBookingPage from "./page";

vi.mock("next/navigation", () => ({
  useParams: () => ({ slug: "la-terraza" }),
}));

const restaurant = {
  slug: "la-terraza",
  name: "La Terraza",
  timezone: "America/Guayaquil",
  defaultDurationMinutes: 90,
  maxPartySize: 8,
};

const slot = {
  startsAt: "2031-08-18T23:00:00.000Z",
  durationMinutes: 90,
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.stubGlobal("crypto", {
    ...globalThis.crypto,
    randomUUID: vi
      .fn()
      .mockReturnValueOnce("11111111-1111-4111-8111-111111111111")
      .mockReturnValueOnce("22222222-2222-4222-8222-222222222222"),
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function searchSlots(fetchMock: ReturnType<typeof vi.fn>) {
  render(<PublicBookingPage />);
  await screen.findByText("La Terraza");
  fireEvent.click(screen.getByRole("button", { name: "Ver horarios" }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
}

describe("public booking page", () => {
  test("explains a missing page instead of showing a raw 404", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ message: "Not Found" }, 404)),
    );

    render(<PublicBookingPage />);

    expect(
      await screen.findByText(/no existe o no está publicada/),
    ).toBeInTheDocument();
  });

  test("reuses one Idempotency-Key for the whole booking attempt", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(restaurant))
      .mockResolvedValueOnce(
        jsonResponse({
          date: "2031-08-18",
          partySize: 2,
          durationMinutes: 90,
          slots: [slot],
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ message: "Boom" }, 500))
      .mockResolvedValueOnce(
        jsonResponse({ reservationId: "res-1", status: "REQUESTED" }, 201),
      );
    vi.stubGlobal("fetch", fetchMock);

    await searchSlots(fetchMock);
    fireEvent.click(await screen.findByRole("button", { name: "18:00" }));

    fireEvent.change(screen.getByLabelText("Nombre"), {
      target: { value: "Ana" },
    });
    fireEvent.change(screen.getByLabelText("Teléfono"), {
      target: { value: "+593999999999" },
    });

    const submit = screen.getByRole("button", { name: "Confirmar reserva" });
    fireEvent.click(submit);
    await screen.findByText("Boom");

    fireEvent.click(submit);
    await screen.findByText("¡Reserva solicitada!");

    // Un reintento tras un fallo transitorio debe llevar la MISMA clave, o el
    // endpoint no puede reconocerlo como el mismo intento y crearía dos reservas.
    const keys = fetchMock.mock.calls
      .slice(2)
      .map(([, init]) => new Headers(init.headers).get("Idempotency-Key"));
    expect(keys).toEqual([keys[0], keys[0]]);
    expect(keys[0]).toBe("web-11111111-1111-4111-8111-111111111111");
  });

  test("drops the chosen slot when the date or party size changes", async () => {
    const availability = {
      date: "2031-08-18",
      partySize: 2,
      durationMinutes: 90,
      slots: [slot],
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(restaurant))
      .mockImplementation(async () => jsonResponse(availability));
    vi.stubGlobal("fetch", fetchMock);
    await searchSlots(fetchMock);

    for (const [label, value] of [
      ["Fecha", "2031-08-20"],
      ["Personas", "4"],
    ]) {
      fireEvent.click(await screen.findByRole("button", { name: "18:00" }));
      expect(screen.getByText(/18 de agosto/)).toBeInTheDocument();

      fireEvent.change(screen.getByLabelText(label), { target: { value } });

      expect(
        screen.queryByRole("button", { name: "18:00" }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Confirmar reserva" }),
      ).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Ver horarios" }));
    }
  });

  test("offers the alternatives returned with a 409 and rotates the key", async () => {
    const alternative = {
      startsAt: "2031-08-19T00:00:00.000Z",
      durationMinutes: 90,
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(restaurant))
      .mockResolvedValueOnce(
        jsonResponse({
          date: "2031-08-18",
          partySize: 2,
          durationMinutes: 90,
          slots: [slot],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          { error: "NO_AVAILABILITY", alternatives: [alternative] },
          409,
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    await searchSlots(fetchMock);
    fireEvent.click(await screen.findByRole("button", { name: "18:00" }));
    fireEvent.change(screen.getByLabelText("Nombre"), {
      target: { value: "Ana" },
    });
    fireEvent.change(screen.getByLabelText("Teléfono"), {
      target: { value: "+593999999999" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar reserva" }));

    expect(await screen.findByText(/se acaba de ocupar/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "19:00" })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "18:00" }),
    ).not.toBeInTheDocument();
  });

  test("removes the taken slot when there are no alternatives", async () => {
    const other = { ...slot, startsAt: "2031-08-19T01:00:00.000Z" };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(restaurant))
      .mockResolvedValueOnce(
        jsonResponse({
          date: "2031-08-18",
          partySize: 2,
          durationMinutes: 90,
          slots: [slot, other],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ error: "NO_AVAILABILITY", alternatives: [] }, 409),
      );
    vi.stubGlobal("fetch", fetchMock);

    await searchSlots(fetchMock);
    fireEvent.click(await screen.findByRole("button", { name: "18:00" }));
    fireEvent.change(screen.getByLabelText("Nombre"), {
      target: { value: "Ana" },
    });
    fireEvent.change(screen.getByLabelText("Teléfono"), {
      target: { value: "+593999999999" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar reserva" }));

    expect(await screen.findByText(/Elige otro horario/)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "18:00" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "20:00" })).toBeInTheDocument();
  });

  test("lets the customer book again after a lost response and changed data", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(restaurant))
      .mockResolvedValueOnce(
        jsonResponse({
          date: "2031-08-18",
          partySize: 2,
          durationMinutes: 90,
          slots: [slot],
        }),
      )
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(
        jsonResponse({ error: "IDEMPOTENCY_KEY_REUSED", message: "Used" }, 409),
      )
      .mockResolvedValueOnce(
        jsonResponse({ reservationId: "res-2", status: "REQUESTED" }, 201),
      );
    vi.stubGlobal("fetch", fetchMock);

    await searchSlots(fetchMock);
    fireEvent.click(await screen.findByRole("button", { name: "18:00" }));
    const name = screen.getByLabelText("Nombre");
    fireEvent.change(name, { target: { value: "Ana" } });
    fireEvent.change(screen.getByLabelText("Teléfono"), {
      target: { value: "+593999999999" },
    });
    const submit = screen.getByRole("button", { name: "Confirmar reserva" });
    fireEvent.click(submit);
    await screen.findByText("Failed to fetch");

    fireEvent.change(name, { target: { value: "Ana Paz" } });
    fireEvent.click(submit);
    await screen.findByText(/solicitud anterior ya esté registrada/);
    // Avisa y espera: no reenvía la reserva por su cuenta.
    expect(fetchMock).toHaveBeenCalledTimes(4);

    fireEvent.click(submit);
    await screen.findByText("¡Reserva solicitada!");
    const keys = fetchMock.mock.calls
      .slice(2)
      .map(([, init]) => new Headers(init.headers).get("Idempotency-Key"));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });
});
