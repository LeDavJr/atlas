import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.120.1";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8"
};
function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}
function safeRestaurantContext(payload: Record<string, any>) {
  const employees = Array.isArray(payload.employees) ? payload.employees.slice(0, 100).map((item: any) => ({
    firstName: item?.firstName || item?.name || "",
    lastName: item?.lastName || "",
    position: item?.position || item?.role || item?.jobTitle || "",
    active: item?.active !== false && item?.accessEnabled !== false
  })) : [];
  const products = Array.isArray(payload.stockProducts) ? payload.stockProducts.slice(0, 150).map((item: any) => ({
    name: item?.name || item?.label || "",
    quantity: item?.quantity ?? item?.stock ?? null,
    unit: item?.unit || "",
    category: item?.categoryName || item?.category || "",
    area: item?.area || ""
  })) : [];
  const reservations = Array.isArray(payload.reservations) ? payload.reservations.slice(0, 100).map((item: any) => ({
    date: item?.date || item?.reservationDate || "",
    time: item?.time || item?.reservationTime || "",
    guests: item?.guests || item?.covers || item?.people || null,
    status: item?.status || "",
    table: item?.tableName || item?.table || "",
    area: item?.area || item?.room || ""
  })) : [];
  const schedules = payload.employeeSchedules && typeof payload.employeeSchedules === "object" ? payload.employeeSchedules : {};
  const menus = Array.isArray(payload.stockMenus) ? payload.stockMenus.slice(0, 80).map((item: any) => ({
    name: item?.name || "",
    price: item?.price ?? null,
    available: item?.available !== false
  })) : [];
  return {
    employees, products, reservations, employeeSchedules: schedules, menus,
    stockAreas: Array.isArray(payload.stockAreas) ? payload.stockAreas : [],
    stockCategories: Array.isArray(payload.stockCategories) ? payload.stockCategories : [],
    floorPlanRooms: Array.isArray(payload.floorPlanRooms) ? payload.floorPlanRooms : [],
    floorPlans: payload.floorPlans && typeof payload.floorPlans === "object" ? payload.floorPlans : {}
  };
}
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ ok: false, error: "Méthode non autorisée." }, 405);
  try {
    const authorization = req.headers.get("Authorization") || "";
    const token = authorization.replace(/^Bearer\s+/i, "");
    if (!token) return json({ ok: false, error: "Connexion requise." }, 401);
    const url = Deno.env.get("SUPABASE_URL") || "";
    const secretKeys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}");
    const secretKey = secretKeys.default || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    if (!url || !secretKey) return json({ ok: false, error: "Configuration sécurisée Supabase indisponible." }, 503);
    const admin = createClient(url, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: userData, error: userError } = await admin.auth.getUser(token);
    if (userError || !userData.user) return json({ ok: false, error: "Session invalide ou expirée." }, 401);

    const body = await req.json();
    const restaurantId = String(body?.restaurantId || "");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(restaurantId)) {
      return json({ ok: false, error: "Restaurant invalide." }, 400);
    }
    const { data: membership, error: membershipError } = await admin.from("restaurant_members")
      .select("roles,status").eq("restaurant_id", restaurantId).eq("user_id", userData.user.id).maybeSingle();
    if (membershipError) throw membershipError;
    if (!membership || membership.status !== "active" || !Array.isArray(membership.roles) || !membership.roles.includes("owner")) {
      return json({ ok: false, error: "ATLAS Intelligence est réservé au propriétaire de cet établissement." }, 403);
    }
    const { data: state, error: stateError } = await admin.from("restaurant_app_state")
      .select("payload").eq("restaurant_id", restaurantId).maybeSingle();
    if (stateError) throw stateError;
    if (!state?.payload) return json({ ok: false, error: "Les données du restaurant ne sont pas encore disponibles." }, 404);

    const apiKey = Deno.env.get("GEMINI_API_KEY") || "";
    if (!apiKey) return json({ ok: false, error: "Le service IA n'est pas encore configuré. Ajoute GEMINI_API_KEY dans les secrets des Edge Functions Supabase." }, 503);
    const incoming = Array.isArray(body?.messages) ? body.messages.slice(-20) : [];
    const conversation = incoming.filter((item: any) =>
      item && (item.role === "user" || item.role === "assistant") &&
      typeof item.content === "string" && item.content.trim().length > 0
    ).map((item: any) => ({ role: item.role, content: item.content.slice(0, 4000) }));
    if (!conversation.length || conversation[conversation.length - 1].role !== "user") {
      return json({ ok: false, error: "Message utilisateur manquant." }, 400);
    }
    const restaurant = await admin.from("restaurants").select("name,timezone").eq("id", restaurantId).maybeSingle();
    const system = [
      "Tu es ATLAS Intelligence, l'assistant intégré au logiciel de gestion de restaurant ATLAS.",
      "Réponds en français, avec un ton professionnel, naturel, direct et utile.",
      "Tu peux consulter le contexte réel fourni ci-dessous pour répondre aux questions sur le restaurant.",
      "IMPORTANT : dans cette première version, tu es en consultation uniquement. Tu ne disposes d'aucun outil pour modifier ATLAS. Ne prétends jamais avoir créé, modifié, supprimé, envoyé ou enregistré quoi que ce soit.",
      "Si on te demande une action, explique que tu peux préparer et conseiller, mais que l'exécution directe sera activée dans une prochaine étape.",
      "N'invente jamais de stock, réservation, employé, horaire, chiffre ou résultat. Si une donnée manque, dis-le.",
      "Ne révèle jamais les PIN, hash, tokens, clés, données d'authentification, coordonnées personnelles des clients ni informations internes non nécessaires.",
      "Pour les demandes météo, actualités ou informations externes, utilise la recherche web intégrée si elle est disponible. Distingue clairement les informations externes des données du restaurant.",
      "Restaurant : " + String(restaurant.data?.name || "Établissement ATLAS") + " (fuseau : " + String(restaurant.data?.timezone || "Europe/Paris") + ").",
      "Contexte opérationnel autorisé (données expurgées) : " + JSON.stringify(safeRestaurantContext(state.payload || {}))
    ].join("\n\n");
    const model = Deno.env.get("GEMINI_MODEL") || "gemini-3.5-flash-lite";
    const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent", {
      method: "POST",
      headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: conversation.map((item: any) => ({
          role: item.role === "assistant" ? "model" : "user",
          parts: [{ text: item.content }]
        })),
        tools: [{ google_search: {} }],
        generationConfig: { maxOutputTokens: 1200, temperature: 0.4 }
      })
    });
    const result = await response.json();
    if (!response.ok) {
      console.error("Gemini API error:", response.status, JSON.stringify(result).slice(0, 1500));
      const apiMessage = String(result?.error?.message || "");
      if (response.status === 429) return json({ ok: false, error: "Le quota gratuit Gemini est momentanément atteint. Réessaie plus tard ou vérifie les limites dans Google AI Studio." }, 429);
      if (response.status === 403) return json({ ok: false, error: "Google refuse l'accès à l'API Gemini pour ce projet. Vérifie que le projet est bien éligible à l'offre gratuite dans AI Studio." }, 403);
      if (response.status === 400) return json({ ok: false, error: "Gemini a refusé la requête. Vérifie le modèle et les paramètres de l'API." }, 502);
      if (response.status === 503) return json({ ok: false, error: "Gemini est momentanément surchargé. Réessaie dans quelques instants." }, 503);
      return json({ ok: false, error: "Le service Gemini a rencontré une erreur (" + response.status + "). " + apiMessage.slice(0, 180) }, 502);
    }
    const reply = Array.isArray(result?.candidates?.[0]?.content?.parts)
      ? result.candidates[0].content.parts.filter((part: any) => typeof part.text === "string").map((part: any) => part.text).join("\n").trim()
      : "";
    if (!reply) return json({ ok: false, error: "Gemini n'a pas renvoyé de réponse exploitable." }, 502);
    return json({ ok: true, reply, model: model });
  } catch (error) {
    console.error("atlas-intelligence error:", error);
    return json({ ok: false, error: "Erreur interne du service ATLAS Intelligence." }, 500);
  }
});