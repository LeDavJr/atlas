import { createClient } from "npm:@supabase/supabase-js@2.120.1";
import { createPadSessionToken, verifyPadSessionToken, createManagerSessionToken, verifyManagerSessionToken } from "../_shared/pad-session-auth.ts";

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
    pinResetAt: String(invitation.pinResetAt || ""),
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
  const invitations = isObject(source.employeeInvitations) ? source.employeeInvitations : {};
  const sharedSessions: Record<string, unknown> = {};
  for (const [ownerId, rawSession] of Object.entries(sessionMap).slice(0, 200)) {
    if (!isObject(rawSession)) continue;
    if (ownerId === inviteId) {
      sharedSessions[ownerId] = rawSession;
      continue;
    }
    const ownerInvitation = isObject(invitations[ownerId]) ? invitations[ownerId] : {};
    const ownerEmployee = isObject(rawSession.employee) ? rawSession.employee : ownerInvitation.employee || {};
    const ownerName = [ownerEmployee.firstName, ownerEmployee.lastName].filter(Boolean).join(" ").slice(0, 120);
    const activeTables = (Array.isArray(rawSession.activeTables) ? rawSession.activeTables : []).slice(0, 100)
      .filter((table: any) => isObject(table))
      .map((table: any) => ({
        ...clone(table),
        id: String(table.id || "").slice(0, 100),
        tableName: String(table.tableName || "Table").slice(0, 80),
        guests: Math.max(1, Math.min(50, Number(table.guests) || 1)),
        employeeName: ownerName,
        employeeSessionKey: ownerId,
        ownerInviteId: ownerId,
        items: (Array.isArray(table.items) ? table.items : []).slice(0, 300),
        sentOrders: (Array.isArray(table.sentOrders) ? table.sentOrders : []).slice(0, 200)
      }));
    sharedSessions[ownerId] = {
      ...clone(rawSession),
      inviteId: ownerId,
      employee: { firstName: String(ownerEmployee.firstName || "").slice(0, 80), lastName: String(ownerEmployee.lastName || "").slice(0, 80), role: String(ownerEmployee.role || "équipe").slice(0, 80) },
      activeTables,
      completedOrders: (Array.isArray(rawSession.completedOrders) ? rawSession.completedOrders : []).slice(0, 100),
      updatedAt: String(rawSession.updatedAt || "").slice(0, 60)
    };
  }
  const avatarKey = getAvatarKey(invitation.employee || {});
  const avatars = isObject(source.employeeAvatars) && avatarKey && typeof source.employeeAvatars[avatarKey] === "string"
    ? { [avatarKey]: source.employeeAvatars[avatarKey] }
    : {};
  const teamEmployees = safeTeamEmployees(source, inviteId, invitation);
  const employeeSchedules = safeEmployeeSchedules(source, teamEmployees);
  const employeeTimeEntries = (Array.isArray(source.employeeTimeEntries) ? source.employeeTimeEntries : [])
    .filter((entry: any) => isObject(entry) && String(entry.employeeId || "") === inviteId)
    .slice(0, 2000);
  const employeeSessionIds = new Set(
    Object.values(sessionMap).flatMap((ownerSession: any) => isObject(ownerSession) ? [
      ...(Array.isArray(ownerSession.activeTables) ? ownerSession.activeTables : []),
      ...(Array.isArray(ownerSession.completedOrders) ? ownerSession.completedOrders : [])
    ] : []).map((item: any) => String(item?.id || "")).filter(Boolean)
  );
  const employeeServiceOrders = (Array.isArray(source.serviceOrders) ? source.serviceOrders : [])
    .filter((order: any) =>
      isObject(order) &&
      order.source === "employee-pad" &&
      employeeSessionIds.has(String(order.employeeSessionId || ""))
    )
    .slice(0, 200);
  if (invitation.accessEnabled === false) {
    return {
      employeeInvitations: { [inviteId]: safeInvitation(invitation, inviteId) },
      employees: teamEmployees,
      employeeSchedules,
      employeeTimeEntries,
      serviceResetAt: String(source.serviceResetAt || ""),
      reservations: Array.isArray(source.reservations) ? source.reservations : [],
      restaurantPhone: typeof source.restaurantPhone === "string" ? source.restaurantPhone : "",
      employeeAvatars: avatars
    };
  }
  return {
    employeeInvitations: { [inviteId]: safeInvitation(invitation, inviteId) },
    employees: teamEmployees,
    employeeSchedules,
    employeeTimeEntries,
    serviceResetAt: String(source.serviceResetAt || ""),
    // Le PAD calcule le service en cours à partir des horaires partagés d'Admin.
    // Sans ces deux champs, Atlas Cloud renvoie un état incomplet et le PAD
    // affiche à tort « Aucun service en cours ».
    weekly: isObject(source.weekly) ? source.weekly : {},
    exceptions: isObject(source.exceptions) ? source.exceptions : {},
    stockAreas: Array.isArray(source.stockAreas) ? source.stockAreas : [],
    stockCategories: Array.isArray(source.stockCategories) ? source.stockCategories : [],
    stockProducts: Array.isArray(source.stockProducts) ? source.stockProducts : [],
    productionScreens: Array.isArray(source.productionScreens) ? source.productionScreens : [],
    // Les menus doivent être transmis à chaque PAD pour refléter les catégories ajoutées ou modifiées dans Admin.
    stockMenus: Array.isArray(source.stockMenus) ? source.stockMenus.slice(0, 200) : [],
    optionGroups: Array.isArray(source.optionGroups) ? source.optionGroups : [],
    floorPlans: isObject(source.floorPlans) ? source.floorPlans : {},
    floorPlanRooms: Array.isArray(source.floorPlanRooms) ? source.floorPlanRooms : [],
    floorPlanConfigured: Boolean(source.floorPlanConfigured),
    floorPlanTableStates: isObject(source.floorPlanTableStates) ? source.floorPlanTableStates : {},
    reservations: Array.isArray(source.reservations) ? source.reservations : [],
    requests: Array.isArray(source.requests) ? source.requests : [],
    restaurantPhone: typeof source.restaurantPhone === "string" ? source.restaurantPhone : "",
    employeePadSessionsByEmployee: sharedSessions,
    serviceOrders: employeeServiceOrders,
    employeeAvatars: avatars
  };
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function clientIp(request: Request): string {
  // Only trust the address injected by Cloudflare. X-Forwarded-For can be
  // supplied by the caller on deployments where the edge proxy does not strip it.
  return String(request.headers.get("cf-connecting-ip") || "unknown").trim().slice(0, 100) || "unknown";
}

async function pinRateLimitKey(scope: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SERVICE_ROLE_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(scope));
  return Array.from(new Uint8Array(signature)).map(byte => byte.toString(16).padStart(2, "0")).join("");
}

async function consumePinAttempt(admin: ReturnType<typeof createClient>, scope: string) {
  const keyHash = await pinRateLimitKey(scope);
  const { data, error } = await admin.rpc("atlas_consume_pin_attempt", {
    p_key_hash: keyHash, p_limit: 8, p_window_seconds: 900
  });
  if (error) throw error;
  const result = isObject(data) ? data : {};
  return { allowed: result.allowed === true };
}

async function clearPinAttempts(admin: ReturnType<typeof createClient>, scope: string) {
  const keyHash = await pinRateLimitKey(scope);
  const { error } = await admin.rpc("atlas_clear_pin_attempts", { p_key_hash: keyHash });
  if (error) throw error;
}

async function getManagerPinHash(admin: ReturnType<typeof createClient>, restaurantId: string): Promise<string> {
  const { data, error } = await admin.rpc("atlas_get_manager_pin_hash", { p_restaurant_id: restaurantId });
  if (error) throw error;
  return typeof data === "string" ? data : "";
}

async function getEmployeePinHashes(admin: ReturnType<typeof createClient>, restaurantId: string): Promise<Record<string, string>> {
  const { data, error } = await admin.rpc("atlas_get_employee_pin_hashes", { p_restaurant_id: restaurantId });
  if (error) throw error;
  return isObject(data) ? data as Record<string, string> : {};
}

async function getEmployeePinHash(admin: ReturnType<typeof createClient>, restaurantId: string, inviteId: string): Promise<string> {
  const { data, error } = await admin.rpc("atlas_get_employee_pin_hash", { p_restaurant_id: restaurantId, p_invite_id: inviteId });
  if (error) throw error;
  return typeof data === "string" ? data : "";
}

