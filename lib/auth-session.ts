export interface DemoSession {
  email: string;
  name: string;
  initial: string;
}

const STORAGE_KEY = "pulso_demo_session";

export function saveDemoSession(input: { email?: string; name?: string }): DemoSession {
  const cleanEmail = input.email?.trim() || "hola@cafecentral.mx";
  const fallbackName = cleanEmail.split("@")[0] || "Usuario";
  const cleanName = input.name?.trim() || fallbackName;
  const initial = (cleanName[0] || cleanEmail[0] || "P").toUpperCase();

  const session: DemoSession = {
    email: cleanEmail,
    name: cleanName,
    initial,
  };

  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
    } catch {
      // Ignore storage quota / private mode errors
    }
  }

  return session;
}

export function getDemoSession(): DemoSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DemoSession>;
    if (!parsed || typeof parsed.email !== "string") return null;
    return {
      email: parsed.email,
      name: typeof parsed.name === "string" && parsed.name ? parsed.name : parsed.email.split("@")[0] || "Usuario",
      initial:
        typeof parsed.initial === "string" && parsed.initial
          ? parsed.initial.slice(0, 1).toUpperCase()
          : (parsed.email[0] || "P").toUpperCase(),
    };
  } catch {
    return null;
  }
}

export function clearDemoSession(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}
