"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ApiError, api } from "@/lib/api";
import type { AuthIdentity } from "@/lib/types";

export function login(input: {
  email: string;
  password: string;
}): Promise<AuthIdentity> {
  return api<AuthIdentity>("/auth/login", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function register(input: {
  email: string;
  password: string;
  tenantName: string;
}): Promise<AuthIdentity> {
  return api<AuthIdentity>("/auth/register", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function logout(): Promise<{ success: true }> {
  return api<{ success: true }>("/auth/logout", { method: "POST" });
}

export function switchTenant(tenantId: string): Promise<AuthIdentity> {
  return api<AuthIdentity>("/auth/tenant", {
    method: "POST",
    body: JSON.stringify({ tenantId }),
  });
}

export type SessionState =
  | { status: "loading" }
  | { status: "authenticated"; identity: AuthIdentity }
  | { status: "anonymous" }
  | { status: "error"; message: string };

/**
 * Resuelve la sesion actual contra GET /auth/me.
 *
 * Con `required` (el caso de las paginas del panel), un 401 redirige a /login
 * en vez de dejar la pagina pidiendo datos que la API va a rechazar. Cualquier
 * otro fallo se expone como error: perder la conexion con la API no es lo
 * mismo que no haber iniciado sesion, y confundirlos manda al usuario a un
 * login que tampoco va a funcionar.
 */
export function useSession(options: { required?: boolean } = {}): SessionState {
  const { required = false } = options;
  const router = useRouter();
  const [state, setState] = useState<SessionState>({ status: "loading" });

  useEffect(() => {
    let active = true;

    api<AuthIdentity>("/auth/me")
      .then((identity) => {
        if (active) setState({ status: "authenticated", identity });
      })
      .catch((error: unknown) => {
        if (!active) return;
        if (error instanceof ApiError && error.isUnauthorized) {
          setState({ status: "anonymous" });
          if (required) router.replace("/login");
          return;
        }
        setState({
          status: "error",
          message: error instanceof Error ? error.message : "Error desconocido",
        });
      });

    return () => {
      active = false;
    };
  }, [required, router]);

  return state;
}

/**
 * Cierra la sesion y vuelve al login.
 *
 * La cookie es HttpOnly: si el POST falla, la sesion sigue viva y no hay forma
 * de borrarla desde el cliente. El error se propaga para que la vista lo
 * muestre, en vez de aparentar una salida que no ocurrio.
 */
export function useLogout(): () => Promise<void> {
  const router = useRouter();

  return useCallback(async () => {
    await logout();
    router.replace("/login");
    router.refresh();
  }, [router]);
}
