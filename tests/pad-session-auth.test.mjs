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
assert.match(token, /now \+ 12 \* 60 \* 60 \* 1000/, "employee session tokens must expire after twelve hours");
assert.match(token, /now \+ 30 \* 60 \* 1000/, "manager session tokens must expire after thirty minutes");
assert.match(token, /payload\?\.scope === "manager"/, "manager sessions must be cryptographically scope-separated from employee sessions");
assert.match(token, /payload\?\.managerPinHash === managerPinHash\.toLowerCase\(\)/, "changing the stored manager PIN must invalidate existing manager sessions");
assert.match(token, /payload\?\.pinResetAt === String\(pinResetAt \|\| ""\)/, "employee and manager sessions must be bound to the current PIN reset generation");
assert.match(token, /token\.length > 2048/, "oversized session tokens must be rejected before decoding");
assert.match(edge, /request\.headers\.get\("cf-connecting-ip"\)/, "PIN rate limits must use the proxy-attested client IP");
assert.doesNotMatch(edge, /request\.headers\.get\("x-forwarded-for"\)/, "caller-controlled X-Forwarded-For must not be trusted for PIN rate limits");
assert.match(edge, /const scope = "kiosk:" \+ String\(restaurantId \|\| "all"\) \+ ":" \+ ip/, "shared kiosk PIN attempts must be scoped by restaurant and client IP");
assert.match(edge, /consumePinAttempt\(admin, scope\)/, "shared kiosk PIN authentication must use the persistent rate limiter");
assert.match(edge, /p_limit: 8, p_window_seconds: 900/, "PIN rate limiting must allow at most eight attempts per fifteen-minute window");
assert.match(edge, /if \(match\) return \{ limited: false, inviteId: null \}/, "ambiguous duplicate PIN matches must fail closed instead of selecting an employee");
assert.match(edge, /if \(match\) \{ await clearPinAttempts\(admin, scope\); return \{ limited: false, inviteId: match \}; \}/, "successful kiosk authentication must clear its attempt bucket");
assert.match(edge, /if \(action === "authenticate-pin"\)[\s\S]*?authenticateKioskPin\(admin, pin, ip, restaurantId\)/, "kiosk authentication must validate through the server-side PIN matcher");
assert.match(edge, /createPadSessionToken\(SERVICE_ROLE_KEY, result\.inviteId, restaurantId, String\(authenticated\.invitation\.pinResetAt/, "PIN authentication must issue a signed session bound to the current PIN reset generation");
assert.match(edge, /verifyPadSessionToken\(SERVICE_ROLE_KEY, sessionToken/, "protected actions must verify signed sessions");
assert.match(edge, /action === "load" && !sessionAuthorized/, "unauthenticated load must be restricted");
assert.match(edge, /employeeInvitations: \{ \[inviteId\]: safeInvitation\(invitation, inviteId\) \}/, "pre-auth load must expose only the safe invitation");
assert.match(edge, /action !== "load" && action !== "verify-pin" && action !== "register-pin" && !sessionAuthorized/, "protected actions must require a verified session");
assert.match(edge, /if \(!await verifyPadSessionToken\(SERVICE_ROLE_KEY, sessionToken, inviteId/, "manager PIN verification must require a PAD session");
assert.match(edge, /valid \? await createPadSessionToken\(SERVICE_ROLE_KEY, inviteId/, "employee PIN verification must issue a session");
assert.match(edge, /const sessionToken = await createPadSessionToken\(SERVICE_ROLE_KEY, inviteId/, "first PIN registration must issue a session");
const pinRegistrationStart = edge.indexOf('if (action === "register-pin")');
const pinRegistrationEnd = edge.indexOf("\n    if (!isObject(body.payload))", pinRegistrationStart);
assert.ok(pinRegistrationStart >= 0 && pinRegistrationEnd > pinRegistrationStart, "employee PIN registration route must exist");
assert.match(edge.slice(pinRegistrationStart, pinRegistrationEnd), /createPadSessionToken\(SERVICE_ROLE_KEY, inviteId, String\(row\.restaurant_id \|\| ""\), String\(invitation\.pinResetAt \|\| ""\)\)/, "new PIN registration after a manager reset must bind its session to the current PIN reset generation");

assert.match(cloud, /body:\{action,inviteId:employeeInviteId,sessionToken:employeeSessionToken,\.\.\.extra\}/, "every PAD request must carry its session token");
assert.match(cloud, /employeeSessionToken=String\(data\.sessionToken\)/, "shared kiosk PIN authentication must store the signed token");
assert.match(cloud, /employeeSessionToken=String\(result\.sessionToken\)/, "personal PIN verification must store the signed token");
assert.match(cloud, /data\.authenticated===false&&employeeSessionToken/, "expired sessions must be detected during polling");
assert.match(cloud, /if\(data\.authenticated===false&&employeeSessionToken\)\{[\s\S]*?removeItem\(KIOSK_VERIFIED_KEY\)/, "expired kiosk sessions must not restore cached PAD data");
assert.doesNotMatch(cloud, /sessionStorage\.setItem\(EMPLOYEE_ACCESS_KEY,fromUrl\)/, "invitation IDs must not be stored as authenticated sessions");
assert.doesNotMatch(cloud, /sessionStorage\.setItem\(EMPLOYEE_ACCESS_KEY,legacyId\)/, "legacy invitation IDs must not be stored as authenticated sessions");

const adminSecurity = readFileSync(new URL("../supabase/functions/admin-security/index.ts", import.meta.url), "utf8");
assert.match(adminSecurity, /cf-connecting-ip/,
  "admin PIN rate limiting must use the Cloudflare client IP header");
assert.doesNotMatch(adminSecurity, /x-forwarded-for/,
  "admin PIN rate limiting must not trust a spoofable forwarded-for header");
assert.match(adminSecurity, /readJsonBodyLimited\(request, 16384\)/,
  "admin PIN endpoint must cap the parsed request body");
assert.match(adminSecurity, /contentLength > 16384/,
  "admin PIN endpoint must reject oversized declared request bodies");
assert.match(adminSecurity, /constantTimeEqual\(currentHash, pinHash\.toLowerCase\(\)\)/,
  "admin PIN hashes must be compared without an early-exit string comparison");
assert.match(edge, /constantTimeEqual\(expectedHash, await sha256Hex\(pin\)\)/,
  "employee PIN hashes must be compared without an early-exit string comparison");
assert.match(edge, /constantTimeEqual\(managerPinHash, pinHash\.toLowerCase\(\)\)/,
  "PAD manager PIN hashes must be compared without an early-exit string comparison");
assert.match(edge, /createPadSessionToken\([\s\S]*?refreshed\.invitation\.pinResetAt/,
  "employee PIN changes must issue a new session bound to the rotated PIN generation");
assert.match(edge, /constantTimeEqual\(refreshedPinHash, newPinHash\.toLowerCase\(\)\)/,
  "a concurrent PIN reset or change must prevent issuance of a session for a stale PIN update");
assert.match(cloud, /employeeSessionToken=String\(result\.sessionToken\)/,
  "the current PAD must keep the renewed session after changing its PIN");
const pinStorageMigration = readFileSync(new URL("../supabase/migrations/20270102140000_invalidate_employee_pad_sessions_on_pin_change.sql", import.meta.url), "utf8");
assert.match(pinStorageMigration, /jsonb_build_object\('pinResetAt', v_reset_at\)/,
  "employee PIN changes must rotate the server-side session generation");

assert.match(employee, /atlascloud:auth-expired/, "expired sessions must return the interface to the PIN gate");

console.log("PASS: PAD session-auth static security checks");
