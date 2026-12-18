import { createClient } from "npm:@supabase/supabase-js@2.120.1";

const SUPABASE_URL = "https://tlvnwsttxpqevxuhjtlm.supabase.co";
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const APP_ORIGIN = "https://ledavjr.github.io";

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

function isObject(value: unknown): value is Record<string, any> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}
function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}
function getAvatarKey(employee: Record<string, any>): string {
  const fullName = [employee.firstName, employee.lastName].filter(Boolean).join(" ").trim();
  return fullName.toLocaleLowerCase("fr-FR").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ");
}
function safeInvitation(invitation: Record<string, any>, inviteId: string): Record<string, unknown> {
  return {
    type: "atlas-employee-demo",
    version: 1,
    inviteId,
    createdAt: String(invitation.createdAt || ""),
    employee: {
      firstName: String(invitation.employee?.firstName || ""),
      lastName: String(invitation.employee?.lastName || ""),
      role: String(invitation.employee?.role || "équipe")
    },
    restaurantName: String(invitation.restaurantName || "Le restaurant"),
    accessEnabled: invitation.accessEnabled !== false,
    snapshot: {}
  };
}
function safeTeamEmployees(source: Record<string, any>, currentInviteId: string, currentInvitation: Record<string, any>): Record<string, unknown>[] {
  const people = new Map<string, Record<string, unknown>>();
  if (Array.isArray(source.employees)) {
    for (const raw of source.employees.slice(0, 200)) {
      if (!isObject(raw)) continue;
      const id = String(raw.id || "");
      if (!/^[A-Za-z0-9_-]{6,80}$/.test(id)) continue;
      const firstName = String(raw.firstName || "").slice(0, 80);
      const lastName = String(raw.lastName || "").slice(0, 80);
      if (!firstName && !lastName) continue;
      people.set(id, {
        id,
        firstName,
        lastName,
        role: String(raw.role || "équipe").slice(0, 80)
      });
    }
  }

  const invitations = isObject(source.employeeInvitations) ? source.employeeInvitations : {};
  for (const [id, raw] of Object.entries(invitations)) {
    if (people.has(id) || !isObject(raw) || !isObject(raw.employee) || !/^[A-Za-z0-9_-]{6,80}$/.test(id)) continue;
    people.set(id, {
      id,
      firstName: String(raw.employee.firstName || "").slice(0, 80),
      lastName: String(raw.employee.lastName || "").slice(0, 80),
      role: String(raw.employee.role || "équipe").slice(0, 80)
    });
  }

  if (!people.has(currentInviteId)) {
    people.set(currentInviteId, {
      id: currentInviteId,
      firstName: String(currentInvitation.employee?.firstName || "").slice(0, 80),
      lastName: String(currentInvitation.employee?.lastName || "").slice(0, 80),
      role: String(currentInvitation.employee?.role || "équipe").slice(0, 80)
    });
  }

  return Array.from(people.values()).sort((left: any, right: any) =>
    String(left.lastName || "").localeCompare(String(right.lastName || ""), "fr") ||
    String(left.firstName || "").localeCompare(String(right.firstName || ""), "fr")
  );
}

function safeEmployeeSchedules(source: Record<string, any>, people: Record<string, unknown>[]): Record<string, unknown> {
  const rawSchedules = isObject(source.employeeSchedules) ? source.employeeSchedules : {};
  const allowedIds = new Set(people.map(person => String(person.id || "")));
  const result: Record<string, unknown> = {};
  const safeTime = (value: unknown): string => {
    const time = String(value || "");
    return /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? time : "";
  };

  for (const [inviteId, raw] of Object.entries(rawSchedules).slice(0, 200)) {
    if (!allowedIds.has(inviteId) || !/^[A-Za-z0-9_-]{6,80}$/.test(inviteId) || !isObject(raw)) continue;
    const sourceDays = Array.isArray(raw.days) ? raw.days : [];
    const days = Array.from({ length: 7 }, (_, dayIndex) => {
      const slots = Array.isArray(sourceDays[dayIndex]?.slots) ? sourceDays[dayIndex].slots : [];
      return {
        slots: [0, 1].map(slotIndex => ({
          start: safeTime(slots[slotIndex]?.start),
          end: safeTime(slots[slotIndex]?.end)
        }))
      };
    });
    result[inviteId] = {
      days,
      updatedAt: String(raw.updatedAt || "").slice(0, 60)
    };
  }
  return result;
}

