import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.120.1";

const URL = Deno.env.get("SUPABASE_URL") || "https://tlvnwsttxpqevxuhjtlm.supabase.co";
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const PUBLIC_KEY = Deno.env.get("SUPABASE_ANON_KEY") || "sb_publishable_eOtXEoW3qa0M0wniO_wkHg_cKiJjDPV";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
  "Cache-Control": "no-store"
};
const reply = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: cors });
const clean = (v: unknown, n = 160) => String(v ?? "").trim().slice(0, n);
const normalizePhone = (value: string) => {
  let digits = value.replace(/\D/g, "");
  if (digits.startsWith("0033")) digits = "0" + digits.slice(4);
  else if (digits.startsWith("33") && digits.length === 11) digits = "0" + digits.slice(2);
  return digits;
};
const validEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map(x => x.toString(16).padStart(2, "0")).join("");
}
function makeQrToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}
async function makeAttemptKey(scope: string, ip: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SERVICE), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(scope + ":" + ip));
  return Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, "0")).join("");
}
async function allowLoyaltyRequest(db: any, scope: string, ip: string, maxAllowed: number) {
  const attemptKey = await makeAttemptKey(scope, ip);
  const { data, error } = await db.rpc("atlas_update_employee_pad_pin_rate_limit", {
    p_attempt_key: attemptKey,
    p_action: "failure",
    p_max_attempts: maxAllowed + 1,
    p_window_seconds: 900
  });
  if (error) throw error;
  return data?.allowed === true;
}
async function resolveRestaurant(db: any, slug: string) {
  const { data: restaurant, error } = await db.from("restaurants")
    .select("id,name,slug,phone").eq("slug", slug).maybeSingle();
  if (error || !restaurant) return null;
  const { data: link, error: linkError } = await db.from("atlas_brand_restaurants")
    .select("brand_id,atlas_brands(id,name)").eq("restaurant_id", restaurant.id).maybeSingle();
  if (linkError || !link?.brand_id) return null;
  return { restaurant, brandId: link.brand_id, brandName: link.atlas_brands?.name || restaurant.name };
}
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ ok: false, error: "Méthode non autorisée." }, 405);
  if (!SERVICE || !URL || !PUBLIC_KEY) return reply({ ok: false, error: "Configuration du service indisponible." }, 500);
  const db = createClient(URL, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });
  const authClient = createClient(URL, PUBLIC_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  try {
    const body = await req.json();
    const action = clean(body.action, 30);
    const slug = clean(body.restaurant, 100).toLowerCase();
    const ip = String(req.headers.get("cf-connecting-ip") || req.headers.get("x-forwarded-for") || "unknown").split(",")[0].trim().slice(0, 100);
    const maxAllowed = action === "login" ? 8 : action === "register" ? 5 : action === "profile" ? 120 : 60;
    if (!await allowLoyaltyRequest(db, "loyalty:" + action + ":" + slug, ip, maxAllowed)) {
      return reply({ ok: false, error: "Trop de tentatives. Réessaie dans 15 minutes." }, 429);
    }
    if (!/^[a-z0-9][a-z0-9-]{1,98}[a-z0-9]$/.test(slug)) return reply({ ok: false, error: "Lien restaurant invalide." }, 400);
    const resolved = await resolveRestaurant(db, slug);
    if (!resolved) return reply({ ok: false, error: "Ce restaurant n'a pas de page fidélité disponible." }, 404);
    const { restaurant, brandId, brandName } = resolved;

    if (action === "info") {
      const { data: settings } = await db.from("atlas_loyalty_settings").select("*").eq("restaurant_id", restaurant.id).maybeSingle();
      return reply({ ok: true, restaurant: { id: restaurant.id, name: restaurant.name, slug }, brandName,
        settings: settings || { points_per_euro: 1, reward_tiers: [], birthday_enabled: true, birthday_discount_percent: 15 } });
    }

    if (action === "register") {
      const firstName = clean(body.first_name, 80), lastName = clean(body.last_name, 80);
      const phone = clean(body.phone, 30), phoneNormalized = normalizePhone(phone);
      const email = clean(body.email, 160).toLowerCase();
      const birthDate = clean(body.birth_date, 10), password = String(body.password || "");
      if (!firstName || !lastName || !phone || !email || !birthDate || !password) return reply({ ok: false, error: "Tous les champs sont obligatoires." }, 400);
      if (body.consent_loyalty !== true) return reply({ ok: false, error: "Tu dois accepter l'inscription au programme fidélité pour créer ton compte." }, 400);
      if (!validEmail(email)) return reply({ ok: false, error: "Adresse e-mail invalide." }, 400);
      if (phoneNormalized.length < 8 || phoneNormalized.length > 16) return reply({ ok: false, error: "Numéro de téléphone invalide." }, 400);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(birthDate) || new Date(birthDate + "T00:00:00") > new Date()) return reply({ ok: false, error: "Date de naissance invalide." }, 400);
      if (password.length < 8 || password.length > 128) return reply({ ok: false, error: "Le mot de passe doit contenir au moins 8 caractères." }, 400);

      const { data: byPhone, error: phoneError } = await db.from("atlas_loyalty_customers")
        .select("id,email").eq("brand_id", brandId).eq("phone_normalized", phoneNormalized).is("deleted_at", null).maybeSingle();
      if (phoneError) throw phoneError;
      const { data: byEmail, error: emailError } = await db.from("atlas_loyalty_customers")
        .select("id,phone_normalized").eq("brand_id", brandId).ilike("email", email).is("deleted_at", null).maybeSingle();
      if (emailError) throw emailError;
      if (byEmail && (!byPhone || byEmail.id !== byPhone.id)) return reply({ ok: false, error: "Cette adresse e-mail est déjà associée à un autre compte de cette enseigne." }, 409);
      if (byPhone) {
        const { data: linked, error: linkedError } = await db.from("atlas_loyalty_accounts")
          .select("id").eq("brand_id", brandId).eq("customer_id", byPhone.id).maybeSingle();
        if (linkedError) throw linkedError;
        if (linked) return reply({ ok: false, error: "Un compte existe déjà pour ce numéro. Connecte-toi plutôt." }, 409);
        // A phone/email match is not proof of identity. Until a verified
        // one-time challenge is implemented, never let public signup claim
        // a customer record created earlier by restaurant staff.
        return reply({ ok: false, error: "Ce numéro est déjà enregistré par le restaurant. Contacte l'équipe pour sécuriser la liaison de ton compte." }, 409);
      }

      let authUserId = "";
      const { data: created, error: createError } = await db.auth.admin.createUser({
        email, password, email_confirm: true,
        user_metadata: { atlas_loyalty: true, first_name: firstName, last_name: lastName, phone }
      });
      if (!createError && created.user) authUserId = created.user.id;
      else {
        const { data: existingSession, error: loginError } = await authClient.auth.signInWithPassword({ email, password });
        if (loginError || !existingSession.user) {
          return reply({ ok: false, error: "Cette adresse e-mail est déjà utilisée. Vérifie ton mot de passe ou connecte-toi à ton compte." }, 409);
        }
        authUserId = existingSession.user.id;
      }

      const { data: sessionData, error: sessionError } = await authClient.auth.signInWithPassword({ email, password });
      if (sessionError || !sessionData.session) throw new Error("Compte créé, mais la connexion automatique a échoué. Essaie de te connecter.");
      let customerId = byPhone?.id || "";
      if (customerId) {
        const { error: updateError } = await db.from("atlas_loyalty_customers").update({
          first_name: firstName, last_name: lastName, phone, phone_normalized: phoneNormalized,
          email, birth_date: birthDate, consent_loyalty: body.consent_loyalty === true, consent_marketing: body.marketing === true, activated_at: new Date().toISOString(), updated_at: new Date().toISOString()
        }).eq("id", customerId);
        if (updateError) throw updateError;
      } else {
        const token = makeQrToken();
        const { data: customer, error: insertError } = await db.from("atlas_loyalty_customers").insert({
          brand_id: brandId, first_name: firstName, last_name: lastName, phone, phone_normalized: phoneNormalized,
          email, birth_date: birthDate, qr_token_hash: await sha256(token), consent_loyalty: body.consent_loyalty === true,
          consent_marketing: body.marketing === true, activated_at: new Date().toISOString()
        }).select("id").single();
        if (insertError) throw insertError;
        customerId = customer.id;
      }
      const { error: accountError } = await db.from("atlas_loyalty_accounts").insert({
        brand_id: brandId, customer_id: customerId, auth_user_id: authUserId
      });
      if (accountError) throw accountError;
      return reply({ ok: true, session: sessionData.session });
    }

    if (action === "login") {
      const identifier = clean(body.identifier, 160).toLowerCase(), password = String(body.password || "");
      if (!identifier || !password) return reply({ ok: false, error: "Saisis ton téléphone ou ton e-mail et ton mot de passe." }, 400);
      let email = identifier;
      if (!identifier.includes("@")) {
        const normalized = normalizePhone(identifier);
        const { data: customer, error } = await db.from("atlas_loyalty_customers")
          .select("id,email").eq("brand_id", brandId).eq("phone_normalized", normalized).is("deleted_at", null).maybeSingle();
        if (error) throw error;
        if (!customer?.email) return reply({ ok: false, error: "Identifiants incorrects." }, 401);
        const { data: account } = await db.from("atlas_loyalty_accounts").select("id").eq("brand_id", brandId).eq("customer_id", customer.id).maybeSingle();
        if (!account) return reply({ ok: false, error: "Identifiants incorrects." }, 401);
        email = customer.email.toLowerCase();
      } else {
        const { data: customer, error } = await db.from("atlas_loyalty_customers")
          .select("id").eq("brand_id", brandId).ilike("email", email).is("deleted_at", null).maybeSingle();
        if (error) throw error;
        if (!customer) return reply({ ok: false, error: "Identifiants incorrects." }, 401);
        const { data: account } = await db.from("atlas_loyalty_accounts").select("id").eq("brand_id", brandId).eq("customer_id", customer.id).maybeSingle();
        if (!account) return reply({ ok: false, error: "Identifiants incorrects." }, 401);
      }
      const { data, error } = await authClient.auth.signInWithPassword({ email, password });
      if (error || !data.session) return reply({ ok: false, error: "Identifiants incorrects." }, 401);
      return reply({ ok: true, session: data.session });
    }

    if (action === "profile") {
      const bearer = req.headers.get("authorization") || "";
      const accessToken = bearer.replace(/^Bearer\s+/i, "");
      if (!accessToken) return reply({ ok: false, error: "Session expirée. Reconnecte-toi." }, 401);
      const { data: authData, error: authError } = await db.auth.getUser(accessToken);
      if (authError || !authData.user) return reply({ ok: false, error: "Session invalide. Reconnecte-toi." }, 401);
      const { data: account, error: accountError } = await db.from("atlas_loyalty_accounts")
        .select("customer_id").eq("brand_id", brandId).eq("auth_user_id", authData.user.id).maybeSingle();
      if (accountError || !account) return reply({ ok: false, error: "Ce compte n'est pas inscrit au programme de ce restaurant." }, 403);
      const { data: customer, error: customerError } = await db.from("atlas_loyalty_customers")
        .select("id,first_name,last_name,phone,email,birth_date,qr_token_hash").eq("id", account.customer_id).is("deleted_at", null).single();
      if (customerError) throw customerError;
      const [{ data: ledger, error: ledgerError }, { data: rewards, error: rewardsError }, { data: settings }, { data: pointRows, error: pointsError }] = await Promise.all([
        db.from("atlas_loyalty_ledger").select("id,entry_type,points,amount_cents,description,created_at").eq("brand_id", brandId).eq("customer_id", customer.id).order("created_at", { ascending: false }).limit(100),
        db.from("atlas_loyalty_rewards").select("id,reward_points,reward_cents,status,issued_at,redeemed_at").eq("brand_id", brandId).eq("customer_id", customer.id).order("issued_at", { ascending: false }).limit(50),
        db.from("atlas_loyalty_settings").select("points_per_euro,reward_tiers,birthday_enabled,birthday_discount_percent").eq("restaurant_id", restaurant.id).maybeSingle(),
        db.from("atlas_loyalty_ledger").select("points").eq("brand_id", brandId).eq("customer_id", customer.id).range(0, 4999)
      ]);
      if (ledgerError) throw ledgerError;
      if (rewardsError) throw rewardsError;
      if (pointsError) throw pointsError;
      const points = (pointRows || []).reduce((sum: number, row: any) => sum + Number(row.points || 0), 0);
      const qrToken = makeQrToken();
      const { error: qrError } = await db.from("atlas_loyalty_customers").update({
        qr_token_hash: await sha256(qrToken), updated_at: new Date().toISOString()
      }).eq("id", customer.id);
      if (qrError) throw qrError;
      return reply({ ok: true, customer: { ...customer, qr_token_hash: undefined }, points, ledger: ledger || [], rewards: rewards || [],
        qr: "ATLAS-LOYALTY:" + qrToken, restaurant: { name: restaurant.name }, settings: settings || {} });
    }

    return reply({ ok: false, error: "Action inconnue." }, 400);
  } catch (error) {
    console.error("atlas-loyalty-portal:", error);
    return reply({ ok: false, error: clean((error as Error)?.message, 240) || "Une erreur est survenue. Réessaie." }, 500);
  }
});