async function authenticateKioskPin(admin: ReturnType<typeof createClient>, pin: string, ip: string, restaurantId?: string, allowDisabled = false) {
  const scope = "kiosk:" + String(restaurantId || "all") + ":" + ip;
  const attempt = await consumePinAttempt(admin, scope);
  if (!attempt.allowed) return { limited: true, inviteId: null };
  const pinHash = await sha256Hex(pin);
  let match: string | null = null;
  for (let offset = 0; offset < 10000; offset += 500) {
    let query = admin.from("restaurant_app_state").select("restaurant_id,payload");
    if (restaurantId) query = query.eq("restaurant_id", restaurantId);
    const { data, error } = await query.range(offset, offset + 499);
    if (error) throw error;
    const rows = Array.isArray(data) ? data : [];
    for (const row of rows) {
      const payload = isObject(row.payload) ? row.payload : {};
      const hashes = await getEmployeePinHashes(admin, String(row.restaurant_id || ""));
      const invitations = isObject(payload.employeeInvitations) ? payload.employeeInvitations : {};
      for (const [id, savedHash] of Object.entries(hashes)) {
        const invitation = invitations[id];
        if (constantTimeEqual(String(savedHash || ""), pinHash) && isObject(invitation) && invitation.type === "atlas-employee-demo" && invitation.version === 1 && invitation.inviteId === id && isObject(invitation.employee) && (allowDisabled || invitation.accessEnabled !== false)) {
          if (match) return { limited: false, inviteId: null };
          match = id;
        }
      }
    }
    if (rows.length < 500) break;
  }
  if (match) { await clearPinAttempts(admin, scope); return { limited: false, inviteId: match }; }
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

function normalizeEmployeeTableName(value: unknown): string {
  return String(value || "").trim().toLocaleLowerCase("fr-FR").normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ");
}
async function mutateEmployeeTableLock(
  admin: ReturnType<typeof createClient>,
  inviteId: string,
  tableKey: string,
  sessionId: string,
  tableName: string,
  floorTableId: string,
  holderId: string,
  release: boolean
) {
  const found = await findInviteState(admin, inviteId);
  if (!found) return { ok: false, error: "Compte employé introuvable.", status: 404 };
  if (found.invitation.accessEnabled === false) return { ok: false, error: "Accès PAD désactivé.", status: 403 };
  const employee = found.invitation.employee || {};
  const holderName = [employee.firstName, employee.lastName].filter(Boolean).join(" ") || "Équipe";
  const restaurantId = String(found.row.restaurant_id || "");
  if (!restaurantId) return { ok: false, error: "Restaurant introuvable.", status: 404 };
  if (release) {
    const { data, error } = await admin.rpc("release_restaurant_table_view_lock_service", {
      p_restaurant_id: restaurantId,
      p_table_key: tableKey,
      p_holder_id: holderId
    });
    if (error) throw error;
    return { ok: true, released: data === true };
  }
  const { data, error } = await admin.rpc("claim_restaurant_table_view_lock_service", {
    p_restaurant_id: restaurantId,
    p_table_key: tableKey,
    p_holder_id: holderId,
    p_holder_name: holderName + " avec son Pad",
    p_lease_seconds: 30
  });
  if (error) throw error;
  const result = isObject(data) ? data : {};
  return {
    ok: true,
    claimed: result.claimed === true,
    conflict: result.claimed !== true,
    ownerName: String(result.holderName || "un autre membre de l'équipe"),
    expiresAt: String(result.expiresAt || "")
  };
}
function persistedEmployeeTableSubtotalCents(table, sharedOrders) {
  const normalize = value => String(value || "").trim().toLocaleLowerCase("fr-FR").normalize("NFD")
    .replace(/[\\u0300-\\u036f]/g, "").replace(/\\s+/g, " ");
  const sessionId = String(table?.id || "");
  const tableName = normalize(table?.tableName);
  const orders = new Map();
  const matches = order => order && typeof order === "object" && order.source === "employee-pad" &&
    (String(order.employeeSessionId || "") === sessionId ||
      (!order.employeeSessionId && normalize(order.tableName) === tableName));
  // Only use the server-persisted serviceOrders collection. The table snapshot
  // is supplied by the PAD client and must never establish the payable subtotal.
  for (const order of Array.isArray(sharedOrders) ? sharedOrders : []) {
    if (!matches(order)) continue;
    const id = String(order.id || "");
    if (!id || orders.has(id)) continue;
    orders.set(id, order);
  }
  let subtotalCents = 0;
  for (const order of orders.values()) {
    if (order.closed || order.cancelled || order.cancelledAt || order.voidedAt) continue;
    for (const item of Array.isArray(order.items) ? order.items : []) {
      if (!item || typeof item !== "object" || item.menuChild) continue;
      const rawQuantity = Number(item.quantity);
      const rawPrice = Number(item.price);
      if (!Number.isFinite(rawQuantity) || rawQuantity < 0 || !Number.isFinite(rawPrice) || rawPrice < 0) return -1;
      const optionPrice = (Array.isArray(item.options) ? item.options : []).reduce((sum, option) => {
        const price = Number(option?.price);
        return sum + (Number.isFinite(price) && price >= 0 ? price : NaN);
      }, 0);
      if (!Number.isFinite(optionPrice)) return -1;
      const quantity = Math.floor(rawQuantity);
      const unitCents = Math.round((rawPrice + optionPrice) * 100);
      const lineCents = quantity * unitCents;
      if (!Number.isSafeInteger(lineCents) || !Number.isSafeInteger(subtotalCents + lineCents)) return -1;
      subtotalCents += lineCents;
    }
  }
  return subtotalCents;
}

async function mutateOwnedEmployeeTable(
  admin: ReturnType<typeof createClient>,
  actorInviteId: string,
  ownerInviteId: string,
  sessionId: string,
  incomingTable: Record<string, any>,
  mode: "save" | "close" | "dismiss"
) {
  if (!(ownerInviteId === "atlas-manager" || /^[A-Za-z0-9_-]{6,80}$/.test(ownerInviteId)) || !/^session-[A-Za-z0-9_-]{4,100}$/.test(sessionId)) {
    return { ok: false, error: "Référence de table invalide.", status: 400 };
  }
  for (let attempt = 0; attempt < 6; attempt++) {
    const found = await findInviteState(admin, actorInviteId);
    if (!found) return { ok: false, error: "Compte employé introuvable.", status: 404 };
    if (found.invitation.accessEnabled === false) return { ok: false, error: "Accès PAD désactivé.", status: 403 };
    const row = found.row as Record<string, any>;
    const payload = isObject(row.payload) ? clone(row.payload) : {};
    const invitations = isObject(payload.employeeInvitations) ? payload.employeeInvitations : {};
    const sessionMap = isObject(payload.employeePadSessionsByEmployee) ? { ...payload.employeePadSessionsByEmployee } : {};
    // Toute personne connectée au PAD peut modifier une table ouverte par un autre
    // compte. Le propriétaire est retrouvé à partir de l'identifiant immuable de
    // la session, plutôt que de dépendre d'un ownerInviteId parfois ancien.
    let resolvedOwnerInviteId = ownerInviteId;
    let ownerSession = isObject(sessionMap[resolvedOwnerInviteId]) ? clone(sessionMap[resolvedOwnerInviteId]) : null;
    let index = ownerSession && Array.isArray(ownerSession.activeTables)
      ? ownerSession.activeTables.findIndex((table: any) => isObject(table) && String(table.id || "") === sessionId)
      : -1;
    if (index < 0) {
      const match = Object.entries(sessionMap).find(([, entry]) =>
        isObject(entry) && Array.isArray(entry.activeTables) &&
        entry.activeTables.some((table: any) => isObject(table) && String(table.id || "") === sessionId)
      );
      if (match) {
        resolvedOwnerInviteId = String(match[0]);
        ownerSession = clone(match[1] as Record<string, any>);
        index = ownerSession.activeTables.findIndex((table: any) => isObject(table) && String(table.id || "") === sessionId);
      }
    }
    if (!ownerSession || !Array.isArray(ownerSession.activeTables) || index < 0) {
      return { ok: false, error: "Cette table n'est plus ouverte ou son propriétaire est introuvable.", status: 404 };
    }
    const isManagerOwner = resolvedOwnerInviteId === "atlas-manager";
    const ownerInvitation = invitations[resolvedOwnerInviteId];
    const ownerEmployee = isObject(ownerSession.employee)
      ? ownerSession.employee
      : (isObject(ownerInvitation?.employee) ? ownerInvitation.employee : { firstName: isManagerOwner ? "Responsable" : "Équipe", lastName: "", role: isManagerOwner ? "responsable" : "employé" });
    const currentTable = ownerSession.activeTables[index];
    // A row-level CAS retry alone is insufficient: after a concurrent write,
    // retrying a stale full-table snapshot would overwrite the newer table.
    // Carry a server-issued per-table revision and reject stale snapshots.
    const currentTableRevision = Math.max(0, Number(currentTable.tableRevision) || 0);
    const incomingTableRevision = Math.max(0, Number(incomingTable.tableRevision) || 0);
    if (incomingTableRevision !== currentTableRevision) {
      return {
        ok: false,
        error: "Cette table a été modifiée sur un autre appareil. Recharge la table avant de continuer.",
        status: 409
      };
    }
    const allSessions = isObject(payload.employeePadSessionsByEmployee) ? payload.employeePadSessionsByEmployee : {};
    for (const [otherOwnerId, otherSession] of Object.entries(allSessions)) {
      if (!isObject(otherSession) || !Array.isArray(otherSession.activeTables)) continue;
      for (const otherTable of otherSession.activeTables) {
        if (!isObject(otherTable)) continue;
        if (otherOwnerId === resolvedOwnerInviteId && String(otherTable.id || "") === sessionId) continue;
        const sameName = !incomingTable.floorTableId && !otherTable.floorTableId && normalizeEmployeeTableName(otherTable.tableName) === normalizeEmployeeTableName(incomingTable.tableName);
        const sameFloorTable = Boolean(incomingTable.floorTableId) && String(otherTable.floorTableId || "") === String(incomingTable.floorTableId);
        if (sameName || sameFloorTable) {
          const otherEmployee = isObject(otherSession.employee) ? otherSession.employee : {};
          const otherName = [otherEmployee.firstName, otherEmployee.lastName].filter(Boolean).join(" ") || "un autre employé";
          return { ok: false, error: "Cette table est déjà ouverte par " + otherName + ".", status: 409 };
        }
      }
    }
    // Payment history is append-only. A stale or modified PAD snapshot may
    // add a new transaction or void an existing one, but cannot rewrite or
    // erase a payment that the server already accepted.
    const currentPaymentData = isObject(currentTable.paymentData) ? currentTable.paymentData : {};
    const incomingPaymentData = isObject(incomingTable.paymentData) ? incomingTable.paymentData : {};
    const currentTransactions = Array.isArray(currentPaymentData.transactions) ? currentPaymentData.transactions.filter(isObject) : [];
    const incomingTransactions = Array.isArray(incomingPaymentData.transactions) ? incomingPaymentData.transactions.filter(isObject) : [];
    const incomingByPaymentId = new Map<string, any>();
    for (const transaction of incomingTransactions) {
      const paymentId = String(transaction.id || "");
      if (!/^pay-[A-Za-z0-9_-]{6,100}$/.test(paymentId) || incomingByPaymentId.has(paymentId)) {
        return { ok: false, error: "Historique de paiement invalide ou identifiant en double.", status: 400 };
      }
      const amountCents = Number(transaction.amountCents);
      const tenderedCents = Number(transaction.tenderedCents ?? transaction.amountCents);
      const changeCents = Number(transaction.changeCents ?? 0);
      const tipCents = Number(transaction.tipCents ?? 0);
      const method = String(transaction.method || "");
      const allowedMethods = new Set(["card", "cash", "check", "ancv", "meal_ticket", "meal_card", "other"]);
      if (!Number.isInteger(amountCents) || amountCents < 0 || amountCents > 1000000000) {
        return { ok: false, error: "Montant de paiement invalide.", status: 400 };
      }
      if (!allowedMethods.has(method) || !Number.isInteger(tenderedCents) || tenderedCents < amountCents ||
          !Number.isInteger(changeCents) || changeCents < 0 || !Number.isInteger(tipCents) || tipCents < 0 ||
          changeCents > 1000000000 || tipCents > 1000000000) {
        return { ok: false, error: "Détails financiers du paiement invalides.", status: 400 };
      }
      if ((method === "cash" && (tipCents !== 0 || changeCents !== Math.max(0, tenderedCents - amountCents))) ||
          (method === "card" && (changeCents !== 0 || tipCents !== Math.max(0, tenderedCents - amountCents))) ||
          (!["cash", "card"].includes(method) && (changeCents !== 0 || tipCents !== 0))) {
        return { ok: false, error: "Monnaie ou pourboire incohérent avec le moyen de paiement.", status: 400 };
      }
      if (!Number.isFinite(Date.parse(String(transaction.createdAt || "")))) {
        return { ok: false, error: "Date de paiement invalide.", status: 400 };
      }
      if (transaction.allocations !== undefined && !Array.isArray(transaction.allocations)) {
        return { ok: false, error: "Répartition de paiement invalide.", status: 400 };
      }
      const allocationKeys = new Set<string>();
      for (const allocation of Array.isArray(transaction.allocations) ? transaction.allocations : []) {
        const orderId = String(allocation?.orderId || "");
        const lineIndex = Number(allocation?.lineIndex);
        const quantity = Number(allocation?.quantity);
        const unitCents = Number(allocation?.unitCents);
        const allocationKey = orderId + "|" + lineIndex + "|" + String(allocation?.sharePersonId || "") + "|" + String(allocation?.allocationId || "");
        if (!orderId || orderId.length > 160 || !Number.isInteger(lineIndex) || lineIndex < 0 ||
            !Number.isInteger(quantity) || quantity <= 0 || quantity > 100000 ||
            !Number.isInteger(unitCents) || unitCents < 0 || unitCents > 1000000000 ||
            allocationKeys.has(allocationKey)) {
          return { ok: false, error: "Une ligne de répartition du paiement est invalide ou dupliquée.", status: 400 };
        }
        allocationKeys.add(allocationKey);
      }
      incomingByPaymentId.set(paymentId, transaction);
    }
    const incomingTransactionSnapshot = new Map(incomingByPaymentId);
    const mergedTransactions: any[] = [];
    for (const previous of currentTransactions) {
      const paymentId = String(previous.id || "");
      const candidate = incomingByPaymentId.get(paymentId);
      if (!candidate) {
        mergedTransactions.push(clone(previous));
        continue;
      }
      const immutableKeys = ["method", "methodLabel", "allocationType", "amountCents", "tenderedCents", "changeCents", "tipCents", "allocations", "creditUses", "partsCount", "partsPaid", "partCount", "partSplitId", "partIndexes", "partProgress", "createdAt", "employeeName"];
      for (const key of immutableKeys) {
        if (JSON.stringify(candidate[key] ?? null) !== JSON.stringify(previous[key] ?? null)) {
          return { ok: false, error: "Un paiement déjà enregistré ne peut pas être modifié.", status: 409 };
        }
      }
      const previousVoidedAt = String(previous.voidedAt || "");
      const incomingVoidedAt = String(candidate.voidedAt || "");
      if (previousVoidedAt && incomingVoidedAt !== previousVoidedAt) {
        return { ok: false, error: "L'annulation de ce paiement est déjà enregistrée.", status: 409 };
      }
      if (!previousVoidedAt && incomingVoidedAt && !Number.isFinite(Date.parse(incomingVoidedAt))) {
        return { ok: false, error: "Date d'annulation invalide.", status: 400 };
      }
      const creditRemaining = Number(candidate.creditRemainingCents ?? previous.creditRemainingCents ?? previous.amountCents);
      if (!Number.isInteger(creditRemaining) || creditRemaining < 0 || creditRemaining > Math.max(0, Number(previous.amountCents) || 0)) {
        return { ok: false, error: "Solde de paiement invalide.", status: 400 };
      }
      mergedTransactions.push({
        ...clone(previous),
        creditRemainingCents: creditRemaining,
        ...(incomingVoidedAt && !previousVoidedAt ? { voidedAt: incomingVoidedAt, voidedBy: String(candidate.voidedBy || "").slice(0, 120) } : {})
      });
      incomingByPaymentId.delete(paymentId);
    }
    // Credit balances are derived from accepted payment history. A client cannot
    // refill an old credit arbitrarily: only a newly accepted credit use reduces
    // it, and voiding that exact consuming payment restores it once.
    const creditDeltas = new Map<string, number>();
    const existingIds = new Set(currentTransactions.map((transaction: any) => String(transaction.id || "")));
    for (const [paymentId, transaction] of incomingByPaymentId) {
      if (transaction.voidedAt) return { ok: false, error: "Un nouveau paiement ne peut pas être créé déjà annulé.", status: 400 };
      const newAllocations = Array.isArray(transaction.allocations) ? transaction.allocations : [];
      const expectedCreditRemaining = newAllocations.length ? 0 : Number(transaction.amountCents);
      const initialCreditRemaining = Number(transaction.creditRemainingCents ?? expectedCreditRemaining);
      if (!Number.isInteger(initialCreditRemaining) || initialCreditRemaining !== expectedCreditRemaining) {
        return { ok: false, error: "Le solde initial d'un nouveau paiement ne correspond pas à ses affectations.", status: 400 };
      }
      const uses = Array.isArray(transaction.creditUses) ? transaction.creditUses : [];
      const seenCredits = new Set<string>();
      for (const use of uses) {
        const creditId = String(use?.transactionId || "");
        const usedCents = Number(use?.amountCents);
        const creditTransaction = currentTransactions.find((item: any) => String(item.id || "") === creditId);
        const creditCandidate = incomingTransactionSnapshot.get(creditId);
        if (!creditTransaction || creditTransaction.voidedAt || creditCandidate?.voidedAt ||
            seenCredits.has(creditId) || !Number.isInteger(usedCents) || usedCents <= 0) {
          return { ok: false, error: "Utilisation d'avoir invalide.", status: 400 };
        }
        seenCredits.add(creditId);
        creditDeltas.set(creditId, (creditDeltas.get(creditId) || 0) - usedCents);
      }
      mergedTransactions.push(clone(transaction));
    }
    for (const previous of currentTransactions) {
      const candidate = incomingTransactionSnapshot.get(String(previous.id || ""));
      if (!candidate || previous.voidedAt || !candidate.voidedAt) continue;
      const uses = Array.isArray(previous.creditUses) ? previous.creditUses : [];
      for (const use of uses) {
        const creditId = String(use?.transactionId || "");
        const usedCents = Number(use?.amountCents);
        if (!existingIds.has(creditId) || !Number.isInteger(usedCents) || usedCents <= 0) {
          return { ok: false, error: "Historique d'avoir incohérent.", status: 409 };
        }
        creditDeltas.set(creditId, (creditDeltas.get(creditId) || 0) + usedCents);
      }
    }
    for (const transaction of mergedTransactions) {
      if (!existingIds.has(String(transaction.id || ""))) continue;
      const previous = currentTransactions.find((item: any) => String(item.id || "") === String(transaction.id || ""));
      if (!previous) continue;
      const baseline = Number(previous.creditRemainingCents ?? previous.amountCents);
      const expected = baseline + (creditDeltas.get(String(transaction.id)) || 0);
      if (!Number.isInteger(expected) || expected < 0 || expected > Math.max(0, Number(previous.amountCents) || 0) ||
          Number(transaction.creditRemainingCents ?? previous.creditRemainingCents ?? previous.amountCents) !== expected) {
        return { ok: false, error: "Le solde d'avoir ne correspond pas à l'historique des paiements.", status: 409 };
      }
    }
    const currentNotes = Array.isArray(currentPaymentData.notes) ? currentPaymentData.notes : [];
    const incomingNotes = incomingPaymentData.notes === undefined
      ? currentNotes.slice()
      : (Array.isArray(incomingPaymentData.notes) ? incomingPaymentData.notes : null);
    if (!incomingNotes) {
      return { ok: false, error: "Historique des notes de caisse invalide.", status: 400 };
    }
    const mergedNotes = currentNotes.map(clone);
    const incomingNoteSnapshot = new Set(incomingNotes.map((note: any) => JSON.stringify(note)));
    for (const previousNote of currentNotes) {
      if (!incomingNoteSnapshot.has(JSON.stringify(previousNote))) {
        return { ok: false, error: "Une note de caisse déjà enregistrée ne peut pas être modifiée ou supprimée.", status: 409 };
      }
    }
    const newNotes = incomingNotes.filter((note: any) =>
      !currentNotes.some((previousNote: any) => JSON.stringify(previousNote) === JSON.stringify(note))
    );
    if (mergedNotes.length + newNotes.length > 300 || newNotes.some((note: any) =>
      !isObject(note) || !String(note.type || "").trim() ||
      String(note.text || "").length > 1000 ||
      !Number.isFinite(Date.parse(String(note.createdAt || "")))
    )) {
      return { ok: false, error: "Une note de caisse est invalide.", status: 400 };
    }
    const currentDiscountCents = Number(currentPaymentData.discountCents || 0);
    const incomingDiscountCents = incomingPaymentData.discountCents === undefined
      ? currentDiscountCents
      : Number(incomingPaymentData.discountCents);
    if (!Number.isInteger(incomingDiscountCents) || incomingDiscountCents < 0 || incomingDiscountCents > 1000000000) {
      return { ok: false, error: "Montant de remise invalide.", status: 400 };
    }
    if (currentTransactions.some((transaction: any) => !transaction.voidedAt) &&
        incomingDiscountCents !== currentDiscountCents) {
      return { ok: false, error: "Une remise ne peut plus être modifiée après un encaissement actif.", status: 409 };
    }
    if (incomingByPaymentId.size > 0) {
      const tableSubtotalCents = persistedEmployeeTableSubtotalCents(currentTable, payload.serviceOrders);
      if (!Number.isSafeInteger(tableSubtotalCents) || tableSubtotalCents < 0 || incomingDiscountCents > tableSubtotalCents) {
        return { ok: false, error: "Impossible de vérifier le total de la table avant cet encaissement.", status: 409 };
      }
      const totalPaidCents = mergedTransactions
        .filter((transaction: any) => !transaction.voidedAt)
        .reduce((sum: number, transaction: any) => sum + Number(transaction.amountCents || 0), 0);
      if (!Number.isSafeInteger(totalPaidCents) || totalPaidCents > tableSubtotalCents - incomingDiscountCents) {
        return { ok: false, error: "Le cumul des paiements dépasse le total réel de la table.", status: 409 };
      }
    }
    mergedNotes.push(...newNotes);
    const paymentData = {
      ...clone(currentPaymentData),
      ...clone(incomingPaymentData),
      discountCents: incomingDiscountCents,
      notes: mergedNotes,
      transactions: mergedTransactions
    };
    const nextTable = {
      ...clone(incomingTable),
      id: sessionId,
      tableRevision: currentTableRevision + 1,
      employeeSessionKey: resolvedOwnerInviteId,
      ownerInviteId: resolvedOwnerInviteId,
      employeeName: isManagerOwner ? "Responsable" : [ownerEmployee.firstName, ownerEmployee.lastName].filter(Boolean).join(" "),
      items: (Array.isArray(incomingTable.items) ? incomingTable.items : []).slice(0, 300),
      sentOrders: (Array.isArray(incomingTable.sentOrders) ? incomingTable.sentOrders : []).slice(0, 200),
      paymentData,
      updatedAt: new Date().toISOString()
    };
    ownerSession.activeTables = ownerSession.activeTables.slice();
    ownerSession.activeTables[index] = nextTable;
    ownerSession.updatedAt = new Date().toISOString();
    if (mode === "save") {
      const locks = isObject(payload.activeTableLocks) ? { ...payload.activeTableLocks } : {};
      const oldKey = currentTable.floorTableId ? "floor:" + String(currentTable.floorTableId) : "name:" + normalizeEmployeeTableName(currentTable.tableName);
      const newKey = nextTable.floorTableId ? "floor:" + String(nextTable.floorTableId) : "name:" + normalizeEmployeeTableName(nextTable.tableName);
      if (oldKey !== newKey) {
        for (const [otherKey, lock] of Object.entries(locks)) {
          if (!isObject(lock) || (lock.ownerInviteId === resolvedOwnerInviteId && lock.sessionId === sessionId)) continue;
          const sameTable = nextTable.floorTableId
            ? String(lock.floorTableId || "") === String(nextTable.floorTableId)
            : !lock.floorTableId && normalizeEmployeeTableName(lock.tableName) === normalizeEmployeeTableName(nextTable.tableName);
          if (sameTable) return { ok: false, error: "Ce numéro de table est déjà utilisé par une autre table ouverte.", status: 409 };
        }
        for (const [key, lock] of Object.entries(locks)) {
          if (isObject(lock) && lock.ownerInviteId === resolvedOwnerInviteId && lock.sessionId === sessionId) delete locks[key];
        }
        locks[newKey] = {
          ownerInviteId: resolvedOwnerInviteId,
          ownerName: isManagerOwner ? "Responsable" : [ownerEmployee.firstName, ownerEmployee.lastName].filter(Boolean).join(" ") || "Employé",
          sessionId,
          tableName: String(nextTable.tableName || "Table").slice(0, 80),
          floorTableId: String(nextTable.floorTableId || "").slice(0, 160),
          updatedAt: new Date().toISOString()
        };
        payload.activeTableLocks = locks;
      }
    }
    if (mode === "close") {
      ownerSession.activeTables.splice(index, 1);
      if (!Array.isArray(ownerSession.completedOrders)) ownerSession.completedOrders = [];
      const revenue = Number(incomingTable.revenue) || 0;
      const closedAt = new Date().toISOString();
      ownerSession.completedOrders.unshift({ ...nextTable, revenue, closedAt });
      const cashRegister = isObject(payload.cashRegister) ? { ...payload.cashRegister } : {};
      const paymentArchive = Array.isArray(cashRegister.paymentArchive) ? cashRegister.paymentArchive.slice() : [];
      const archivedPaymentIds = new Set(paymentArchive.map((item: any) => String(item?.id || "")).filter(Boolean));
      for (const transaction of Array.isArray(nextTable.paymentData?.transactions) ? nextTable.paymentData.transactions : []) {
        const paymentId = String(transaction?.id || "");
        if (!paymentId || archivedPaymentIds.has(paymentId)) continue;
        paymentArchive.push({ ...clone(transaction), sessionId, tableName: String(nextTable.tableName || "—"), tableClosedAt: closedAt });
        archivedPaymentIds.add(paymentId);
      }
      cashRegister.paymentArchive = paymentArchive.slice(-10000);
      payload.cashRegister = cashRegister;
      ownerSession.completedOrders = ownerSession.completedOrders.slice(0, 100);
      // Keep a server-owned permanent tombstone independently from the
      // 100-entry UI history so an old PAD snapshot cannot reopen a closed table.
      const closedSessions = new Set(
        (Array.isArray(payload.employeeClosedTableSessions) ? payload.employeeClosedTableSessions : [])
          .map((id: unknown) => String(id || "")).filter(Boolean)
      );
      closedSessions.add(sessionId);
      payload.employeeClosedTableSessions = Array.from(closedSessions);
    } else if (mode === "dismiss") {
      ownerSession.activeTables.splice(index, 1);
      const now = new Date().toISOString();
      const orderIds = new Set((nextTable.sentOrders || []).map((order: any) => String(order?.id || "")));
      if (Array.isArray(payload.serviceOrders)) {
        payload.serviceOrders = payload.serviceOrders.map((order: any) => {
          if (!isObject(order) || !orderIds.has(String(order.id || "")) || order.cancelledAt || order.stockReturnedAt) return order;
          return { ...order, closed: true, cancelled: true, cancelledAt: now, stockReturnedAt: now, updatedAt: now };
        });
      }
      nextTable.sentOrders = nextTable.sentOrders.map((order: any) =>
        isObject(order) && orderIds.has(String(order.id || ""))
          ? { ...order, closed: true, cancelled: true, cancelledAt: now, stockReturnedAt: now, updatedAt: now }
          : order
      );
    }
    sessionMap[resolvedOwnerInviteId] = ownerSession;
    payload.employeePadSessionsByEmployee = sessionMap;
    const entries = Object.values(sessionMap).filter((entry: any) => isObject(entry));
    payload.employeePadSessions = {
      employee: entries.length === 1 ? entries[0].employee : null,
      activeTables: entries.flatMap((entry: any) => Array.isArray(entry.activeTables) ? entry.activeTables : []),
      completedOrders: entries.flatMap((entry: any) => Array.isArray(entry.completedOrders) ? entry.completedOrders : []),
      updatedAt: new Date().toISOString()
    };
    if (mode !== "save") {
      const locks = isObject(payload.activeTableLocks) ? { ...payload.activeTableLocks } : {};
      for (const [key, lock] of Object.entries(locks)) {
        if (isObject(lock) && lock.ownerInviteId === resolvedOwnerInviteId && lock.sessionId === sessionId) delete locks[key];
      }
      payload.activeTableLocks = locks;
      if (nextTable.floorTableId && isObject(payload.floorPlanTableStates)) {
        payload.floorPlanTableStates = { ...payload.floorPlanTableStates, [nextTable.floorTableId]: false };
      }
    }
    const currentRevision = Number(row.revision) || 0;
    const { data: updated, error } = await admin.from("restaurant_app_state")
      .update({ payload, revision: currentRevision + 1, updated_at: new Date().toISOString() })
      .eq("restaurant_id", row.restaurant_id)
      .eq("revision", currentRevision)
      .select("revision")
      .maybeSingle();
    if (error) throw error;
    if (updated) return { ok: true, saved: true, mode, revision: currentRevision + 1 };
  }
  return { ok: false, error: "La table a été modifiée en même temps sur un autre PAD. Recharge-la puis réessaie.", status: 409 };
}

function mergeServiceOrders(existing: unknown, incoming: unknown): any[] {
  const current = Array.isArray(existing) ? existing : [];
  const output = current.slice();
  const seen = new Set(current.map((order: any) => String(order?.id || "")));
  const statusRank: Record<string, number> = { none: 0, pending: 1, preparing: 2, done: 3 };
  const validTimestamp = (value: unknown): string => {
    const timestamp = String(value || "");
    return timestamp && Number.isFinite(Date.parse(timestamp)) ? timestamp : "";
  };
  const mergedStatus = (previous: unknown, next: unknown): string => {
    const oldStatus = String(previous || "none");
    const newStatus = String(next || "none");
    if (!(newStatus in statusRank)) return oldStatus in statusRank ? oldStatus : "none";
    if (!(oldStatus in statusRank)) return newStatus;
    // Preparation can only advance. A stale PAD snapshot must not undo a
    // ticket already being prepared or marked ready by another station.
    return statusRank[newStatus] > statusRank[oldStatus] ? newStatus : oldStatus;
  };

  if (!Array.isArray(incoming)) return output;
  for (const raw of incoming.slice(0, 100)) {
    if (!isObject(raw)) continue;
    const id = String(raw.id || "");
    if (!/^ticket-[A-Za-z0-9_-]{6,80}$/.test(id) || raw.source !== "employee-pad") continue;

    if (seen.has(id)) {
      const existingIndex = output.findIndex((order: any) => String(order?.id || "") === id);
      if (existingIndex >= 0) {
        const existingOrder = output[existingIndex];
        const stationStatus = { ...(isObject(existingOrder.stationStatus) ? existingOrder.stationStatus : {}) };
        const stationReceivedAt = { ...(isObject(existingOrder.stationReceivedAt) ? existingOrder.stationReceivedAt : {}) };
        const stationCompletedAt = { ...(isObject(existingOrder.stationCompletedAt) ? existingOrder.stationCompletedAt : {}) };
        const stationAcknowledgedAt = { ...(isObject(existingOrder.stationAcknowledgedAt) ? existingOrder.stationAcknowledgedAt : {}) };

        const allowedStations = new Set((Array.isArray(existingOrder.items) ? existingOrder.items : [])
          .flatMap((item: any) => Array.isArray(item?.stationIds) && item.stationIds.length
            ? item.stationIds.map((value: any) => String(value || ""))
            : (item?.station && item.station !== "none" ? [String(item.station)] : []))
          .filter(Boolean));
        for (const station of Object.keys(isObject(raw.stationStatus) ? raw.stationStatus : {})) {
          // A ticket's station set is fixed by its original items. Ignore
          // unrelated keys injected by stale or malformed PAD snapshots.
          if (!allowedStations.has(station)) continue;
          stationStatus[station] = mergedStatus(stationStatus[station], raw.stationStatus?.[station]);
          const receivedAt = validTimestamp(raw.stationReceivedAt?.[station]);
          if (!validTimestamp(stationReceivedAt[station]) && receivedAt) {
            stationReceivedAt[station] = receivedAt;
          }
          const completedAt = validTimestamp(raw.stationCompletedAt?.[station]);
          if (stationStatus[station] === "done" && completedAt) {
            const previousCompletedAt = validTimestamp(stationCompletedAt[station]);
            if (!previousCompletedAt) {
              // Keep the first server-accepted ready timestamp. A later stale
              // snapshot must not backdate the alert or rewrite its history.
              stationCompletedAt[station] = completedAt;
            }
          }
          const acknowledgedAt = validTimestamp(raw.stationAcknowledgedAt?.[station]);
          if (stationStatus[station] === "done" && !validTimestamp(stationAcknowledgedAt[station]) && acknowledgedAt) {
            stationAcknowledgedAt[station] = acknowledgedAt;
          }
        }

        const incomingUpdatedAt = validTimestamp(raw.updatedAt);
        const existingUpdatedAt = validTimestamp(existingOrder.updatedAt);
        output[existingIndex] = {
          ...existingOrder,
          stationStatus,
          stationReceivedAt,
          stationCompletedAt,
          stationAcknowledgedAt,
          updatedAt: incomingUpdatedAt && (!existingUpdatedAt || Date.parse(incomingUpdatedAt) > Date.parse(existingUpdatedAt))
            ? incomingUpdatedAt
            : (existingUpdatedAt || incomingUpdatedAt)
        };
      }
      continue;
    }

    const items = Array.isArray(raw.items) ? raw.items.slice(0, 100).filter((item: any) => isObject(item)) : [];
    const stations = [...new Set(items.flatMap((item: any) =>
      Array.isArray(item.stationIds) && item.stationIds.length
        ? item.stationIds.map((value: any) => String(value || ""))
        : (item.station && item.station !== "none" ? [String(item.station)] : [])
    ).filter(Boolean))];
    const stationStatus: Record<string, string> = {};
    const stationReceivedAt: Record<string, string | null> = {};
    const stationCompletedAt: Record<string, string> = {};
    const stationAcknowledgedAt: Record<string, string> = {};
    for (const station of stations) {
      const status = String(raw.stationStatus?.[station] || "none");
      stationStatus[station] = status in statusRank ? status : "none";
      stationReceivedAt[station] = validTimestamp(raw.stationReceivedAt?.[station]) || null;
      const completedAt = validTimestamp(raw.stationCompletedAt?.[station]);
      if (stationStatus[station] === "done" && completedAt) stationCompletedAt[station] = completedAt;
      const acknowledgedAt = validTimestamp(raw.stationAcknowledgedAt?.[station]);
      if (stationStatus[station] === "done" && acknowledgedAt) stationAcknowledgedAt[station] = acknowledgedAt;
    }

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
        cuisson: String(item.cuisson || "").slice(0, 40),
        options: Array.isArray(item.options) ? item.options.slice(0, 30).filter((option: any) => isObject(option)).map((option: any) => ({
          id: String(option.id || "").slice(0, 100),
          groupId: String(option.groupId || "").slice(0, 100),
          groupName: String(option.groupName || "").slice(0, 100),
          name: String(option.name || "").slice(0, 120),
          price: Math.max(0, Number(option.price) || 0),
          stockProductId: option.stockProductId ? String(option.stockProductId).slice(0, 100) : null,
          stockQuantity: Math.max(0, Number(option.stockQuantity) || 0)
        })) : [],
        quantity: Math.max(0, Number(item.quantity) || 0),
        unit: String(item.unit || "unité").slice(0, 30),
        price: Math.max(0, Number(item.price) || 0),
        categoryName: String(item.categoryName || "").slice(0, 100),
        areaId: String(item.areaId || "").slice(0, 100),
        areaName: String(item.areaName || "").slice(0, 100),
        station: String(item.station || "none").slice(0, 100),
        stationIds: Array.isArray(item.stationIds) ? [...new Set(item.stationIds.map((id: any) => String(id || "").slice(0, 100)).filter(Boolean))].slice(0, 30) : []
      })),
      stationStatus,
      stationReceivedAt,
      stationCompletedAt,
      stationAcknowledgedAt,
      closed: false,
      source: "employee-pad",
      employeeName: String(raw.employeeName || "").slice(0, 120)
    });
    seen.add(id);
  }
  return output;
}
function mergeEmployeeTableSnapshots(
  currentTables: unknown,
  incomingTables: unknown,
  currentCompleted: unknown,
  incomingCompleted: unknown,
  dismissedSessions: unknown
): { activeTables: any[]; completedOrders: any[] } {
  const current = Array.isArray(currentTables) ? currentTables.filter(isObject) : [];
  const incoming = Array.isArray(incomingTables) ? incomingTables.filter(isObject) : [];
  const completed = new Map<string, any>();
  for (const order of Array.isArray(currentCompleted) ? currentCompleted : []) {
    if (isObject(order) && String(order.id || "")) completed.set(String(order.id), clone(order));
  }
  for (const order of Array.isArray(incomingCompleted) ? incomingCompleted : []) {
    const id = isObject(order) ? String(order.id || "") : "";
    if (id && !completed.has(id)) completed.set(id, clone(order));
  }
  const completedIds = new Set(completed.keys());
  const dismissedIds = new Set((Array.isArray(dismissedSessions) ? dismissedSessions : []).map((id: unknown) => String(id || "")).filter(Boolean));
  const currentById = new Map<string, any>(current.map(table => [String(table.id || ""), table] as [string, any]).filter(([id]) => Boolean(id)));
  const incomingById = new Map<string, any>(incoming.map(table => [String(table.id || ""), table] as [string, any]).filter(([id]) => Boolean(id)));
  const activeTables: any[] = [];

  for (const existing of current) {
    const id = String(existing.id || "");
    if (!id || completedIds.has(id) || dismissedIds.has(id)) continue;
    const candidate = incomingById.get(id);
    if (!candidate) {
      // A stale device must not delete an active table merely by omitting it.
      activeTables.push(clone(existing));
      continue;
    }
    const currentRevision = Math.max(0, Number(existing.tableRevision) || 0);
    const incomingRevision = Math.max(0, Number(candidate.tableRevision) || 0);
    if (incomingRevision !== currentRevision) {
      activeTables.push(clone(existing));
      continue;
    }
    activeTables.push({ ...clone(candidate), tableRevision: currentRevision + 1 });
  }

  for (const candidate of incoming) {
    const id = String(candidate.id || "");
    if (!id || currentById.has(id) || completedIds.has(id) || dismissedIds.has(id)) continue;
    const revision = Math.max(0, Number(candidate.tableRevision) || 0);
    activeTables.push({ ...clone(candidate), tableRevision: revision + 1 });
  }
  return { activeTables: activeTables.slice(0, 100), completedOrders: [...completed.values()].slice(0, 100) };
}

