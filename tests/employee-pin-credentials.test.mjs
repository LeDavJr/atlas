import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const edge = readFileSync("supabase/functions/employee-pad-sync/index.ts", "utf8");
const migration = readFileSync("supabase/migrations/20261230130000_secure_employee_pin_credentials.sql", "utf8");
const app = readFileSync("js/app.js", "utf8");
const cloud = readFileSync("js/atlas-cloud.js", "utf8");
const employee = readFileSync("js/employee.js", "utf8");

assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.restaurant_employee_pin_credentials/);
assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
assert.match(migration, /REVOKE ALL ON TABLE public\.restaurant_employee_pin_credentials FROM PUBLIC, anon, authenticated/);
assert.match(migration, /restaurant_employee_pin_credentials_pin_lookup_idx[\s\S]*?\(restaurant_id, pin_hash\)/);
assert.match(migration, /restaurant_employee_pin_credentials_hash_idx[\s\S]*?\(pin_hash\)/, "time clock PIN lookup must be indexed");
assert.match(migration, /FOR UPDATE/, "PIN writes and Admin saves must serialize on restaurant state");
assert.match(migration, /atlas_sync_employee_pin_markers/);
assert.match(migration, /to_jsonb\(membership\.roles\) \?\| ARRAY\['owner','manager'\]/, "only active restaurant owners and managers may sync PIN status markers");
assert.match(migration, /atlas_register_employee_pin_service/);
assert.match(migration, /atlas_change_employee_pin_service/);
assert.match(migration, /atlas_reset_employee_pin_service/);
assert.match(migration, /v_payload := p_payload - 'employeePinHashes'/, "Admin writes must never persist browser-supplied PIN hashes");

assert.match(edge, /from\("restaurant_employee_pin_credentials"\)/, "PAD PIN reads must use the protected credential table");
assert.match(edge, /atlas_register_employee_pin_service/);
assert.match(edge, /atlas_change_employee_pin_service/);
assert.match(edge, /atlas_reset_employee_pin_service/);
assert.match(edge, /sessionToken, pinResetAt/, "PIN change must return a fresh session bound to the new PIN generation");
assert.doesNotMatch(edge, /employeePinHashes/, "the PAD Edge Function must not read or write PIN hashes in JSON state");
assert.match(edge, /authenticateKioskPin\(admin, pin, ip\)/, "restaurant-wide time clock must use the credential table");
assert.match(edge, /if \(existingCredential && !sessionAuthorized\)/, "an existing PIN must not be re-registered without a session");

assert.match(app, /employeePinHashesData/, "Admin keeps a non-sensitive PIN-presence marker for its existing UI");
assert.match(app, /employeePinHashesData\?\.\[inviteId\]/, "Admin uses only the marker to select the shared PAD link");
assert.match(cloud, /if\(result\.sessionToken\)\{[\s\S]*?sessionStorage\.setItem\(EMPLOYEE_ACCESS_KEY,employeeSessionToken\)/, "employee PIN change must refresh the signed session");
assert.match(employee, /if\(changed\?\.pinResetAt\)employeeState\.pinResetAt=String\(changed\.pinResetAt\)/, "employee UI must retain the new PIN generation");
assert.match(employee, /if\(employeePinChangeInProgress\)\{\s*employeeState\.pinResetAt=resetAt/, "own PIN change must not be mistaken for an administrator reset");

console.log("PASS: employee PIN credential storage regression checks");
