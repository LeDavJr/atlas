import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const edge = readFileSync("supabase/functions/employee-pad-sync/index.ts", "utf8");
const migration = readFileSync("supabase/migrations/20261230150000_durable_pad_pin_rate_limits.sql", "utf8");

assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.employee_pad_pin_rate_limits/);
assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
assert.match(migration, /REVOKE ALL ON TABLE public\.employee_pad_pin_rate_limits FROM PUBLIC, anon, authenticated/);
assert.match(migration, /atlas_update_employee_pad_pin_rate_limit/);
assert.match(migration, /ON CONFLICT \(attempt_key\) DO UPDATE/, "concurrent failed PIN attempts must be counted atomically");
assert.match(migration, /updated_at < v_now - interval '7 days'/, "stale rate-limit rows must be cleaned up");

assert.match(edge, /async function makePinAttemptKey\(/, "attempt keys must be generated on the server");
assert.match(edge, /crypto\.subtle\.sign\(\s*"HMAC"/, "attempt keys must hide raw IP addresses with HMAC");
assert.match(edge, /atlas_update_employee_pad_pin_rate_limit/, "PIN checks must use the durable database limiter");
assert.match(edge, /isObject\(data\) \? data : \{ allowed: false \}/, "rate limiter failures must fail closed");
assert.match(edge, /updatePinRateLimit\(admin, attemptKey, valid \? "success" : "failure"\)/, "employee and manager PIN attempts must be recorded");
assert.match(edge, /makePinAttemptKey\("kiosk", ip\)/, "kiosk and time-clock attempts must share a per-IP bucket");
assert.doesNotMatch(edge, /kioskPinAttempts|managerPinAttempts|employeePinAttempts/, "in-memory PIN limits must be removed");
assert.match(edge, /request\.headers\.get\("cf-connecting-ip"\)/, "use the trusted edge client IP header first");

console.log("PASS: durable PAD PIN rate-limit integration checks");
