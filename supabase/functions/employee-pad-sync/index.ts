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

const kioskPinAttempts = new Map<string, { count: number; resetAt: number }>();
const managerPinAttempts = new Map<string, { count: number; resetAt: number }>();
const employeePinAttempts = new Map<string, { count: number; resetAt: number }>();
async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map(byte => byte.toString(16).padStart(2, "0")).join("");
}
async function authenticateKioskPin(admin: ReturnType<typeof createClient>, pin: string, ip: string, restaurantId: string) {
  const now = Date.now();
  const attempt = kioskPinAttempts.get(ip);
  if (attempt && attempt.resetAt > now && attempt.count >= 8) return { limited: true, inviteId: null };
  if (!attempt || attempt.resetAt <= now) kioskPinAttempts.set(ip, { count: 1, resetAt: now + 900000 });
  else kioskPinAttempts.set(ip, { count: attempt.count + 1, resetAt: attempt.resetAt });
  const pinHash = await sha256Hex(pin);
  let match: string | null = null;
  for (let offset = 0; offset < 10000; offset += 500) {
    const { data, error } = await admin.from("restaurant_app_state").select("restaurant_id,payload").eq("restaurant_id", restaurantId).range(offset, offset + 499);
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
    // La révision serveur par table protège contre un PAD ancien. updatedAt
    // est modifié côté client à chaque édition et une horloge en avance pourrait
    // autrement faire passer un snapshot périmé.
    const currentTableRevision = Number(currentTable.serverRevision);
    const incomingTableRevision = Number(incomingTable.serverRevision);
    if (Number.isFinite(currentTableRevision) && currentTableRevision > 0 &&
        (!Number.isFinite(incomingTableRevision) || incomingTableRevision !== currentTableRevision)) {
      return { ok: false, error: "Cette table a été modifiée plus récemment sur un autre appareil. Recharge la table avant de continuer.", status: 409 };
    }
    // Compatibilité des tables antérieures à l'introduction de serverRevision.
    const incomingUpdatedAt = Date.parse(String(incomingTable.updatedAt || ""));
    const currentUpdatedAt = Date.parse(String(currentTable.updatedAt || ""));
    if (!Number.isFinite(incomingUpdatedAt)) {
      return { ok: false, error: "Version de table manquante ou invalide. Recharge la table avant de continuer.", status: 400 };
    }
    if (!(Number.isFinite(currentTableRevision) && currentTableRevision > 0) &&
        Number.isFinite(currentUpdatedAt) && incomingUpdatedAt < currentUpdatedAt) {
      return { ok: false, error: "Cette table a été modifiée plus récemment sur un autre appareil. Recharge la table avant de continuer.", status: 409 };
    }
    const allSessions = isObject(payload.employeePadSessionsByEmployee) ? payload.employeePadSessionsByEmployee : {};
    for (const [otherOwnerId, otherSession] of Object.entries(allSessions)) {
      if (!isObject(otherSession) || !Array.isArray(otherSession.activeTables)) continue;
      for (const otherTable of otherSession.activeTables) {
        if (!isObject(otherTable)) continue;
        if (otherOwnerId === resolvedOwnerInviteId && String(otherTable.id || "") === sessionId) continue;
        const sameName = normalizeEmployeeTableName(otherTable.tableName) === normalizeEmployeeTableName(incomingTable.tableName);
        const sameFloorTable = Boolean(incomingTable.floorTableId) && String(otherTable.floorTableId || "") === String(incomingTable.floorTableId);
        if (sameName || sameFloorTable) {
          const otherEmployee = isObject(otherSession.employee) ? otherSession.employee : {};
          const otherName = [otherEmployee.firstName, otherEmployee.lastName].filter(Boolean).join(" ") || "un autre employé";
          return { ok: false, error: "Cette table est déjà ouverte par " + otherName + ".", status: 409 };
        }
      }
    }
    const nextTable = {
      ...clone(incomingTable),
      id: sessionId,
      employeeSessionKey: resolvedOwnerInviteId,
      ownerInviteId: resolvedOwnerInviteId,
      employeeName: isManagerOwner ? "Responsable" : [ownerEmployee.firstName, ownerEmployee.lastName].filter(Boolean).join(" "),
      items: (Array.isArray(incomingTable.items) ? incomingTable.items : []).slice(0, 300),
      sentOrders: (Array.isArray(incomingTable.sentOrders) ? incomingTable.sentOrders : []).slice(0, 200),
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
            ? String(lock.floorTableId || "") === String(nextTable.floorTableId) || normalizeEmployeeTableName(lock.tableName) === normalizeEmployeeTableName(nextTable.tableName)
            : normalizeEmployeeTableName(lock.tableName) === normalizeEmployeeTableName(nextTable.tableName);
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
      ownerSession.completedOrders.unshift({ ...nextTable, revenue, closedAt: new Date().toISOString() });
      ownerSession.completedOrders = ownerSession.completedOrders.slice(0, 100);
    } else if (mode === "dismiss") {
      ownerSession.activeTables.splice(index, 1);
      ownerSession.dismissedTableIds = [...new Set([
        ...(Array.isArray(ownerSession.dismissedTableIds) ? ownerSession.dismissedTableIds : []),
        sessionId
      ])].slice(-200);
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
    // Révision cloud persistée sur la table pour rejeter les snapshots périmés.
    nextTable.serverRevision = currentRevision + 1;
    // close/dismiss already removed the table above. Re-inserting nextTable
    // here would silently reopen it (and could overwrite the next table at index).
    if (mode === "save") ownerSession.activeTables[index] = nextTable;
    payload.employeePadSessionsByEmployee[resolvedOwnerInviteId] = ownerSession;
    payload.employeePadSessions.activeTables = Object.values(payload.employeePadSessionsByEmployee).flatMap((entry: any) =>
      isObject(entry) && Array.isArray(entry.activeTables) ? entry.activeTables : []
    );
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

async function mergeOwnedEmployeeTables(
  admin: ReturnType<typeof createClient>,
  actorInviteId: string,
  sourceOwnerId: string,
  sourceSessionId: string,
  targetOwnerId: string,
  targetSessionId: string,
  holderId: string
) {
  if (!/^[A-Za-z0-9:_-]{8,180}$/.test(holderId) ||
      ![sourceOwnerId, targetOwnerId].every(id => id === "atlas-manager" || /^[A-Za-z0-9_-]{6,80}$/.test(id)) ||
      !/^session-[A-Za-z0-9_-]{4,100}$/.test(sourceSessionId) ||
      !/^session-[A-Za-z0-9_-]{4,100}$/.test(targetSessionId) ||
      (sourceOwnerId === targetOwnerId && sourceSessionId === targetSessionId)) {
    return { ok: false, error: "Références de fusion invalides.", status: 400 };
  }
  for (let attempt = 0; attempt < 6; attempt++) {
    const found = await findInviteState(admin, actorInviteId);
    if (!found) return { ok: false, error: "Compte employé introuvable.", status: 404 };
    if (found.invitation.accessEnabled === false) return { ok: false, error: "Accès PAD désactivé.", status: 403 };
    const row = found.row as Record<string, any>;
    const payload = isObject(row.payload) ? clone(row.payload) : {};
    const sessions = isObject(payload.employeePadSessionsByEmployee) ? { ...payload.employeePadSessionsByEmployee } : {};
    const locate = (ownerId: string, sessionId: string) => {
      const owner = isObject(sessions[ownerId]) ? clone(sessions[ownerId]) : null;
      const index = owner && Array.isArray(owner.activeTables)
        ? owner.activeTables.findIndex((table: any) => isObject(table) && String(table.id || "") === sessionId)
        : -1;
      return owner && index >= 0 ? { owner, index, table: owner.activeTables[index] } : null;
    };
    const source = locate(sourceOwnerId, sourceSessionId);
    const target = locate(targetOwnerId, targetSessionId);
    if (!source || !target) return { ok: false, error: "Une des tables n'est plus ouverte. Recharge les tables puis réessaie.", status: 404 };
    // Two tables may belong to the same employee session; mutate one shared
    // owner object so removing the source cannot overwrite the merged target.
    if (sourceOwnerId === targetOwnerId) target.owner = source.owner;
    const sourceRevision = Number(source.table.serverRevision);
    const targetRevision = Number(target.table.serverRevision);
    if ((Number.isFinite(sourceRevision) && sourceRevision > 0 && !Number.isInteger(sourceRevision)) ||
        (Number.isFinite(targetRevision) && targetRevision > 0 && !Number.isInteger(targetRevision))) {
      return { ok: false, error: "Version de table invalide. Recharge les tables puis réessaie.", status: 409 };
    }
    const sourcePayment = isObject(source.table.paymentData) ? source.table.paymentData : {};
    const targetPayment = isObject(target.table.paymentData) ? target.table.paymentData : {};
    const mergeById = (left: unknown, right: unknown) => {
      const result: any[] = [];
      const seen = new Set<string>();
      for (const item of [...(Array.isArray(left) ? left : []), ...(Array.isArray(right) ? right : [])]) {
        if (!isObject(item)) continue;
        const id = String(item.id || "");
        const key = id || JSON.stringify(item);
        if (seen.has(key)) continue;
        seen.add(key);
        result.push(clone(item));
      }
      return result;
    };
    const mergedItems = [
      ...(Array.isArray(target.table.items) ? target.table.items : []),
      ...(Array.isArray(source.table.items) ? source.table.items : [])
    ];
    const mergedSentOrders = mergeById(target.table.sentOrders, source.table.sentOrders);
    const mergedTransactions = mergeById(targetPayment.transactions, sourcePayment.transactions);
    const mergedNotes = mergeById(targetPayment.notes, sourcePayment.notes);
    // Never silently discard orders or payment history just to fit legacy caps.
    // Ask the user to close/clean up the tables first when a merge is too large.
    if (mergedItems.length > 300 || mergedSentOrders.length > 200 ||
        mergedTransactions.length > 300 || mergedNotes.length > 300) {
      return { ok: false, error: "La fusion dépasserait la capacité d'historique de la table. Clôture ou archive une partie de l'historique avant de réessayer.", status: 409 };
    }
    const mergedTable = {
      ...clone(target.table),
      items: mergedItems,
      sentOrders: mergedSentOrders,
      paymentData: {
        ...clone(targetPayment),
        transactions: mergedTransactions,
        notes: mergedNotes,
        discountCents: Math.max(0, Number(targetPayment.discountCents) || 0) + Math.max(0, Number(sourcePayment.discountCents) || 0)
      },
      updatedAt: new Date().toISOString()
    };
    target.owner.activeTables = target.owner.activeTables.slice();
    target.owner.activeTables[target.index] = mergedTable;
    target.owner.updatedAt = new Date().toISOString();
    source.owner.activeTables = source.owner.activeTables.filter((_: any, index: number) => index !== source.index);
    source.owner.dismissedTableIds = [...new Set([
      ...(Array.isArray(source.owner.dismissedTableIds) ? source.owner.dismissedTableIds : []),
      sourceSessionId
    ].filter((id: any) => typeof id === "string" && id.length <= 100))].slice(-200);
    source.owner.updatedAt = new Date().toISOString();
    sessions[targetOwnerId] = target.owner;
    sessions[sourceOwnerId] = source.owner;
    payload.employeePadSessionsByEmployee = sessions;
    const entries = Object.values(sessions).filter((entry: any) => isObject(entry));
    payload.employeePadSessions = {
      employee: entries.length === 1 ? entries[0].employee : null,
      activeTables: entries.flatMap((entry: any) => Array.isArray(entry.activeTables) ? entry.activeTables : []),
      completedOrders: entries.flatMap((entry: any) => Array.isArray(entry.completedOrders) ? entry.completedOrders : []),
      updatedAt: new Date().toISOString()
    };
    const locks = isObject(payload.activeTableLocks) ? { ...payload.activeTableLocks } : {};
    for (const [key, lock] of Object.entries(locks)) {
      if (isObject(lock) && lock.ownerInviteId === sourceOwnerId && lock.sessionId === sourceSessionId) delete locks[key];
    }
    payload.activeTableLocks = locks;
    if (source.table.floorTableId && isObject(payload.floorPlanTableStates)) {
      payload.floorPlanTableStates = { ...payload.floorPlanTableStates, [String(source.table.floorTableId)]: false };
    }
    const currentRevision = Number(row.revision) || 0;
    mergedTable.serverRevision = currentRevision + 1;
    target.owner.activeTables[target.index] = mergedTable;
    sessions[targetOwnerId] = target.owner;
    payload.employeePadSessionsByEmployee = sessions;
    payload.employeePadSessions.activeTables = Object.values(sessions).flatMap((entry: any) =>
      isObject(entry) && Array.isArray(entry.activeTables) ? entry.activeTables : []
    );
    const { data: updated, error } = await admin.from("restaurant_app_state")
      .update({ payload, revision: currentRevision + 1, updated_at: new Date().toISOString() })
      .eq("restaurant_id", row.restaurant_id)
      .eq("revision", currentRevision)
      .select("revision")
      .maybeSingle();
    if (error) throw error;
    if (updated) {
      const tableName = String(source.table.tableName || "").trim().toLocaleLowerCase("fr-FR")
        .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9 _.-]/g, " ").replace(/\s+/g, " ").trim();
      if (tableName) {
        const { error: releaseError } = await admin.rpc("release_restaurant_table_view_lock_service", {
          p_restaurant_id: row.restaurant_id,
          p_table_key: "name:" + tableName,
          p_holder_id: holderId
        });
        if (releaseError) console.warn("Libération du verrou de table fusionnée impossible:", releaseError);
      }
      return { ok: true, saved: true, revision: currentRevision + 1 };
    }
  }
  return { ok: false, error: "Les tables ont été modifiées simultanément. Recharge-les puis réessaie.", status: 409 };
}

function normalizeServiceOrderItem(item: any): any {
  const options = (values: unknown) => Array.isArray(values) ? values.slice(0, 30).filter((option: any) => isObject(option)).map((option: any) => ({
    id: String(option.id || "").slice(0, 100),
    groupId: String(option.groupId || "").slice(0, 100),
    groupName: String(option.groupName || "").slice(0, 100),
    name: String(option.name || "").slice(0, 120),
    price: Math.max(0, Number(option.price) || 0),
    stockProductId: option.stockProductId ? String(option.stockProductId).slice(0, 100) : null,
    stockQuantity: Math.max(0, Number(option.stockQuantity) || 0)
  })) : [];
  const deductions = (values: unknown) => Array.isArray(values) ? values.slice(0, 100).filter((entry: any) => isObject(entry) && String(entry.stockProductId || "")).map((entry: any) => ({
    stockProductId: String(entry.stockProductId).slice(0, 100),
    quantity: Math.max(0, Number(entry.quantity) || 0)
  })) : [];
  return {
    productId: String(item.productId || "").slice(0, 100),
    name: String(item.name || "").slice(0, 120),
    cuisson: String(item.cuisson || "").slice(0, 40),
    options: options(item.options),
    quantity: Math.max(0, Number(item.quantity) || 0),
    originalQuantity: Math.max(0, Number(item.originalQuantity) || Number(item.quantity) || 0),
    cancelledQuantity: Math.max(0, Number(item.cancelledQuantity) || 0),
    cancellationHistory: Array.isArray(item.cancellationHistory) ? item.cancellationHistory.slice(-100).filter((entry: any) => isObject(entry)).map((entry: any) => ({
      id: String(entry.id || "").slice(0, 120),
      quantity: Math.max(0, Number(entry.quantity) || 0),
      reason: String(entry.reason || "").slice(0, 80),
      comment: String(entry.comment || "").slice(0, 500),
      stockRestored: entry.stockRestored === true,
      cancelledAt: Number.isFinite(Date.parse(String(entry.cancelledAt || ""))) ? String(entry.cancelledAt) : null,
      cancelledBy: String(entry.cancelledBy || "").slice(0, 100),
      employeeName: String(entry.employeeName || "").slice(0, 120),
      tableName: String(entry.tableName || "").slice(0, 80),
      unitCostHT: Math.max(0, Number(entry.unitCostHT) || 0)
    })) : [],
    unit: String(item.unit || "unité").slice(0, 30),
    price: Math.max(0, Number(item.price) || 0),
    categoryName: String(item.categoryName || "").slice(0, 100),
    areaId: String(item.areaId || "").slice(0, 100),
    areaName: String(item.areaName || "").slice(0, 100),
    station: String(item.station || "none").slice(0, 100),
    stationIds: Array.isArray(item.stationIds) ? [...new Set(item.stationIds.map((id: any) => String(id || "").slice(0, 100)).filter(Boolean))].slice(0, 30) : [],
    note: String(item.note || "").slice(0, 500),
    menuChild: item.menuChild === true,
    menuParent: item.menuParent === true,
    menuParentId: String(item.menuParentId || "").slice(0, 120),
    menuName: String(item.menuName || "").slice(0, 120),
    menuStep: String(item.menuStep || "").slice(0, 120),
    menuStepIndex: Math.max(0, Math.min(1000, Math.floor(Number(item.menuStepIndex) || 0))),
    menuSupplement: Math.max(0, Number(item.menuSupplement) || 0),
    menuId: String(item.menuId || "").slice(0, 100),
    menuBasePrice: Math.max(0, Number(item.menuBasePrice) || 0),
    menuSupplementTotal: Math.max(0, Number(item.menuSupplementTotal) || 0),
    optionStockDeductedQuantity: Math.max(0, Number(item.optionStockDeductedQuantity) || 0),
    personId: String(item.personId || "").slice(0, 100),
    sharePersonIds: Array.isArray(item.sharePersonIds) ? [...new Set(item.sharePersonIds.map((id: any) => String(id || "").slice(0, 100)).filter(Boolean))].slice(0, 50) : [],
    shareAllocations: Array.isArray(item.shareAllocations) ? item.shareAllocations.slice(0, 100).filter((allocation: any) => isObject(allocation)).map((allocation: any) => ({
      id: String(allocation.id || "").slice(0, 120),
      quantity: Math.max(0, Number(allocation.quantity) || 0),
      personIds: Array.isArray(allocation.personIds) ? [...new Set(allocation.personIds.map((id: any) => String(id || "").slice(0, 100)).filter(Boolean))].slice(0, 50) : []
    })) : [],
    stockDeductions: deductions(item.stockDeductions),
    recipeStockDeductions: deductions(item.recipeStockDeductions),
    menuSelections: Array.isArray(item.menuSelections) ? item.menuSelections.slice(0, 100).filter((selection: any) => isObject(selection)).map((selection: any) => ({
      productId: String(selection.productId || "").slice(0, 100),
      name: String(selection.name || "").slice(0, 120),
      stepName: String(selection.stepName || "").slice(0, 120),
      stepIndex: Math.max(0, Math.min(1000, Math.floor(Number(selection.stepIndex) || 0))),
      supplement: Math.max(0, Number(selection.supplement) || 0),
      cuisson: String(selection.cuisson || "").slice(0, 40),
      note: String(selection.note || "").slice(0, 500),
      options: options(selection.options),
      stockDeductions: deductions(selection.stockDeductions)
    })) : []
  };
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

        const stations = [...new Set([...Object.keys(stationStatus), ...Object.keys(isObject(raw.stationStatus) ? raw.stationStatus : {})])];
        for (const station of Object.keys(isObject(raw.stationStatus) ? raw.stationStatus : {})) {
          stationStatus[station] = mergedStatus(stationStatus[station], raw.stationStatus?.[station]);
          const receivedAt = validTimestamp(raw.stationReceivedAt?.[station]);
          if (!validTimestamp(stationReceivedAt[station]) && receivedAt) {
            stationReceivedAt[station] = receivedAt;
          }
          const completedAt = validTimestamp(raw.stationCompletedAt?.[station]);
          if (stationStatus[station] === "done" && completedAt) {
            const previousCompletedAt = validTimestamp(stationCompletedAt[station]);
            if (!previousCompletedAt || Date.parse(completedAt) < Date.parse(previousCompletedAt)) {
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
        // Les annulations partielles et modifications de lignes sont écrites
        // dans la copie PAD du ticket. Ne reprendre ces lignes que depuis un
        // snapshot strictement plus récent : un ancien PAD ne peut ainsi pas
        // rétablir une quantité annulée, tandis que les statuts KDS restent
        // fusionnés séparément et monotoniques.
        const incomingIsNewer = Boolean(incomingUpdatedAt) &&
          (!existingUpdatedAt || Date.parse(incomingUpdatedAt) > Date.parse(existingUpdatedAt));
        const incomingItems = Array.isArray(raw.items)
          ? raw.items.slice(0, 100).filter((item: any) => isObject(item))
          : null;
        const cancellationAt = validTimestamp(raw.cancelledAt);
        const voidedAt = validTimestamp(raw.voidedAt);
        const stockReturnedAt = validTimestamp(raw.stockReturnedAt);
        const incomingCancelled = raw.cancelled === true || raw.closed === true || Boolean(cancellationAt) || Boolean(voidedAt) || Boolean(stockReturnedAt);
        output[existingIndex] = {
          ...existingOrder,
          stationStatus,
          stationReceivedAt,
          stationCompletedAt,
          stationAcknowledgedAt,
          ...(incomingIsNewer && incomingItems ? { items: incomingItems.map(normalizeServiceOrderItem) } : {}),
          ...(incomingCancelled ? {
            closed: true,
            cancelled: true,
            cancelledAt: cancellationAt || existingOrder.cancelledAt || incomingUpdatedAt || new Date().toISOString(),
            ...(voidedAt ? { voidedAt } : {}),
            ...(stockReturnedAt ? { stockReturnedAt } : {})
          } : {}),
          updatedAt: incomingUpdatedAt && (!existingUpdatedAt || Date.parse(incomingUpdatedAt) > Date.parse(existingUpdatedAt))
            ? incomingUpdatedAt
            : (existingUpdatedAt || incomingUpdatedAt)
        };
      }
      continue;
    }

    // Un ticket annulé/fermé ne doit jamais être recréé comme commande active
    // si sa copie serveur a déjà été purgée ou n'est plus présente.
    if (raw.cancelled === true || raw.closed === true || raw.cancelledAt || raw.voidedAt || raw.stockReturnedAt) {
      continue;
    }

    const stations = [...new Set([
      ...Object.keys(isObject(raw.stationStatus) ? raw.stationStatus : {}),
      ...Object.keys(isObject(raw.stationReceivedAt) ? raw.stationReceivedAt : {}),
      ...Object.keys(isObject(raw.stationCompletedAt) ? raw.stationCompletedAt : {}),
      ...Object.keys(isObject(raw.stationAcknowledgedAt) ? raw.stationAcknowledgedAt : {})
    ])];
    const items = Array.isArray(raw.items) ? raw.items.slice(0, 100).filter((item: any) => isObject(item)) : [];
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
      items: items.map(normalizeServiceOrderItem),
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
    const incomingProducts = new Map<string, Record<string, any>>();
    for (const product of incoming.stockProducts) {
      if (!isObject(product) || !product.id) continue;
      const quantity = Number(product.quantity);
      const updatedAt = String(product.updatedAt || "");
      if (Number.isFinite(quantity) && quantity >= 0 && Number.isFinite(Date.parse(updatedAt))) {
        incomingProducts.set(String(product.id), product);
      }
    }
    next.stockProducts = next.stockProducts.map((product: any) => {
      const incomingProduct = incomingProducts.get(String(product?.id || ""));
      if (!incomingProduct) return product;
      const incomingTime = Date.parse(String(incomingProduct.updatedAt || ""));
      const currentTime = Date.parse(String(product?.updatedAt || ""));
      // Les instantanés PAD anciens ou non horodatés ne doivent pas écraser
      // une quantité déjà modifiée dans Admin ou sur un autre appareil.
      if (Number.isFinite(currentTime) && incomingTime <= currentTime) return product;
      return { ...product, quantity: Number(incomingProduct.quantity), updatedAt: incomingProduct.updatedAt };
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
    const currentSession = isObject(sessions[inviteId]) ? sessions[inviteId] : {};
    const currentTables = Array.isArray(currentSession.activeTables) ? currentSession.activeTables : [];
    const incomingTables = Array.isArray(incomingSessions.activeTables) ? incomingSessions.activeTables.slice(0, 100) : [];
    const closedTableIds = new Set([
      ...(Array.isArray(currentSession.completedOrders) ? currentSession.completedOrders : []),
      // Une clôture Admin peut arriver via une sauvegarde globale (et non
      // update-table). Le nouvel historique entrant doit aussi faire office
      // de tombstone pour empêcher la table active cloud de rester ouverte.
      ...(Array.isArray(incomingSessions.completedOrders) ? incomingSessions.completedOrders : [])
    ].filter((order: any) => isObject(order) && order.id).map((order: any) => String(order.id)).concat(
      Array.isArray(currentSession.dismissedTableIds) ? currentSession.dismissedTableIds : [],
      Array.isArray(incomingSessions.dismissedTableIds) ? incomingSessions.dismissedTableIds : []
    ).filter((id: any) => typeof id === "string" && id.length <= 100));
    const mergedTables = new Map<string, Record<string, any>>();
    for (const table of currentTables) {
      if (isObject(table) && table.id && !closedTableIds.has(String(table.id))) {
        mergedTables.set(String(table.id), table);
      }
    }
    for (const table of incomingTables) {
      if (!isObject(table) || !table.id) continue;
      const id = String(table.id);
      // Une table déjà clôturée ne doit pas être recréée par un ancien snapshot global.
      if (closedTableIds.has(id)) continue;
      const currentTable = mergedTables.get(id);
      if (!currentTable) {
        mergedTables.set(id, clone(table));
        continue;
      }
      const currentTableRevision = Number(currentTable.serverRevision);
      const incomingTableRevision = Number(table.serverRevision);
      // Une sauvegarde globale PAD ne doit pas contourner le contrôle de version
      // appliqué par update-table. L'horodatage client seul n'est pas fiable.
      if (Number.isFinite(currentTableRevision) && currentTableRevision > 0 &&
          (!Number.isFinite(incomingTableRevision) || incomingTableRevision !== currentTableRevision)) {
        continue;
      }
      const incomingTime = Date.parse(String(table.updatedAt || ""));
      const currentTime = Date.parse(String(currentTable.updatedAt || ""));
      // Compatibilité des tables legacy ; les tables versionnées doivent aussi
      // porter la même révision avant qu'une édition globale puisse être fusionnée.
      if (Number.isFinite(incomingTime) && (!Number.isFinite(currentTime) || incomingTime > currentTime)) {
        mergedTables.set(id, clone(table));
      }
    }
    const currentCompleted = Array.isArray(currentSession.completedOrders) ? currentSession.completedOrders : [];
    const incomingCompleted = Array.isArray(incomingSessions.completedOrders) ? incomingSessions.completedOrders.slice(0, 100) : [];
    const mergedCompleted = new Map<string, Record<string, any>>();
    for (const order of currentCompleted) {
      if (isObject(order) && order.id) mergedCompleted.set(String(order.id), order);
    }
    for (const order of incomingCompleted) {
      if (isObject(order) && order.id && !mergedCompleted.has(String(order.id))) {
        mergedCompleted.set(String(order.id), clone(order));
      }
    }
    sessions[inviteId] = {
      inviteId,
      employee,
      activeTables: [...mergedTables.values()].slice(0, 100),
      completedOrders: [...mergedCompleted.values()].slice(0, 100),
      dismissedTableIds: [...new Set([
        ...(Array.isArray(currentSession.dismissedTableIds) ? currentSession.dismissedTableIds : []),
        ...(Array.isArray(incomingSessions.dismissedTableIds) ? incomingSessions.dismissedTableIds : [])
      ].filter((id: any) => typeof id === "string" && id.length <= 100))].slice(-200),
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
      const ip = String(request.headers.get("x-forwarded-for") || request.headers.get("cf-connecting-ip") || "unknown").split(",")[0].trim().slice(0, 100);
      const result = await authenticateKioskPin(admin, pin, ip, restaurantId);
      if (result.limited) return jsonResponse({ ok: false, error: "Trop de tentatives. Réessaie dans 15 minutes." }, 429);
      if (!result.inviteId) return jsonResponse({ ok: false, error: "Code incorrect ou non configuré." }, 401);
      return jsonResponse({ ok: true, inviteId: result.inviteId });
    }
    if (action === "verify-manager-pin") {
      if (!/^[A-Za-z0-9_-]{6,80}$/.test(inviteId)) return jsonResponse({ ok: false, error: "Compte employé invalide." }, 400);
      const pinHash = String(body.pinHash || "");
      if (!/^[a-f0-9]{64}$/i.test(pinHash)) return jsonResponse({ ok: false, error: "Code administrateur invalide." }, 400);
      const ip = String(request.headers.get("x-forwarded-for") || request.headers.get("cf-connecting-ip") || "unknown").split(",")[0].trim().slice(0, 100);
      const attemptKey = "manager:" + ip;
      const now = Date.now();
      const attempt = managerPinAttempts.get(attemptKey);
      if (attempt && attempt.resetAt > now && attempt.count >= 8) return jsonResponse({ ok: false, error: "Trop de tentatives. Réessaie dans 15 minutes." }, 429);
      if (!attempt || attempt.resetAt <= now) managerPinAttempts.set(attemptKey, { count: 1, resetAt: now + 900000 });
      else managerPinAttempts.set(attemptKey, { count: attempt.count + 1, resetAt: attempt.resetAt });
      const found = await findInviteState(admin, inviteId);
      if (!found) return jsonResponse({ ok: false, error: "Compte employé introuvable." }, 404);
      const { data: settingsRow, error: settingsError } = await admin.from("restaurant_settings").select("settings").eq("restaurant_id", found.row.restaurant_id).maybeSingle();
      if (settingsError) throw settingsError;
      const settings = isObject(settingsRow?.settings) ? settingsRow.settings : {};
      const valid = Boolean(settings.managerPinHash && settings.managerPinHash === pinHash);
      if (valid) managerPinAttempts.delete(attemptKey);
      return jsonResponse({ ok: true, valid });
    }
    if (action === "reset-pin") {
      if (!/^[A-Za-z0-9_-]{20,32}$/.test(inviteId)) return jsonResponse({ ok: false, error: "Compte employé invalide." }, 400);
      const adminPinHash = String(body.adminPinHash || "");
      if (!/^[a-f0-9]{64}$/i.test(adminPinHash)) return jsonResponse({ ok: false, error: "Code administrateur invalide." }, 400);
      const ip = String(request.headers.get("x-forwarded-for") || request.headers.get("cf-connecting-ip") || "unknown").split(",")[0].trim().slice(0, 100);
      const attemptKey = "manager:" + ip;
      const now = Date.now();
      const attempt = managerPinAttempts.get(attemptKey);
      if (attempt && attempt.resetAt > now && attempt.count >= 8) return jsonResponse({ ok: false, error: "Trop de tentatives. Réessaie dans 15 minutes." }, 429);
      if (!attempt || attempt.resetAt <= now) managerPinAttempts.set(attemptKey, { count: 1, resetAt: now + 900000 });
      else managerPinAttempts.set(attemptKey, { count: attempt.count + 1, resetAt: attempt.resetAt });
      const found = await findInviteState(admin, inviteId);
      if (!found) return jsonResponse({ ok: false, error: "Compte employé introuvable." }, 404);
      const { data: settingsRow, error: settingsError } = await admin.from("restaurant_settings").select("settings").eq("restaurant_id", found.row.restaurant_id).maybeSingle();
      if (settingsError) throw settingsError;
      const settings = isObject(settingsRow?.settings) ? settingsRow.settings : {};
      if (!settings.managerPinHash || settings.managerPinHash !== adminPinHash) return jsonResponse({ ok: false, error: "Code administrateur incorrect." }, 401);
      managerPinAttempts.delete(attemptKey);
      const payload = isObject(found.row.payload) ? clone(found.row.payload) : {};
      const hashes = isObject(payload.employeePinHashes) ? { ...payload.employeePinHashes } : {};
      delete hashes[inviteId];
      payload.employeePinHashes = hashes;
      const invitations = isObject(payload.employeeInvitations) ? { ...payload.employeeInvitations } : {};
      const timestamp = new Date().toISOString();
      invitations[inviteId] = { ...found.invitation, pinResetAt: timestamp };
      payload.employeeInvitations = invitations;
      const currentRevision = Number(found.row.revision) || 0;
      const { data: updated, error: updateError } = await admin.from("restaurant_app_state")
        .update({ payload, revision: currentRevision + 1, updated_at: timestamp })
        .eq("restaurant_id", found.row.restaurant_id)
        .eq("revision", currentRevision)
        .select("revision")
        .maybeSingle();
      if (updateError) throw updateError;
      if (!updated) return jsonResponse({ ok: false, error: "Les données ont changé simultanément. Réessaie." }, 409);
      return jsonResponse({ ok: true, reset: true, pinResetAt: timestamp, revision: currentRevision + 1 });
    }
    if (action === "record-pointage") {
      const pin = String(body?.pin || "");
      const direction = String(body?.direction || "");
      if (!/^\d{4}$/.test(pin) || (direction !== "arrival" && direction !== "departure")) {
        return jsonResponse({ ok: false, error: "Code ou opération invalide." }, 400);
      }
      const ip = String(request.headers.get("x-forwarded-for") || request.headers.get("cf-connecting-ip") || "unknown").split(",")[0].trim().slice(0, 100);
      const auth = await authenticateKioskPin(admin, pin, ip, String(body?.restaurantId || ""));
      if (auth.limited) return jsonResponse({ ok: false, error: "Trop de tentatives. Réessaie dans 15 minutes." }, 429);
      if (!auth.inviteId) return jsonResponse({ ok: false, error: "Code incorrect ou non configuré." }, 401);
      const found = await findInviteState(admin, auth.inviteId);
      if (!found) return jsonResponse({ ok: false, error: "Compte employé introuvable." }, 404);
      const row = found.row as Record<string, any>;
      const invitation = found.invitation as Record<string, any>;
      const payload = isObject(row.payload) ? clone(row.payload) : {};
      const entries = Array.isArray(payload.employeeTimeEntries) ? payload.employeeTimeEntries : [];
      const activeIndex = entries.findIndex((entry: any) => String(entry?.employeeId) === auth.inviteId && !entry?.endedAt);
      const employeeName = [invitation.employee?.firstName, invitation.employee?.lastName].filter(Boolean).join(" ") || "Employé";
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
    if (action !== "load" && action !== "save" && action !== "register-pin" && action !== "change-pin" && action !== "validate-pin-change" && action !== "verify-pin" && action !== "claim-table" && action !== "release-table" && action !== "update-table" && action !== "merge-table") return jsonResponse({ ok: false, error: "Action PAD inconnue." }, 400);
    const found = await findInviteState(admin, inviteId);
    if (!found) return jsonResponse({ ok: true, revoked: true });

    const row = found.row as Record<string, any>;
    const invitation = found.invitation as Record<string, any>;
    if (action === "merge-table") {
      const result = await mergeOwnedEmployeeTables(
        admin,
        inviteId,
        String(body.sourceOwnerId || ""),
        String(body.sourceSessionId || ""),
        String(body.targetOwnerId || ""),
        String(body.targetSessionId || ""),
        String(body.holderId || "")
      );
      if (!result.ok) return jsonResponse(result, Number(result.status) || 400);
      const latest = await findInviteState(admin, inviteId);
      if (!latest) return jsonResponse({ ok: false, error: "Cette invitation a été désactivée." }, 404);
      return jsonResponse({ ...result, payload: safeEmployeePayload(latest.row as Record<string, any>, inviteId, latest.invitation as Record<string, any>) });
    }
    if (action === "update-table") {
      const ownerInviteId = String(body.ownerInviteId || "");
      const sessionId = String(body.sessionId || "");
      const mode = body.mode === "close" || body.mode === "dismiss" ? body.mode : "save";
      if (!isObject(body.table) || String(body.table.id || "") !== sessionId) {
        return jsonResponse({ ok: false, error: "Contenu de table invalide." }, 400);
      }
      const result = await mutateOwnedEmployeeTable(admin, inviteId, ownerInviteId, sessionId, body.table, mode);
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
      if (!/^(floor|name):[A-Za-z0-9 _.-]{1,160}$/.test(tableKey) || !/^session-[A-Za-z0-9_-]{4,100}$/.test(sessionId) || !tableName || !/^[A-Za-z0-9:_-]{8,180}$/.test(holderId)) {
        return jsonResponse({ ok: false, error: "Informations de table invalides." }, 400);
      }
      const result = await mutateEmployeeTableLock(admin, inviteId, tableKey, sessionId, tableName, floorTableId, holderId, action === "release-table");
      if (!result.ok && result.conflict) return jsonResponse({ ...result, ok: true, claimed: false });
      if (!result.ok) return jsonResponse(result, Number(result.status) || 400);
      return jsonResponse(result);
    }
    if (action === "load") {
      const pinHashes = isObject(row.payload?.employeePinHashes) ? row.payload.employeePinHashes : {};
      return jsonResponse({
        ok: true,
        revision: Number(row.revision) || 0,
        restaurantId: String(row.restaurant_id || ""),
        accessEnabled: invitation.accessEnabled !== false,
        hasPin: Boolean(pinHashes[inviteId]),
        payload: safeEmployeePayload(row, inviteId, invitation)
      });
    }

    if (action === "verify-pin") {
      const pin = String(body.pin || "");
      if (!/^\d{4}$/.test(pin)) return jsonResponse({ ok: false, error: "Code personnel invalide." }, 400);
      const ip = String(request.headers.get("x-forwarded-for") || request.headers.get("cf-connecting-ip") || "unknown").split(",")[0].trim().slice(0, 100);
      const attemptKey = "employee:" + inviteId + ":" + ip;
      const now = Date.now();
      const attempt = employeePinAttempts.get(attemptKey);
      if (attempt && attempt.resetAt > now && attempt.count >= 8) return jsonResponse({ ok: false, error: "Trop de tentatives. Réessaie dans 15 minutes." }, 429);
      if (!attempt || attempt.resetAt <= now) employeePinAttempts.set(attemptKey, { count: 1, resetAt: now + 900000 });
      else employeePinAttempts.set(attemptKey, { count: attempt.count + 1, resetAt: attempt.resetAt });
      const hashes = isObject(row.payload?.employeePinHashes) ? row.payload.employeePinHashes : {};
      const expectedHash = String(hashes[inviteId] || "");
      const valid = Boolean(expectedHash) && expectedHash === await sha256Hex(pin);
      if (valid) employeePinAttempts.delete(attemptKey);
      return jsonResponse({ ok: true, valid, configured: Boolean(expectedHash) });
    }

    if (action === "validate-pin-change") {
      const currentPinHash = String(body.currentPinHash || "");
      const newPinHash = String(body.pinHash || "");
      if ((currentPinHash && !/^[a-f0-9]{64}$/i.test(currentPinHash)) || (newPinHash && !/^[a-f0-9]{64}$/i.test(newPinHash))) {
        return jsonResponse({ ok: false, error: "Code personnel invalide." }, 400);
      }
      const ip = String(request.headers.get("x-forwarded-for") || request.headers.get("cf-connecting-ip") || "unknown").split(",")[0].trim().slice(0, 100);
      const attemptKey = "employee:" + inviteId + ":" + ip;
      const now = Date.now();
      const attempt = employeePinAttempts.get(attemptKey);
      if (attempt && attempt.resetAt > now && attempt.count >= 8) {
        return jsonResponse({ ok: false, error: "Trop de tentatives. Réessaie dans 15 minutes." }, 429);
      }
      if (!attempt || attempt.resetAt <= now) employeePinAttempts.set(attemptKey, { count: 1, resetAt: now + 900000 });
      else employeePinAttempts.set(attemptKey, { count: attempt.count + 1, resetAt: attempt.resetAt });
      const found = await findInviteState(admin, inviteId);
      if (!found) return jsonResponse({ ok: false, error: "Compte employé introuvable." }, 404);
      const hashes = isObject(found.row.payload?.employeePinHashes) ? found.row.payload.employeePinHashes : {};
      const currentValid = currentPinHash ? String(hashes[inviteId] || "") === currentPinHash : null;
      const newAvailable = newPinHash ? !Object.entries(hashes).some(([otherId, otherHash]) => otherId !== inviteId && String(otherHash) === newPinHash) : null;
      if (currentValid === true) employeePinAttempts.delete(attemptKey);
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
      return jsonResponse({ ok: true, saved: true, revision });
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
