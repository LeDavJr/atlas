import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const edge = readFileSync("supabase/functions/employee-pad-sync/index.ts", "utf8");
const token = readFileSync("supabase/functions/_shared/pad-session-auth.ts", "utf8");
const cloud = readFileSync("js/atlas-cloud.js", "utf8");
const employee = readFileSync("js/employee.js", "utf8");

assert.match(token, /export async function createPadSessionToken\(/, "server must issue signed PAD sessions");
assert.match(token, /export async function verifyPadSessionToken\(/, "server must verify signed PAD sessions");
assert.match(token, /crypto\.subtle\.sign\("HMAC"/, "session token must use an HMAC signature");
assert.match(token, /crypto\.subtle\.verify\(/, "session token signature must be verified");
assert.match(token, /expiresAt: now \+ Math\.max\(60_000, Math\.min\(Number\(expiresInMs\)/, "session tokens must have a bounded lifetime");
assert.match(token, /expiresInMs = 12 \* 60 \* 60 \* 1000/, "employee session tokens must default to 12 hours");
assert.match(edge, /createPadSessionToken\(SERVICE_ROLE_KEY, result\.inviteId, restaurantId, String\(authenticated\.invitation\.pinResetAt/, "PIN authentication must issue a signed session bound to the current PIN reset generation");
assert.match(edge, /verifyPadSessionToken\(SERVICE_ROLE_KEY, sessionToken/, "protected actions must verify signed sessions");
assert.match(edge, /action === "load" && !sessionAuthorized/, "unauthenticated load must be restricted");
assert.match(edge, /employeeInvitations: \{ \[inviteId\]: safeInvitation\(invitation, inviteId\) \}/, "pre-auth load must expose only the safe invitation");
assert.match(edge, /action !== "load" && action !== "verify-pin" && action !== "register-pin" && !sessionAuthorized/, "protected actions must require a verified session");
assert.match(edge, /if \(!await verifyPadSessionToken\(SERVICE_ROLE_KEY, sessionToken, inviteId/, "manager PIN verification must require a PAD session");
assert.match(edge, /valid \? await createPadSessionToken\(SERVICE_ROLE_KEY, inviteId/, "employee PIN verification must issue a session");
assert.match(edge, /const sessionToken = await createPadSessionToken\(\s*SERVICE_ROLE_KEY,\s*inviteId/, "first PIN registration must issue a session");

assert.match(cloud, /body:\{action,inviteId:employeeInviteId,sessionToken:employeeSessionToken,managerSessionToken:employeeManagerSessionToken,\.\.\.extra\}/, "every PAD request must carry its employee and optional manager session tokens");
assert.match(cloud, /employeeSessionToken=String\(data\.sessionToken\)/, "shared kiosk PIN authentication must store the signed token");
assert.match(cloud, /employeeSessionToken=String\(result\.sessionToken\)/, "personal PIN verification must store the signed token");
assert.match(cloud, /data\.authenticated===false&&employeeSessionToken/, "expired sessions must be detected during polling");
assert.match(cloud, /if\(data\.authenticated===false&&employeeSessionToken\)\{[\s\S]*?removeItem\(KIOSK_VERIFIED_KEY\)/, "expired kiosk sessions must not restore cached PAD data");
assert.doesNotMatch(cloud, /sessionStorage\.setItem\(EMPLOYEE_ACCESS_KEY,fromUrl\)/, "invitation IDs must not be stored as authenticated sessions");
assert.doesNotMatch(cloud, /sessionStorage\.setItem\(EMPLOYEE_ACCESS_KEY,legacyId\)/, "legacy invitation IDs must not be stored as authenticated sessions");

assert.match(employee, /atlascloud:auth-expired/, "expired sessions must return the interface to the PIN gate");

console.log("PASS: PAD session-auth static security checks");
