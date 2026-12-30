import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const edge = readFileSync("supabase/functions/employee-pad-sync/index.ts", "utf8");
const migration = readFileSync("supabase/migrations/20261230170000_employee_invitation_lookup_index.sql", "utf8");

const start = edge.indexOf("async function findInviteState(");
const end = edge.indexOf("\nfunction normalizeEmployeeTableName", start);
assert.ok(start >= 0 && end > start, "findInviteState function must exist");
const lookup = edge.slice(start, end);

assert.match(lookup, /\.contains\("payload->employeeInvitations", \{ \[inviteId\]: \{\} \}\)/,
  "employee invitation lookup must use indexed JSONB containment");
assert.match(lookup, /\.limit\(2\)/, "lookup must detect duplicate invitation IDs without scanning every restaurant");
assert.doesNotMatch(lookup, /for \(let offset = 0; offset < 10000/);
assert.match(lookup, /matches\.length === 1 \? matches\[0\] : null/,
  "ambiguous duplicate invitation IDs must not authenticate");
assert.match(migration, /USING gin \(\(payload->'employeeInvitations'\) jsonb_path_ops\)/);

console.log("PASS: employee invitation lookup uses the indexed JSONB path");
