import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthCard } from "@/components/auth-card";

export const metadata: Metadata = {
  title: "Iniciar sesión — Appca Loyalty",
  description:
    "Inicia sesión o crea tu cuenta en Appca para administrar tus tarjetas digitales de fidelidad.",
};

async function LoginContent({
  searchParams,
}: {
  searchParams?: Promise<{ oauth_error?: string }>;
}) {
  const resolved = searchParams ? await searchParams : undefined;
  return <AuthCard initialOAuthError={resolved?.oauth_error ?? null} />;
}

export default function LoginPage({
  searchParams,
}: {
  searchParams?: Promise<{ oauth_error?: string }>;
}) {
  return (
    <Suspense fallback={<AuthCard initialOAuthError={null} />}>
      <LoginContent searchParams={searchParams} />
    </Suspense>
  );
}
