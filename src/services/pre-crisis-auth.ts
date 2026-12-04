import { createClient } from "@supabase/supabase-js";

const USER_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class PreCrisisAuthorizationError extends Error {
  readonly code:
    | "sign_in_required"
    | "session_invalid"
    | "operator_denied"
    | "configuration"
    | "verification_unavailable";

  constructor(
    message: string,
    code:
      | "sign_in_required"
      | "session_invalid"
      | "operator_denied"
      | "configuration"
      | "verification_unavailable",
  ) {
    super(message);
    this.name = "PreCrisisAuthorizationError";
    this.code = code;
  }
}

function getAuthorizedOperatorIds(): readonly string[] {
  const configuredIds = process.env.PRECRISIS_OPERATOR_USER_IDS?.split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  if (!configuredIds?.length || configuredIds.some((id) => !USER_ID_PATTERN.test(id))) {
    throw new PreCrisisAuthorizationError(
      "Pre-crisis operator access is not configured correctly on the server.",
      "configuration",
    );
  }
  return configuredIds.map((id) => id.toLowerCase());
}

function getAuthProjectUrl(rawUrl: string): string {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new PreCrisisAuthorizationError(
      "Pre-crisis operator access is not configured correctly on the server.",
      "configuration",
    );
  }

  const loopbackHosts = ["localhost", "127.0.0.1", "[::1]"];
  const usesAllowedTransport =
    parsedUrl.protocol === "https:" ||
    (parsedUrl.protocol === "http:" && loopbackHosts.includes(parsedUrl.hostname));
  if (
    !usesAllowedTransport ||
    parsedUrl.username ||
    parsedUrl.password ||
    parsedUrl.search ||
    parsedUrl.hash
  ) {
    throw new PreCrisisAuthorizationError(
      "Pre-crisis operator access is not configured correctly on the server.",
      "configuration",
    );
  }
  return parsedUrl.toString().replace(/\/$/, "");
}

export async function authorizePreCrisisOperator(accessToken: unknown): Promise<void> {
  if (typeof accessToken !== "string" || accessToken.length === 0 || accessToken.length > 8192) {
    throw new PreCrisisAuthorizationError(
      "Sign in with an authorized operator account to access pre-crisis alerts.",
      "sign_in_required",
    );
  }

  const rawUrl = process.env.SUPABASE_URL?.trim();
  const anonKey = process.env.SUPABASE_ANON_KEY?.trim();
  if (!rawUrl || !anonKey) {
    throw new PreCrisisAuthorizationError(
      "Pre-crisis operator access is not configured correctly on the server.",
      "configuration",
    );
  }
  const url = getAuthProjectUrl(rawUrl);
  const operatorIds = getAuthorizedOperatorIds();
  const supabase = createClient(url, anonKey, {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false,
    },
  });

  let userId: string;
  try {
    const { data, error } = await supabase.auth.getUser(accessToken);
    if (error || !data.user) {
      throw new PreCrisisAuthorizationError(
        "Your Supabase session is invalid or expired. Sign in again.",
        "session_invalid",
      );
    }
    userId = data.user.id;
  } catch (error) {
    if (error instanceof PreCrisisAuthorizationError) throw error;
    throw new PreCrisisAuthorizationError(
      "Could not verify your Supabase session. Check the server connection and try again.",
      "verification_unavailable",
    );
  }

  if (!operatorIds.includes(userId.toLowerCase())) {
    throw new PreCrisisAuthorizationError(
      "You are signed in, but this Supabase account is not authorized for pre-crisis operations.",
      "operator_denied",
    );
  }
}
