import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const edge = readFileSync("supabase/functions/employee-pad-sync/index.ts", "utf8");
const cloud = readFileSync("js/atlas-cloud.js", "utf8");

const sessionGate = edge.indexOf('if (action !== "load" && action !== "verify-pin" && action !== "register-pin" && !sessionAuthorized)');
const stockAction = edge.indexOf('if (action === "stock-movements")');
assert.ok(sessionGate >= 0 && stockAction > sessionGate, "stock movement action must remain behind the signed PAD session gate");

const stockBlockEnd = edge.indexOf('if (action === "update-table")', stockAction);
assert.ok(stockBlockEnd > stockAction, "stock movement action block must be present");
const stockBlock = edge.slice(stockAction, stockBlockEnd);
assert.match(stockBlock, /invitation\.accessEnabled === false/, "disabled employee access must be rejected");
assert.match(stockBlock, /body\.movements\.length > 200/, "movement batches must be bounded");
assert.match(stockBlock, /seen\.has\(movementId\)/, "duplicate movement IDs in a batch must be rejected");
assert.match(stockBlock, /employeeId: inviteId/, "employee identity must come from the authenticated invitation, not the client");
assert.match(stockBlock, /p_restaurant_id: row\.restaurant_id/, "restaurant identity must come from the server-loaded row");
assert.match(stockBlock, /admin\.rpc\("atlas_apply_stock_movements"/, "the action must call the atomic SQL RPC");
assert.match(stockBlock, /return jsonResponse\(\{ ok: true, result: data \}\)/, "the action must return the authoritative RPC result");

const clientStart = cloud.indexOf("async function applyEmployeeStockMovements(");
assert.ok(clientStart >= 0, "client helper must exist");
const clientEnd = cloud.indexOf("\n  async function ", clientStart + 10);
const clientBlock = cloud.slice(clientStart, clientEnd > clientStart ? clientEnd : clientStart + 1500);
assert.match(clientBlock, /invokeEmployeeSync\("stock-movements"/, "client helper must use the authenticated PAD endpoint");
assert.match(clientBlock, /result\.ok!==true\|\|!result\.result\?\.ok/, "client helper must reject unconfirmed RPC results");
assert.match(cloud, /applyEmployeeStockMovements/, "stock movement helper must be exposed by AtlasCloud");

console.log("PASS: atomic stock PAD endpoint authorization and client contract checks");
