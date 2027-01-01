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
    const currentPaymentData = isObject(currentTable.paymentData) ? currentTable.paymentData : {};
    const incomingPaymentData = isObject(incomingTable.paymentData) ? incomingTable.paymentData : {};
    const currentPaymentRevision = Math.max(0, Math.floor(Number(currentPaymentData.revision) || 0));
    const incomingPaymentRevision = Math.max(0, Math.floor(Number(incomingPaymentData.revision) || 0));
    const paymentSnapshot = (value: Record<string, any>) => JSON.stringify({
      transactions: Array.isArray(value.transactions) ? value.transactions : [],
      discountCents: (() => { const discount = Number(value.discountCents); return Number.isSafeInteger(discount) && discount >= 0 ? discount : 0; })(),
      notes: Array.isArray(value.notes) ? value.notes : [],
      creditUses: Array.isArray(value.creditUses) ? value.creditUses : [],
      partCount: Math.max(0, Math.floor(Number(value.partCount) || 0)),
      partTotalCents: Math.max(0, Math.floor(Number(value.partTotalCents) || 0)),
      partSplitId: String(value.partSplitId || "")
    });
    let acceptedPaymentData = clone(currentPaymentData);
    if (incomingPaymentRevision === currentPaymentRevision + 1) {
      acceptedPaymentData = clone(incomingPaymentData);
    } else if (incomingPaymentRevision > currentPaymentRevision + 1) {
      return { ok: false, error: "L'historique des paiements a changé sur un autre appareil. Actualise la table avant de continuer.", status: 409 };
    } else if (incomingPaymentRevision === currentPaymentRevision &&
      paymentSnapshot(incomingPaymentData) !== paymentSnapshot(currentPaymentData)) {
      return { ok: false, error: "L'historique des paiements a été modifié simultanément. Actualise la table avant de continuer.", status: 409 };
    }
    const nextTable = {
      ...clone(incomingTable),
      paymentData: acceptedPaymentData,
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
      // Persist a tombstone in the real owner's session so an older PAD snapshot
      // cannot resurrect this dismissed table during the next payload merge.
      if (!Array.isArray(ownerSession.dismissedTableIds)) ownerSession.dismissedTableIds = [];
      if (!ownerSession.dismissedTableIds.includes(sessionId)) ownerSession.dismissedTableIds.push(sessionId);
      ownerSession.dismissedTableIds = ownerSession.dismissedTableIds
        .map((id: any) => String(id || ""))
        .filter((id: string) => /^session-[A-Za-z0-9_-]{4,100}$/.test(id))
        .slice(-500);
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

async function mergeEmployeeTablesOnCloud(
  admin: ReturnType<typeof createClient>,
  actorInviteId: string,
  sourceOwnerId: string,
  sourceSessionId: string,
  targetOwnerId: string,
  targetSessionId: string
) {
  if (!/^session-[A-Za-z0-9_-]{4,100}$/.test(sourceSessionId)
      || !/^session-[A-Za-z0-9_-]{4,100}$/.test(targetSessionId)
      || sourceSessionId === targetSessionId
      || !/^(atlas-manager|[A-Za-z0-9_-]{6,80})$/.test(sourceOwnerId)
      || !/^(atlas-manager|[A-Za-z0-9_-]{6,80})$/.test(targetOwnerId)) {
    return { ok: false, error: "Références de fusion invalides.", status: 400 };
  }
  for (let attempt = 0; attempt < 6; attempt++) {
    const found = await findInviteState(admin, actorInviteId);
    if (!found) return { ok: false, error: "Compte employé introuvable.", status: 404 };
    if (found.invitation.accessEnabled === false) return { ok: false, error: "Accès PAD désactivé.", status: 403 };
    const row = found.row as Record<string, any>;
    const payload = isObject(row.payload) ? clone(row.payload) : {};
    const map = isObject(payload.employeePadSessionsByEmployee) ? { ...payload.employeePadSessionsByEmployee } : {};
    const sourceEntry = isObject(map[sourceOwnerId]) ? clone(map[sourceOwnerId]) : null;
    const targetEntry = sourceOwnerId === targetOwnerId
      ? sourceEntry
      : (isObject(map[targetOwnerId]) ? clone(map[targetOwnerId]) : null);
    if (!sourceEntry || !targetEntry || !Array.isArray(sourceEntry.activeTables) || !Array.isArray(targetEntry.activeTables)) {
      return { ok: false, error: "Propriétaire de table introuvable.", status: 404 };
    }
    const sourceIndex = sourceEntry.activeTables.findIndex((table: any) => isObject(table) && String(table.id || "") === sourceSessionId);
    const targetIndex = targetEntry.activeTables.findIndex((table: any) => isObject(table) && String(table.id || "") === targetSessionId);
    if (sourceIndex < 0 || targetIndex < 0) return { ok: false, error: "Une des tables n'est plus ouverte. Recharge le PAD.", status: 409 };
    const source = clone(sourceEntry.activeTables[sourceIndex]);
    const target = clone(targetEntry.activeTables[targetIndex]);
    const targetIdentity = {
      id: target.id, tableName: target.tableName, floorTableId: target.floorTableId,
      ownerInviteId: targetOwnerId, employeeSessionKey: targetOwnerId,
      employeeName: target.employeeName
    };

    const targetPeople = Array.isArray(target.people) ? target.people.slice() : [];
    const sourcePeople = Array.isArray(source.people) ? source.people : [];
    const referenced = new Set<string>();
    const collect = (items: any[]) => items.forEach(item => {
      if (!isObject(item)) return;
      if (item.personId) referenced.add(String(item.personId));
      if (Array.isArray(item.sharePersonIds)) item.sharePersonIds.forEach((id: any) => id && referenced.add(String(id)));
      if (Array.isArray(item.shareAllocations)) item.shareAllocations.forEach((allocation: any) =>
        (Array.isArray(allocation?.personIds) ? allocation.personIds : []).forEach((id: any) => id && referenced.add(String(id))));
    });
    collect(Array.isArray(source.items) ? source.items : []);
    (Array.isArray(source.sentOrders) ? source.sentOrders : []).forEach((order: any) => collect(Array.isArray(order?.items) ? order.items : []));
    const peopleById = new Map<string, any>();
    sourcePeople.filter((person: any) => isObject(person) && person.id).forEach((person: any) => peopleById.set(String(person.id), person));
    referenced.forEach(id => { if (!peopleById.has(id)) peopleById.set(id, { id, name: "Personne" }); });
    const personRemap = new Map<string, string>();
    let personIndex = targetPeople.length;
    for (const [oldId, person] of peopleById) {
      let newId = "";
      do { personIndex++; newId = "person-merge-" + sourceSessionId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) + "-" + personIndex; }
      while (targetPeople.some((item: any) => String(item?.id || "") === newId));
      personRemap.set(oldId, newId);
      targetPeople.push({ ...person, id: newId, name: String(person.name || ("Personne " + personIndex)) });
    }
    const remapItem = (item: any) => {
      if (!isObject(item)) return item;
      const next = { ...item };
      if (next.personId && personRemap.has(String(next.personId))) next.personId = personRemap.get(String(next.personId));
      if (Array.isArray(next.sharePersonIds)) next.sharePersonIds = next.sharePersonIds.map((id: any) => personRemap.get(String(id)) || id);
      if (Array.isArray(next.shareAllocations)) next.shareAllocations = next.shareAllocations.map((allocation: any) =>
        isObject(allocation) ? { ...allocation, personIds: Array.isArray(allocation.personIds) ? allocation.personIds.map((id: any) => personRemap.get(String(id)) || id) : allocation.personIds } : allocation);
      return next;
    };
    const remapOrder = (order: any) => ({ ...order, items: (Array.isArray(order?.items) ? order.items : []).map(remapItem) });

    const sourceOrders = Array.isArray(source.sentOrders) ? source.sentOrders : [];
    const sourceOrderIds = new Set(sourceOrders.map((order: any) => String(order?.id || "")).filter(Boolean));
    const globalOrders = Array.isArray(payload.serviceOrders) ? payload.serviceOrders : [];
    // Only attach orders by immutable session or ticket ID. Matching by table
    // name alone could pull an old ticket from a previous use of that table.
    const related = globalOrders.filter((order: any) => isObject(order) && order.source === "employee-pad" && (
      String(order.employeeSessionId || "") === sourceSessionId || sourceOrderIds.has(String(order.id || ""))
    ));
    const usedOrderIds = new Set((Array.isArray(target.sentOrders) ? target.sentOrders : []).map((order: any) => String(order?.id || "")).filter(Boolean));
    const incomingOrders = [...sourceOrders, ...related].filter((order: any) => {
      const id = String(order?.id || "");
      if (!id || usedOrderIds.has(id)) return false;
      usedOrderIds.add(id); return true;
    }).map((order: any) => ({ ...remapOrder(order), employeeSessionId: targetSessionId, tableName: target.tableName }));
    target.sentOrders = [...(Array.isArray(target.sentOrders) ? target.sentOrders : []), ...incomingOrders];
    payload.serviceOrders = globalOrders.map((order: any) => order && (
      String(order.employeeSessionId || "") === sourceSessionId || sourceOrderIds.has(String(order.id || ""))
    ) ? { ...remapOrder(order), employeeSessionId: targetSessionId, tableName: target.tableName } : order);
    target.items = [...(Array.isArray(target.items) ? target.items : []), ...(Array.isArray(source.items) ? source.items.map(remapItem) : [])];

    const paymentData = (session: any) => {
      const data = isObject(session.paymentData) ? clone(session.paymentData) : {};
      data.transactions = Array.isArray(data.transactions)
        ? data.transactions.map((tx: any) => isObject(tx) ? tx : { legacyInvalid: true, legacyRaw: tx })
        : [];
      data.notes = Array.isArray(data.notes) ? data.notes : [];
      data.creditUses = Array.isArray(data.creditUses) ? data.creditUses : [];
      const discountCents = Number(data.discountCents);
      data.discountCents = Number.isSafeInteger(discountCents) && discountCents >= 0 ? discountCents : 0;
      return data;
    };
    const targetPayments = paymentData(target);
    const sourcePayments = paymentData(source);
    const targetPaymentRevision = Math.max(0, Math.floor(Number(targetPayments.revision) || 0));
    const sourcePaymentRevision = Math.max(0, Math.floor(Number(sourcePayments.revision) || 0));
    const usedTxIds = new Set(targetPayments.transactions.map((tx: any) => String(tx?.id || "")).filter(Boolean));
    const sourceTxIdCounts = new Map<string, number>();
    sourcePayments.transactions.forEach((tx: any) => {
      const id = String(tx?.id || "");
      if (id) sourceTxIdCounts.set(id, (sourceTxIdCounts.get(id) || 0) + 1);
    });
    const txRemap = new Map<string, string>();
    // Duplicate IDs in the source history are ambiguous: keep their credit
    // references deliberately unresolved instead of remapping them to one
    // arbitrary transaction during the merge.
    sourceTxIdCounts.forEach((count, id) => {
      if (count > 1) txRemap.set(id, "ambiguous-credit-ref-" + sourceSessionId.slice(-12) + "-" + id);
    });
    const incomingTx = sourcePayments.transactions.map((tx: any, index: number) => {
      const next = isObject(tx) ? { ...tx } : tx;
      const oldId = String(next?.id || "");
      if (oldId && usedTxIds.has(oldId)) {
        const baseId = oldId + "-merge-" + sourceSessionId.slice(-12) + "-" + index;
        let newId = baseId;
        let suffix = 1;
        while (usedTxIds.has(newId)) newId = baseId + "-" + suffix++;
        if ((sourceTxIdCounts.get(oldId) || 0) === 1) txRemap.set(oldId, newId);
        next.id = newId;
      }
      if (next?.id) usedTxIds.add(String(next.id));
      if (Array.isArray(next?.allocations)) next.allocations = next.allocations.map((allocation: any) =>
        isObject(allocation) && allocation.sharePersonId && personRemap.has(String(allocation.sharePersonId))
          ? { ...allocation, sharePersonId: personRemap.get(String(allocation.sharePersonId)) } : allocation);
      return next;
    });
    const remapCredit = (use: any) => isObject(use) && txRemap.has(String(use.transactionId || ""))
      ? { ...use, transactionId: txRemap.get(String(use.transactionId)) } : use;
    incomingTx.forEach((tx: any) => { if (Array.isArray(tx?.creditUses)) tx.creditUses = tx.creditUses.map(remapCredit); });
    targetPayments.transactions = [...targetPayments.transactions, ...incomingTx];
    targetPayments.notes = [...targetPayments.notes, ...sourcePayments.notes];
    targetPayments.creditUses = [...targetPayments.creditUses, ...sourcePayments.creditUses.map(remapCredit)];
    targetPayments.discountCents += sourcePayments.discountCents;
    // A table merge changes the payment snapshot; advance its own revision so
    // subsequent Admin/PAD syncs cannot mistake the merged history for an old write.
    targetPayments.revision = Math.max(targetPaymentRevision, sourcePaymentRevision) + 1;
    target.paymentData = targetPayments;
    target.people = targetPeople;
    target.guests = Math.max(0, Number(target.guests) || 0) + Math.max(0, Number(source.guests) || 0);
    target.notes = [String(target.notes || "").trim(), String(source.notes || "").trim()].filter(Boolean).join("\n");
    Object.assign(target, targetIdentity);
    target.updatedAt = new Date().toISOString();
    targetEntry.activeTables = targetEntry.activeTables.slice();
    targetEntry.activeTables[targetIndex] = target;
    sourceEntry.activeTables = sourceEntry.activeTables.filter((table: any) => String(table?.id || "") !== sourceSessionId);
    if (!Array.isArray(sourceEntry.dismissedTableIds)) sourceEntry.dismissedTableIds = [];
    if (!sourceEntry.dismissedTableIds.includes(sourceSessionId)) sourceEntry.dismissedTableIds.push(sourceSessionId);
    sourceEntry.dismissedTableIds = sourceEntry.dismissedTableIds.slice(-500);
    sourceEntry.updatedAt = target.updatedAt;
    targetEntry.updatedAt = target.updatedAt;
    map[sourceOwnerId] = sourceEntry;
    map[targetOwnerId] = targetEntry;
    payload.employeePadSessionsByEmployee = map;
    const locks = isObject(payload.activeTableLocks) ? { ...payload.activeTableLocks } : {};
    for (const [key, lock] of Object.entries(locks)) {
      if (isObject(lock) && String(lock.sessionId || "") === sourceSessionId) delete locks[key];
    }
    payload.activeTableLocks = locks;
    if (source.floorTableId && isObject(payload.floorPlanTableStates)) {
      payload.floorPlanTableStates = { ...payload.floorPlanTableStates, [source.floorTableId]: false };
    }
    const entries = Object.values(map).filter((entry: any) => isObject(entry));
    payload.employeePadSessions = {
      employee: entries.length === 1 ? entries[0].employee : null,
      activeTables: entries.flatMap((entry: any) => Array.isArray(entry.activeTables) ? entry.activeTables : []),
      completedOrders: entries.flatMap((entry: any) => Array.isArray(entry.completedOrders) ? entry.completedOrders : []),
      updatedAt: new Date().toISOString()
    };
    const currentRevision = Number(row.revision) || 0;
    const { data: updated, error } = await admin.from("restaurant_app_state")
      .update({ payload, revision: currentRevision + 1, updated_at: new Date().toISOString() })
      .eq("restaurant_id", row.restaurant_id).eq("revision", currentRevision)
      .select("revision").maybeSingle();
    if (error) throw error;
    if (updated) return { ok: true, saved: true, revision: currentRevision + 1 };
  }
  return { ok: false, error: "La fusion a rencontré des modifications simultanées. Recharge les tables puis réessaie.", status: 409 };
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
      items: items.map((item: any) => ({
        productId: String(item.productId || "").slice(0, 100),
        name: String(item.name || "").slice(0, 120),
        cuisson: String(item.cuisson || "").slice(0, 40),
        note: String(item.note || "").slice(0, 1000),
        personId: String(item.personId || "").slice(0, 100),
        sharePersonIds: Array.isArray(item.sharePersonIds) ? [...new Set(item.sharePersonIds.map((id: any) => String(id || "").slice(0, 100)).filter(Boolean))].slice(0, 50) : [],
        menuParent: item.menuParent === true,
        menuChild: item.menuChild === true,
        menuId: String(item.menuId || "").slice(0, 100),
        menuName: String(item.menuName || "").slice(0, 120),
        menuStep: String(item.menuStep || "").slice(0, 120),
        menuStepIndex: Math.max(0, Number(item.menuStepIndex) || 0),
        menuSupplement: Math.max(0, Number(item.menuSupplement) || 0),
        menuBasePrice: Math.max(0, Number(item.menuBasePrice) || 0),
        menuSelections: Array.isArray(item.menuSelections) ? item.menuSelections.slice(0, 100).filter((selection: any) => isObject(selection)).map((selection: any) => ({
          productId: String(selection.productId || "").slice(0, 100),
          name: String(selection.name || "").slice(0, 120),
          stepName: String(selection.stepName || "").slice(0, 120),
          stepIndex: Math.max(0, Number(selection.stepIndex) || 0),
          supplement: Math.max(0, Number(selection.supplement) || 0),
          cuisson: String(selection.cuisson || "").slice(0, 40),
          note: String(selection.note || "").slice(0, 1000),
          options: Array.isArray(selection.options) ? selection.options.slice(0, 30).filter((option: any) => isObject(option)).map((option: any) => ({
            id: String(option.id || "").slice(0, 100),
            groupId: String(option.groupId || "").slice(0, 100),
            groupName: String(option.groupName || "").slice(0, 100),
            name: String(option.name || "").slice(0, 120),
            price: Math.max(0, Number(option.price) || 0),
            stockProductId: option.stockProductId ? String(option.stockProductId).slice(0, 100) : null,
            stockQuantity: Math.max(0, Number(option.stockQuantity) || 0)
          })) : []
        })) : [],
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
    const incomingById = new Map<string, Record<string, any>>();
    for (const product of incoming.stockProducts) {
      if (!isObject(product) || !product.id) continue;
      const quantity = Number(product.quantity);
      const updatedAt = Date.parse(String(product.updatedAt || ""));
      if (Number.isFinite(quantity) && quantity >= 0 && Number.isFinite(updatedAt)) {
        incomingById.set(String(product.id), product);
      }
    }
    next.stockProducts = next.stockProducts.map((product: any) => {
      const incomingProduct = incomingById.get(String(product?.id || ""));
      if (!incomingProduct) return product;
      const incomingAt = Date.parse(String(incomingProduct.updatedAt || ""));
      const currentAt = Date.parse(String(product?.updatedAt || ""));
      // Absolute quantities from a PAD snapshot are only accepted when that
      // product snapshot is demonstrably newer than the cloud copy.
      if (!Number.isFinite(incomingAt) || (Number.isFinite(currentAt) && incomingAt <= currentAt)) return product;
      return { ...product, quantity: Number(incomingProduct.quantity), updatedAt: incomingProduct.updatedAt };
    });
  }
  if (Array.isArray(incoming.stockMovements)) {
    const currentMovements = Array.isArray(next.stockMovements) ? next.stockMovements : [];
    const byId = new Map<string, any>();
    for (const movement of currentMovements) {
      if (isObject(movement) && movement.id) byId.set(String(movement.id), movement);
    }
    for (const movement of incoming.stockMovements.slice(-5000)) {
      if (isObject(movement) && movement.id && !byId.has(String(movement.id))) {
        byId.set(String(movement.id), clone(movement));
      }
    }
    next.stockMovements = Array.from(byId.values()).slice(-5000);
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
    const currentEmployeeSession = isObject(sessions[inviteId]) ? sessions[inviteId] : {};
    const currentActiveTables = Array.isArray(currentEmployeeSession.activeTables) ? currentEmployeeSession.activeTables : [];
    const incomingActiveTables = Array.isArray(incomingSessions.activeTables) ? incomingSessions.activeTables.slice(0, 100) : [];
    const currentCompletedOrders = Array.isArray(currentEmployeeSession.completedOrders) ? currentEmployeeSession.completedOrders : [];
    const incomingCompletedOrders = Array.isArray(incomingSessions.completedOrders) ? incomingSessions.completedOrders.slice(0, 100) : [];
    const completedById = new Map<string, any>();
    for (const order of [...currentCompletedOrders, ...incomingCompletedOrders]) {
      if (!isObject(order) || !order.id) continue;
      const id = String(order.id);
      const previous = completedById.get(id);
      const previousAt = Date.parse(previous?.closedAt || previous?.updatedAt || "");
      const nextAt = Date.parse(order.closedAt || order.updatedAt || "");
      if (!previous || (Number.isFinite(nextAt) && (!Number.isFinite(previousAt) || nextAt >= previousAt))) completedById.set(id, clone(order));
    }
    const dismissedIds = new Set<string>();
    for (const id of [...(Array.isArray(currentEmployeeSession.dismissedTableIds) ? currentEmployeeSession.dismissedTableIds : []), ...(Array.isArray(incomingSessions.dismissedTableIds) ? incomingSessions.dismissedTableIds : [])]) {
      const value = String(id || "");
      if (/^session-[A-Za-z0-9_-]{4,100}$/.test(value)) dismissedIds.add(value);
    }
    for (const id of completedById.keys()) dismissedIds.add(id);
    const activeById = new Map<string, any>();
    for (const table of [...currentActiveTables, ...incomingActiveTables]) {
      if (!isObject(table) || !table.id) continue;
      const id = String(table.id);
      if (dismissedIds.has(id)) continue;
      const previous = activeById.get(id);
      const previousAt = Date.parse(previous?.updatedAt || previous?.openedAt || "");
      const nextAt = Date.parse(table.updatedAt || table.openedAt || "");
      if (!previous || (Number.isFinite(nextAt) && (!Number.isFinite(previousAt) || nextAt >= previousAt))) activeById.set(id, clone(table));
    }
    sessions[inviteId] = {
      inviteId,
      employee,
      activeTables: [...activeById.values()].slice(0, 100),
      completedOrders: [...completedById.values()].sort((a: any, b: any) => Date.parse(b.closedAt || b.updatedAt || "") - Date.parse(a.closedAt || a.updatedAt || "")).slice(0, 100),
      dismissedTableIds: [...dismissedIds].slice(-500),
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
      const ip = String(request.headers.get("x-forwarded-for") || request.headers.get("cf-connecting-ip") || "unknown").split(",")[0].trim().slice(0, 100);
      const attemptKey = "manager:" + ip;
      const now = Date.now();
      const attempt = managerPinAttempts.get(attemptKey);
      if (attempt && attempt.resetAt > now && attempt.count >= 8) return jsonResponse({ ok: false, error: "Trop de tentatives. Réessaie dans 15 minutes." }, 429);
      if (!attempt || attempt.resetAt <= now) managerPinAttempts.set(attemptKey, { count: 1, resetAt: now + 900000 });
      else managerPinAttempts.set(attemptKey, { count: attempt.count + 1, resetAt: attempt.resetAt });
      const adminPinHash = String(body.adminPinHash || "");
      if (!/^[a-f0-9]{64}$/i.test(adminPinHash)) return jsonResponse({ ok: false, error: "Code administrateur invalide." }, 400);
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
      const restaurantId = String(body?.restaurantId || "");
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(restaurantId)) {
        return jsonResponse({ ok: false, error: "Lien de pointeuse invalide." }, 400);
      }
      const ip = String(request.headers.get("x-forwarded-for") || request.headers.get("cf-connecting-ip") || "unknown").split(",")[0].trim().slice(0, 100);
      const auth = await authenticateKioskPin(admin, pin, ip, restaurantId);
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
    if (action === "pointage-status") {
      const restaurantId = String(body?.restaurantId || "");
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(restaurantId)) {
        return jsonResponse({ ok: false, error: "Lien de pointeuse invalide." }, 400);
      }
      const { data: row, error } = await admin.from("restaurant_app_state")
        .select("restaurant_id,payload")
        .eq("restaurant_id", restaurantId)
        .maybeSingle();
      if (error) throw error;
      if (!row) return jsonResponse({ ok: false, error: "Restaurant introuvable." }, 404);
      const payload = isObject(row.payload) ? row.payload : {};
      const people = new Map<string, Record<string, unknown>>();
      if (Array.isArray(payload.employees)) {
        for (const raw of payload.employees.slice(0, 200)) {
          if (!isObject(raw)) continue;
          const id = String(raw.id || "");
          const firstName = String(raw.firstName || "").slice(0, 80);
          const lastName = String(raw.lastName || "").slice(0, 80);
          if (!/^[A-Za-z0-9_-]{6,80}$/.test(id) || (!firstName && !lastName)) continue;
          people.set(id, { id, firstName, lastName, role: String(raw.role || "équipe").slice(0, 80) });
        }
      }
      const invitations = isObject(payload.employeeInvitations) ? payload.employeeInvitations : {};
      for (const [id, raw] of Object.entries(invitations)) {
        if (people.has(id) || !isObject(raw) || !isObject(raw.employee) || !/^[A-Za-z0-9_-]{6,80}$/.test(id)) continue;
        people.set(id, {
          id,
          firstName: String(raw.employee.firstName || "").slice(0, 80),
          lastName: String(raw.employee.lastName || "").slice(0, 80),
          role: String(raw.employee.role || "équipe").slice(0, 80)
        });
      }
      // Public kiosk link: expose only the currently active presence list.
      // Historical hours and weekly schedules belong to the authenticated Admin view.
      const employeeIds = new Set(people.keys());
      const entries = (Array.isArray(payload.employeeTimeEntries) ? payload.employeeTimeEntries : [])
        .slice(-5000)
        .filter((entry: any) => isObject(entry) && employeeIds.has(String(entry.employeeId || "")) && !entry.endedAt)
        .slice(-200)
        .map((entry: any) => ({
          id: String(entry.id || "").slice(0, 120),
          employeeId: String(entry.employeeId || ""),
          startedAt: String(entry.startedAt || "").slice(0, 60),
          endedAt: null
        }));
      const activeEmployeeIds = new Set(entries.map((entry: any) => entry.employeeId));
      const employees = Array.from(people.values())
        .filter((employee: any) => activeEmployeeIds.has(String(employee.id || "")))
        .sort((left: any, right: any) =>
          String(left.lastName || "").localeCompare(String(right.lastName || ""), "fr") ||
          String(left.firstName || "").localeCompare(String(right.firstName || ""), "fr")
        );
      return jsonResponse({
        ok: true,
        employees,
        entries,
        schedules: {},
        periodStartedAt: ""
      });
    }

    if (!/^[A-Za-z0-9_-]{6,80}$/.test(inviteId)) return jsonResponse({ ok: false, error: "Lien d'invitation invalide." }, 400);
    if (action !== "load" && action !== "save" && action !== "register-pin" && action !== "change-pin" && action !== "validate-pin-change" && action !== "verify-pin" && action !== "claim-table" && action !== "release-table" && action !== "update-table" && action !== "merge-table") return jsonResponse({ ok: false, error: "Action PAD inconnue." }, 400);
    const found = await findInviteState(admin, inviteId);
    if (!found) return jsonResponse({ ok: true, revoked: true });

    const row = found.row as Record<string, any>;
    const invitation = found.invitation as Record<string, any>;
    // Hors service, le PAD reste consultable pour les réservations et le planning,
    // mais ne doit plus pouvoir ouvrir/modifier des tables ni gérer un PIN.
    if (invitation.accessEnabled === false &&
      ["register-pin", "change-pin", "validate-pin-change", "verify-pin", "claim-table", "release-table", "update-table", "merge-table"].includes(action)) {
      return jsonResponse({ ok: false, accessEnabled: false, error: "Accès employé désactivé." }, 403);
    }
    if (action === "merge-table") {
      const sourceOwnerId = String(body.sourceOwnerId || "");
      const sourceSessionId = String(body.sourceSessionId || "");
      const targetOwnerId = String(body.targetOwnerId || "");
      const targetSessionId = String(body.targetSessionId || "");
      const result = await mergeEmployeeTablesOnCloud(admin, inviteId, sourceOwnerId, sourceSessionId, targetOwnerId, targetSessionId);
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
      const found = await findInviteState(admin, inviteId);
      if (!found) return jsonResponse({ ok: false, error: "Compte employé introuvable." }, 404);
      const hashes = isObject(found.row.payload?.employeePinHashes) ? found.row.payload.employeePinHashes : {};
      const currentValid = currentPinHash ? String(hashes[inviteId] || "") === currentPinHash : null;
      const newAvailable = newPinHash ? !Object.entries(hashes).some(([otherId, otherHash]) => otherId !== inviteId && String(otherHash) === newPinHash) : null;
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
