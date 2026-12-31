import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source=readFileSync("supabase/functions/atlas-loyalty-portal/index.ts","utf8");
const start=source.indexOf("if (byPhone) {");
const end=source.indexOf("\n      let authUserId",start);
assert.ok(start>=0&&end>start,"existing customer branch must be present");
const block=source.slice(start,end);
assert.match(block,/if \(linked\) return reply/,"existing linked accounts must be directed to login");
assert.match(block,/return reply\(\{ ok: false, error: "Ce numéro est déjà enregistré par le restaurant/,"+
  "un unverified public signup must not claim a staff-created customer record");
assert.doesNotMatch(block,/byPhone\.email\.toLowerCase\(\) !== email/,"matching phone and email must not be treated as identity proof");
assert.match(source,/let customerId = ""/,"only brand-new customer records may be created by public signup");
console.log("PASS: loyalty existing-customer claim protection regression checks");
