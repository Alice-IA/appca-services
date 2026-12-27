import type { Metadata } from "next";
import { DashboardShell } from "@/components/dashboard-shell";

export const metadata: Metadata = {
  title: "Panel — Pulso",
  description:
    "Administra tus tarjetas digitales, clientes, notificaciones y sucursales desde Pulso.",
};

export default function DashboardPage() {
  return <DashboardShell />;
}