function safeEmployeePayload(row: Record<string, any>, inviteId: string, invitation: Record<string, any>): Record<string, unknown> {
  const source = isObject(row.payload) ? row.payload : {};
  const sessionMap = isObject(source.employeePadSessionsByEmployee) ? source.employeePadSessionsByEmployee : {};
  const session = isObject(sessionMap[inviteId]) ? sessionMap[inviteId] : null;
  const avatarKey = getAvatarKey(invitation.employee || {});
  const avatars = isObject(source.employeeAvatars) && avatarKey && typeof source.employeeAvatars[avatarKey] === "string"
    ? { [avatarKey]: source.employeeAvatars[avatarKey] }
    : {};
  const teamEmployees = safeTeamEmployees(source, inviteId, invitation);
  const employeeSchedules = safeEmployeeSchedules(source, teamEmployees);
  if (invitation.accessEnabled === false) {
    return {
      employeeInvitations: { [inviteId]: safeInvitation(invitation, inviteId) },
      employees: teamEmployees,
      employeeSchedules,
      reservations: Array.isArray(source.reservations) ? source.reservations : [],
      restaurantPhone: typeof source.restaurantPhone === "string" ? source.restaurantPhone : ""
    };
  }
  return {
    employeeInvitations: { [inviteId]: safeInvitation(invitation, inviteId) },
    employees: teamEmployees,
    employeeSchedules,
    stockAreas: Array.isArray(source.stockAreas) ? source.stockAreas : [],
    stockCategories: Array.isArray(source.stockCategories) ? source.stockCategories : [],
    stockProducts: Array.isArray(source.stockProducts) ? source.stockProducts : [],
    floorPlans: isObject(source.floorPlans) ? source.floorPlans : {},
    floorPlanRooms: Array.isArray(source.floorPlanRooms) ? source.floorPlanRooms : [],
    floorPlanConfigured: Boolean(source.floorPlanConfigured),
    floorPlanTableStates: isObject(source.floorPlanTableStates) ? source.floorPlanTableStates : {},
    reservations: Array.isArray(source.reservations) ? source.reservations : [],
    requests: Array.isArray(source.requests) ? source.requests : [],
    restaurantPhone: typeof source.restaurantPhone === "string" ? source.restaurantPhone : "",
    employeePadSessionsByEmployee: session ? { [inviteId]: session } : {},
    employeeAvatars: avatars
  };
}

const kioskPinAttempts = new Map<string, { count: number; resetAt: number }>();
async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map(byte => byte.toString(16).padStart(2, "0")).join("");
}
async function authenticateKioskPin(admin: ReturnType<typeof createClient>, pin: string, ip: string) {
  const now = Date.now();
  const attempt = kioskPinAttempts.get(ip);
  if (attempt && attempt.resetAt > now && attempt.count >= 8) return { limited: true, inviteId: null };
  if (!attempt || attempt.resetAt <= now) kioskPinAttempts.set(ip, { count: 1, resetAt: now + 900000 });
  else kioskPinAttempts.set(ip, { count: attempt.count + 1, resetAt: attempt.resetAt });
  const pinHash = await sha256Hex(pin);
  let match: string | null = null;
  for (let offset = 0; offset < 10000; offset += 500) {
    const { data, error } = await admin.from("restaurant_app_state").select("payload").range(offset, offset + 499);
    if (error) throw error;
    const rows = Array.isArray(data) ? data : [];
    for (const row of rows) {
      const payload = isObject(row.payload) ? row.payload : {};
      const hashes = isObject(payload.employeePinHashes) ? payload.employeePinHashes : {};
      const invitations = isObject(payload.employeeInvitations) ? payload.employeeInvitations : {};
      for (const [id, savedHash] of Object.entries(hashes)) {
        const invitation = invitations[id];
        if (savedHash === pinHash && isObject(invitation) && invitation.type === "atlas-employee-demo" && invitation.version === 1 && invitation.inviteId === id && isObject(invitation.employee)) {
          if (match) return { limited: false, inviteId: null };
          match = id;
        }
      }
    }
    if (rows.length < 500) break;
  }
  if (match) { kioskPinAttempts.delete(ip); return { limited: false, inviteId: match }; }
  return { limited: false, inviteId: null };
}

