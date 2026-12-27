import type { Metadata } from "next";
import { DashboardShell } from "@/components/dashboard-shell";

export const metadata: Metadata = {
  title: "Panel — Appca Loyalty",
  description:
    "Administra tus tarjetas digitales, clientes, notificaciones y sucursales desde Appca Loyalty.",
};

export default function DashboardPage() {
  return <DashboardShell />;
}
