export type Locale = "es" | "en";

export interface HeroCopy {
  nav: readonly { id: string; label: string; href: string }[];
  getStarted: string;
  kicker: string;
  taglineLines: readonly [string, string];
  badges: readonly string[];
  heroImageAlt: string;
  languageSwitcherLabel: string;
  mobileMenuLabel: string;
  homeLogoLabel: string;
}

export interface AuthCopy {
  backToHome: string;
  kicker: string;
  loginTitle: string;
  loginSubtitle: string;
  signupTitle: string;
  signupSubtitle: string;
  googleButton: string;
  divider: string;
  emailLabel: string;
  emailPlaceholder: string;
  passwordLabel: string;
  passwordPlaceholder: string;
  firstNameLabel: string;
  firstNamePlaceholder: string;
  lastNameLabel: string;
  lastNamePlaceholder: string;
  countryLabel: string;
  countryPlaceholder: string;
  cityLabel: string;
  cityPlaceholder: string;
  addressLabel: string;
  addressPlaceholder: string;
  phoneLabel: string;
  phonePlaceholder: string;
  optionalTag: string;
  loginSubmit: string;
  signupSubmit: string;
  noAccountPrompt: string;
  noAccountAction: string;
  hasAccountPrompt: string;
  hasAccountAction: string;
  showPassword: string;
  hidePassword: string;
  loginSuccessTitle: string;
  loginSuccessDesc: string;
  signupSuccessTitle: string;
  signupSuccessDesc: string;
  googleSuccessTitle: string;
  googleSuccessDesc: string;
  resetDemo: string;
}

export const HERO_COPY: Record<Locale, HeroCopy> = {
  es: {
    nav: [
      { id: "como-funciona", label: "Cómo funciona", href: "/como-funciona" },
      { id: "beneficios", label: "Beneficios", href: "/beneficios" },
      { id: "precios", label: "Precios", href: "/precios" },
      { id: "faq", label: "FAQ", href: "/faq" },
    ],
    getStarted: "Get started",
    kicker: "// DIGITAL LOYALTY CARD",
    taglineLines: ["Haz que tus clientes", "regresen."],
    badges: ["VISITAS", "PUNTOS", "CASHBACK", "IOS & ANDROID"],
    heroImageAlt:
      "Persona sosteniendo un iPhone con la tarjeta digital de fidelidad de Café Central en Apple Wallet",
    languageSwitcherLabel: "Cambiar idioma",
    mobileMenuLabel: "Abrir menú de navegación",
    homeLogoLabel: "Appca — Ir al inicio",
  },
  en: {
    nav: [
      { id: "como-funciona", label: "How it works", href: "/como-funciona" },
      { id: "beneficios", label: "Benefits", href: "/beneficios" },
      { id: "precios", label: "Pricing", href: "/precios" },
      { id: "faq", label: "FAQ", href: "/faq" },
    ],
    getStarted: "Get started",
    kicker: "// DIGITAL LOYALTY CARD",
    taglineLines: ["Keep your customers", "coming back."],
    badges: ["VISITS", "POINTS", "CASHBACK", "IOS & ANDROID"],
    heroImageAlt:
      "Person holding an iPhone displaying the Café Central digital loyalty card in Apple Wallet",
    languageSwitcherLabel: "Switch language",
    mobileMenuLabel: "Open navigation menu",
    homeLogoLabel: "Appca — Go to home",
  },
};

export const AUTH_COPY: Record<Locale, AuthCopy> = {
  es: {
    backToHome: "Volver al inicio",
    kicker: "// ACCESO A TU CUENTA",
    loginTitle: "Inicia sesión",
    loginSubtitle: "Accede a tu panel de tarjetas digitales de fidelidad.",
    signupTitle: "Crea tu cuenta",
    signupSubtitle: "Comienza a fidelizar clientes con Pulso en minutos.",
    googleButton: "Continuar con Google",
    divider: "o con tu correo",
    emailLabel: "Correo electrónico",
    emailPlaceholder: "tu@negocio.com",
    passwordLabel: "Contraseña",
    passwordPlaceholder: "••••••••",
    firstNameLabel: "Nombre",
    firstNamePlaceholder: "Maya",
    lastNameLabel: "Apellido",
    lastNamePlaceholder: "López",
    countryLabel: "País",
    countryPlaceholder: "México",
    cityLabel: "Ciudad",
    cityPlaceholder: "Ciudad de México",
    addressLabel: "Dirección",
    addressPlaceholder: "Av. Reforma 123, Col. Centro",
    phoneLabel: "Teléfono móvil",
    phonePlaceholder: "+52 55 1234 5678",
    optionalTag: "opcional",
    loginSubmit: "Iniciar sesión",
    signupSubmit: "Crear cuenta",
    noAccountPrompt: "¿Aún no tienes cuenta?",
    noAccountAction: "Crear cuenta",
    hasAccountPrompt: "¿Ya tienes cuenta?",
    hasAccountAction: "Inicia sesión",
    showPassword: "Mostrar contraseña",
    hidePassword: "Ocultar contraseña",
    loginSuccessTitle: "Sesión iniciada",
    loginSuccessDesc:
      "Validación lista para conectar tu backend de autenticación.",
    signupSuccessTitle: "Cuenta creada",
    signupSuccessDesc:
      "Tus datos están listos para registrarse en Pulso.",
    googleSuccessTitle: "Google OAuth listo",
    googleSuccessDesc:
      "Flujo listo para conectar con tu proveedor de Google.",
    resetDemo: "Volver al formulario",
  },
  en: {
    backToHome: "Back to home",
    kicker: "// ACCOUNT ACCESS",
    loginTitle: "Sign in",
    loginSubtitle: "Access your digital loyalty cards dashboard.",
    signupTitle: "Create your account",
    signupSubtitle: "Start bringing customers back with Pulso in minutes.",
    googleButton: "Continue with Google",
    divider: "or with email",
    emailLabel: "Email address",
    emailPlaceholder: "you@business.com",
    passwordLabel: "Password",
    passwordPlaceholder: "••••••••",
    firstNameLabel: "First name",
    firstNamePlaceholder: "Maya",
    lastNameLabel: "Last name",
    lastNamePlaceholder: "Lopez",
    countryLabel: "Country",
    countryPlaceholder: "United States",
    cityLabel: "City",
    cityPlaceholder: "Austin",
    addressLabel: "Address",
    addressPlaceholder: "123 Main St, Suite 4",
    phoneLabel: "Mobile phone",
    phonePlaceholder: "+1 512 555 0199",
    optionalTag: "optional",
    loginSubmit: "Sign in",
    signupSubmit: "Create account",
    noAccountPrompt: "Don't have an account yet?",
    noAccountAction: "Sign up",
    hasAccountPrompt: "Already have an account?",
    hasAccountAction: "Sign in",
    showPassword: "Show password",
    hidePassword: "Hide password",
    loginSuccessTitle: "Signed in",
    loginSuccessDesc:
      "Form validated and ready to connect to your auth backend.",
    signupSuccessTitle: "Account created",
    signupSuccessDesc:
      "Your details are ready to be registered with Pulso.",
    googleSuccessTitle: "Google OAuth ready",
    googleSuccessDesc:
      "Flow ready to connect to your Google auth provider.",
    resetDemo: "Back to form",
  },
};
