export type AuthFieldErrors = { email?: string; password?: string };

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Client-side checks shown next to each field before Supabase is called. */
export function validateAuthFields(mode: "login" | "signup", email: string, password: string): AuthFieldErrors {
  const errors: AuthFieldErrors = {};
  const trimmed = email.trim();
  if (!trimmed) errors.email = "Enter your email address.";
  else if (trimmed.length > 254 || !EMAIL_PATTERN.test(trimmed)) errors.email = "Enter a valid email address.";
  if (!password) errors.password = mode === "signup" ? "Create a password." : "Enter your password.";
  else if (mode === "signup" && password.length < 8) errors.password = "Use at least 8 characters.";
  return errors;
}

/** Maps a Supabase Auth error to a message, and to the field it belongs to where there is one. */
export function describeAuthError(
  mode: "login" | "signup",
  error: unknown,
): { field?: keyof AuthFieldErrors; message: string } {
  const message = error instanceof Error ? error.message : "";
  const code = typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
  const text = `${code} ${message}`.toLowerCase();
  if (text.includes("invalid login credentials") || text.includes("invalid_credentials")) {
    return { field: "password", message: "The email or password is incorrect." };
  }
  if (text.includes("email not confirmed") || text.includes("email_not_confirmed")) {
    return { field: "email", message: "Verify your email address first. Check your inbox for the verification link." };
  }
  if (text.includes("already registered") || text.includes("user_already_exists") || text.includes("email_exists")) {
    return { field: "email", message: "An account with this email already exists. Log in instead." };
  }
  if (text.includes("weak_password") || text.includes("password should")) {
    return { field: "password", message: message || "Choose a stronger password." };
  }
  if (text.includes("email_address_invalid") || text.includes("invalid email") || text.includes("unable to validate email")) {
    return { field: "email", message: "Enter a valid email address." };
  }
  if (text.includes("rate limit") || text.includes("over_request_rate_limit") || text.includes("over_email_send_rate_limit")) {
    return { message: "Too many attempts. Wait a minute and try again." };
  }
  return {
    message: message || (mode === "signup"
      ? "Your account could not be created. Please try again."
      : "You could not be logged in. Please try again."),
  };
}
