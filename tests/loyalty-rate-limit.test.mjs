import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source=readFileSync("supabase/functions/atlas-loyalty-portal/index.ts","utf8");
assert.match(source,/async function makeAttemptKey\(/,"loyalty rate-limit keys must be generated server-side");
assert.match(source,/crypto\.subtle\.sign\("HMAC"/,"raw client IPs must not be stored");
assert.match(source,/atlas_update_employee_pad_pin_rate_limit/,"loyalty requests must use the durable database limiter");
assert.match(source,/action === "login" \? 8 : action === "register" \? 5/,"login and registration must have strict individual limits");
assert.match(source,/maxAllowed \+ 1/,"the configured number of requests must be allowed before throttling");
assert.match(source,/cf-connecting-ip/,"use the edge provider client IP header first");
assert.doesNotMatch(source,/const attempts = new Map|function rateLimited/,"in-memory rate limits must be removed");
assert.match(source,/Trop de tentatives\. Réessaie dans 15 minutes\./);
console.log("PASS: loyalty durable rate-limit regression checks");
