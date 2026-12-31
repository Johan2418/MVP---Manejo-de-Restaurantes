import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { SessionGate } from "./session-gate";

const replace = vi.fn();
const refresh = vi.fn();

// Como en Next, el router es el mismo objeto en todos los renders.
const router = { replace, refresh };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const identity = {
  principal: { userId: "user-1", tenantId: "tenant-1", role: "ADMIN" },
  memberships: [
    { tenantId: "tenant-1", tenantName: "La Terraza", role: "ADMIN" },
  ],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  replace.mockReset();
  refresh.mockReset();
});

describe("SessionGate", () => {
  test("renders the panel once /auth/me resolves", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(identity)));

    render(
      <SessionGate>
        <p>Contenido protegido</p>
      </SessionGate>,
    );

    expect(await screen.findByText("Contenido protegido")).toBeInTheDocument();
    expect(screen.getByText("La Terraza")).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
  });

  test("stays in the panel when logout fails and leaves once it works", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(jsonResponse(identity))
        .mockRejectedValueOnce(new TypeError("Failed to fetch"))
        .mockResolvedValueOnce(jsonResponse({ success: true }, 201)),
    );
    render(
      <SessionGate>
        <p>Contenido protegido</p>
      </SessionGate>,
    );
    const button = await screen.findByRole("button", { name: "Cerrar sesión" });

    fireEvent.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent(/sigue abierta/);
    expect(replace).not.toHaveBeenCalled();

    fireEvent.click(button);
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/login"));
  });

  test("redirects to the login page on 401 without rendering the panel", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ message: "Unauthorized" }, 401)),
    );

    render(
      <SessionGate>
        <p>Contenido protegido</p>
      </SessionGate>,
    );

    await waitFor(() => expect(replace).toHaveBeenCalledWith("/login"));
    expect(screen.queryByText("Contenido protegido")).not.toBeInTheDocument();
  });

  test("surfaces a transport failure instead of sending the user to login", async () => {
    // Un 500 o una API caida no son "sesion invalida": mandar al login ahi solo
    // esconde el fallo real detras de una pantalla que tampoco va a funcionar.
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ message: "Boom" }, 500)),
    );

    render(
      <SessionGate>
        <p>Contenido protegido</p>
      </SessionGate>,
    );

    expect(
      await screen.findByText(/No se pudo verificar la sesión: Boom/),
    ).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
    expect(screen.queryByText("Contenido protegido")).not.toBeInTheDocument();
  });
});
