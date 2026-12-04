import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let browserClient: SupabaseClient | undefined;

function getAuthProjectUrl(rawUrl: string): string {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new Error("Supabase sign-in requires a valid project URL.");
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
    throw new Error(
      "Supabase sign-in requires an HTTPS project URL, except HTTP on localhost or loopback for local development.",
    );
  }
  return parsedUrl.toString().replace(/\/$/, "");
}

export function getSupabaseBrowserClient(): SupabaseClient {
  if (typeof window === "undefined") {
    throw new Error("Supabase sign-in is available only in the browser.");
  }
  if (browserClient) return browserClient;

  const url = import.meta.env.VITE_SUPABASE_URL?.trim();
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim();
  if (!url || !anonKey) {
    throw new Error(
      "Supabase sign-in is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY, then restart the app.",
    );
  }

  browserClient = createClient(getAuthProjectUrl(url), anonKey, {
    auth: {
      autoRefreshToken: true,
      detectSessionInUrl: false,
      persistSession: true,
    },
  });
  return browserClient;
}

export function canUseSupabaseAuthHere(): boolean {
  if (typeof window === "undefined") return false;
  return isSupabaseAuthOriginAllowed(window.location.origin, window.isSecureContext);
}

/** Plain HTTP is permitted only for loopback development; LAN sign-in requires HTTPS. */
export function isSupabaseAuthOriginAllowed(origin: string, isSecureContext: boolean): boolean {
  if (isSecureContext) return true;
  try {
    const url = new URL(origin);
    return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
}
