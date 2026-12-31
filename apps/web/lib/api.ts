const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001/api";

/**
 * Error de la API que conserva el codigo HTTP.
 *
 * Hace falta para distinguir "no autenticado" (401) de cualquier otro fallo:
 * con solo el mensaje, la guardia de sesion no puede decidir si redirigir a
 * /login o mostrar el error.
 */
export class ApiError extends Error {
  readonly status: number;
  /**
   * Cuerpo JSON de la respuesta fallida, cuando lo hay.
   *
   * Algunos endpoints responden con datos útiles en un estado de error: la
   * reserva pública devuelve 409 con las franjas alternativas. Sin el cuerpo,
   * el llamador solo vería "Error 409" y perdería la información que necesita
   * para ofrecerle otra hora al cliente.
   */
  readonly body: unknown;

  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }

  get isUnauthorized(): boolean {
    return this.status === 401;
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers({ "Content-Type": "application/json" });
  new Headers(init?.headers).forEach((value, name) => headers.set(name, value));

  const res = await fetch(`${API_BASE}${path}`, {
    cache: "no-store",
    ...init,
    credentials: "include",
    headers,
  });

  if (!res.ok) {
    let message = `Error ${res.status}`;
    let body: unknown;
    try {
      body = await res.json();
      const parsed = body as { message?: unknown };
      if (typeof parsed.message === "string") message = parsed.message;
      else if (Array.isArray(parsed.message))
        message = parsed.message.join(", ");
    } catch {
      // sin cuerpo JSON
    }
    throw new ApiError(res.status, message, body);
  }

  return res.json() as Promise<T>;
}