async function findInviteState(admin: ReturnType<typeof createClient>, inviteId: string) {
  const pageSize = 500;
  for (let offset = 0; offset < 10000; offset += pageSize) {
    const { data, error } = await admin
      .from("restaurant_app_state")
      .select("restaurant_id,payload,revision")
      .range(offset, offset + pageSize - 1);
    if (error) throw error;
    const rows = Array.isArray(data) ? data : [];
    for (const row of rows) {
      const invitations = isObject(row.payload?.employeeInvitations) ? row.payload.employeeInvitations : {};
      const invitation = invitations[inviteId];
      if (
        isObject(invitation) &&
        invitation.type === "atlas-employee-demo" &&
        invitation.version === 1 &&
        invitation.inviteId === inviteId &&
        isObject(invitation.employee)
      ) {
        return { row, invitation };
      }
    }
    if (rows.length < pageSize) break;
  }
  return null;
}
function mergeServiceOrders(existing: unknown, incoming: unknown): any[] {
  const current = Array.isArray(existing) ? existing : [];
  const output = current.slice();
  const seen = new Set(current.map((order: any) => String(order?.id || "")));
  if (!Array.isArray(incoming)) return output;
  for (const raw of incoming.slice(0, 100)) {
    if (!isObject(raw)) continue;
    const id = String(raw.id || "");
    if (!/^ticket-[A-Za-z0-9_-]{6,80}$/.test(id) || seen.has(id) || raw.source !== "employee-pad") continue;
    const items = Array.isArray(raw.items) ? raw.items.slice(0, 100).filter((item: any) => isObject(item)) : [];
    output.unshift({
      id,
      tableName: String(raw.tableName || "Table").slice(0, 80),
      guests: Math.max(1, Math.min(50, Number(raw.guests) || 1)),
      roomName: String(raw.roomName || "").slice(0, 80),
      createdAt: String(raw.createdAt || new Date().toISOString()),
      serverSentAt: String(raw.serverSentAt || new Date().toISOString()),
      employeeSessionId: String(raw.employeeSessionId || "").slice(0, 100),
      items: items.map((item: any) => ({
        productId: String(item.productId || "").slice(0, 100),
        name: String(item.name || "").slice(0, 120),
        quantity: Math.max(0, Number(item.quantity) || 0),
        unit: String(item.unit || "unité").slice(0, 30),
        price: Math.max(0, Number(item.price) || 0),
        categoryName: String(item.categoryName || "").slice(0, 100),
        areaId: String(item.areaId || "").slice(0, 100),
        areaName: String(item.areaName || "").slice(0, 100),
        station: item.station === "bar" ? "bar" : "cuisine"
      })),
      stationStatus: isObject(raw.stationStatus) ? raw.stationStatus : {},
      stationReceivedAt: isObject(raw.stationReceivedAt) ? raw.stationReceivedAt : {},
      stationCompletedAt: isObject(raw.stationCompletedAt) ? raw.stationCompletedAt : {},
      closed: false,
      source: "employee-pad",
      employeeName: String(raw.employeeName || "").slice(0, 120)
    });
    seen.add(id);
  }
  return output;
}
function mergeEmployeePayload(currentPayload: Record<string, any>, incoming: Record<string, any>, inviteId: string, invitation: Record<string, any>): Record<string, any> {
  const next = clone(currentPayload);
  if (invitation.accessEnabled === false) {
    const currentReservations = Array.isArray(next.reservations) ? next.reservations : [];
    const knownIds = new Set(currentReservations.map((item: any) => String(item?.id || "")));
    const additions: Record<string, unknown>[] = [];
    if (Array.isArray(incoming.reservations) && incoming.reservations.length <= 5000) {
      for (const raw of incoming.reservations) {
        if (!isObject(raw)) continue;
        const id = String(raw.id || "");
        const name = String(raw.name || "").trim();
        const date = String(raw.date || "").trim();
        const guests = Number(raw.guests);
        if (!/^emp-res-[A-Za-z0-9_-]{6,80}$/.test(id) || knownIds.has(id)) continue;
        if (!name || name.length > 120 || !date || date.length > 60) continue;
        if (!Number.isInteger(guests) || guests < 1 || guests > 50) continue;
        additions.push({
          id,
          name,
          phone: String(raw.phone || "").slice(0, 40),
          email: String(raw.email || "").slice(0, 160),
          guests,
          date,
          table: String(raw.table || "").slice(0, 80),
          notes: String(raw.notes || "").slice(0, 1000),
          status: "confirmed",
          source: "employee-demo"
        });
        knownIds.add(id);
      }
    }
    next.reservations = [...additions, ...currentReservations];
    return next;
  }
  if (Array.isArray(incoming.stockProducts) && Array.isArray(next.stockProducts)) {
    const quantities = new Map<string, number>();
    for (const product of incoming.stockProducts) {
      if (!isObject(product) || !product.id) continue;
      const quantity = Number(product.quantity);
      if (Number.isFinite(quantity) && quantity >= 0) quantities.set(String(product.id), quantity);
    }
    next.stockProducts = next.stockProducts.map((product: any) => {
      const quantity = quantities.get(String(product?.id || ""));
      return quantity === undefined ? product : { ...product, quantity };
    });
  }
  if (isObject(incoming.floorPlanTableStates)) {
    const states = isObject(next.floorPlanTableStates) ? { ...next.floorPlanTableStates } : {};
    for (const [tableId, isOpen] of Object.entries(incoming.floorPlanTableStates)) {
      if (tableId.length <= 160 && typeof isOpen === "boolean") states[tableId] = isOpen;
    }
    next.floorPlanTableStates = states;
  }
  if (Array.isArray(incoming.reservations) && incoming.reservations.length <= 5000) {
    next.reservations = clone(incoming.reservations);
  }
  if (Array.isArray(incoming.requests) && incoming.requests.length <= 5000) {
    next.requests = clone(incoming.requests);
  }
  next.serviceOrders = mergeServiceOrders(next.serviceOrders, incoming.serviceOrders);

  const avatarKey = getAvatarKey(invitation.employee || {});
  if (avatarKey && isObject(incoming.employeeAvatars) && Object.prototype.hasOwnProperty.call(incoming.employeeAvatars, avatarKey)) {
    const avatar = incoming.employeeAvatars[avatarKey];
    const avatars = isObject(next.employeeAvatars) ? { ...next.employeeAvatars } : {};
    if (typeof avatar === "string" && avatar.startsWith("data:image/") && avatar.length <= 700000) avatars[avatarKey] = avatar;
    else if (avatar === null || avatar === "") delete avatars[avatarKey];
    next.employeeAvatars = avatars;
  }

  const incomingSessions = isObject(incoming.employeePadSessionsByEmployee)
    ? incoming.employeePadSessionsByEmployee[inviteId]
    : null;
  if (isObject(incomingSessions)) {
    const sessions = isObject(next.employeePadSessionsByEmployee) ? { ...next.employeePadSessionsByEmployee } : {};
    const employee = {
      firstName: String(invitation.employee?.firstName || ""),
      lastName: String(invitation.employee?.lastName || ""),
      role: String(invitation.employee?.role || "équipe")
    };
    sessions[inviteId] = {
      inviteId,
      employee,
      activeTables: Array.isArray(incomingSessions.activeTables) ? clone(incomingSessions.activeTables.slice(0, 100)) : [],
      completedOrders: Array.isArray(incomingSessions.completedOrders) ? clone(incomingSessions.completedOrders.slice(0, 100)) : [],
      updatedAt: new Date().toISOString()
    };
    next.employeePadSessionsByEmployee = sessions;
    const entries = Object.values(sessions).filter((entry: any) => isObject(entry));
    next.employeePadSessions = {
      employee: entries.length === 1 ? entries[0].employee : null,
      activeTables: entries.flatMap((entry: any) => Array.isArray(entry.activeTables) ? entry.activeTables : []),
      completedOrders: entries.flatMap((entry: any) => Array.isArray(entry.completedOrders) ? entry.completedOrders : []),
      updatedAt: new Date().toISOString()
    };
  }

  return next;
}
Deno.serve(async (request: Request) => {
  const origin = request.headers.get("origin") ?? "";
  if (origin && origin !== APP_ORIGIN) return jsonResponse({ ok: false, error: "Origine non autorisée." }, 403);
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return jsonResponse({ ok: false, error: "Méthode non autorisée." }, 405);
  if (!SERVICE_ROLE_KEY) return jsonResponse({ ok: false, error: "Le service sécurisé du PAD n'est pas encore configuré sur Supabase." }, 503);

  try {
    const contentLength = Number(request.headers.get("content-length") || "0");
    if (contentLength > 1500000) return jsonResponse({ ok: false, error: "La requête est trop volumineuse." }, 413);
    const body = await request.json().catch(() => ({}));
    const inviteId = String(body?.inviteId || "");
    const action = String(body?.action || "");
    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false }
    });
    if (action === "authenticate-pin") {
      const pin = String(body?.pin || "");
      if (!/^\d{4}$/.test(pin)) return jsonResponse({ ok: false, error: "Code incorrect." }, 400);
      const ip = String(request.headers.get("x-forwarded-for") || request.headers.get("cf-connecting-ip") || "unknown").split(",")[0].trim().slice(0, 100);
      const result = await authenticateKioskPin(admin, pin, ip);
      if (result.limited) return jsonResponse({ ok: false, error: "Trop de tentatives. Réessaie dans 15 minutes." }, 429);
      if (!result.inviteId) return jsonResponse({ ok: false, error: "Code incorrect ou non configuré." }, 401);
      return jsonResponse({ ok: true, inviteId: result.inviteId });
    }
    if (!/^[A-Za-z0-9_-]{6,80}$/.test(inviteId)) return jsonResponse({ ok: false, error: "Lien d'invitation invalide." }, 400);
    if (action !== "load" && action !== "save" && action !== "register-pin") return jsonResponse({ ok: false, error: "Action PAD inconnue." }, 400);
    const found = await findInviteState(admin, inviteId);
    if (!found) return jsonResponse({ ok: true, revoked: true });

    const row = found.row as Record<string, any>;
    const invitation = found.invitation as Record<string, any>;
    if (action === "load") {
      return jsonResponse({
        ok: true,
        revision: Number(row.revision) || 0,
        accessEnabled: invitation.accessEnabled !== false,
        payload: safeEmployeePayload(row, inviteId, invitation)
      });
    }

    if (action === "register-pin") {
      const pinHash = String(body.pinHash || "");
      if (!/^[a-f0-9]{64}$/i.test(pinHash)) return jsonResponse({ ok: false, error: "Code personnel invalide." }, 400);
      const payload = isObject(row.payload) ? clone(row.payload) : {};
      const hashes = isObject(payload.employeePinHashes) ? { ...payload.employeePinHashes } : {};
      const previousHash = String(hashes[inviteId] || "");
      const duplicatePin = Object.entries(hashes).some(([otherId, otherHash]) => otherId !== inviteId && otherHash === pinHash);
      if (duplicatePin) return jsonResponse({ ok: false, error: "Ce code est déjà utilisé par un autre collaborateur. Choisis un autre code sur ton PAD." }, 409);
      if (previousHash && previousHash !== pinHash) return jsonResponse({ ok: false, error: "Un code personnel est déjà enregistré. Contacte le responsable pour le réinitialiser." }, 409);
      if (!previousHash) {
        hashes[inviteId] = pinHash;
        payload.employeePinHashes = hashes;
        const { data: updated, error: updateError } = await admin.from("restaurant_app_state")
          .update({ payload, revision: (Number(row.revision) || 0) + 1, updated_at: new Date().toISOString() })
          .eq("restaurant_id", row.restaurant_id)
          .eq("revision", Number(row.revision) || 0)
          .select("revision")
          .maybeSingle();
        if (updateError) throw updateError;
        if (!updated) return jsonResponse({ ok: false, error: "Le cloud a changé. Réessaie dans quelques secondes." }, 409);
        row.payload = payload;
        row.revision = (Number(row.revision) || 0) + 1;
      }
      return jsonResponse({ ok: true, saved: true, revision: Number(row.revision) || 0 });
    }

    if (!isObject(body.payload)) return jsonResponse({ ok: false, error: "Données PAD invalides." }, 400);
    const expectedRevision = Number(body.expectedRevision);
    if (!Number.isInteger(expectedRevision) || expectedRevision < 0) {
      return jsonResponse({ ok: false, error: "Version de synchronisation invalide." }, 400);
    }
    const currentRevision = Number(row.revision) || 0;
    if (expectedRevision !== currentRevision) {
      return jsonResponse({
        ok: true,
        saved: false,
        conflict: true,
        revision: currentRevision,
        accessEnabled: invitation.accessEnabled !== false,
        payload: safeEmployeePayload(row, inviteId, invitation)
      });
    }

    const merged = mergeEmployeePayload(row.payload || {}, body.payload, inviteId, invitation);
    const sourceClientId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(body.sourceClientId || ""))
      ? String(body.sourceClientId)
      : null;
    const { data: updated, error: updateError } = await admin
      .from("restaurant_app_state")
      .update({
        payload: merged,
        revision: currentRevision + 1,
        source_client_id: sourceClientId,
        updated_at: new Date().toISOString()
      })
      .eq("restaurant_id", row.restaurant_id)
      .eq("revision", currentRevision)
      .select("revision")
      .maybeSingle();

    if (updateError) throw updateError;
    if (!updated) {
      const latest = await findInviteState(admin, inviteId);
      if (!latest) return jsonResponse({ ok: false, error: "Cette invitation a été désactivée." }, 404);
      return jsonResponse({
        ok: true,
        saved: false,
        conflict: true,
        revision: Number(latest.row.revision) || 0,
        payload: safeEmployeePayload(latest.row, inviteId, latest.invitation)
      });
    }
    const savedRow = { ...row, payload: merged, revision: currentRevision + 1 };
    return jsonResponse({
      ok: true,
      saved: true,
      revision: currentRevision + 1,
      accessEnabled: invitation.accessEnabled !== false,
      payload: safeEmployeePayload(savedRow, inviteId, invitation)
    });
  } catch (error) {
    console.error("Erreur employee-pad-sync:", error);
    return jsonResponse({ ok: false, error: "Erreur interne lors de la synchronisation du PAD." }, 500);
  }
});
