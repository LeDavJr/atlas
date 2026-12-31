import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source=readFileSync("supabase/functions/public-reservation/index.ts","utf8");
assert.match(source,/async function rateLimitKey\(/,"request keys must be generated server-side");
assert.match(source,/crypto\.subtle\.sign\("HMAC"/,"raw client IPs must not be stored in rate-limit keys");
assert.match(source,/atlas_update_employee_pad_pin_rate_limit/,"public requests must use the durable database limiter");
assert.match(source,/action==="submit"\?5:60/,"submissions must have a stricter limit than public availability reads");
assert.match(source,/p_window_seconds:900/,"public request limits must use a bounded 15-minute window");
assert.match(source,/cf-connecting-ip/,"use the edge provider client IP header first");
assert.match(source,/status,headers/);
assert.match(source,/Trop de demandes\. Réessayez dans 15 minutes\./);
assert.doesNotMatch(source,/new Map\(|setInterval\(/,"rate limiting must not depend on per-instance memory");
console.log("PASS: public reservation durable rate-limit regression checks");
