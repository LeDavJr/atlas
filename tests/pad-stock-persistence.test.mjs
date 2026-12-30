import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const edge = readFileSync("supabase/functions/employee-pad-sync/index.ts", "utf8");
const cloud = readFileSync("js/atlas-cloud.js", "utf8");
const employee = readFileSync("js/employee.js", "utf8");
const tokenHelper = readFileSync("supabase/functions/_shared/pad-session-auth.ts", "utf8");

assert.match(edge, /stockMovements: Array\.isArray\(source\.stockMovements\)/,
  "employee PAD payload must include stock movement history");
assert.match(edge, /String\(movement\.employeeId \|\| ""\) === inviteId/,
  "employees must only receive their own loss movements");
assert.match(edge, /function hasStockCatalogChanges\(/);
assert.match(edge, /"stockAreas", "stockCategories", "productionScreens", "stockMenus"/);
assert.match(edge, /stockProductDefinition\(product\)/,
  "product quantity changes must be separated from catalog definition changes");
assert.match(edge, /if \(stockCatalogChanged\)/);
assert.match(edge, /"manager:" \+ String\(managerSettings\.managerPinHash \|\| ""\)/,
  "catalog writes must be bound to the current manager PIN generation");
assert.match(edge, /managerSessionToken = valid\s*\?\s*await createPadSessionToken/);
assert.match(edge, /30 \* 60 \* 1000/,
  "manager authorization must expire after 30 minutes");
assert.match(edge, /if \(managerAuthorized\) \{\s*for \(const field of \["stockAreas", "stockCategories", "stockProducts", "productionScreens", "stockMenus"\]\)/);
assert.match(edge, /stock-movement-loss-/);
assert.match(edge, /String\(raw\.employeeId \|\| ""\) !== inviteId/);
assert.match(edge, /raw\.source !== "pad"/);
assert.match(edge, /quantityChange >= 0/);

assert.match(cloud, /managerSessionToken:employeeManagerSessionToken/,
  "PAD requests must carry the manager session token");
assert.match(cloud, /EMPLOYEE_MANAGER_ACCESS_KEY/);
assert.match(cloud, /employeeManagerSessionToken=String\(result\.managerSessionToken\)/);
assert.match(cloud, /function clearManagerSession\(/);
assert.match(cloud, /atlascloud:manager-auth-expired/);

assert.match(employee, /employeeId:String\(employeeState\.inviteId\|\|""\),source:"pad"/,
  "stock loss records must carry the employee ID");
assert.match(employee, /atlascloud:manager-auth-expired/);
assert.match(employee, /clearManagerSession/);

assert.match(tokenHelper, /expiresInMs = 12 \* 60 \* 60 \* 1000/);
assert.match(tokenHelper, /Math\.max\(60_000, Math\.min\(Number\(expiresInMs\)/);

console.log("PASS: PAD stock persistence and manager authorization checks");
