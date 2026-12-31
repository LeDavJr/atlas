import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source=readFileSync("supabase/functions/atlas-intelligence/index.ts","utf8");
assert.match(source,/async function aliaAttemptKey\(/,"Alia request keys must be generated server-side");
assert.match(source,/crypto\.subtle\.sign\("HMAC"/,"raw IP addresses must not be stored in limiter keys");
assert.match(source,/atlas_update_employee_pad_pin_rate_limit/,"AI requests must use the durable database limiter");
assert.match(source,/p_max_attempts: 21/,"allow 20 costly requests before throttling");
assert.match(source,/p_window_seconds: 900/,"use a 15-minute window");
assert.match(source,/restaurantId, userData\.user\.id, ip/,"scope limits to owner, restaurant and IP");
assert.match(source,/usage_summary", "key_status", "save_key", "delete_key/,"exclude low-cost admin actions from AI throttling");
assert.match(source,/Alia a atteint sa limite temporaire de demandes/,"return an explicit throttling response");
console.log("PASS: Alia durable request-throttle regression checks");
