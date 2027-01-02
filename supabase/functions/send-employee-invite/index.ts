import { createClient } from "npm:@supabase/supabase-js@2.120.1";

const SUPABASE_URL = "https://tlvnwsttxpqevxuhjtlm.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_eOtXEoW3qa0M0wniO_wkHg_cKiJjDPV";
const APP_ORIGIN = "https://ledavjr.github.io";
const APP_BASE_URL = "https://ledavjr.github.io/atlas";

const corsHeaders = {
  "Access-Control-Allow-Origin": APP_ORIGIN,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Max-Age": "86400",
  "Vary": "Origin"
};

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    }
  });
}

function escapeHtml(value: unknown): string {
  const entities: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  };
  return String(value ?? "").replace(/[&<>"']/g, (character) => entities[character] ?? character);
}

Deno.serve(async (request: Request) => {
  const origin = request.headers.get("origin") ?? "";
  if (origin && origin !== APP_ORIGIN) {
    return jsonResponse({ error: "Origine non autorisée." }, 403);
  }

  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return jsonResponse({ error: "Méthode non autorisée." }, 405);
  }

  try {
    const authorization = request.headers.get("Authorization") ?? "";
    const token = authorization.replace(/^Bearer\s+/i, "").trim();
    if (!token) {
      return jsonResponse({ error: "Connexion Atlas requise." }, 401);
    }

    const contentLength = Number(request.headers.get("content-length") || "0");
    if (Number.isFinite(contentLength) && contentLength > 8192) {
      return jsonResponse({ error: "Requête trop volumineuse." }, 413);
    }
    if (!request.body) {
      return jsonResponse({ error: "Requête JSON invalide." }, 400);
    }
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > 8192) {
          await reader.cancel();
          return jsonResponse({ error: "Requête trop volumineuse." }, 413);
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    if (totalBytes === 0) {
      return jsonResponse({ error: "Requête JSON invalide." }, 400);
    }
    const bodyBytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      bodyBytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    let rawBody: string;
    try {
      rawBody = new TextDecoder("utf-8", { fatal: true }).decode(bodyBytes);
    } catch {
      return jsonResponse({ error: "Requête JSON invalide." }, 400);
    }
    let body: any;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return jsonResponse({ error: "Requête JSON invalide." }, 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return jsonResponse({ error: "Corps de requête invalide." }, 400);
    }
    const inviteId = String(body?.inviteId ?? "");
    const restaurantId = String(body?.restaurantId ?? "");
    if (!/^[A-Za-z0-9_-]{20,32}$/.test(inviteId) || !/^[0-9a-f-]{36}$/i.test(restaurantId)) {
      return jsonResponse({ error: "Informations d'invitation invalides." }, 400);
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false
      },
      global: {
        headers: { Authorization: authorization }
      }
    });

    const { data: userData, error: userError } = await supabase.auth.getUser(token);
    const user = userData?.user;
    if (userError || !user) {
      return jsonResponse({ error: "Ta session Atlas a expiré. Reconnecte-toi puis réessaie." }, 401);
    }

    const { data: membership, error: membershipError } = await supabase
      .from("restaurant_members")
      .select("restaurant_id, roles, status")
      .eq("restaurant_id", restaurantId)
      .eq("user_id", user.id)
      .eq("status", "active")
      .maybeSingle();

    if (membershipError) {
      console.error("Erreur de vérification du membre Atlas:", membershipError);
      return jsonResponse({ error: "Impossible de vérifier les droits sur ce restaurant." }, 500);
    }

    const roles = Array.isArray(membership?.roles) ? membership.roles : [];
    if (!membership || !roles.some((role: string) => role === "owner" || role === "manager")) {
      return jsonResponse({ error: "Seul un propriétaire ou un responsable peut envoyer une invitation." }, 403);
    }

    const { data: state, error: stateError } = await supabase
      .from("restaurant_app_state")
      .select("payload")
      .eq("restaurant_id", restaurantId)
      .maybeSingle();

    if (stateError) {
      console.error("Erreur de lecture de l'état Atlas:", stateError);
      return jsonResponse({ error: "Impossible de retrouver cette invitation dans le cloud." }, 500);
    }

    const invitation = state?.payload?.employeeInvitations?.[inviteId];
    if (
      !invitation ||
      invitation.type !== "atlas-employee-demo" ||
      invitation.version !== 1 ||
      invitation.inviteId !== inviteId ||
      !invitation.employee
    ) {
      return jsonResponse({ error: "Cette invitation n'existe pas dans le cloud ou a été supprimée." }, 404);
    }

    const email = String(invitation.employee.email ?? "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return jsonResponse({ error: "Aucune adresse e-mail valide n'est enregistrée pour cet employé." }, 400);
    }

    const resendApiKey = Deno.env.get("RESEND_API_KEY") ?? "";
    const fromEmail = Deno.env.get("ATLAS_EMAIL_FROM") ?? "";
    if (!resendApiKey || !fromEmail) {
      return jsonResponse({
        error: "Le service e-mail n'est pas encore configuré. Ajoute RESEND_API_KEY et ATLAS_EMAIL_FROM dans Supabase → Edge Functions → Secrets."
      }, 503);
    }

    const { data: restaurant, error: restaurantError } = await supabase
      .from("restaurants")
      .select("name")
      .eq("id", restaurantId)
      .maybeSingle();

    if (restaurantError) {
      console.error("Erreur de lecture du restaurant Atlas:", restaurantError);
    }

    const restaurantName = String(restaurant?.name || invitation.restaurantName || "ton restaurant");
    const firstName = String(invitation.employee.firstName || "Bonjour");
    const lastName = String(invitation.employee.lastName || "");
    const role = String(invitation.employee.role || "équipe");
    const fullName = [firstName, lastName].filter(Boolean).join(" ");
    const inviteUrl = `${APP_BASE_URL}/employee.html#i=${encodeURIComponent(inviteId)}`;

    const safeName = escapeHtml(firstName);
    const safeFullName = escapeHtml(fullName);
    const safeRole = escapeHtml(role);
    const safeRestaurant = escapeHtml(restaurantName);
    const safeUrl = escapeHtml(inviteUrl);

    const emailPayload = {
      from: fromEmail,
      to: [email],
      subject: `Invitation à rejoindre ${restaurantName} sur Atlas`,
      html: `
        <div style="margin:0;padding:36px 16px;background:#f3f5f9;font-family:Arial,Helvetica,sans-serif;color:#172033">
          <div style="max-width:560px;margin:0 auto;padding:36px;background:#ffffff;border:1px solid #e5e9f1;border-radius:18px">
            <div style="font-size:13px;font-weight:800;letter-spacing:3px;color:#4968d8">ATLAS</div>
            <h1 style="margin:24px 0 12px;font-size:26px">Bienvenue dans l'équipe !</h1>
            <p style="font-size:16px;line-height:1.6">Bonjour ${safeName},</p>
            <p style="font-size:16px;line-height:1.6">Tu as été invité(e) à rejoindre <strong>${safeRestaurant}</strong> sur Atlas en tant que <strong>${safeRole}</strong>.</p>
            <p style="margin:28px 0">
              <a href="${safeUrl}" style="display:inline-block;padding:14px 22px;background:#4968d8;color:#ffffff;text-decoration:none;border-radius:10px;font-weight:700">Ouvrir mon invitation</a>
            </p>
            <p style="font-size:13px;line-height:1.6;color:#667085">Si le bouton ne fonctionne pas, copie ce lien dans ton navigateur :</p>
            <p style="font-size:13px;line-height:1.6;word-break:break-all"><a href="${safeUrl}" style="color:#4968d8">${safeUrl}</a></p>
            <p style="margin-top:30px;font-size:12px;color:#98a2b3">Invitation destinée à ${safeFullName}. Si tu ne connais pas ce restaurant, tu peux ignorer ce message.</p>
          </div>
        </div>
      `,
      text: `Bonjour ${firstName}, tu as été invité(e) à rejoindre ${restaurantName} sur Atlas en tant que ${role}. Ouvre cette invitation : ${inviteUrl}`
    };

    const resendResponse = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${resendApiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `atlas-employee-invite-${inviteId}`
      },
      body: JSON.stringify(emailPayload)
    });

    const resendResult = await resendResponse.json().catch(() => ({}));
    if (!resendResponse.ok) {
      console.error("Resend a refusé l'envoi:", resendResponse.status, resendResult);
      const providerMessage = String(resendResult?.message || resendResult?.error || "");
      const message = resendResponse.status === 403
        ? "Resend refuse cet expéditeur ou ce destinataire. Vérifie que le domaine de l'adresse d'envoi est validé dans Resend."
        : providerMessage || "Le fournisseur e-mail n'a pas accepté l'envoi. Vérifie la configuration Resend.";
      return jsonResponse({ error: message }, 502);
    }

    return jsonResponse({
      sent: true,
      emailId: String(resendResult?.id || ""),
      recipient: email
    });
  } catch (error) {
    console.error("Erreur send-employee-invite:", error);
    return jsonResponse({
      error: "Une erreur interne est survenue pendant l'envoi de l'invitation. Réessaie plus tard."
    }, 500);
  }
});