type SharedRecordKind = "reservation" | "request";

function validateSharedRecordArray(value: unknown, kind: SharedRecordKind): any[] | null {
  if (!Array.isArray(value) || value.length > 5000) return null;
  const ids = new Set<string>();
  const allowedStatuses = kind === "reservation"
    ? new Set(["confirmed", "unassigned", "arrived", "cancelled", "no_show", "no-show"])
    : new Set(["pending", "later", "accepted", "accepted-unassigned", "rejected"]);

  for (const record of value) {
    if (!isObject(record)) return null;
    const id = String(record.id || "");
    const name = String(record.name || "").trim();
    const date = String(record.date || "").trim();
    const guests = Number(record.guests);
    if (!/^[A-Za-z0-9_-]{1,160}$/.test(id) || ids.has(id)) return null;
    if (!name || name.length > 120 || !date || date.length > 60 || !Number.isFinite(Date.parse(date))) return null;
    if (!Number.isInteger(guests) || guests < 1 || guests > 50) return null;
    if (record.status != null && !allowedStatuses.has(String(record.status))) return null;
    for (const [field, max] of [["phone", 40], ["email", 160], ["table", 80], ["notes", 1000], ["source", 80], ["requestId", 160], ["reservationId", 160], ["resolvedAt", 60], ["createdAt", 60], ["arrivedAt", 60]] as const) {
      if (record[field] != null && (typeof record[field] !== "string" || record[field].length > max)) return null;
    }
    if (record.history != null) {
      if (!Array.isArray(record.history) || record.history.length > 200) return null;
      for (const event of record.history) {
        if (!isObject(event) || typeof event.action !== "string" || event.action.length > 500 ||
            (event.date != null && (typeof event.date !== "string" || event.date.length > 60 || !Number.isFinite(Date.parse(event.date))))) return null;
      }
    }
    ids.add(id);
  }
  return clone(value);
}

