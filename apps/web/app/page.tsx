"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { SessionGate } from "@/app/session-gate";
import { api } from "@/lib/api";
import type { Tenant } from "@/lib/types";

export default function Home() {
  return (
    <SessionGate>
      <TenantPicker />
    </SessionGate>
  );
}

function TenantPicker() {
  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    try {
      setTenants(await api<Tenant[]>("/tenants"));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  useEffect(() => {
    load();
  }, []);

  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-6 p-8">
      <header>
        <h1 className="text-3xl font-semibold tracking-tight">Panel de reservas</h1>
        <p className="mt-1 text-sm text-gray-500">
          Elige un restaurante (tenant) para ver su agenda.
        </p>
      </header>

      {error && (
        <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}

      <section className="flex flex-col gap-2">
        {tenants.map((t) => (
          <Link
            key={t.id}
            href={`/tenants/${t.id}`}
            className="rounded-lg border border-gray-200 px-4 py-3 transition hover:border-gray-400 hover:shadow-sm"
          >
            <span className="font-medium">{t.name}</span>
            <span className="ml-2 text-xs text-gray-500">
              {t._count?.restaurants ?? 0} restaurante(s)
            </span>
          </Link>
        ))}
        {tenants.length === 0 && (
          <p className="text-sm text-gray-400">
            No hay organizaciones para mostrar.
          </p>
        )}
      </section>
    </main>
  );
}
