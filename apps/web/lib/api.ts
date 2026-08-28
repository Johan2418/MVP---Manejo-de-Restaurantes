const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001/api";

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
    try {
      const body = await res.json();
      if (typeof body.message === "string") message = body.message;
      else if (Array.isArray(body.message)) message = body.message.join(", ");
    } catch {
      // sin cuerpo JSON
    }
    throw new Error(message);
  }

  return res.json() as Promise<T>;
}
