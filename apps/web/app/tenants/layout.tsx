"use client";

import type { ReactNode } from "react";
import { SessionGate } from "@/app/session-gate";

export default function TenantsLayout({ children }: { children: ReactNode }) {
  return <SessionGate>{children}</SessionGate>;
}
