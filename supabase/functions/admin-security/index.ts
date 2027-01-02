import { createClient } from "npm:@supabase/supabase-js@2.120.1";

const SUPABASE_URL = "https://tlvnwsttxpqevxuhjtlm.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_eOtXEoW3qa0M0wniO_wkHg_cKiJjDPV";
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const APP_ORIGIN = "https://ledavjr.github.io";

const corsHeaders = {
  "Access-Control-Allow-Origin": APP_ORIGIN,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Max-Age": "86400",
  "Vary": "Origin"
};

function constantTimeEqual(left: string, right: string): boolean {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  let difference = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index++) {
    difference |= (a[index] || 0) ^ (b[index] || 0);
  }
  return difference === 0;
}

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" }
  });
}

async function readJsonBodyLimited(request: Request, maxBytes: number): Promise<{ body: any; tooLarge: boolean }> {
  if (!request.body) return { body: {}, tooLarge: false };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { body: {}, tooLarge: true };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { body: JSON.parse(new TextDecoder().decode(bytes)), tooLarge: false };
  } catch {
    return { body: {}, tooLarge: false };
  }
}

function clientIp(request: Request): string {
  // Cloudflare overwrites this header at the edge. Do not trust client-supplied
  // forwarding headers: browser clients can spoof them and evade the shared PIN bucket.
  return String(request.headers.get("cf-connecting-ip") || "unknown")
    .trim().slice(0, 100) || "unknown";
}

async function rateLimitKey(scope: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SERVICE_ROLE_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(scope));
  return Array.from(new Uint8Array(signature)).map(byte => byte.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (request: Request) => {
  const origin = request.headers.get("origin") ?? "";
  if (origin && origin !== APP_ORIGIN) return jsonResponse({ ok: false, error: "Origine non autorisée." }, 403);
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return jsonResponse({ ok: false, error: "Méthode non autorisée." }, 405);

  try {
    if (!SERVICE_ROLE_KEY) return jsonResponse({ ok: false, error: "Service de sécurité indisponible." }, 503);
    const authorization = request.headers.get("Authorization") ?? "";
    const token = authorization.replace(/^Bearer\s+/i, "").trim();
    if (!token) return jsonResponse({ ok: false, error: "Connexion Atlas requise." }, 401);

    const contentLength = Number(request.headers.get("content-length") || "0");
    if (contentLength > 16384) return jsonResponse({ ok: false, error: "Requête trop volumineuse." }, 413);
    const parsedRequest = await readJsonBodyLimited(request, 16384);
    if (parsedRequest.tooLarge) return jsonResponse({ ok: false, error: "Requête trop volumineuse." }, 413);
    const body = parsedRequest.body;
    const action = String(body?.action || "");
    const restaurantId = String(body?.restaurantId || "");
    const pinHash = String(body?.pinHash || "");
    if (!/^[0-9a-f-]{36}$/i.test(restaurantId)) return jsonResponse({ ok: false, error: "Restaurant invalide." }, 400);
    if (!["has-pin", "set-pin", "verify-pin"].includes(action)) return jsonResponse({ ok: false, error: "Action inconnue." }, 400);
    if ((action === "set-pin" || action === "verify-pin") && !/^[a-f0-9]{64}$/i.test(pinHash)) {
      return jsonResponse({ ok: false, error: "Code administrateur invalide." }, 400);
    }

    const authClient = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
      global: { headers: { Authorization: authorization } }
    });
    const { data: userData, error: userError } = await authClient.auth.getUser(token);
    const user = userData?.user;
    if (userError || !user) return jsonResponse({ ok: false, error: "Session Atlas expirée. Reconnecte-toi." }, 401);

    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false }
    });
    const { data: membership, error: membershipError } = await admin.from("restaurant_members")
      .select("roles,status")
      .eq("restaurant_id", restaurantId)
      .eq("user_id", user.id)
      .eq("status", "active")
      .maybeSingle();
    if (membershipError) throw membershipError;
    const roles = Array.isArray(membership?.roles) ? membership.roles : [];
    if (!membership || !roles.some((role: string) => role === "owner" || role === "manager")) {
      return jsonResponse({ ok: false, error: "Tu n'as pas accès à la sécurité Admin de ce restaurant." }, 403);
    }
    if (action === "set-pin" && !roles.includes("owner")) {
      return jsonResponse({ ok: false, error: "Seul le propriétaire peut modifier le code administrateur." }, 403);
    }

    const { data: storedHash, error: hashError } = await admin.rpc("atlas_get_manager_pin_hash", { p_restaurant_id: restaurantId });
    if (hashError) throw hashError;
    const currentHash = typeof storedHash === "string" ? storedHash : "";

    if (action === "has-pin") return jsonResponse({ ok: true, configured: Boolean(currentHash) });
    if (action === "set-pin") {
      const { error } = await admin.rpc("atlas_set_manager_pin_hash", { p_restaurant_id: restaurantId, p_pin_hash: pinHash.toLowerCase() });
      if (error) throw error;
      return jsonResponse({ ok: true, configured: true });
    }

    const scope = "admin-manager:" + restaurantId + ":" + user.id + ":" + clientIp(request);
    const keyHash = await rateLimitKey(scope);
    const { data: limitData, error: limitError } = await admin.rpc("atlas_consume_pin_attempt", {
      p_key_hash: keyHash, p_limit: 8, p_window_seconds: 900
    });
    if (limitError) throw limitError;
    if (!limitData?.allowed) return jsonResponse({ ok: false, error: "Trop de tentatives. Réessaie dans 15 minutes.", limited: true }, 429);

    const valid = Boolean(currentHash) && constantTimeEqual(currentHash, pinHash.toLowerCase());
    if (valid) {
      const { error: clearError } = await admin.rpc("atlas_clear_pin_attempts", { p_key_hash: keyHash });
      if (clearError) throw clearError;
    }
    return jsonResponse({ ok: true, valid });
  } catch (error) {
    console.error("Erreur admin-security:", error);
    return jsonResponse({ ok: false, error: "Impossible de vérifier les droits administrateur." }, 500);
  }
});
