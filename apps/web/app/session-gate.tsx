"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useState } from "react";
import { useLogout, useSession, switchTenant } from "@/lib/auth";
import type { AuthIdentity } from "@/lib/types";

/**
 * Envuelve las paginas del panel: resuelve la sesion antes de renderizarlas y
 * manda al login si no hay ninguna.
 *
 * Existe porque toda la API esta detras de SessionGuard. Sin esta guardia cada
 * pagina dispara sus peticiones, recibe 401 y muestra un error generico en vez
 * de llevar al usuario a donde puede resolverlo.
 */
export function SessionGate({ children }: { children: ReactNode }) {
  const session = useSession({ required: true });

  if (session.status === "loading") {
    return <StatusScreen>Cargando sesión…</StatusScreen>;
  }

  if (session.status === "anonymous") {
    // useSession ya lanzo la redireccion a /login; esto solo cubre el instante
    // entre el 401 y la navegacion.
    return <StatusScreen>Redirigiendo al inicio de sesión…</StatusScreen>;
  }

  if (session.status === "error") {
    return (
      <StatusScreen>
        <span className="text-red-700">
          No se pudo verificar la sesión: {session.message}
        </span>
      </StatusScreen>
    );
  }

  return (
    <>
      <SessionHeader identity={session.identity} />
      {children}
    </>
  );
}

function StatusScreen({ children }: { children: ReactNode }) {
  return (
    <main className="flex flex-1 items-center justify-center p-8 text-sm text-gray-500">
      {children}
    </main>
  );
}

function SessionHeader({ identity }: { identity: AuthIdentity }) {
  const doLogout = useLogout();
  const [error, setError] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  const [leaving, setLeaving] = useState(false);

  const active = identity.memberships.find(
    (membership) => membership.tenantId === identity.principal.tenantId,
  );

  async function onSwitch(tenantId: string) {
    if (tenantId === identity.principal.tenantId) return;
    setError(null);
    setSwitching(true);
    try {
      await switchTenant(tenantId);
      // El cambio de tenant emite una cookie nueva. Hace falta una carga
      // completa: la navegacion del router conserva el estado del cliente y, ya
      // estando en "/", la vista seguiria mostrando el tenant anterior.
      window.location.assign("/");
    } catch (err) {
      setError((err as Error).message);
      setSwitching(false);
    }
  }

  async function onLogout() {
    setError(null);
    setLeaving(true);
    try {
      await doLogout();
    } catch {
      setError(
        "No se pudo cerrar la sesión y sigue abierta. Vuelve a intentarlo.",
      );
      setLeaving(false);
    }
  }

  return (
    <header className="border-b border-gray-200">
      <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center gap-3 px-8 py-3 text-sm">
        <Link href="/" className="font-medium">
          Reservas
        </Link>

        {identity.memberships.length > 1 ? (
          <label className="flex items-center gap-2 text-gray-500">
            <span>Organización</span>
            <select
              value={identity.principal.tenantId}
              disabled={switching}
              onChange={(e) => onSwitch(e.target.value)}
              className="rounded-md border border-gray-300 px-2 py-1 text-gray-900"
            >
              {identity.memberships.map((membership) => (
                <option key={membership.tenantId} value={membership.tenantId}>
                  {membership.tenantName}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <span className="text-gray-500">{active?.tenantName}</span>
        )}

        <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600">
          {identity.principal.role}
        </span>

        {error && (
          <span role="alert" className="text-red-700">
            {error}
          </span>
        )}

        <button
          type="button"
          disabled={leaving}
          onClick={() => void onLogout()}
          className="ml-auto rounded-md border border-gray-300 px-3 py-1 transition hover:border-gray-500 disabled:opacity-50"
        >
          Cerrar sesión
        </button>
      </div>
    </header>
  );
}