function mergeEmployeePayload(currentPayload: Record<string, any>, incoming: Record<string, any>, inviteId: string, invitation: Record<string, any>, managerAuthorized = false): Record<string, any> {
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
  if (managerAuthorized) {
    // Le catalogue PAD est un instantané complet : seuls les managers peuvent
    // publier sa structure. Les mouvements de stock atomiques gardent leur
    // contrôle de révision et le jeton manager reste limité dans le temps.
    if (Array.isArray(incoming.stockAreas) && incoming.stockAreas.length <= 200) {
      const areas = incoming.stockAreas.filter((area: any) =>
        isObject(area) && typeof area.id === "string" && area.id.length > 0 && area.id.length <= 160 &&
        typeof area.name === "string" && area.name.trim().length > 0 && area.name.length <= 120
      );
      if (areas.length === incoming.stockAreas.length && new Set(areas.map((area: any) => area.id)).size === areas.length) {
        next.stockAreas = clone(areas);
      }
    }
    if (Array.isArray(incoming.stockCategories) && incoming.stockCategories.length <= 1000) {
      const areas = new Set((Array.isArray(next.stockAreas) ? next.stockAreas : []).map((area: any) => String(area.id)));
      const categories = incoming.stockCategories.filter((category: any) =>
        isObject(category) && typeof category.id === "string" && category.id.length > 0 && category.id.length <= 160 &&
        typeof category.name === "string" && category.name.trim().length > 0 && category.name.length <= 120 &&
        typeof category.area === "string" && areas.has(category.area) &&
        (category.vatRate == null || category.vatRate === "" || [5.5, 10, 20].includes(Number(category.vatRate)))
      );
      if (categories.length === incoming.stockCategories.length && new Set(categories.map((category: any) => category.id)).size === categories.length) {
        next.stockCategories = clone(categories);
      }
    }
    if (Array.isArray(incoming.stockProducts) && incoming.stockProducts.length <= 5000) {
      const categoryIds = new Set((Array.isArray(next.stockCategories) ? next.stockCategories : []).map((category: any) => String(category.id)));
      const products = incoming.stockProducts.filter((product: any) =>
        isObject(product) && typeof product.id === "string" && product.id.length > 0 && product.id.length <= 160 &&
        typeof product.categoryId === "string" && categoryIds.has(product.categoryId) &&
        typeof product.name === "string" && product.name.trim().length > 0 && product.name.length <= 160 &&
        typeof product.unit === "string" && product.unit.trim().length > 0 && product.unit.length <= 40 &&
        Number.isFinite(Number(product.quantity)) && Number(product.quantity) >= 0 &&
        (product.price == null || Number.isFinite(Number(product.price)) && Number(product.price) >= 0) &&
        (product.purchasePriceHT == null || Number.isFinite(Number(product.purchasePriceHT)) && Number(product.purchasePriceHT) >= 0) &&
        (product.kegVolumeL == null || Number.isFinite(Number(product.kegVolumeL)) && Number(product.kegVolumeL) > 0) &&
        (product.servingVolumeCl == null || Number.isFinite(Number(product.servingVolumeCl)) && Number(product.servingVolumeCl) > 0)
      );
      if (products.length === incoming.stockProducts.length && new Set(products.map((product: any) => product.id)).size === products.length) {
        next.stockProducts = clone(products);
      }
    }
  }
  if (isObject(incoming.floorPlanTableStates)) {
    // Un PAD ne peut modifier que l'état d'une table réellement configurée
    // dans le plan publié par Admin. Ne pas accepter de clés arbitraires :
    // elles polluent l'état partagé et peuvent faire croire à une table ouverte.
    const configuredRoomIds = new Set(
      (Array.isArray(next.floorPlanRooms) ? next.floorPlanRooms : [])
        .filter((room: any) => isObject(room) && typeof room.id === "string")
        .map((room: any) => room.id)
    );
    const configuredTableIds = new Set<string>();
    const floorPlans = isObject(next.floorPlans) ? next.floorPlans : {};
    for (const [roomId, items] of Object.entries(floorPlans)) {
      if (!configuredRoomIds.has(roomId) || !Array.isArray(items)) continue;
      for (const item of items) {
        if (isObject(item) && item.type === "table" &&
            typeof item.id === "string" && item.id.length > 0 && item.id.length <= 160) {
          configuredTableIds.add(item.id);
        }
      }
    }
    const states: Record<string, boolean> = {};
    for (const [tableId, isOpen] of Object.entries(isObject(next.floorPlanTableStates) ? next.floorPlanTableStates : {})) {
      if (configuredTableIds.has(tableId) && typeof isOpen === "boolean") states[tableId] = isOpen;
    }
    for (const [tableId, isOpen] of Object.entries(incoming.floorPlanTableStates)) {
      if (configuredTableIds.has(tableId) && typeof isOpen === "boolean") states[tableId] = isOpen;
    }
    next.floorPlanTableStates = states;
  }
  if (Array.isArray(incoming.reservations)) {
    const reservations = validateSharedRecordArray(incoming.reservations, "reservation");
    // Reject the whole snapshot on malformed data. Partial filtering could
    // silently delete legitimate records because PAD sends a complete list.
    if (reservations) next.reservations = reservations;
  }
  if (Array.isArray(incoming.requests)) {
    const requests = validateSharedRecordArray(incoming.requests, "request");
    if (requests) next.requests = requests;
  }
  // Une remise à zéro du service incrémente serviceResetAt. Les PAD qui n'ont pas encore reçu ce marqueur peuvent encore envoyer un ancien instantané : on ignore alors leurs commandes et sessions pour éviter toute résurrection.
  const sameServiceGeneration = String(incoming.serviceResetAt || "") === String(currentPayload.serviceResetAt || "");
  if (sameServiceGeneration) next.serviceOrders = mergeServiceOrders(next.serviceOrders, incoming.serviceOrders);

  const avatarKey = getAvatarKey(invitation.employee || {});
  if (avatarKey && isObject(incoming.employeeAvatars) && Object.prototype.hasOwnProperty.call(incoming.employeeAvatars, avatarKey)) {
    const avatar = incoming.employeeAvatars[avatarKey];
    const avatars = isObject(next.employeeAvatars) ? { ...next.employeeAvatars } : {};
    if (typeof avatar === "string" && avatar.startsWith("data:image/") && avatar.length <= 700000) avatars[avatarKey] = avatar;
    else if (avatar === null || avatar === "") delete avatars[avatarKey];
    next.employeeAvatars = avatars;
  }

  const incomingSessions = sameServiceGeneration && isObject(incoming.employeePadSessionsByEmployee)
    ? incoming.employeePadSessionsByEmployee[inviteId]
    : null;
  if (isObject(incomingSessions)) {
    const sessions = isObject(next.employeePadSessionsByEmployee) ? { ...next.employeePadSessionsByEmployee } : {};
    const employee = {
      firstName: String(invitation.employee?.firstName || ""),
      lastName: String(invitation.employee?.lastName || ""),
      role: String(invitation.employee?.role || "équipe")
    };
    const mergedTables = mergeEmployeeTableSnapshots(
      sessions[inviteId]?.activeTables,
      incomingSessions.activeTables,
      sessions[inviteId]?.completedOrders,
      incomingSessions.completedOrders,
      [
        ...(Array.isArray(next.employeeDismissedTableSessions) ? next.employeeDismissedTableSessions : []),
        ...(Array.isArray(next.employeeClosedTableSessions) ? next.employeeClosedTableSessions : [])
      ]
    );
    sessions[inviteId] = {
      inviteId,
      employee,
      activeTables: mergedTables.activeTables,
      completedOrders: mergedTables.completedOrders,
      preferences: {
        scheduleViewMode: incomingSessions.preferences?.scheduleViewMode === "team" ? "team" : "self",
        view: ["home", "reservations", "schedule", "requests", "plan", "service", "more"].includes(incomingSessions.preferences?.view) ? incomingSessions.preferences.view : "home",
        selectedRoomId: String(incomingSessions.preferences?.selectedRoomId || "").slice(0, 160),
        selectedCategoryId: String(incomingSessions.preferences?.selectedCategoryId || "").slice(0, 160),
        selectedStockArea: String(incomingSessions.preferences?.selectedStockArea || "").slice(0, 160),
        activeTableId: String(incomingSessions.preferences?.activeTableId || "").slice(0, 160)
      },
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
async function mergeEmployeeTablesAtomically(
  admin: ReturnType<typeof createClient>,
  actorInviteId: string,
  sourceOwnerId: string,
  sourceSessionId: string,
  targetOwnerId: string,
  targetSessionId: string
) {
  const validOwner = (value: string) => value === "atlas-manager" || /^[A-Za-z0-9_-]{6,80}$/.test(value);
  if (!validOwner(sourceOwnerId) || !validOwner(targetOwnerId) ||
      !/^session-[A-Za-z0-9_-]{4,100}$/.test(sourceSessionId) ||
      !/^session-[A-Za-z0-9_-]{4,100}$/.test(targetSessionId) ||
      sourceSessionId === targetSessionId) {
    return { ok: false, error: "Références de fusion invalides.", status: 400 };
  }

  for (let attempt = 0; attempt < 6; attempt++) {
    const found = await findInviteState(admin, actorInviteId);
    if (!found) return { ok: false, error: "Compte employé introuvable.", status: 404 };
    if (found.invitation.accessEnabled === false) return { ok: false, error: "Accès PAD désactivé.", status: 403 };
    const row = found.row as Record<string, any>;
    const payload = isObject(row.payload) ? clone(row.payload) : {};
    const sessionMap = isObject(payload.employeePadSessionsByEmployee)
      ? { ...payload.employeePadSessionsByEmployee }
      : {};
    const mergeReceipts = isObject(payload.employeeTableMergeReceipts) ? payload.employeeTableMergeReceipts : {};
    const priorReceipt = mergeReceipts[sourceSessionId];
    if (isObject(priorReceipt)) {
      const sameMerge = String(priorReceipt.sourceOwnerId || "") === sourceOwnerId &&
        String(priorReceipt.sourceSessionId || "") === sourceSessionId &&
        String(priorReceipt.targetOwnerId || "") === targetOwnerId &&
        String(priorReceipt.targetSessionId || "") === targetSessionId;
      if (sameMerge) {
        return { ok: true, saved: true, revision: Number(row.revision) || 0, replayed: true };
      }
      return { ok: false, error: "Cette table a déjà été fusionnée dans une autre session.", status: 409 };
    }
    const sourceSession = isObject(sessionMap[sourceOwnerId]) ? clone(sessionMap[sourceOwnerId]) : null;
    const targetSession = isObject(sessionMap[targetOwnerId])
      ? (sourceOwnerId === targetOwnerId ? sourceSession : clone(sessionMap[targetOwnerId]))
      : null;
    if (!sourceSession || !Array.isArray(sourceSession.activeTables) ||
        !targetSession || !Array.isArray(targetSession.activeTables)) {
      return { ok: false, error: "Une des tables n'est plus ouverte.", status: 404 };
    }
    const sourceMatches = sourceSession.activeTables.filter((table: any) => isObject(table) && String(table.id || "") === sourceSessionId);
    const targetMatches = targetSession.activeTables.filter((table: any) => isObject(table) && String(table.id || "") === targetSessionId);
    if (sourceMatches.length !== 1 || targetMatches.length !== 1) {
      return { ok: false, error: "Une des tables n'est plus ouverte ou son identité est ambiguë.", status: 409 };
    }
    const sourceTable = sourceMatches[0];
    const targetTable = targetMatches[0];
    const sourceTransactions = Array.isArray(sourceTable.paymentData?.transactions) ? sourceTable.paymentData.transactions.filter(isObject) : [];
    const targetTransactions = Array.isArray(targetTable.paymentData?.transactions) ? targetTable.paymentData.transactions.filter(isObject) : [];
    const transactionIds = new Set<string>();
    for (const transaction of [...targetTransactions, ...sourceTransactions]) {
      const id = String(transaction.id || "");
      if (!/^pay-[A-Za-z0-9_-]{6,100}$/.test(id) || transactionIds.has(id)) {
        return { ok: false, error: "La fusion est interrompue : identifiant de paiement invalide ou dupliqué.", status: 409 };
      }
      transactionIds.add(id);
    }
    const targetNotes = Array.isArray(targetTable.paymentData?.notes) ? targetTable.paymentData.notes : [];
    const sourceNotes = Array.isArray(sourceTable.paymentData?.notes) ? sourceTable.paymentData.notes : [];
    const mergedNotes = targetNotes.map(clone);
    for (const note of sourceNotes) {
      if (!mergedNotes.some((existing: any) => JSON.stringify(existing) === JSON.stringify(note))) mergedNotes.push(clone(note));
    }
    if (mergedNotes.length > 300) return { ok: false, error: "Trop de notes pour fusionner ces tables sans perdre l'historique.", status: 409 };
    const targetDiscount = Number(targetTable.paymentData?.discountCents || 0);
    const sourceDiscount = Number(sourceTable.paymentData?.discountCents || 0);
    if (!Number.isSafeInteger(targetDiscount) || targetDiscount < 0 ||
        !Number.isSafeInteger(sourceDiscount) || sourceDiscount < 0 ||
        !Number.isSafeInteger(targetDiscount + sourceDiscount) || targetDiscount + sourceDiscount > 1000000000) {
      return { ok: false, error: "Les remises cumulées sont invalides.", status: 409 };
    }
    const targetOrders = Array.isArray(targetTable.sentOrders) ? targetTable.sentOrders : [];
    const sourceOrders = Array.isArray(sourceTable.sentOrders) ? sourceTable.sentOrders : [];
    const orderById = new Map<string, any>();
    for (const order of [...targetOrders, ...sourceOrders]) {
      if (!isObject(order)) return { ok: false, error: "Une commande de table est invalide.", status: 409 };
      const id = String(order.id || "");
      if (!id || id.length > 160) return { ok: false, error: "Une commande sans identifiant ne peut pas être fusionnée.", status: 409 };
      const previous = orderById.get(id);
      if (previous && JSON.stringify(previous) !== JSON.stringify(order)) {
        return { ok: false, error: "Deux commandes portent le même identifiant avec des contenus différents.", status: 409 };
      }
      if (!previous) orderById.set(id, clone(order));
    }
    const targetItems = Array.isArray(targetTable.items) ? targetTable.items : [];
    const sourceItems = Array.isArray(sourceTable.items) ? sourceTable.items : [];
    const mergedGuests = Math.max(1, Number(targetTable.guests) || 1) + Math.max(1, Number(sourceTable.guests) || 1);
    if (targetItems.length + sourceItems.length > 300 || orderById.size > 200 || mergedGuests > 50) {
      return { ok: false, error: "La fusion dépasserait la capacité d'une table. Réduis le contenu avant de réessayer.", status: 409 };
    }
    const targetName = String(targetTable.tableName || "Table").slice(0, 80);
    const mergedTable = {
      ...clone(targetTable),
      tableRevision: Math.max(0, Number(targetTable.tableRevision) || 0) + 1,
      guests: mergedGuests,
      items: [...clone(targetItems), ...clone(sourceItems)],
      sentOrders: Array.from(orderById.values()).map((order: any) =>
        String(order.employeeSessionId || "") === sourceSessionId
          ? { ...order, employeeSessionId: targetSessionId, tableName: targetName }
          : order
      ),
      revenue: (Number.isFinite(Number(targetTable.revenue)) ? Number(targetTable.revenue) : 0) +
        (Number.isFinite(Number(sourceTable.revenue)) ? Number(sourceTable.revenue) : 0),
      paymentData: {
        ...(isObject(targetTable.paymentData) ? clone(targetTable.paymentData) : {}),
        discountCents: targetDiscount + sourceDiscount,
        notes: mergedNotes,
        transactions: [...clone(targetTransactions), ...clone(sourceTransactions)]
      },
      updatedAt: new Date().toISOString()
    };

    const nextTargetTables = targetSession.activeTables
      .filter((table: any) => sourceOwnerId !== targetOwnerId || String(table?.id || "") !== sourceSessionId)
      .map((table: any) => String(table?.id || "") === targetSessionId ? mergedTable : table);
    targetSession.activeTables = nextTargetTables;
    targetSession.updatedAt = new Date().toISOString();
    sourceSession.activeTables = sourceSession.activeTables.filter((table: any) => String(table?.id || "") !== sourceSessionId);
    sourceSession.updatedAt = new Date().toISOString();
    sessionMap[targetOwnerId] = targetSession;
    if (sourceOwnerId !== targetOwnerId) sessionMap[sourceOwnerId] = sourceSession;

    if (Array.isArray(payload.serviceOrders)) {
      payload.serviceOrders = payload.serviceOrders.map((order: any) =>
        isObject(order) && String(order.employeeSessionId || "") === sourceSessionId
          ? { ...order, employeeSessionId: targetSessionId, tableName: targetName, updatedAt: new Date().toISOString() }
          : order
      );
    }
    const nextMergeReceipts = { ...mergeReceipts };
    if (Object.keys(nextMergeReceipts).length >= 5000) {
      return { ok: false, error: "Historique des fusions saturé. Contacte le responsable avant de réessayer.", status: 409 };
    }
    nextMergeReceipts[sourceSessionId] = {
      sourceOwnerId,
      sourceSessionId,
      targetOwnerId,
      targetSessionId,
      mergedAt: new Date().toISOString()
    };
    payload.employeeTableMergeReceipts = nextMergeReceipts;
    payload.employeePadSessionsByEmployee = sessionMap;
    const allSessions = Object.values(sessionMap).filter((entry: any) => isObject(entry));
    payload.employeePadSessions = {
      employee: allSessions.length === 1 ? allSessions[0].employee : null,
      activeTables: allSessions.flatMap((entry: any) => Array.isArray(entry.activeTables) ? entry.activeTables : []),
      completedOrders: allSessions.flatMap((entry: any) => Array.isArray(entry.completedOrders) ? entry.completedOrders : []),
      updatedAt: new Date().toISOString()
    };

    const closedIds = new Set((Array.isArray(payload.employeeClosedTableSessions) ? payload.employeeClosedTableSessions : [])
      .map((id: unknown) => String(id || "")).filter(Boolean));
    closedIds.add(sourceSessionId);
    payload.employeeClosedTableSessions = Array.from(closedIds);

    const locks = isObject(payload.activeTableLocks) ? { ...payload.activeTableLocks } : {};
    for (const [key, lock] of Object.entries(locks)) {
      if (isObject(lock) &&
          ((String(lock.ownerInviteId || "") === sourceOwnerId && String(lock.sessionId || "") === sourceSessionId) ||
           (String(lock.ownerInviteId || "") === targetOwnerId && String(lock.sessionId || "") === targetSessionId))) {
        delete locks[key];
      }
    }
    const targetKey = mergedTable.floorTableId
      ? "floor:" + String(mergedTable.floorTableId)
      : "name:" + normalizeEmployeeTableName(targetName);
    const conflictingLock = Object.values(locks).find((lock: any) => {
      if (!isObject(lock)) return false;
      return mergedTable.floorTableId
        ? String(lock.floorTableId || "") === String(mergedTable.floorTableId)
        : !lock.floorTableId && normalizeEmployeeTableName(lock.tableName) === normalizeEmployeeTableName(targetName);
    });
    if (conflictingLock) return { ok: false, error: "La table cible est verrouillée par une autre session. Recharge le plan puis réessaie.", status: 409 };
    locks[targetKey] = {
      ownerInviteId: targetOwnerId,
      ownerName: String(targetTable.employeeName || "Équipe").slice(0, 120),
      sessionId: targetSessionId,
      tableName: targetName,
      floorTableId: String(mergedTable.floorTableId || "").slice(0, 160),
      updatedAt: new Date().toISOString()
    };
    payload.activeTableLocks = locks;
    if (sourceTable.floorTableId && sourceTable.floorTableId !== targetTable.floorTableId && isObject(payload.floorPlanTableStates)) {
      payload.floorPlanTableStates = { ...payload.floorPlanTableStates, [String(sourceTable.floorTableId)]: false };
    }

    const currentRevision = Number(row.revision) || 0;
    const { data: updated, error } = await admin.from("restaurant_app_state")
      .update({ payload, revision: currentRevision + 1, updated_at: new Date().toISOString() })
      .eq("restaurant_id", row.restaurant_id)
      .eq("revision", currentRevision)
      .select("revision")
      .maybeSingle();
    if (error) throw error;
    if (updated) return { ok: true, saved: true, revision: currentRevision + 1 };
  }
  return { ok: false, error: "Les tables ont été modifiées simultanément. Recharge le PAD puis réessaie.", status: 409 };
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
    const parsedRequest = await readJsonBodyLimited(request, 1500000);
    if (parsedRequest.tooLarge) return jsonResponse({ ok: false, error: "La requête est trop volumineuse." }, 413);
    const body = parsedRequest.body;
    const inviteId = String(body?.inviteId || "");
    const action = String(body?.action || "");
    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false }
    });
    if (action === "authenticate-pin") {
      const pin = String(body?.pin || "");
      const restaurantId = String(body?.restaurantId || "");
      if (!/^\d{4}$/.test(pin)) return jsonResponse({ ok: false, error: "Code incorrect." }, 400);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(restaurantId)) return jsonResponse({ ok: false, error: "Lien PAD invalide." }, 400);
      const ip = clientIp(request);
      const result = await authenticateKioskPin(admin, pin, ip, restaurantId);
      if (result.limited) return jsonResponse({ ok: false, error: "Trop de tentatives. Réessaie dans 15 minutes." }, 429);
      if (!result.inviteId) return jsonResponse({ ok: false, error: "Code incorrect ou non configuré." }, 401);
      const authenticated = await findInviteState(admin, result.inviteId);
      if (!authenticated || String(authenticated.row.restaurant_id || "") !== restaurantId) {
        return jsonResponse({ ok: false, error: "Compte employé introuvable." }, 404);
      }
      const sessionToken = await createPadSessionToken(SERVICE_ROLE_KEY, result.inviteId, restaurantId, String(authenticated.invitation.pinResetAt || ""));
      return jsonResponse({ ok: true, inviteId: result.inviteId, sessionToken });
    }
    if (action === "verify-manager-pin") {
      if (!/^[A-Za-z0-9_-]{6,80}$/.test(inviteId)) return jsonResponse({ ok: false, error: "Compte employé invalide." }, 400);
      const pinHash = String(body.pinHash || "");
      if (!/^[a-f0-9]{64}$/i.test(pinHash)) return jsonResponse({ ok: false, error: "Code administrateur invalide." }, 400);
      const found = await findInviteState(admin, inviteId);
      if (!found) return jsonResponse({ ok: false, error: "Compte employé introuvable." }, 404);
      const sessionToken = String(body.sessionToken || "");
      if (!await verifyPadSessionToken(SERVICE_ROLE_KEY, sessionToken, inviteId, String(found.row.restaurant_id || ""), String(found.invitation.pinResetAt || ""))) {
        return jsonResponse({ ok: false, error: "Session PAD expirée. Saisis à nouveau ton PIN." }, 401);
      }
      const ip = clientIp(request);
      const attemptScope = "manager:" + String(found.row.restaurant_id || "") + ":" + ip;
      if (!(await consumePinAttempt(admin, attemptScope)).allowed) {
        return jsonResponse({ ok: false, error: "Trop de tentatives. Réessaie dans 15 minutes." }, 429);
      }
      const managerPinHash = await getManagerPinHash(admin, String(found.row.restaurant_id || ""));
      const valid = Boolean(managerPinHash && constantTimeEqual(managerPinHash, pinHash.toLowerCase()));
      if (valid) await clearPinAttempts(admin, attemptScope);
      const managerSessionToken = valid ? await createManagerSessionToken(SERVICE_ROLE_KEY, inviteId, String(found.row.restaurant_id || ""), String(found.invitation.pinResetAt || ""), managerPinHash) : "";
      return jsonResponse({ ok: true, valid, ...(managerSessionToken ? { managerSessionToken } : {}) });
    }
    if (action === "reset-pin") {
      if (!/^[A-Za-z0-9_-]{20,32}$/.test(inviteId)) return jsonResponse({ ok: false, error: "Compte employé invalide." }, 400);
      const adminPinHash = String(body.adminPinHash || "");
      if (!/^[a-f0-9]{64}$/i.test(adminPinHash)) return jsonResponse({ ok: false, error: "Code administrateur invalide." }, 400);
      const found = await findInviteState(admin, inviteId);
      if (!found) return jsonResponse({ ok: false, error: "Compte employé introuvable." }, 404);
      const authorization = request.headers.get("Authorization") || "";
      const accessToken = authorization.replace(/^Bearer\s+/i, "").trim();
      if (!accessToken) return jsonResponse({ ok: false, error: "Connexion Admin requise." }, 401);
      const { data: adminUserData, error: adminUserError } = await admin.auth.getUser(accessToken);
      const adminUser = adminUserData?.user;
      if (adminUserError || !adminUser) return jsonResponse({ ok: false, error: "Session Admin expirée. Reconnecte-toi." }, 401);
      const { data: adminMembership, error: adminMembershipError } = await admin.from("restaurant_members")
        .select("roles,status")
        .eq("restaurant_id", found.row.restaurant_id)
        .eq("user_id", adminUser.id)
        .eq("status", "active")
        .maybeSingle();
      if (adminMembershipError) throw adminMembershipError;
      const adminRoles = Array.isArray(adminMembership?.roles) ? adminMembership.roles : [];
      if (!adminMembership || !adminRoles.some((role: string) => role === "owner" || role === "manager")) {
        return jsonResponse({ ok: false, error: "Seul un membre autorisé peut réinitialiser ce code employé." }, 403);
      }
      const resetAttemptScope = "manager:" + String(found.row.restaurant_id || "") + ":" + clientIp(request);
      if (!(await consumePinAttempt(admin, resetAttemptScope)).allowed) {
        return jsonResponse({ ok: false, error: "Trop de tentatives. Réessaie dans 15 minutes." }, 429);
      }
      const managerPinHash = await getManagerPinHash(admin, String(found.row.restaurant_id || ""));
      if (!managerPinHash || !constantTimeEqual(managerPinHash, adminPinHash.toLowerCase())) return jsonResponse({ ok: false, error: "Code administrateur incorrect." }, 401);
      await clearPinAttempts(admin, resetAttemptScope);
      const timestamp = new Date().toISOString();
      const { data: newRevision, error: resetError } = await admin.rpc("atlas_reset_employee_pin", {
        p_restaurant_id: found.row.restaurant_id,
        p_invite_id: inviteId,
        p_reset_at: timestamp
      });
      if (resetError) throw resetError;
      return jsonResponse({ ok: true, reset: true, pinResetAt: timestamp, revision: Number(newRevision) || Number(found.row.revision) + 1 });
    }
    if (action === "record-pointage") {
      const pin = String(body?.pin || "");
      const direction = String(body?.direction || "");
      if (!/^\d{4}$/.test(pin) || (direction !== "arrival" && direction !== "departure")) {
        return jsonResponse({ ok: false, error: "Code ou opération invalide." }, 400);
      }
      const restaurantId = String(body?.restaurantId || "");
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(restaurantId)) {
        return jsonResponse({ ok: false, error: "Restaurant invalide pour le pointage." }, 400);
      }
      const ip = clientIp(request);
      const auth = await authenticateKioskPin(admin, pin, ip, restaurantId, true);
      if (auth.limited) return jsonResponse({ ok: false, error: "Trop de tentatives. Réessaie dans 15 minutes." }, 429);
      if (!auth.inviteId) return jsonResponse({ ok: false, error: "Code incorrect ou non configuré." }, 401);
      const found = await findInviteState(admin, auth.inviteId);
      if (!found) return jsonResponse({ ok: false, error: "Compte employé introuvable." }, 404);
      const row = found.row as Record<string, any>;
      const invitation = found.invitation as Record<string, any>;
      const payload = isObject(row.payload) ? clone(row.payload) : {};
      const entries = Array.isArray(payload.employeeTimeEntries) ? payload.employeeTimeEntries : [];
      // Keep the shared restaurant payload bounded while preserving existing history.
      // Departures must remain possible at the cap; only new arrivals are refused.
      if (direction === "arrival" && entries.length >= 20000) {
        return jsonResponse({ ok: false, error: "Historique de pointage trop volumineux. Contacte le responsable pour archiver les anciennes périodes." }, 409);
      }
      const activeIndexes = entries.reduce((indexes: number[], entry: any, index: number) => {
        if (isObject(entry) && String(entry.employeeId || "") === auth.inviteId && !entry.endedAt) indexes.push(index);
        return indexes;
      }, []);
      const activeIndex = activeIndexes[0] ?? -1;
      const employeeName = [invitation.employee?.firstName, invitation.employee?.lastName].filter(Boolean).join(" ") || "Employé";
      if (activeIndexes.length > 1) {
        return jsonResponse({ ok: false, error: "Plusieurs arrivées sont déjà ouvertes pour " + employeeName + ". Demande au responsable de corriger l'historique." }, 409);
      }
      if (direction === "arrival" && activeIndex >= 0) {
        return jsonResponse({ ok: false, error: employeeName + " est déjà en service." }, 409);
      }
      if (direction === "departure" && activeIndex < 0) {
        return jsonResponse({ ok: false, error: "Aucune arrivée en cours pour " + employeeName + "." }, 409);
      }
      const timestamp = new Date().toISOString();
      if (direction === "arrival") {
        entries.push({ id: "pointage-" + crypto.randomUUID(), employeeId: auth.inviteId, startedAt: timestamp, endedAt: null });
        if (!payload.employeeTimePeriodStartedAt) payload.employeeTimePeriodStartedAt = timestamp;
      } else {
        entries[activeIndex] = { ...entries[activeIndex], endedAt: timestamp };
      }
      payload.employeeTimeEntries = entries;
      const employees = Array.isArray(payload.employees) ? payload.employees : [];
      payload.employees = employees.map((employee: any) => String(employee?.id) === auth.inviteId
        ? { ...employee, accessEnabled: direction === "arrival" }
        : employee);
      const invitations = isObject(payload.employeeInvitations) ? { ...payload.employeeInvitations } : {};
      invitations[auth.inviteId] = {
        ...invitation,
        accessEnabled: direction === "arrival",
        accessUpdatedAt: timestamp,
        accessUpdatedBy: "timeclock"
      };
      payload.employeeInvitations = invitations;
      const currentRevision = Number(row.revision) || 0;
      const { data: updated, error: updateError } = await admin.from("restaurant_app_state")
        .update({ payload, revision: currentRevision + 1, updated_at: timestamp })
        .eq("restaurant_id", row.restaurant_id)
        .eq("revision", currentRevision)
        .select("revision")
        .maybeSingle();
      if (updateError) throw updateError;
      if (!updated) return jsonResponse({ ok: false, error: "Les données ont changé simultanément. Réessaie." }, 409);
      return jsonResponse({ ok: true, employeeName, direction, timestamp, revision: currentRevision + 1 });
    }
    if (!/^[A-Za-z0-9_-]{6,80}$/.test(inviteId)) return jsonResponse({ ok: false, error: "Lien d'invitation invalide." }, 400);
    if (action !== "load" && action !== "save" && action !== "register-pin" && action !== "change-pin" && action !== "validate-pin-change" && action !== "verify-pin" && action !== "claim-table" && action !== "release-table" && action !== "update-table" && action !== "close-table" && action !== "dismiss-table" && action !== "commit-order" && action !== "merge-table") return jsonResponse({ ok: false, error: "Action PAD inconnue." }, 400);
    const found = await findInviteState(admin, inviteId);
    if (!found) return jsonResponse({ ok: true, revoked: true });

    const row = found.row as Record<string, any>;
    const invitation = found.invitation as Record<string, any>;
    const sessionToken = String(body.sessionToken || "");
    const sessionAuthorized = await verifyPadSessionToken(SERVICE_ROLE_KEY, sessionToken, inviteId, String(row.restaurant_id || ""), String(invitation.pinResetAt || ""));
    if (action === "load" && !sessionAuthorized) {
      const pinHash = await getEmployeePinHash(admin, String(row.restaurant_id || ""), inviteId);
      return jsonResponse({
        ok: true,
        authenticated: false,
        revision: Number(row.revision) || 0,
        restaurantId: String(row.restaurant_id || ""),
        accessEnabled: invitation.accessEnabled !== false,
        hasPin: Boolean(pinHash),
        payload: {
          employeeInvitations: { [inviteId]: safeInvitation(invitation, inviteId) }
        }
      });
    }
    if (action !== "load" && invitation.accessEnabled === false) {
      return jsonResponse({ ok: false, error: "Accès PAD désactivé. Demande au responsable de réactiver ton accès." }, 403);
    }
    if (action !== "load" && action !== "verify-pin" && action !== "register-pin" && !sessionAuthorized) {
      return jsonResponse({ ok: false, error: "Session PAD expirée. Saisis à nouveau ton PIN." }, 401);
    }
    if (action === "commit-order") {
      if (invitation.accessEnabled === false) {
        return jsonResponse({ ok: false, error: "Accès PAD désactivé." }, 403);
      }
      const ownerInviteId = String(body.ownerInviteId || "");
      const sessionId = String(body.sessionId || "");
      if (!/^session-[A-Za-z0-9_-]{4,100}$/.test(sessionId) ||
          (ownerInviteId && !/^[A-Za-z0-9_-]{6,80}$/.test(ownerInviteId)) ||
          !isObject(body.order) || String(body.order.employeeSessionId || "") !== sessionId ||
          !Array.isArray(body.remainingItems) || !Array.isArray(body.movements) ||
          body.movements.length > 200) {
        return jsonResponse({ ok: false, error: "Commande ou mouvements invalides." }, 400);
      }
      const movements: Record<string, unknown>[] = [];
      const seen = new Set<string>();
      for (const raw of body.movements) {
        if (!isObject(raw)) return jsonResponse({ ok: false, error: "Mouvement de stock invalide." }, 400);
        const movementId = String(raw.movementId || "").trim();
        const productId = String(raw.productId || "").trim();
        const reason = String(raw.reason || "order").trim();
        const quantityChange = Number(raw.quantityChange);
        if (!movementId || movementId.length > 160 || !productId || productId.length > 160 ||
            !Number.isFinite(quantityChange) || quantityChange >= 0 || seen.has(movementId)) {
          return jsonResponse({ ok: false, error: "Mouvements de commande invalides." }, 400);
        }
        seen.add(movementId);
        movements.push({
          movementId, productId, quantityChange, reason,
          sourceEventId: String(body.order.id || ""),
          employeeId: inviteId,
          metadata: isObject(raw.metadata) ? raw.metadata : {}
        });
      }
      const { data, error } = await admin.rpc("atlas_commit_employee_order", {
        p_restaurant_id: row.restaurant_id,
        p_actor_invite_id: inviteId,
        p_owner_invite_id: ownerInviteId,
        p_session_id: sessionId,
        p_order: body.order,
        p_remaining_items: body.remainingItems,
        p_movements: movements
      });
      if (error) {
        const message = String(error.message || "");
        if (message.includes("Insufficient stock")) return jsonResponse({ ok: false, error: "Stock insuffisant. Actualise le PAD avant de renvoyer la commande." }, 409);
        if (message.includes("not found") || message.includes("not exist")) return jsonResponse({ ok: false, error: "La table ou un produit n'existe plus. Actualise le PAD." }, 409);
        if (message.includes("access disabled") || message.includes("invitation not found")) return jsonResponse({ ok: false, error: "Accès PAD désactivé ou invitation introuvable." }, 403);
        if (message.includes("different content") || message.includes("cannot accept new stock movements")) return jsonResponse({ ok: false, error: "Identifiant de commande déjà utilisé avec un contenu différent." }, 409);
        console.error("Atomic employee order RPC failed:", message);
        return jsonResponse({ ok: false, error: "Impossible de confirmer la commande dans le cloud." }, 500);
      }
      const latest = await findInviteState(admin, inviteId);
      if (!latest) return jsonResponse({ ok: false, error: "Cette invitation a été désactivée." }, 404);
      return jsonResponse({ ok: true, result: data, revision: Number((latest.row as Record<string, any>).revision) || 0,
        payload: safeEmployeePayload(latest.row as Record<string, any>, inviteId, latest.invitation as Record<string, any>) });
    }
    if (action === "dismiss-table") {
      const ownerInviteId = String(body.ownerInviteId || "");
      const sessionId = String(body.sessionId || "");
      if (!/^session-[A-Za-z0-9_-]{4,100}$/.test(sessionId) ||
          (ownerInviteId && ownerInviteId !== "atlas-manager" && !/^[A-Za-z0-9_-]{6,80}$/.test(ownerInviteId)) ||
          !Array.isArray(body.movements) || body.movements.length > 200) {
        return jsonResponse({ ok: false, error: "Référence de table ou restitutions invalides." }, 400);
      }
      const movements: Record<string, unknown>[] = [];
      const seen = new Set<string>();
      for (const raw of body.movements) {
        if (!isObject(raw)) return jsonResponse({ ok: false, error: "Mouvement de restitution invalide." }, 400);
        const movementId = String(raw.movementId || "").trim();
        const productId = String(raw.productId || "").trim();
        const quantityChange = Number(raw.quantityChange);
        if (!movementId || movementId.length > 160 || !productId || productId.length > 160 ||
            !Number.isFinite(quantityChange) || quantityChange <= 0 || seen.has(movementId)) {
          return jsonResponse({ ok: false, error: "Mouvements de restitution invalides." }, 400);
        }
        seen.add(movementId);
        movements.push({
          movementId, productId, quantityChange, reason: "table-dismiss",
          sourceEventId: sessionId, employeeId: inviteId,
          metadata: isObject(raw.metadata) ? raw.metadata : {}
        });
      }
      const { data, error } = await admin.rpc("atlas_dismiss_employee_table", {
        p_restaurant_id: row.restaurant_id,
        p_actor_invite_id: inviteId,
        p_owner_invite_id: ownerInviteId,
        p_session_id: sessionId,
        p_movements: movements
      });
      if (error) {
        const message = String(error.message || "");
        if (message.includes("active payments")) return jsonResponse({ ok: false, error: "Cette table possède des encaissements actifs. Utilise le parcours Paiement puis Clôturer." }, 409);
        if (message.includes("not found")) return jsonResponse({ ok: false, error: "La table n'existe plus. Actualise le PAD." }, 409);
        if (message.includes("access disabled") || message.includes("invitation not found")) return jsonResponse({ ok: false, error: "Accès PAD désactivé ou invitation introuvable." }, 403);
        if (message.includes("Insufficient stock")) return jsonResponse({ ok: false, error: "Stock incohérent pendant la restitution. Actualise le PAD." }, 409);
        if (message.includes("Dismissal stock returns do not match") || message.includes("without a server ledger proof")) return jsonResponse({ ok: false, error: "Restitution non vérifiable côté serveur. Actualise la table et envoie ou résous d'abord les articles en attente." }, 409);
        console.error("Atomic employee table dismissal RPC failed:", message);
        return jsonResponse({ ok: false, error: "Impossible de confirmer l'annulation de la table." }, 500);
      }
      const latest = await findInviteState(admin, inviteId);
      if (!latest) return jsonResponse({ ok: false, error: "Cette invitation a été désactivée." }, 404);
      return jsonResponse({ ok: true, result: data, revision: Number((latest.row as Record<string, any>).revision) || 0,
        payload: safeEmployeePayload(latest.row as Record<string, any>, inviteId, latest.invitation as Record<string, any>) });
    }
    if (action === "merge-table") {
      const sourceOwnerId = String(body.sourceOwnerId || "");
      const sourceSessionId = String(body.sourceSessionId || "");
      const targetOwnerId = String(body.targetOwnerId || "");
      const targetSessionId = String(body.targetSessionId || "");
      const result = await mergeEmployeeTablesAtomically(
        admin, inviteId, sourceOwnerId, sourceSessionId, targetOwnerId, targetSessionId
      );
      if (!result.ok) return jsonResponse(result, Number(result.status) || 400);
      const latest = await findInviteState(admin, inviteId);
      if (!latest) return jsonResponse({ ok: false, error: "Cette invitation a été désactivée." }, 404);
      return jsonResponse({
        ...result,
        payload: safeEmployeePayload(latest.row as Record<string, any>, inviteId, latest.invitation as Record<string, any>)
      });
    }
    if (action === "close-table") {
      const ownerInviteId = String(body.ownerInviteId || "");
      const sessionId = String(body.sessionId || "");
      if (!/^session-[A-Za-z0-9_-]{4,100}$/.test(sessionId) ||
          (ownerInviteId && !/^[A-Za-z0-9_-]{6,80}$/.test(ownerInviteId)) ||
          !isObject(body.table) || String(body.table.id || "") !== sessionId) {
        return jsonResponse({ ok: false, error: "Contenu de clôture invalide." }, 400);
      }
      const result = await mutateOwnedEmployeeTable(admin, inviteId, ownerInviteId, sessionId, body.table, "close");
      if (!result.ok) return jsonResponse(result, Number(result.status) || 400);
      const latest = await findInviteState(admin, inviteId);
      if (!latest) return jsonResponse({ ok: false, error: "Cette invitation a été désactivée." }, 404);
      return jsonResponse({ ...result, payload: safeEmployeePayload(latest.row as Record<string, any>, inviteId, latest.invitation as Record<string, any>) });
    }
    if (action === "update-table") {
      const ownerInviteId = String(body.ownerInviteId || "");
      const sessionId = String(body.sessionId || "");
      const mode = body.mode === undefined || body.mode === "save" ? "save" : "";
      if (!mode || !isObject(body.table) || String(body.table.id || "") !== sessionId) {
        return jsonResponse({ ok: false, error: "Contenu de table invalide. Les clôtures et annulations doivent utiliser leur parcours atomique dédié." }, 400);
      }
      const result = await mutateOwnedEmployeeTable(admin, inviteId, ownerInviteId, sessionId, body.table, "save");
      if (!result.ok) return jsonResponse(result, Number(result.status) || 400);
      const latest = await findInviteState(admin, inviteId);
      if (!latest) return jsonResponse({ ok: false, error: "Cette invitation a été désactivée." }, 404);
      return jsonResponse({ ...result, payload: safeEmployeePayload(latest.row as Record<string, any>, inviteId, latest.invitation as Record<string, any>) });
    }
    if (action === "claim-table" || action === "release-table") {
      const tableKey = String(body.tableKey || "").slice(0, 180);
      const sessionId = String(body.sessionId || "").slice(0, 100);
      const tableName = String(body.tableName || "").trim().slice(0, 80);
      const floorTableId = String(body.floorTableId || "").slice(0, 160);
      const holderId = String(body.holderId || "").slice(0, 180);
      const holderSuffix = holderId.startsWith(inviteId + ":") ? holderId.slice(inviteId.length + 1) : "";
      if (!/^(floor|name):[A-Za-z0-9 _.-]{1,160}$/.test(tableKey) || !/^session-[A-Za-z0-9_-]{4,100}$/.test(sessionId) || !tableName || !/^[A-Za-z0-9:_-]{1,100}$/.test(holderSuffix)) {
        return jsonResponse({ ok: false, error: "Informations de table invalides." }, 400);
      }
      const result = await mutateEmployeeTableLock(admin, inviteId, tableKey, sessionId, tableName, floorTableId, holderId, action === "release-table");
      if (!result.ok && result.conflict) return jsonResponse({ ...result, ok: true, claimed: false });
      if (!result.ok) return jsonResponse(result, Number(result.status) || 400);
      return jsonResponse(result);
    }
    if (action === "load") {
      const pinHash = await getEmployeePinHash(admin, String(row.restaurant_id || ""), inviteId);
      return jsonResponse({
        ok: true,
        authenticated: true,
        revision: Number(row.revision) || 0,
        restaurantId: String(row.restaurant_id || ""),
        accessEnabled: invitation.accessEnabled !== false,
        hasPin: Boolean(pinHash),
        payload: safeEmployeePayload(row, inviteId, invitation)
      });
    }

    if (action === "verify-pin") {
      const pin = String(body.pin || "");
      if (!/^\d{4}$/.test(pin)) return jsonResponse({ ok: false, error: "Code personnel invalide." }, 400);
      const ip = clientIp(request);
      const attemptScope = "employee:" + String(row.restaurant_id || "") + ":" + inviteId + ":" + ip;
      if (!(await consumePinAttempt(admin, attemptScope)).allowed) {
        return jsonResponse({ ok: false, error: "Trop de tentatives. Réessaie dans 15 minutes." }, 429);
      }
      const expectedHash = await getEmployeePinHash(admin, String(row.restaurant_id || ""), inviteId);
      const valid = Boolean(expectedHash) && constantTimeEqual(expectedHash, await sha256Hex(pin));
      if (valid) await clearPinAttempts(admin, attemptScope);
      const sessionToken = valid ? await createPadSessionToken(SERVICE_ROLE_KEY, inviteId, String(row.restaurant_id || ""), String(invitation.pinResetAt || "")) : "";
      return jsonResponse({ ok: true, valid, configured: Boolean(expectedHash), ...(sessionToken ? { sessionToken } : {}) });
    }

    if (action === "validate-pin-change") {
      const currentPinHash = String(body.currentPinHash || "");
      const newPinHash = String(body.pinHash || "");
      if ((currentPinHash && !/^[a-f0-9]{64}$/i.test(currentPinHash)) || (newPinHash && !/^[a-f0-9]{64}$/i.test(newPinHash))) {
        return jsonResponse({ ok: false, error: "Code personnel invalide." }, 400);
      }
      const found = await findInviteState(admin, inviteId);
      if (!found) return jsonResponse({ ok: false, error: "Compte employé introuvable." }, 404);
      const hashes = await getEmployeePinHashes(admin, String(found.row.restaurant_id || ""));
      const currentValid = currentPinHash ? constantTimeEqual(String(hashes[inviteId] || ""), currentPinHash) : null;
      const newAvailable = newPinHash ? !Object.entries(hashes).some(([otherId, otherHash]) => otherId !== inviteId && constantTimeEqual(String(otherHash), newPinHash)) : null;
      return jsonResponse({ ok: true, currentValid, newAvailable });
    }
    if (action === "change-pin") {
      const currentPinHash = String(body.currentPinHash || "");
      const newPinHash = String(body.pinHash || "");
      if (!/^[a-f0-9]{64}$/i.test(currentPinHash) || !/^[a-f0-9]{64}$/i.test(newPinHash)) {
        return jsonResponse({ ok: false, error: "Code personnel invalide." }, 400);
      }
      const found = await findInviteState(admin, inviteId);
      if (!found) return jsonResponse({ ok: false, error: "Compte employé introuvable." }, 404);
      const { data: result, error: rpcError } = await admin.rpc("atlas_change_employee_pin", {
        p_restaurant_id: found.row.restaurant_id,
        p_invite_id: inviteId,
        p_current_hash: currentPinHash,
        p_new_hash: newPinHash
      });
      if (rpcError) {
        const message = String(rpcError.message || "");
        if (message.includes("EMPLOYEE_PIN_OLD_CODE_MISMATCH")) return jsonResponse({ ok: false, error: "Ancien code incorrect. Vérifie ton PIN actuel." }, 401);
        if (message.includes("EMPLOYEE_PIN_ALREADY_USED")) return jsonResponse({ ok: false, error: "Ce code est déjà utilisé par un autre collaborateur." }, 409);
        if (message.includes("RESTAURANT_STATE_NOT_FOUND")) return jsonResponse({ ok: false, error: "Données du restaurant introuvables." }, 404);
        throw rpcError;
      }
      const revision = Number(Array.isArray(result) ? result[0]?.new_revision : result?.new_revision) || Number(found.row.revision) + 1;
      const refreshed = await findInviteState(admin, inviteId);
      if (!refreshed || String(refreshed.row.restaurant_id || "") !== String(found.row.restaurant_id || "")) {
        return jsonResponse({ ok: false, error: "Impossible de renouveler la session après le changement de PIN." }, 500);
      }
      const refreshedPinHash = await getEmployeePinHash(admin, String(refreshed.row.restaurant_id || ""), inviteId);
      if (!constantTimeEqual(refreshedPinHash, newPinHash.toLowerCase())) {
        return jsonResponse({ ok: false, error: "Le PIN a été modifié simultanément. Reconnecte-toi avec le code actuel." }, 409);
      }
      const sessionToken = await createPadSessionToken(
        SERVICE_ROLE_KEY,
        inviteId,
        String(refreshed.row.restaurant_id || ""),
        String(refreshed.invitation.pinResetAt || "")
      );
      return jsonResponse({ ok: true, saved: true, revision, sessionToken });
    }
    if (action === "register-pin") {
      const pinHash = String(body.pinHash || "");
      if (!/^[a-f0-9]{64}$/i.test(pinHash)) return jsonResponse({ ok: false, error: "Code personnel invalide." }, 400);
      const { data: registration, error: registrationError } = await admin.rpc("atlas_register_employee_pin", {
        p_restaurant_id: row.restaurant_id,
        p_invite_id: inviteId,
        p_pin_hash: pinHash.toLowerCase()
      });
      if (registrationError) throw registrationError;
      if (registration?.duplicate) return jsonResponse({ ok: false, error: "Ce code est déjà utilisé par un autre collaborateur. Choisis un autre code sur ton PAD." }, 409);
      if (registration?.exists) {
        const previousHash = await getEmployeePinHash(admin, String(row.restaurant_id || ""), inviteId);
        if (!sessionAuthorized) return jsonResponse({ ok: false, error: "Un code existe déjà. Vérifie ton PIN pour ouvrir le PAD." }, 401);
        if (!constantTimeEqual(previousHash, pinHash.toLowerCase())) return jsonResponse({ ok: false, error: "Un code personnel est déjà enregistré. Contacte le responsable pour le réinitialiser." }, 409);
      }
      if (registration?.saved) row.revision = Number(registration.revision) || (Number(row.revision) || 0) + 1;
      const sessionToken = await createPadSessionToken(SERVICE_ROLE_KEY, inviteId, String(row.restaurant_id || ""), String(invitation.pinResetAt || ""));
      return jsonResponse({ ok: true, saved: true, revision: Number(row.revision) || 0, sessionToken });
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

    const managerSessionToken = String(body.managerSessionToken || "");
    const currentManagerPinHash = await getManagerPinHash(admin, String(row.restaurant_id || ""));
    const managerAuthorized = Boolean(currentManagerPinHash) && await verifyManagerSessionToken(SERVICE_ROLE_KEY, managerSessionToken, inviteId, String(row.restaurant_id || ""), String(invitation.pinResetAt || ""), currentManagerPinHash);
    if (managerSessionToken && !managerAuthorized) return jsonResponse({ ok: false, error: "Session administrateur expirée. Réactive le mode admin." }, 401);
    const merged = mergeEmployeePayload(row.payload || {}, body.payload, inviteId, invitation, managerAuthorized);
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
