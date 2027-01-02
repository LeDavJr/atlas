import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const edge = readFileSync("supabase/functions/employee-pad-sync/index.ts", "utf8");
const auth = readFileSync("supabase/functions/_shared/pad-session-auth.ts", "utf8");
const cloud = readFileSync("js/atlas-cloud.js", "utf8");
const employee = readFileSync("js/employee.js", "utf8");
const admin = readFileSync("js/admin-tables.js", "utf8");
const cashClosing = readFileSync("js/cash-closing.js", "utf8");
const atlasCloud = readFileSync("js/atlas-cloud.js", "utf8");
const adminSecurity = readFileSync("supabase/functions/admin-security/index.ts", "utf8");
const employeeInvite = readFileSync("supabase/functions/send-employee-invite/index.ts", "utf8");
const privateManagerPinMigration = readFileSync("supabase/migrations/20270101230000_atlas_private_manager_pin_storage.sql", "utf8");
const app = readFileSync("js/app.js", "utf8");
const cashClosureSql = readFileSync("supabase/migrations/20270101100000_atlas_atomic_cash_cycle_closure.sql", "utf8");
assert.match(cashClosureSql, /for update/i, "cash closure must lock the restaurant state row before checking the active cycle");
assert.match(cashClosureSql, /private\.has_restaurant_role\(p_restaurant_id,array\['owner','manager'\]/, "cash closure must require an authenticated owner or manager");
assert.match(cashClosureSql, /where value->>'cycleId'=p_cycle_id/, "cash closure must detect a prior closure for the same cycle and return it idempotently");
assert.match(cashClosureSql, /Cannot close cash cycle while tables are open/, "cash closure must independently reject open tables on the server");
assert.match(cashClosureSql, /revision=revision\+1/, "a successful cash closure must advance the authoritative restaurant revision");

assert.match(atlasCloud, /async function closeCashCycle\(cycleId,record\)/, "cash closure must use the dedicated authenticated atomic RPC");
assert.match(atlasCloud, /client\.rpc\("atlas_close_cash_cycle"/, "cash closure RPC must be called through the authenticated Supabase client");
assert.match(atlasCloud, /cashClosureInFlight=true/, "cash closure must serialize same-device saves while the server transaction is running");
assert.match(atlasCloud, /mergeConcurrentPayload\(basePayload,pendingLocal,data\.payload\)/, "local edits queued during closure must be rebased over the authoritative closed-cycle state");
assert.match(atlasCloud, /if\(cashClosureInFlight\)\{\s*await new Promise/, "other flush callers must wait until the atomic cash closure finishes");

assert.match(atlasCloud, /if\(data\.payload\)/, "both winning closures and idempotent replays must apply the authoritative server payload and revision");
assert.match(cashClosing, /window\.AtlasCloud\.closeCashCycle\(c\.id,record\)/, "cash closure must not save a full stale payload after closing the cycle");
assert.match(admin, /cashRegister\.paymentArchive/, "Admin table closure must archive payment transactions before completed-table history can be pruned");
assert.match(edge, /cashRegister\.paymentArchive/, "employee PAD table closure must archive payment transactions server-side");
assert.match(edge, /paymentArchive\.slice\(-10000\)/, "the independent payment archive must retain a large bounded history beyond the 100-table UI history");
assert.match(cashClosing, /\(reg\(p\)\.paymentArchive\|\|\[\]\)\.forEach\(t=>add\(t\)\)/, "cash closing totals must read the independent payment archive before the capped table history");
assert.match(cashClosing, /paymentArchive=r\.paymentArchive\.filter\(t=>\(Date\.parse\(t\?\.createdAt\|\|""\)\|\|0\)>=cycleStart\)/, "starting a new cash cycle must prune archived payments from previous closed cycles");



const adminCancellationStart = admin.indexOf("function openAdminSentItemCancellation(");
const adminCancellationEnd = admin.indexOf("function renderAdminSentOrders(", adminCancellationStart);
assert.ok(adminCancellationStart >= 0 && adminCancellationEnd > adminCancellationStart, "Admin sent-item cancellation flow must exist");
const adminCancellationBlock = admin.slice(adminCancellationStart, adminCancellationEnd);
assert.match(adminCancellationBlock, /let cancellationSubmitting=false/, "Admin cancellation must track an in-flight submission");
assert.match(adminCancellationBlock, /if\(cancellationSubmitting\)return/, "repeated clicks must not start a second cancellation in the same dialog");
assert.match(adminCancellationBlock, /const abortCancellation=message=>\{cancellationSubmitting=false;confirmButton\.disabled=false;close\.disabled=false;/, "preflight errors must unlock the cancellation dialog controls");
const cancellationAfterLock = adminCancellationBlock.slice(adminCancellationBlock.indexOf("cancellationSubmitting=true;"), adminCancellationBlock.indexOf("if(!persist("));
assert.doesNotMatch(cancellationAfterLock, /alert\("[^"]*"\);return;/, "preflight validation failures must use the unlock path instead of leaving the dialog stuck");
assert.match(adminCancellationBlock, /cancellationSubmitting=true;confirmButton\.disabled=true;close\.disabled=true/, "confirmation and dismissal controls must be locked before local mutation");
assert.match(adminCancellationBlock, /Ne relance pas cette annulation/, "failed cloud confirmation must warn against submitting a duplicate cancellation");


assert.match(cashClosing, /Math\.abs\(varianceCents\)>=thresholdCents/, "cash closure must warn when the counted variance reaches the configured alert threshold");
assert.doesNotMatch(cashClosing, /cashFundOverride/, "cash closure must not accept a client-side opening fund override");
assert.ok(cashClosing.includes("const record={id:uid(),cycleId:c.id,cashCountedCents:counted"), "cash closure must send only counted cash and identity; SQL derives the financial report");
assert.doesNotMatch(cashClosing, /varianceCents,reason,transactionCount/, "client-derived financial totals must not be sent as authoritative closure data");
const atomicOrderSql = readFileSync("supabase/migrations/20261231140000_atlas_atomic_employee_order.sql", "utf8");
const dismissalSql = readFileSync("supabase/migrations/20261231170000_atlas_server_verified_dismissal_returns.sql", "utf8");
const cloudFlushStart = cloud.indexOf("async function flushSave()");
const cloudFlushEnd = cloud.indexOf("function queueSave(", cloudFlushStart);
assert.ok(cloudFlushStart >= 0 && cloudFlushEnd > cloudFlushStart, "cloud flush implementation must exist");
const cloudFlushBlock = cloud.slice(cloudFlushStart, cloudFlushEnd);
assert.match(cloudFlushBlock, /if\(!saved&&!pendingPayload\)pendingPayload=clone\(payload\)/, "failed cloud saves must retain their payload for explicit retry");
assert.match(cloud, /let deferredRemoteRow=null/, "remote state events must be retained while a manager save is in flight");
assert.match(cloud, /if\(sending\)\{[\s\S]{0,260}deferredRemoteRow=clone\(row\)/, "realtime events must not overwrite local storage while the in-flight save owns its snapshot");
assert.match(cloud, /if\(Number\(row\.revision\)>revision\)applyRemoteStateRow\(row\)/, "deferred remote state must be applied after save completion only when it is newer than the committed revision");

const employeeFlushStart = cloud.indexOf("async function flushEmployeeSave()");
const employeeFlushEnd = cloud.indexOf("async function flushSave()", employeeFlushStart);
assert.ok(employeeFlushStart >= 0 && employeeFlushEnd > employeeFlushStart, "employee cloud flush implementation must exist");
const employeeFlushBlock = cloud.slice(employeeFlushStart, employeeFlushEnd);
assert.match(employeeFlushBlock, /if\(!saved&&!pendingPayload\)pendingPayload=clone\(payload\)/, "failed employee cloud saves must retain their payload for explicit retry");



const sessionGate = edge.indexOf('if (action !== "load" && action !== "verify-pin" && action !== "register-pin" && !sessionAuthorized)');
assert.ok(sessionGate >= 0, "atomic employee actions must remain behind the signed PAD session gate");
assert.equal(edge.includes('if (action === "stock-movements")'), false, "generic arbitrary stock movement endpoint must be removed");
assert.doesNotMatch(edge.slice(0, edge.indexOf("const found = await findInviteState")), /action !== "stock-movements"/, "retired stock-movements action must not remain in the PAD action allowlist");
assert.equal(cloud.includes("applyEmployeeStockMovements"), false, "unused generic stock movement client API must be removed");
console.log("PASS: generic employee stock movement endpoint is removed");


const tableMutationStart = edge.indexOf("async function mutateOwnedEmployeeTable(");
const tableMutationEnd = edge.indexOf("\nfunction mergeServiceOrders(", tableMutationStart);
assert.ok(tableMutationStart >= 0 && tableMutationEnd > tableMutationStart, "employee table mutation handler must exist");
const tableMutationBlock = edge.slice(tableMutationStart, tableMutationEnd);
assert.match(tableMutationBlock, /incomingTableRevision !== currentTableRevision/, "server must reject stale full-table snapshots instead of overwriting concurrent edits after a row-level CAS retry");
assert.match(tableMutationBlock, /tableRevision: currentTableRevision \+ 1/, "successful table writes must advance a server-issued per-table revision");
const mergeClientStart = cloud.indexOf("async function mergeEmployeeTables(");
const mergeClientEnd = cloud.indexOf("async function registerEmployeePinHash(", mergeClientStart);
assert.ok(mergeClientStart >= 0 && mergeClientEnd > mergeClientStart, "PAD table merge client must exist");
const mergeClientBlock = cloud.slice(mergeClientStart, mergeClientEnd);
assert.match(mergeClientBlock, /result\.saved!==true\|\|!result\.payload/, "PAD must reject merge responses that do not confirm a persisted server result");
assert.match(mergeClientBlock, /source:"atomic-table-merge"/, "successful table merges must emit the authoritative server payload to local listeners");
const mergeServerStart = edge.indexOf("async function mergeEmployeeTablesAtomically(");
const mergeServerEnd = edge.indexOf("Deno.serve(async (request: Request) => {", mergeServerStart);
assert.ok(mergeServerStart >= 0 && mergeServerEnd > mergeServerStart, "atomic table merge must be implemented in the trusted Edge Function");
const mergeServerBlock = edge.slice(mergeServerStart, mergeServerEnd);
assert.match(edge, /action !== "merge-table"/, "merge-table must be explicitly allowed by the PAD action router");
assert.match(edge, /if \(action === "merge-table"\)[\s\S]*?mergeEmployeeTablesAtomically\(/, "merge-table must invoke the server-side atomic merge handler");
assert.match(mergeServerBlock, /sourceSession\.activeTables\.filter/, "the source table must be removed from its original owner's active session");
assert.match(mergeServerBlock, /items: \[\.\.\.clone\(targetItems\), \.\.\.clone\(sourceItems\)\]/, "unsent items from both tables must be preserved");
assert.match(mergeServerBlock, /mergedGuests > 50/, "table merge must reject cover totals beyond the supported capacity instead of silently truncating them");
assert.match(mergeServerBlock, /sentOrders: Array\.from\(orderById\.values\(\)\)\.map/, "merged ticket snapshots must be rebuilt from the de-duplicated order set");
assert.match(mergeServerBlock, /employeeSessionId \|\| ""\) === sourceSessionId[\s\S]*?employeeSessionId: targetSessionId/, "source table ticket snapshots must be reassigned to the surviving session");
assert.match(mergeServerBlock, /transactions: \[\.\.\.clone\(targetTransactions\), \.\.\.clone\(sourceTransactions\)\]/, "both tables' payment transactions must be preserved");
assert.match(mergeServerBlock, /employeeSessionId: targetSessionId/, "persisted service orders must be reassigned to the surviving table session");
assert.match(mergeServerBlock, /closedIds\.add\(sourceSessionId\)/, "the merged source session must receive a tombstone to prevent stale PAD snapshots from reopening it");
assert.match(mergeServerBlock, /employeeTableMergeReceipts/, "successful merges must persist a receipt so a retry can be recognized");
assert.match(mergeServerBlock, /priorReceipt\)/, "merge retries must check the prior server-side receipt before looking for the removed source table");
assert.match(mergeServerBlock, /if \(sameMerge\)/, "an exact merge replay must return the original success even if the surviving table has since been closed");
assert.match(mergeServerBlock, /replayed: true/, "a successful merge replay must be explicitly identified as idempotent");
assert.match(mergeServerBlock, /Object\.keys\(nextMergeReceipts\)\.length >= 5000/, "merge receipt history must have a bounded fail-closed capacity");
assert.match(mergeServerBlock, /\.eq\("revision", currentRevision\)[\s\S]*?\.maybeSingle\(\)/, "table merging must commit with an atomic restaurant revision compare-and-swap");
assert.match(mergeServerBlock, /transactionIds\.has\(id\)/, "duplicate payment IDs must abort rather than silently drop financial history");
assert.match(mergeServerBlock, /orderById\.get\(id\)/, "conflicting duplicate order IDs must be detected during the merge");
assert.match(mergeServerBlock, /sourceSessionId === targetSessionId/, "the server must reject ambiguous merges that reuse one session identity");
assert.match(mergeServerBlock, /mergedNotes\.length > 300/, "merge must reject note history overflow instead of truncating it");
assert.match(mergeServerBlock, /targetDiscount \+ sourceDiscount > 1000000000/, "merge must validate combined discounts before persisting");
assert.match(mergeServerBlock, /if \(conflictingLock\) return/, "merge must reject a surviving table identity locked by a third session");
assert.match(mergeServerBlock, /locks\[targetKey\] =/, "merge must restore one authoritative lock for the surviving table");
assert.match(mergeServerBlock, /payload\.floorPlanTableStates = \{ \.\.\.payload\.floorPlanTableStates, \[String\(sourceTable\.floorTableId\)\]: false \}/, "merge must mark the source floor-plan table as no longer occupied");
assert.match(mergeServerBlock, /sourceOwnerId !== targetOwnerId \|\| String\(table\?\.id \|\| ""\) !== sourceSessionId/, "same-owner merges must not accidentally remove the target table while removing the source");
assert.match(mergeServerBlock, /Number\.isSafeInteger\(targetDiscount \+ sourceDiscount\)/, "combined discounts must be safe integers");
console.log("PASS: merge validates ownership, limits, locks, discounts, and floor-plan state");
console.log("PASS: table merge is server-side, revision-atomic, and preserves orders, items, and payment history");
assert.match(atomicOrderSql, /v_table := jsonb_set\(v_table,\x27\{tableRevision\}\x27/, "atomic order commits must advance the per-table revision so stale PAD snapshots cannot overwrite committed orders");
console.log("PASS: stale cross-device employee table snapshots are rejected");

const tableLockRouteStart = edge.indexOf('if (action === "claim-table" || action === "release-table")');
const tableLockRouteEnd = edge.indexOf('if (action === "load")', tableLockRouteStart);
assert.ok(tableLockRouteStart >= 0 && tableLockRouteEnd > tableLockRouteStart, "employee table lock route must exist");
const tableLockRoute = edge.slice(tableLockRouteStart, tableLockRouteEnd);
assert.match(tableLockRoute, /holderId\.startsWith\(inviteId \+ ":"\)/, "PAD table lock holder IDs must be bound to the authenticated invitation");
assert.match(tableLockRoute, /holderSuffix/, "PAD table lock holder suffix must be validated independently");
assert.match(tableLockRoute, /A-Za-z0-9:_-.*100/, "PAD table lock tab identifiers must have a bounded safe format");
console.log("PASS: PAD table lock holder IDs cannot impersonate another employee");

const floorPlanStateStart = edge.indexOf("if (isObject(incoming.floorPlanTableStates))");
const floorPlanStateEnd = edge.indexOf("\n  if (Array.isArray(incoming.reservations)", floorPlanStateStart);
assert.ok(floorPlanStateStart >= 0 && floorPlanStateEnd > floorPlanStateStart, "employee floor-plan state merge must exist");
const floorPlanStateBlock = edge.slice(floorPlanStateStart, floorPlanStateEnd);
assert.match(floorPlanStateBlock, /configuredRoomIds/, "floor-plan state writes must be scoped to rooms published by Admin");
assert.match(floorPlanStateBlock, /item\.type === "table"/, "only configured table objects may receive occupancy state");
assert.match(floorPlanStateBlock, /configuredTableIds\.has\(tableId\)/, "unknown or deleted table IDs must be rejected instead of persisted");
assert.match(floorPlanStateBlock, /const states: Record<string, boolean> = \{\}/, "the merged floor-plan state must be rebuilt from validated configured IDs, removing stale keys");
console.log("PASS: employee floor-plan state only accepts configured table IDs");

const paymentGuardStart = tableMutationBlock.indexOf("const currentPaymentData =");
const paymentGuardEnd = tableMutationBlock.indexOf("const nextTable =", paymentGuardStart);
assert.ok(paymentGuardStart >= 0 && paymentGuardEnd > paymentGuardStart, "employee table mutation must validate payment history before accepting the snapshot");
const paymentGuard = tableMutationBlock.slice(paymentGuardStart, paymentGuardEnd);
assert.match(paymentGuard, /if \(!candidate\) \{\s*mergedTransactions\.push\(clone\(previous\)\)/, "a stale PAD snapshot must not erase existing payments");
assert.match(paymentGuard, /immutableKeys = \["method".*"createdAt"/, "accepted payments must keep their financial details immutable");
assert.match(paymentGuard, /incomingVoidedAt && !previousVoidedAt/, "a payment can only transition once into voided state");
assert.match(paymentGuard, /new payment cannot be created already annulled|Un nouveau paiement ne peut pas être créé déjà annulé/, "new payment records must not arrive pre-voided");
assert.match(paymentGuard, /const expectedCreditRemaining = newAllocations\.length \? 0 : Number\(transaction\.amountCents\)/, "new payments must derive their initial available credit from whether they already allocate bill lines");
assert.match(paymentGuard, /initialCreditRemaining !== expectedCreditRemaining/, "clients must not create spendable credit in addition to already allocated payment amounts");
assert.match(paymentGuard, /const creditDeltas = new Map/, "payment credit balances must be derived from accepted payment history");
assert.match(paymentGuard, /Utilisation d'avoir invalide/, "new payments must reference valid existing credit transactions");
assert.match(paymentGuard, /creditTransaction\.voidedAt \|\| creditCandidate\?\.voidedAt/, "a voided payment cannot be reused as credit, including in the same update");
assert.match(paymentGuard, /Le solde d'avoir ne correspond pas à l'historique des paiements/, "clients must not arbitrarily refill or consume payment credit balances");
assert.match(paymentGuard, /creditDeltas\.set\(creditId, \(creditDeltas\.get\(creditId\) \|\| 0\) \+ usedCents\)/, "voiding a payment must restore its consumed credit exactly once");

assert.match(paymentGuard, /Une remise ne peut plus être modifiée après un encaissement actif/, "discount changes must be rejected after an active payment");
assert.match(paymentGuard, /Une note de caisse déjà enregistrée ne peut pas être modifiée ou supprimée/, "cash register notes must be append-only");
assert.match(paymentGuard, /Une note de caisse est invalide/, "new cash register notes must be validated before persistence");


assert.match(tableMutationBlock, /paymentData,/, "the server must persist the validated payment history rather than the untrusted incoming snapshot");

assert.match(paymentGuard, /const allowedMethods = new Set\(\["card", "cash", "check", "ancv", "meal_ticket", "meal_card", "other"\]\)/, "server must whitelist payment methods");
assert.match(paymentGuard, /Détails financiers du paiement invalides/, "server must validate tendered, received, change and tip amounts as integer cents");
assert.match(paymentGuard, /Monnaie ou pourboire incohérent avec le moyen de paiement/, "cash change and card tips must match the payment method and amount difference");
assert.match(paymentGuard, /Date de paiement invalide/, "server must reject malformed payment timestamps");
assert.match(paymentGuard, /Une ligne de répartition du paiement est invalide ou dupliquée/, "server must reject malformed or duplicate payment allocations");
console.log("PASS: employee table payment history is append-only and server-validated");

const serviceOrderStart = edge.indexOf("function mergeServiceOrders(");
const serviceOrderEnd = edge.indexOf("\nfunction mergeEmployeeTableSnapshots(", serviceOrderStart);
assert.ok(serviceOrderStart >= 0 && serviceOrderEnd > serviceOrderStart, "service order merge must exist");
const serviceOrderBlock = edge.slice(serviceOrderStart, serviceOrderEnd);
assert.match(serviceOrderBlock, /const allowedStations = new Set/, "existing ticket station updates must be restricted to stations assigned by the original ticket items");
assert.match(serviceOrderBlock, /const stations = \[\.\.\.new Set\(items\.flatMap/, "new tickets must derive station keys only from their immutable order items");

assert.match(serviceOrderBlock, /if \(!allowedStations\.has\(station\)\) continue/, "unrelated or forged station status keys must be ignored");
assert.match(serviceOrderBlock, /if \(!previousCompletedAt\)/, "the first accepted station-ready timestamp must remain immutable");
console.log("PASS: kitchen and bar ticket status updates are restricted to original stations and preserve ready timestamps");



const tableSnapshotMergeStart = edge.indexOf("function mergeEmployeeTableSnapshots(");
const tableSnapshotMergeEnd = edge.indexOf("\nfunction mergeEmployeePayload(", tableSnapshotMergeStart);
assert.ok(tableSnapshotMergeStart >= 0 && tableSnapshotMergeEnd > tableSnapshotMergeStart, "employee table snapshot merge must exist");
const tableSnapshotMergeBlock = edge.slice(tableSnapshotMergeStart, tableSnapshotMergeEnd);
assert.match(tableSnapshotMergeBlock, /incomingRevision !== currentRevision/, "generic PAD saves must reject stale table snapshots");
assert.match(tableSnapshotMergeBlock, /activeTables\.push\(clone\(existing\)\)/, "generic PAD saves must preserve an active table omitted by a stale device");
assert.match(tableSnapshotMergeBlock, /completedIds\.has\(id\)/, "completed tables must not be resurrected by stale PAD saves");
assert.match(tableSnapshotMergeBlock, /dismissedIds\.has\(id\)/, "dismissed tables must not be resurrected by stale PAD saves");
assert.match(tableSnapshotMergeBlock, /tableRevision: currentRevision \+ 1/, "accepted generic table saves must advance per-table revision");
console.log("PASS: generic employee PAD saves preserve table revisions and closed-table tombstones");


assert.match(cloud, /const action=mode==="close"\?"close-table":"update-table"/, "shared employee table closure must use its dedicated server action");
assert.match(edge, /action !== "close-table"/, "employee PAD edge function must explicitly allow the dedicated close action");
assert.match(edge, /action !== "dismiss-table"/, "employee PAD edge function must allow the dedicated table dismissal action called by the client");
assert.match(cloud, /invokeEmployeeSync\("dismiss-table"/, "PAD client must use the dedicated table dismissal action");
assert.match(edge, /payload\.employeeClosedTableSessions = Array\.from\(closedSessions\)/, "closed table tombstones must outlive the capped completed-order history");
assert.match(edge, /employeeDismissedTableSessions[\s\S]{0,300}employeeClosedTableSessions/, "generic PAD snapshot merges must reject both closed and dismissed table sessions");
const closeRouteStart = edge.indexOf('if (action === "close-table")');
const closeRouteEnd = edge.indexOf('if (action === "update-table")', closeRouteStart);
assert.ok(closeRouteStart >= 0 && closeRouteEnd > closeRouteStart, "dedicated shared employee table close route must exist");
assert.match(edge.slice(closeRouteStart, closeRouteEnd), /mutateOwnedEmployeeTable\(admin, inviteId, ownerInviteId, sessionId, body\.table, "close"\)/, "shared table close must archive and remove the table through the server mutation");
console.log("PASS: shared employee table closure reaches its dedicated server route");


const orderAction = edge.indexOf('if (action === "commit-order")');
assert.ok(orderAction > sessionGate, "atomic order action must remain behind the signed PAD session gate");
const orderBlockEnd = edge.indexOf('if (action === "update-table")', orderAction);
assert.ok(orderBlockEnd > orderAction, "atomic order action block must be present");
const orderBlock = edge.slice(orderAction, orderBlockEnd);
assert.match(orderBlock, /invitation\.accessEnabled === false/, "disabled employee access must be rejected");
assert.match(edge, /isObject\(invitation\.employee\) && \(allowDisabled \|\| invitation\.accessEnabled !== false\)/, "disabled employees must not authenticate through the shared kiosk PIN except for timeclock operations");
assert.match(edge, /const auth = await authenticateKioskPin\(admin, pin, ip, restaurantId, true\)/, "disabled employees must still be able to clock in through the timeclock");
assert.match(edge, /action !== "load" && invitation\.accessEnabled === false/, "disabled employee access must be rejected before all protected PAD actions, not only order submission");
assert.match(orderBlock, /p_restaurant_id: row\.restaurant_id/, "restaurant ID must be server-derived");
assert.match(orderBlock, /p_actor_invite_id: inviteId/, "actor identity must be derived from signed session");
assert.match(orderBlock, /p_order: body\.order/, "order must be sent to the atomic transaction RPC");
assert.match(orderBlock, /p_movements: movements/, "stock movements must be part of the same RPC transaction");
assert.doesNotMatch(orderBlock, /body\.movements\.length\s*<\s*1/, "zero-stock orders must be accepted by the endpoint");
assert.match(orderBlock, /employeeId: inviteId/, "movement employee identity must be server-derived");
assert.match(orderBlock, /admin\.rpc\("atlas_commit_employee_order"/, "endpoint must call the atomic order SQL RPC");
assert.match(orderBlock, /payload: safeEmployeePayload/, "endpoint must return the authoritative updated PAD payload");

const commitStart = cloud.indexOf("async function commitEmployeeOrder(");
assert.ok(commitStart >= 0, "atomic order client helper must exist");
const commitEnd = cloud.indexOf("\n  async function ", commitStart + 10);
const commitBlock = cloud.slice(commitStart, commitEnd > commitStart ? commitEnd : commitStart + 2000);
assert.match(commitBlock, /invokeEmployeeSync\("commit-order"/, "client helper must call authenticated order endpoint");
assert.match(commitBlock, /result\.ok!==true\|\|!result\.result\?\.ok\|\|!result\.payload/, "client helper must reject unconfirmed transactions");
assert.match(cloud, /commitEmployeeOrder,/, "atomic order helper must be exposed by AtlasCloud");

assert.match(employee, /let deductionError=""/ , "invalid recipe or bottle deductions must abort the complete send");
assert.match(employee, /if\(deductionError\)\{alert\(deductionError\);return;\}/, "invalid deduction preflight must stop before any stock or order mutation");

console.log("PASS: atomic employee order endpoint authorization and client contract checks");


const dismissStart = employee.indexOf("async function dismissEmptyEmployeeTable(");
const dismissEnd = employee.indexOf("\nasync function closeEmployeeTable(", dismissStart);
assert.ok(dismissStart >= 0 && dismissEnd > dismissStart, "table cancellation handler must exist");
const dismissBlock = employee.slice(dismissStart, dismissEnd);
assert.ok(dismissBlock.includes("addLineStockReturns(line);"), "draft recipe ingredients or base stock must be restored exactly once");
assert.ok(dismissBlock.includes("addLineStockReturns(item,true);"), "sent-order recipe ingredients and base stock must both be restored");
assert.ok(dismissBlock.includes('if(line.type==="menu"){\n      // Versioned menu drafts have not deducted stock yet; only legacy\n      // lines with a recorded deduction may contribute a local return.\n      if(line.stockDeducted===true)addMenuSelectionReturns(line.menuSelections);'), "only menu drafts with recorded stock deductions may return stock on dismissal");
assert.ok(dismissBlock.includes("if(item.menuParent===true)return;"), "menu parent ticket must not create a fake stock return");
const waitingStart = employee.indexOf("function openEmployeeWaitingQuantity(");
const waitingEnd = employee.indexOf("\nfunction setEmployeeDraftWaiting(", waitingStart);
assert.ok(waitingStart >= 0 && waitingEnd > waitingStart, "waiting quantity handler must exist");
const waitingBlock = employee.slice(waitingStart, waitingEnd);
assert.ok(waitingBlock.includes("if(line.stockDeducted===true)"), "new waiting drafts must defer stock deduction to the atomic order commit");
assert.ok(waitingBlock.includes("waitingLine.stockDeducted=line.stockDeducted===true"), "waiting items must not be marked locally deducted when their stock is still pending atomic commit");
assert.ok(waitingBlock.includes("waitingLine.optionStockDeductedQuantity=waitingTrackedOptionQuantity+(line.stockDeducted===true?untracked:0)"), "new waiting lines must not claim option stock deductions that have not happened");
const removeStart = employee.indexOf("function removeEmployeeOrderLine(");
const removeEnd = employee.indexOf("\nfunction getEmployeeOrderStations(", removeStart);
const removeBlock = employee.slice(removeStart, removeEnd);
assert.ok(removeBlock.includes("returnBase=line.baseStockDeducted===true||!(savedRecipeDeductions&&savedRecipeDeductions.length)"), "removing legacy waiting recipe lines must not return undeducted base stock");
console.log("PASS: table cancellation, waiting-line and menu stock returns are aligned");

const menuStart = employee.indexOf("function openEmployeeMenuSelection(");
const menuEnd = employee.indexOf("\nfunction removeEmployeeMenuLine(", menuStart);
assert.ok(menuStart >= 0 && menuEnd > menuStart, "menu composition handler must exist");
const menuBlock = employee.slice(menuStart, menuEnd);
assert.ok(menuBlock.includes("item.recipeStockDeductions=recipeNeeds?Array.from(recipeNeeds"), "menu selections must persist recipe ingredient deductions");
assert.ok(employee.includes("recipeStockDeductions:clone(selection.recipeStockDeductions||[])"), "sent menu child tickets must carry recipe deductions for cancellation");
const menuRemoveStart = employee.indexOf("function removeEmployeeMenuLine(");
const menuRemoveEnd = employee.indexOf("\nfunction openPaymentAssignmentPicker(", menuRemoveStart);
const menuRemoveBlock = employee.slice(menuRemoveStart, menuRemoveEnd);
assert.ok(menuRemoveBlock.includes("selection.recipeStockDeductions||[]"), "removing a menu from the draft must restore recipe ingredients");
console.log("PASS: menu recipe ingredients are deducted, persisted and restored");

const sendAtomicStart = employee.indexOf("async function sendEmployeeOrderAtomic(");
assert.ok(sendAtomicStart >= 0, "employee order sender must use the atomic path");
assert.match(employee, /const employeeOrderCommitLocks=new Set\(\)/, "rapid repeated sends must be serialized per table");
assert.match(employee, /if\(session\.pendingOrderCommit\)/, "an uncertain prior send must be retried from its persisted request");
assert.match(employee, /pending\.movements,\{skipFlush:true\}\)/, "retry must not overwrite an already committed cloud state with its stale local pending envelope");
assert.match(cloud, /options\.skipFlush!==true/, "cloud helper must support retry without flushing stale pending state");
assert.match(employee, /session\.pendingOrderCommit=\{order:clone\(order\),remainingItems:clone\(remainingDraft\),movements:clone\(movements\)\}/, "the exact order, remainder and stock movements must be persisted before commit");
assert.match(employee, /commitEmployeeOrder\(ownerInviteId,session\.id,order,remainingDraft,movements\)/, "the live PAD send path must call the atomic order RPC");
assert.doesNotMatch(employee.slice(sendAtomicStart, employee.indexOf("async function editEmployeeTable(", sendAtomicStart)), /session\.sentOrders\.push\(clone\(order\)\)/, "the PAD must not locally append an order before the cloud transaction confirms it");
assert.match(cloud, /emit\(payload,\{revision,source:"atomic-order"\}\)/, "atomic commit must publish the authoritative cloud payload to PAD state listeners");
console.log("PASS: PAD atomic order retries and double-submit protection");

assert.match(employee, /function canMutateEmployeeDraft\(session\)\{if\(session\?\.pendingOrderCommit\)/, "draft mutations must be blocked while a prior atomic order commit is unresolved");
assert.match(employee, /function addProductToEmployeeOrder[\s\S]*?canMutateEmployeeDraft\(session\)/, "adding products must not mutate a draft with an unresolved commit");
assert.match(employee, /function removeEmployeeOrderLine[\s\S]*?canMutateEmployeeDraft\(session\)/, "removing products must not mutate a draft with an unresolved commit");
assert.match(employee, /function removeEmployeeMenuLine[\s\S]*?canMutateEmployeeDraft\(session\)/, "removing menu drafts must not mutate a draft with an unresolved commit");
assert.match(employee, /function adjustEmployeeOrderLine[\s\S]*?canMutateEmployeeDraft\(session\)/, "quantity adjustments must not mutate a draft with an unresolved commit");
assert.match(employee, /function openEmployeeWaitingQuantity[\s\S]*?canMutateEmployeeDraft\(session\)/, "waiting quantity changes must not mutate a draft with an unresolved commit");
assert.match(employee, /function setEmployeeDraftWaiting[\s\S]*?canMutateEmployeeDraft\(session\)/, "dispatch status changes must not mutate a draft with an unresolved commit");
assert.match(employee, /const session=getCurrentEmployeeSession\(\);if\(!session\)\{showToast\("Aucune table active\."\);return;\}if\(!canMutateEmployeeDraft\(session\)\)return;/, "menu confirmation must re-check the pending commit before mutating the draft");
console.log("PASS: unresolved atomic order commits freeze all employee draft mutations");


const atomicDismissStart = employee.indexOf("async function dismissEmptyEmployeeTable(");
const atomicDismissEnd = employee.indexOf("async function closeEmployeeTable(", atomicDismissStart);
assert.ok(atomicDismissStart >= 0 && atomicDismissEnd > atomicDismissStart, "employee table dismissal handler must exist");
const atomicDismissBlock = employee.slice(atomicDismissStart, atomicDismissEnd);
assert.match(atomicDismissBlock, /await window\.AtlasCloud\.dismissEmployeeTable\(ownerInviteId,session\.id,movements\)/, "employee PAD table dismissal must use the atomic cloud transaction");
assert.match(atomicDismissBlock, /movementId:"dismiss-"/, "dismissal stock returns must use stable idempotency keys");
assert.match(atomicDismissBlock, /const addBaseStockReturn=\(productId,quantity\)=>\{[\s\S]*?getEmployeeStockRequirement\(source,Number\(quantity\)\|\|0\)/, "dismissal must restore linked bottle/keg quantities rather than blindly adding one catalogue item");
assert.match(atomicDismissBlock, /addLineStockReturns\(\{\.\.\.selection,quantity:1\}\)/, "menu selections must restore exact linked base-stock deductions when recorded and retain legacy fallback");
assert.match(edge, /action === "dismiss-table"/, "signed PAD edge endpoint must expose atomic dismissal");
assert.match(edge, /atlas_dismiss_employee_table/, "edge endpoint must call the atomic SQL RPC");
assert.match(cloud, /invokeEmployeeSync\("dismiss-table"/, "cloud helper must invoke the signed atomic dismissal endpoint");
console.log("PASS: atomic employee table dismissal, stock restoration and idempotent retry");

assert.match(dismissalSql, /menuStockLedgerVersion\'\)::integer,0\)<>1/, "server dismissal must allow versioned menu drafts that have not deducted stock");
assert.match(dismissalSql, /coalesce\(\(draft->>'stockDeducted'\)::boolean,false\)/, "server dismissal must still reject locally deducted drafts without a ledger proof");
console.log("PASS: versioned undeducted menu drafts can be dismissed without fake stock returns");




const closeStart = employee.indexOf("async function closeEmployeeTable(");
const closeEnd = employee.indexOf("\nwindow.addEventListener(\"pagehide\"", closeStart);
assert.ok(closeStart >= 0 && closeEnd > closeStart, "table close handler must exist");
const closeBlock = employee.slice(closeStart, closeEnd);
assert.match(closeBlock, /await window\.AtlasCloud\.flush\(\)/, "table close must wait for the latest cloud state");
assert.match(closeBlock, /session\.pendingOrderCommit/, "table close must refuse while an order commit is unresolved");
assert.match(closeBlock, /const saved=await window\.AtlasCloud\.flush\(\)/, "table close must await the final cloud write before reporting success");
console.log("PASS: table close cloud preflight, pending-order protection and final write confirmation");

const adjustStart = employee.indexOf("function adjustEmployeeOrderLine(");
const adjustEnd = employee.indexOf("\n\nfunction openMenuProductCustomization(", adjustStart);
assert.ok(adjustStart >= 0 && adjustEnd > adjustStart, "draft quantity adjustment handler must exist");
const adjustBlock = employee.slice(adjustStart, adjustEnd);
assert.match(adjustBlock, /getEmployeeStockRequirement\(product,1\)/, "quantity adjustments must respect bottle and keg stock links");
assert.match(adjustBlock, /getEmployeeRecipeNeeds\(product,1\)/, "quantity adjustments must account for recipe ingredients");
assert.match(adjustBlock, /line\.recipeStockDeductions=Array\.from\(totals/, "recipe deductions must be persisted for later safe returns");
assert.match(adjustBlock, /line\.stockDeducted===true/, "decreasing a line must not restore stock that was never deducted");
console.log("PASS: draft quantity changes respect linked stock, recipe deductions and deduction state");

const removeOrderStart = employee.indexOf("function removeEmployeeOrderLine(");
const removeOrderEnd = employee.indexOf("\nfunction getEmployeeOrderStations(", removeOrderStart);
assert.ok(removeOrderStart >= 0 && removeOrderEnd > removeOrderStart, "employee order removal handler must exist");
const removeOrderBlock = employee.slice(removeOrderStart, removeOrderEnd);
assert.match(removeOrderBlock, /if\(line\.stockDeducted===true\)\(line\.menuSelections\|\|\[\]\)\.forEach/, "removing a menu from the order list must only return stock when its deduction was recorded");

const removeMenuStart = employee.indexOf("function removeEmployeeMenuLine(");
const removeMenuEnd = employee.indexOf("\n\nfunction openPaymentAssignmentPicker(", removeMenuStart);
assert.ok(removeMenuStart >= 0 && removeMenuEnd > removeMenuStart, "menu removal handler must exist");
const removeMenuBlock = employee.slice(removeMenuStart, removeMenuEnd);
assert.match(removeMenuBlock, /if\(line\.stockDeducted===true\)\(line\.menuSelections\|\|\[\]\)\.forEach/, "dedicated menu removal must not create stock from an untracked deduction");
console.log("PASS: menu removal only restores stock when the menu line records a prior deduction");

const menuAddStart = employee.indexOf("function openEmployeeMenuSelection(");
const menuAddEnd = employee.indexOf("\nfunction removeEmployeeMenuLine(", menuAddStart);
assert.ok(menuAddStart >= 0 && menuAddEnd > menuAddStart, "menu selection handler must exist");
const menuAddBlock = employee.slice(menuAddStart, menuAddEnd);
assert.match(menuAddBlock, /getEmployeeStockRequirement\(product,1\)/, "menu selection must use linked bottle/keg stock requirements");
assert.match(menuAddBlock, /item\.baseStockDeductions=baseRequirement\.quantity>0/, "menu selections must persist exact base stock deductions");
assert.match(menuAddBlock, /item\.baseStockDeductions\.forEach/, "menu stock availability and deduction must use linked base stock");

const linkedMenuReturnBlock = employee.slice(menuAddEnd, employee.indexOf("\n\nfunction openPaymentAssignmentPicker(", menuAddEnd));
assert.match(linkedMenuReturnBlock, /selection\.baseStockDeductions\|\|\[\]/, "menu removal must restore the exact linked base stock quantity");
assert.doesNotMatch(linkedMenuReturnBlock, /product\.quantity=Number\(\(\(Number\(product\.quantity\)\|\|0\)\+1\)/, "menu removal must not blindly add one unit to the catalogue product");
console.log("PASS: menu selection and removal preserve linked base-stock quantities");

const waitingRecipeStart = employee.indexOf("function openEmployeeWaitingQuantity(");
const waitingRecipeEnd = employee.indexOf("\nfunction setEmployeeDraftWaiting(", waitingRecipeStart);
assert.ok(waitingRecipeStart >= 0 && waitingRecipeEnd > waitingRecipeStart, "waiting quantity handler must exist");
const waitingRecipeBlock = employee.slice(waitingRecipeStart, waitingRecipeEnd);
assert.match(waitingRecipeBlock, /const hasRecipe=Array\.isArray\(source\?\.recipeIngredients\)/, "waiting quantity must distinguish recipe products from direct-stock products");
assert.match(waitingRecipeBlock, /if\(line\.stockDeducted===true\)/, "new waiting recipe lines must defer stock deduction to the atomic order commit");
assert.match(waitingRecipeBlock, /waitingLine\.baseStockDeducted=waitingBaseStockDeducted/, "waiting lines must persist whether base stock was actually deducted");
assert.match(waitingRecipeBlock, /line\.baseStockDeducted=waitingBaseStockDeducted/, "fully waiting lines must persist accurate base-stock deduction state");
console.log("PASS: waiting recipe quantities do not double-deduct base stock");

const recipeSendStart = employee.indexOf("async function sendEmployeeOrderAtomic(");
const recipeSendEnd = employee.indexOf("\nasync function editEmployeeTable(", recipeSendStart);
assert.ok(recipeSendStart >= 0 && recipeSendEnd > recipeSendStart, "atomic order send handler must exist");
const recipeSendBlock = employee.slice(recipeSendStart, recipeSendEnd);
assert.match(recipeSendBlock, /if\(!hasRecipe&&req\.quantity>0\)/, "atomic order send must not deduct a recipe catalogue product in addition to its ingredients");
assert.match(recipeSendBlock, /baseStockDeducted:line\.baseStockDeducted===true/, "sent tickets must persist whether base stock was actually deducted");
const recipeReturnBlock = employee.slice(employee.indexOf("const addLineStockReturns="), employee.indexOf("const addMenuSelectionReturns=", employee.indexOf("const addLineStockReturns=")));
assert.match(recipeReturnBlock, /line\?\.baseStockDeducted===true\|\|\(!recipeDeductions\.length&&typeof line\?\.baseStockDeducted!=="boolean"\)/, "table cancellation must not restore undeducted recipe base stock");
console.log("PASS: atomic order send and table cancellation preserve recipe-only stock movements");

const orderSourceIndex = recipeSendBlock.indexOf("const source=employeeState.stockProducts.find(item=>String(item.id)===id),hasRecipe=");
const orderAggregationIndex = recipeSendBlock.indexOf("const current=orderLines.get(key)||");
assert.ok(orderSourceIndex >= 0 && orderAggregationIndex > orderSourceIndex, "recipe metadata must be initialized before order-line aggregation reads it");
console.log("PASS: recipe metadata is initialized before aggregation");

const waitingStartForFocus = employee.indexOf("function openEmployeeWaitingQuantity(");
const waitingEndForFocus = employee.indexOf("\nfunction setEmployeeDraftWaiting(", waitingStartForFocus);
const waitingFocusBlock = employee.slice(waitingStartForFocus, waitingEndForFocus);
assert.match(waitingFocusBlock, /stepper\.element\.querySelector\("button"\)\?\.focus\(\)/, "waiting quantity modal must focus its own stepper control");
assert.doesNotMatch(waitingFocusBlock, /input\.focus\(\)|input\.select\(\)/, "waiting quantity modal must not reference an undefined input");
console.log("PASS: waiting quantity modal focuses an existing control");

assert.match(waitingBlock, /waitingTrackedOptionQuantity=Math\.min\(qty,tracked\)/, "waiting split must allocate only the already deducted option quantity to the waiting portion");
assert.match(waitingBlock, /line\.optionStockDeductedQuantity=Math\.max\(0,tracked-waitingTrackedOptionQuantity\)/, "waiting split must leave the remaining option deduction count on the remaining draft");
assert.match(waitingBlock, /const remainingNeeds=getEmployeeRecipeNeeds\(source,remaining\)/, "waiting split must partition recipe deductions between waiting and remaining quantities");
assert.match(waitingBlock, /line\.recipeStockDeductions=remainingNeeds\?Array\.from\(remainingNeeds/, "remaining draft must retain only its own recipe ingredient deductions");
console.log("PASS: partial waiting splits partition previously deducted recipe and option stock");

assert.match(waitingBlock, /if\(line\.stockDeducted===true\)[\s\S]*?deltas\.forEach/, "only legacy lines with an existing local deduction may adjust stock during a waiting split");
assert.doesNotMatch(waitingBlock, /if\(line\.stockDeducted!==true\)\{[\s\S]*?stock\.quantity=Number\(\(\(Number\(stock\.quantity\)\|\|0\)-amount\)/, "new waiting drafts must not deduct stock locally before atomic send");
console.log("PASS: waiting drafts preserve the atomic stock ledger contract");


assert.match(dismissBlock, /baseDeductions=Array\.isArray\(line\?\.baseStockDeductions\)/, "menu and ticket returns must prefer exact linked base-stock deductions");
assert.match(dismissBlock, /addLineStockReturns\(\{\.\.\.selection,quantity:1\}\)/, "draft menu cancellation must restore the exact linked base stock recorded by each selection");
assert.match(employee, /baseStockDeductions:clone\(selection\.baseStockDeductions\|\|\[\]\),recipeStockDeductions:/, "sent menu child tickets must retain linked base-stock deductions for later cancellation");
console.log("PASS: menu draft and sent-ticket cancellation restore linked base stock exactly");

const adminCloseStart = admin.indexOf("async function closeTable(");
const adminCloseEnd = admin.indexOf("\nfunction reservationForCurrentService(", adminCloseStart);
assert.ok(adminCloseStart >= 0 && adminCloseEnd > adminCloseStart, "Admin integrated table close handler must exist");
const adminCloseBlock = admin.slice(adminCloseStart, adminCloseEnd);
assert.match(adminCloseBlock, /await cloud\.flush\(\)/, "Admin integrated close must wait for pending cloud writes before changing the table");
assert.match(adminCloseBlock, /if\(!cloudReady\|\|typeof cloud\?\.flush!=="function"\)/, "Admin integrated close must block when cloud sync is unavailable");
assert.match(adminCloseBlock, /if\(!await cloud\.flush\(\)\)/, "Admin integrated close must require cloud confirmation after writing");
assert.match(adminCloseBlock, /cloud\.queueSave\(restored\)/, "unconfirmed Admin close must queue a compensating restore of the prior table snapshot");
assert.match(adminCloseBlock, /alert\(rollbackConfirmed/, "Admin close must distinguish confirmed rollback from uncertain synchronization");
console.log("PASS: Admin integrated table close waits for cloud confirmation and compensates an unconfirmed close");

const menuDraftStart = employee.indexOf("function openEmployeeMenuSelection(");
const menuDraftEnd = employee.indexOf("\nfunction removeEmployeeMenuLine(", menuDraftStart);
assert.ok(menuDraftStart >= 0 && menuDraftEnd > menuDraftStart, "menu draft selection flow must exist");
const menuDraftBlock = employee.slice(menuDraftStart, menuDraftEnd);
assert.match(menuDraftBlock, /menuStockLedgerVersion:1/, "new menu drafts must carry the atomic stock ledger version");
assert.match(menuDraftBlock, /stockDeducted:false/, "new menu drafts must not deduct stock before atomic send");
assert.doesNotMatch(menuDraftBlock, /deductions\.forEach\(\(qty,id\)=>\{const product=employeeState\.stockProducts\.find\(item=>String\(item\.id\)===id\);product\.quantity=/, "menu selection must not mutate stock locally");

const menuCommitStart = employee.indexOf("// Menu selections are now deducted in the same atomic transaction");
const menuCommitEnd = employee.indexOf("const productsToDeduct=[];", menuCommitStart);
assert.ok(menuCommitStart >= 0 && menuCommitEnd > menuCommitStart, "menu atomic deduction block must exist");
const menuCommitBlock = employee.slice(menuCommitStart, menuCommitEnd);
assert.match(menuCommitBlock, /line\.menuStockLedgerVersion!==1/, "legacy menu drafts must be blocked from unsafe ledger replay");
assert.match(menuCommitBlock, /selection\.baseStockDeductions/, "atomic menu send must include exact base stock deductions");
assert.match(menuCommitBlock, /selection\.recipeStockDeductions/, "atomic menu send must include recipe ingredient deductions");
assert.match(menuCommitBlock, /pendingDeductions\.set\(stockId/, "menu deductions must join the atomic stock movement batch");
console.log("PASS: new menu drafts defer stock deduction to the atomic order ledger");

assert.match(employee, /stockDeductions:clone\(line\.stockDeductions\|\|\[\]\)/, "employee order lines must carry exact stock deductions");
assert.match(employee, /stockDeductions:\[\.\.\.\(selection\.baseStockDeductions/, "menu child lines must carry their stock deductions");
assert.match(atomicOrderSql, /Stock movements do not match order line deductions/, "server must reject movement totals not declared by order lines");
assert.match(atomicOrderSql, /movement#>>'\{metadata,orderId\}' is distinct from v_order_id/, "server must bind stock movement metadata to the committed order");
assert.match(employee, /metadata:\{orderId:order\.id,lineId,productName:/, "PAD ledger movements must retain the exact sent ticket line id");
assert.match(atomicOrderSql, /v_expected_line_movements/, "server must compute expected stock deductions per ticket line");
assert.match(atomicOrderSql, /v_submitted_line_movements is distinct from v_expected_line_movements/, "server must reject line-level stock movement mismatches");
assert.match(atomicOrderSql, /Order line identifiers must be present and unique/, "server must require unique stable line identifiers for stock-bearing orders");

console.log("PASS: employee order stock movements are bound to ticket line deductions");

assert.ok(employee.includes('dispatchItems.some(line=>line.type!=="menu"&&(line.stockDeducted===true||Number(line.optionStockDeductedQuantity)>0))'), "legacy locally deducted drafts must not bypass the server stock ledger");

assert.match(employee, /\.map\(entry=>\(\{productId:String\(entry\.stockProductId\|\|entry\.productId\)/, "menu deduction entries must be normalized to the server ledger productId field");

assert.match(employee, /if\(line\.type==="menu"\)\{if\(line\.stockDeducted!==true\)/, "menu draft deductions must be reserved in the PAD stock availability preview");

assert.match(employee, /if\(line\.stockDeducted!==true&&trackedOptionQuantity===0\)/, "new draft quantity changes must defer stock deduction until atomic send");
assert.match(employee, /delta=trackedOptionQuantity>0\?\(newPerUnit-oldPerUnit\)\*applyQuantity:0/, "editing options on new drafts must not deduct option stock locally");
assert.match(employee, /recipeNeeds=getEmployeeRecipeNeeds\(lineProduct,Number\(line\.quantity\)\|\|0\)/, "stock preview must reserve recipe ingredients used by draft lines");

assert.doesNotMatch(edge, /action === "stock-movements"/, "signed employee sessions must not expose a generic arbitrary stock movement endpoint");
assert.doesNotMatch(cloud, /applyEmployeeStockMovements/, "unused generic employee stock movement client API must remain removed");

assert.match(atomicOrderSql, /Order stock deduction is unrelated to its product line/, "server must ensure each deduction belongs to the order line product, recipe, base source or option");
assert.match(employee, /baseStockDeductions:\(Array\.isArray\(product\.recipeIngredients\)/, "standard order lines must serialize their exact base stock source");

assert.match(atomicOrderSql, /recipeIngredients/, "server must validate recipe stock sources against restaurant product configuration");
assert.match(atomicOrderSql, /optionGroups/, "server must validate option stock sources against configured options");

assert.match(edge, /body\.mode === undefined \|\| body\.mode === "save"/, "shared table save endpoint must not accept direct close or dismissal modes");
assert.match(edge, /clôtures et annulations doivent utiliser leur parcours atomique dédié/, "table close and dismissal must use their dedicated atomic server routes");

const legacyDraftGuardStart = employee.indexOf("function canMutateEmployeeDraftLine(");
const legacyDraftGuardEnd = employee.indexOf("\nconst employeeOrderCommitLocks", legacyDraftGuardStart);
assert.ok(legacyDraftGuardStart >= 0 && legacyDraftGuardEnd > legacyDraftGuardStart, "legacy draft stock guard must exist");
const legacyDraftGuard = employee.slice(legacyDraftGuardStart, legacyDraftGuardEnd);
assert.match(legacyDraftGuard, /stockDeducted===true/, "legacy base and recipe stock deductions must be detected");
assert.match(legacyDraftGuard, /optionStockDeductedQuantity/, "legacy option stock deductions must be detected");
assert.match(employee, /!canMutateEmployeeDraftLine\(line\)/, "quantity edits and removals must reject legacy locally-deducted draft lines");
assert.match(employee, /existing&&!canMutateEmployeeDraftLine\(existing\)/, "option editing must reject a legacy locally-deducted draft line");
assert.match(employee, /entries\.some\(\(\[index\]\)=>!canMutateEmployeeDraftLine\(session\.items\[Number\(index\)\]\)\)/, "bulk waiting must reject selected legacy locally-deducted draft lines before changing them");
console.log("PASS: legacy draft stock mutations are blocked until the line is safely re-added");

assert.match(atomicOrderSql, /stockSourceBottleProductId/, "server must verify linked bottle stock source requirements");
assert.match(atomicOrderSql, /stockSourceKegProductId/, "server must verify linked keg stock source requirements");
assert.match(atomicOrderSql, /Order line under-reports linked bottle or keg stock deduction/, "server must reject linked bottle or keg orders that under-report their container stock");
console.log("PASS: linked bottle and keg stock deductions are recomputed server-side");

assert.match(atomicOrderSql, /Order product price does not match the catalog/, "server must reject PAD product prices that differ from the saved catalog");
assert.match(atomicOrderSql, /Order option price does not match the catalog/, "server must reject PAD option prices that differ from configured option prices");
assert.match(atomicOrderSql, /Order menu total does not match its catalog composition/, "server must validate the menu base price and submitted menu total");
console.log("PASS: PAD order and option prices are checked against the server catalog");

assert.match(atomicOrderSql, /Order menu selection is not allowed by the catalog step/, "server must reject menu choices that are not configured in the saved menu step");
assert.match(atomicOrderSql, /Order menu supplement does not match the catalog/, "server must recompute menu choice supplements from saved menu configuration");
assert.match(atomicOrderSql, /Order menu total does not match its catalog composition/, "server must reconcile menu total against validated base price and selected supplements");
console.log("PASS: menu composition and supplements are validated against the server catalog");

assert.match(atomicOrderSql, /Order menu selection count violates catalog step limits/, "server must enforce required and maximum menu step selection counts");
assert.match(atomicOrderSql, /Order menu child does not match a selected menu composition/, "server must reject menu child rows not linked to a selected menu composition");
assert.match(atomicOrderSql, /parent->>\x27menuInstanceId\x27=child->>\x27menuInstanceId\x27/, "server must bind menu child rows to the exact menu instance when identifiers are present");
assert.match(atomicOrderSql, /parent->>\x27lineId\x27=child->>\x27menuParentLineId\x27/, "server must verify the exact parent line id when a child carries one");
console.log("PASS: menu step limits and parent-child linkage are validated");


const adminCloseAuditStart = admin.indexOf("async function closeTable(id){");
const adminCloseAuditEnd = admin.indexOf("\nfunction reservationForCurrentService", adminCloseAuditStart);
assert.ok(adminCloseAuditStart >= 0 && adminCloseAuditEnd > adminCloseAuditStart, "admin table close handler must exist");
const adminCloseAuditBlock = admin.slice(adminCloseAuditStart, adminCloseAuditEnd);
assert.match(adminCloseAuditBlock, /if\(!await cloud\.flush\(\)\)/, "admin must confirm the latest cloud state before closing a table");
assert.match(adminCloseAuditBlock, /if\(t\.dueCents>0\)/, "admin must reject table closure while any amount remains due");
assert.match(adminCloseAuditBlock, /entry\.activeTables=\(entry\.activeTables\|\|\[\]\)\.filter/, "admin closure must remove the table from active sessions");
assert.match(adminCloseAuditBlock, /entry\.completedOrders\.unshift/, "admin closure must preserve the completed table in history");
assert.match(adminCloseAuditBlock, /if\(previousRaw!==null\)/, "an unconfirmed admin close must restore the previous local snapshot");
assert.match(adminCloseAuditBlock, /rollbackConfirmed/, "admin close rollback must report uncertain cloud state rather than claim success");
console.log("PASS: admin table closure requires payment completion and handles uncertain cloud commits");

const employeeCloseAuditStart = employee.indexOf("async function closeEmployeeTable(sessionId){");
const employeeCloseAuditEnd = employee.indexOf("\nwindow.addEventListener(\"pagehide\"", employeeCloseAuditStart);
assert.ok(employeeCloseAuditStart >= 0 && employeeCloseAuditEnd > employeeCloseAuditStart, "employee table close handler must exist");
const employeeCloseAuditBlock = employee.slice(employeeCloseAuditStart, employeeCloseAuditEnd);
assert.match(employeeCloseAuditBlock, /if\(!synced\)/, "employee closure must stop when the cloud preflight is not confirmed");
assert.match(employeeCloseAuditBlock, /if\(session\.pendingOrderCommit\)/, "employee closure must not race an unresolved atomic order commit");
assert.match(employeeCloseAuditBlock, /if\(paymentTotals\.dueCents>0\)/, "employee closure must reject unpaid tables");
assert.match(employeeCloseAuditBlock, /sharedTableMode:"close"/, "shared employee closure must use the dedicated server-side close mutation");
assert.match(employeeCloseAuditBlock, /if\(!committed\)return/, "shared employee closure must not report success before server confirmation");
assert.match(employeeCloseAuditBlock, /employeeState\.completedOrders\.unshift/, "owner employee closure must archive the completed table");
assert.match(employeeCloseAuditBlock, /if\(!saved\)/, "owner employee closure must not report success after an unconfirmed save");
console.log("PASS: employee table closure protects pending orders, unpaid balances and server confirmation");

assert.match(serviceOrderBlock, /\.\.\.existingOrder,[\s\S]{0,180}stationStatus/, "merging a stale ticket must preserve existing server-owned order fields, including cancellation state");
assert.match(serviceOrderBlock, /if \(seen\.has\(id\)\)[\s\S]*?continue;/, "a stale PAD snapshot must not recreate or overwrite an existing ticket record");
console.log("PASS: stale service-order snapshots cannot overwrite existing cancellation fields");


const adminCancelStart = admin.indexOf("function openAdminSentItemCancellation(");
const adminCancelEnd = admin.indexOf("\nfunction renderAdminSentOrders(", adminCancelStart);
assert.ok(adminCancelStart >= 0 && adminCancelEnd > adminCancelStart, "Admin sent-item cancellation handler must exist");
const adminCancelBlock = admin.slice(adminCancelStart, adminCancelEnd);
assert.match(adminCancelBlock, /const fresh=current\(\)/, "Admin cancellation must re-read the latest table state at confirmation time");
assert.match(adminCancelBlock, /freshOriginalQuantity[\s\S]{0,250}freshCancelledQuantity[\s\S]{0,250}freshAvailableQuantity/, "Admin cancellation must recompute remaining cancellable quantity from original and already-cancelled quantities");
assert.doesNotMatch(adminCancelBlock, /\\\\n\\s+const freshOriginalQuantity/, "Admin cancellation handler must use real source line breaks rather than escaped newline text");
assert.match(adminCancelBlock, /qty>freshAvailableQuantity/, "a stale second cancellation dialog must not cancel an already-cancelled quantity again");
assert.match(adminCancelBlock, /const paidQuantity=paymentData\(freshSession\)\.transactions\.filter\(transaction=>!transaction\.voidedAt\)/, "Admin cancellation must inspect active payment allocations before reducing a sent line");
assert.match(adminCancelBlock, /String\(allocation\.orderId\)===String\(freshOrder\.id\)&&Number\(allocation\.lineIndex\)===freshLineIndex/, "payment allocations must be matched to the exact sent order line");
assert.match(adminCancelBlock, /if\(paidQuantity>quantityAfterCancellation\)\{abortCancellation\(/, "cancellation must not reduce a line below the quantity already paid");
assert.match(adminCancelBlock, /if\(!Number\.isInteger\(qty\)\|\|qty<1\|\|qty>freshAvailableQuantity\)/, "Admin cancellation must reject fractional, zero and excessive quantities after re-reading");
assert.match(adminCancelBlock, /stockDeltas=new Map/, "Admin cancellation stock returns must be accumulated before changing inventory");
assert.match(adminCancelBlock, /if\(!stock\)\{abortCancellation\(/, "Admin cancellation must abort all stock restoration and unlock the dialog if a linked component is missing");
assert.match(adminCancelBlock, /Number\.isFinite\(amount\)\|\|amount<0/, "Admin cancellation must reject malformed recipe deduction quantities before restoring stock");
assert.match(adminCancelBlock, /Number\.isFinite\(perUnit\)\|\|perUnit<0/, "Admin cancellation must reject malformed option component quantities before restoring stock");
assert.match(adminCancelBlock, /addStock\(option\.stockProductId,perUnit\*Math\.min\(qty,tracked\)\)/, "Admin cancellation must restore each tracked option component per cancelled unit without dividing by the remaining line quantity");
assert.match(adminCancelBlock, /if\(!Number\.isFinite\(amount\)\|\|amount<0(?:\|\|[^)]*)?\)/, "Admin cancellation must validate every accumulated stock return before changing inventory");
assert.match(adminCancelBlock, /!Number\.isFinite\(currentQuantity\)\|\|currentQuantity<0/, "Admin cancellation must reject an invalid current stock balance before applying any return");
assert.match(adminCancelBlock, /Number\(stock\.quantity\)\+amount/, "Admin cancellation must apply validated returns without silently coercing invalid stock balances to zero");
assert.match(adminCancelBlock, /for\(const \[stockId,amount\] of stockDeltas\)[\s\S]*?for\(const \[stockId,amount\] of stockDeltas\)/, "Admin cancellation must validate the complete stock return set before applying any quantity changes");
assert.match(adminCancelBlock, /freshLine\.cancellationHistory\.push/, "Admin cancellation must retain an item-level audit event");
assert.match(adminCancelBlock, /if\(freshLine\.menuParent\)[\s\S]*?addStock\(selectedProduct\.id,qty\)/, "menu cancellation must return only the exact selected catalog product deducted when the menu was added");
assert.match(adminCancelBlock, /selection\.options[\s\S]*?option\.stockQuantity/, "restoring a cancelled menu must include stock-linked selected options");
assert.match(adminCancelBlock, /if\(!selectedProduct\)[\s\S]*?Annulation interrompue sans modifier les stocks/, "menu cancellation must stop when a selected component is missing");
assert.doesNotMatch(adminCancelBlock, /getAdminRecipeNeeds\(selectedProduct,qty,p\)/, "menu cancellation must not restore recipe ingredients that menu creation did not deduct");
assert.doesNotMatch(adminCancelBlock, /getAdminStockRequirement\(selectedProduct,qty,p\)/, "menu cancellation must not restore linked keg or bottle stock that menu creation did not deduct");
assert.ok(adminCancelBlock.indexOf("if(!selectedProduct)") < adminCancelBlock.indexOf("for(const [stockId,amount] of stockDeltas){const stock="), "all menu component references must be checked before stock balances are changed");
assert.ok(adminCancelBlock.indexOf("for(const [stockId,amount] of stockDeltas){const stock=") < adminCancelBlock.indexOf("stock.quantity=Number((Number(stock.quantity)+amount).toFixed(3))"), "all stock return balances must be preflighted before any inventory quantity is updated");
assert.match(admin, /items:orderItems\.map\(\(item,index\)=>\(\{\.\.\.item,lineId:String\(item\.lineId\|\|orderId\+"-line-"\+\(index\+1\)\)\}\)\)/, "Admin tickets must persist stable identifiers for each sent item");
assert.match(adminCancelBlock, /matchingLines\.length===1\?matchingLines\[0\]:null/, "Admin cancellation must resolve a stable line ID uniquely before mutating an item");
assert.match(adminCancelBlock, /freshMatches\.length===1\?freshMatches\[0\]:null/, "Admin cancellation must re-resolve the same stable line ID against the latest state");
assert.match(admin, /openAdminSentItemCancellation\(s\.id,order\.id,itemIndex,String\(item\.lineId\|\|""\)\)/, "Admin cancellation buttons must pass the stable sent line identifier");
assert.match(employee, /items:orderItems\.map\(\(item,index\)=>\(\{\.\.\.item,lineId:String\(item\.lineId\|\|orderId\+"-line-"\+\(index\+1\)\)\}\)\)/, "PAD tickets must persist stable identifiers for each sent item");
assert.match(admin, /menuInstanceId:String\(line\.menuInstanceId\|\|""\)/, "Admin menu parent and child ticket lines must share a stable menu instance identifier");
assert.match(admin, /item\.menuChild&&item\.menuInstanceId[\s\S]*?item\.menuParentLineId=parentLineId/, "Admin menu child ticket lines must reference their parent line when present");
assert.match(employee, /menuInstanceId:String\(line\.menuInstanceId\|\|""\)/, "PAD menu parent and child ticket lines must share a stable menu instance identifier");
assert.match(employee, /item\.menuChild&&item\.menuInstanceId[\s\S]*?item\.menuParentLineId=parentLineId/, "PAD menu child ticket lines must reference their parent line when present");
assert.match(admin, /remainingDraft\.forEach\(line=>\{if\(line\.type==="menu"&&line\.menuParentSent&&line\.menuInstanceId\)[\s\S]*?line\.menuParentLineId=parentLineId/, "Admin partial menu drafts must retain the original parent line identifier for later component sends");
assert.match(employee, /remainingDraft\.forEach\(line=>\{if\(line\.type==="menu"&&line\.menuParentSent&&line\.menuInstanceId\)[\s\S]*?line\.menuParentLineId=parentLineId/, "PAD partial menu drafts must retain the original parent line identifier for later component sends");
assert.match(admin, /if\(!chosen\.size\)\{if\(!selection&&line\.dispatchStatus!=="waiting"\)\{line\.menuInstanceId=String\(line\.menuInstanceId\|\|\("menu-"/, "Admin full menu dispatches must create an instance id before cloning the parent and components");
assert.match(employee, /if\(!chosen\.size\)\{if\(!selection&&line\.dispatchStatus!=="waiting"\)\{line\.menuInstanceId=String\(line\.menuInstanceId\|\|\("menu-"/, "PAD full menu dispatches must create an instance id before cloning the parent and components");
assert.match(adminCancelBlock, /stockRestored:restore\.checked/, "Admin cancellation history must record whether stock was restored");
assert.match(adminCancelBlock, /if\(!restore\.checked&&\["casse","peremption","produit_endommage","perte_disparition","gaspillage"\]\.includes\(why\)\)/, "restored stock must not also be recorded as a stock loss");
assert.match(adminCancelBlock, /addStock\(selectedProduct\.id,qty\)/, "menu cancellation must restore the exact selected catalog product deducted when the menu was added");
assert.doesNotMatch(adminCancelBlock, /getAdminRecipeNeeds\(selectedProduct,qty,p\)/, "menu cancellation must not create recipe ingredient stock that menu creation never deducted");
assert.doesNotMatch(adminCancelBlock, /getAdminStockRequirement\(selectedProduct,qty,p\)/, "menu cancellation must not return linked keg or bottle stock when menu creation deducted the selected product itself");
assert.match(admin, /menuSelections:line\._dispatchSelections\|\|line\.menuSelections\|\|\[\]/, "sent menu parent must retain only the menu components dispatched in this ticket so cancellation cannot restore unsent selections");
console.log("PASS: Admin item cancellation rechecks remaining quantity and records stock restoration");

assert.match(dismissalSql, /atlas_employee_table_dismissals/, "employee dismissal must have a durable idempotency record");
assert.match(dismissalSql, /primary key \(restaurant_id, session_id\)/, "employee dismissal must be unique per restaurant and table session");
assert.match(dismissalSql, /Dismissal stock returns do not match committed stock deductions/, "dismissal stock returns must exactly match server-committed order deductions");
assert.match(dismissalSql, /metadata->>'orderId'=any\(v_order_ids\)/, "dismissal returns must be derived from the server stock ledger for this table session");
assert.match(dismissalSql, /where not \(value->>'ownerInviteId'=v_owner_id and value->>'sessionId'=p_session_id\)/, "dismissal must release only the matching table lock");
console.log("PASS: employee dismissal stock returns are server-derived and idempotent");


assert.match(edge, /createManagerSessionToken/, "manager PIN verification must issue a signed manager-scoped token");
assert.match(edge, /verifyManagerSessionToken\(SERVICE_ROLE_KEY, managerSessionToken/, "server must verify manager scope against current restaurant PIN hash");
assert.match(edge, /if \(managerAuthorized\) \{[\s\S]*?incoming\.stockProducts/, "employee saves must not overwrite stock catalogue without manager authorization");
assert.match(edge, /if \(managerAuthorized\) \{[\s\S]*?incoming\.stockAreas/, "only a manager session may publish stock area changes");
assert.match(edge, /incoming\.stockCategories[\s\S]*?areas\.has\(category\.area\)/, "manager category updates must reference an existing stock area");
assert.match(edge, /incoming\.stockProducts[\s\S]*?categoryIds\.has\(product\.categoryId\)/, "manager product updates must reference an existing stock category");
assert.match(edge, /new Set\(products\.map\(\(product: any\) => product\.id\)\)/, "manager product catalog must reject duplicate product IDs");

assert.match(cloud, /sourceClientId:clientId\(\),\s*managerSessionToken/, "employee saves must carry the in-memory manager authorization token");
assert.match(auth, /payload\?\.scope === "manager"/, "manager tokens must be scope-separated from ordinary PAD sessions");
assert.match(cloud, /managerSessionToken=result\.valid===true\?String\(result\.managerSessionToken\|\|""\):""/, "PAD must retain the manager token returned by the server");
assert.match(cloud, /function clearManagerAuthorization\(\)\s*\{\s*managerSessionToken="";\s*\}/, "manager authorization must be explicitly clearable");
assert.doesNotMatch(edge, /\\\\n/, "edge function source must not contain escaped newline text in executable statements");
console.log("PASS: manager-only stock quantity synchronization is server-authorized and token lifecycle is wired");

const menuCancelScopeStart = admin.indexOf("const menuInstanceId=String(freshLine.menuInstanceId||\"\");");
const menuCancelScopeEnd = admin.indexOf("for(const selection of menuSelections)", menuCancelScopeStart);
assert.ok(menuCancelScopeStart >= 0 && menuCancelScopeEnd > menuCancelScopeStart, "menu cancellation must derive its restorable components from dispatched child tickets");
const menuCancelScope = admin.slice(menuCancelScopeStart, menuCancelScopeEnd);
assert.match(menuCancelScope, /child\.menuChild===true/, "only dispatched menu child tickets may authorize component stock returns");
assert.match(menuCancelScope, /\(freshSession\.sentOrders\|\|\[\]\)\.flatMap\(sentOrder=>\(sentOrder\.items\|\|\[\]\)\.filter\(child=>/, "cancellation must inspect every sent ticket, not only the ticket containing the menu parent");
assert.match(menuCancelScope, /String\(child\.menuInstanceId\|\|""\)===menuInstanceId/, "a dispatched child from another menu instance must never authorize stock restoration");
assert.match(menuCancelScope, /String\(child\.menuParentLineId\|\|""\)===parentLineId/, "a child must be linked to the exact parent line, not merely the same menu instance");
assert.match(menuCancelScope, /dispatchedCounts\.set\(key,\(dispatchedCounts\.get\(key\)\|\|0\)\+1\)/, "each dispatched duplicate component must be counted separately");
assert.match(menuCancelScope, /dispatchedCounts\.set\(key,count-1\)/, "each parent selection may be restored only once per matching dispatched child");
assert.match(menuCancelScope, /if\(!menuSelections\.length\)\{abortCancellation\(/, "missing dispatch proof must fail closed before any stock change");
assert.match(menuCancelScope, /String\(child\.menuParentLineId\|\|""\)===parentLineId/, "dispatched components must belong to the exact menu parent line");
assert.match(menuCancelScope, /const dispatchedCounts=new Map\(\)/, "duplicate menu selections must be counted individually");
assert.match(menuCancelScope, /if\(!menuSelections\.length\)\{abortCancellation\(/, "cancellation must fail closed when no dispatched component is provable");
console.log("PASS: Admin menu cancellation restores only components dispatched across all tickets");


const analyticsPaymentGuard = readFileSync("supabase/migrations/20270101210000_restrict_analytics_payment_ledger_writes.sql", "utf8");
assert.match(analyticsPaymentGuard, /DROP POLICY IF EXISTS "analytics payments insert permitted"/i, "direct authenticated inserts into the normalized payment ledger must be removed");
assert.match(analyticsPaymentGuard, /DROP POLICY IF EXISTS "analytics payments update permitted"/i, "direct authenticated updates to the normalized payment ledger must be removed");
assert.match(analyticsPaymentGuard, /REVOKE INSERT, UPDATE, DELETE ON TABLE public\.restaurant_analytics_payments\s+FROM PUBLIC, anon, authenticated/i, "authenticated users must not write normalized payment rows directly");
assert.match(analyticsPaymentGuard, /SECURITY DEFINER/i, "the guarded cash snapshot importer must perform the controlled ledger write with definer privileges");
assert.match(analyticsPaymentGuard, /auth\.uid\(\).*?private\.has_analytics_permission\(p_restaurant_id,'analytics\.cash'\)/s, "the privileged importer must independently require an authenticated user with analytics.cash permission");
assert.match(analyticsPaymentGuard, /GRANT EXECUTE ON FUNCTION public\.atlas_analytics_sync_cash_snapshot\(uuid\) TO authenticated/i, "the authenticated analytics UI must retain access to the guarded importer");
assert.match(analyticsPaymentGuard, /WHERE nullif\(tx->>'voidedAt',''\) IS NULL/i, "voided source payments must remain excluded from the imported ledger");
assert.match(analyticsPaymentGuard, /ON CONFLICT \(restaurant_id,transaction_id\) DO UPDATE/i, "the guarded importer must retain idempotent upsert behavior");
console.log("PASS: analytics payment ledger writes are restricted to the permission-checked importer");


const persistentPinLimiter = readFileSync("supabase/migrations/20270101220000_atlas_persistent_pin_rate_limits.sql", "utf8");
assert.match(persistentPinLimiter, /create table if not exists private\.atlas_pin_rate_limits/i, "PIN lockout state must persist in a private database table");
assert.match(persistentPinLimiter, /on conflict \(key_hash\) do update/i, "concurrent PIN attempts must increment one atomic shared counter");
assert.match(persistentPinLimiter, /updated_at < v_now - interval '24 hours'[\s\S]*?limit 100/i, "expired PIN buckets must be pruned in bounded batches");
assert.match(persistentPinLimiter, /auth\.role\(\).*service_role/s, "only the service role may consume or clear PIN rate limit buckets");
assert.match(persistentPinLimiter, /revoke all on function public\.atlas_consume_pin_attempt[\s\S]*?from public,anon,authenticated/i, "PIN rate limit RPCs must not be executable by browser roles");
assert.match(edge, /atlas_consume_pin_attempt/, "all PIN checks must use the persistent rate limiter");
assert.match(edge, /atlas_clear_pin_attempts/, "successful PIN authentication must clear its persistent attempt bucket");
const managerPinResetStart = edge.indexOf('if (action === "reset-pin")');
const managerPinResetEnd = edge.indexOf('if (action === "load")', managerPinResetStart);
assert.ok(managerPinResetStart >= 0 && managerPinResetEnd > managerPinResetStart, "manager PIN reset action must exist");
const managerPinResetBlock = edge.slice(managerPinResetStart, managerPinResetEnd);
assert.match(managerPinResetBlock, /consumePinAttempt[\s\S]*?clearPinAttempts/, "employee PIN reset must also rate-limit the manager PIN check");
assert.match(managerPinResetBlock, /admin\.auth\.getUser\(accessToken\)/, "employee PIN reset must require a valid authenticated Admin session");
assert.match(managerPinResetBlock, /restaurant_members/, "employee PIN reset must verify active restaurant membership server-side");
assert.match(edge, /crypto\.subtle\.importKey\("raw"[\s\S]*?HMAC/, "PIN attempt identifiers must be keyed with a server-secret HMAC rather than store raw IP addresses");
assert.doesNotMatch(edge, /kioskPinAttempts|managerPinAttempts|employeePinAttempts/, "Edge-instance memory must not be used as the PIN lockout source of truth");
assert.match(edge, /request\.headers\.get\("cf-connecting-ip"\)/, "PIN attempt keys must use the platform-attested client IP header");
assert.doesNotMatch(edge, /request\.headers\.get\("x-forwarded-for"\)/, "caller-controlled forwarded IP headers must never influence PIN lockout buckets");
console.log("PASS: kiosk, employee and manager PIN lockouts use persistent atomic database counters");

const privateManagerPinStorage = privateManagerPinMigration;
assert.match(privateManagerPinStorage, /create table if not exists private\.restaurant_manager_pin_secrets/i, "Admin PIN hashes must be stored in a private table");
assert.match(privateManagerPinStorage, /insert into private\.restaurant_manager_pin_secrets[\s\S]*?settings->>'managerPinHash'/i, "the existing configured PIN must be migrated before removal from public settings");
assert.match(privateManagerPinStorage, /settings = settings - 'managerPinHash'/i, "the PIN hash must be removed from manager-readable settings");
assert.match(privateManagerPinStorage, /grant execute on function public\.atlas_get_manager_pin_hash\(uuid\) to service_role/i, "only trusted server code may retrieve the private PIN hash");
assert.match(privateManagerPinStorage, /grant execute on function public\.atlas_set_manager_pin_hash\(uuid,text\) to service_role/i, "only trusted server code may update the private PIN hash");
assert.match(adminSecurity, /auth\.getUser\(token\)/, "Admin security actions must authenticate the Supabase user");
assert.match(adminSecurity, /restaurant_members/, "Admin security actions must verify restaurant membership server-side");
assert.match(adminSecurity, /action === "set-pin" && !roles\.includes\("owner"\)/, "only the restaurant owner may configure the Admin PIN");
assert.match(adminSecurity, /atlas_consume_pin_attempt/, "Admin PIN checks must use the persistent rate limiter");
assert.match(adminSecurity, /atlas_get_manager_pin_hash/, "Admin PIN verification must read the hash only through the server-side private accessor");
assert.doesNotMatch(adminSecurity, /managerPinHash\s*[:=]/, "Admin security responses must never expose the stored PIN hash");
assert.match(cloud, /functions\.invoke\("admin-security"/, "Admin PIN status, configuration and verification must use the authenticated security endpoint");
assert.match(cloud, /verifyAdminManagerPin/, "Admin PIN confirmation must be verified by the server, not by a local hash comparison");
assert.match(cloud, /hasManagerPinConfigured/, "Admin PIN configuration must be refreshed from the server for cross-device changes");
assert.match(app, /hasManagerPinConfigured\(\)/, "Admin confirmation must not trust a stale local PIN-configured flag");
assert.doesNotMatch(cloud, /select\("settings"\)[\s\S]*?settings\.managerPinHash/, "the browser must not read the Admin PIN hash from restaurant settings");
assert.match(edge, /getManagerPinHash\(admin/, "PAD manager sessions must validate against the private PIN store");
assert.doesNotMatch(edge, /settings\.managerPinHash|currentSettings\.managerPinHash/, "PAD Edge Function must no longer read the PIN hash from public settings");
assert.match(app, /verifyAdminManagerPin\(candidate\)/, "Admin confirmation prompts must delegate PIN verification to the server");
assert.doesNotMatch(app, /candidate === managerPinConfiguredData/, "Admin PIN must never be compared against a browser-cached hash");
assert.match(app, /delete payload\.managerPinHash/, "legacy Admin PIN hashes must be removed before local state is saved");
assert.match(app, /delete saved\.managerPinHash/, "legacy Admin PIN hashes must be purged from existing browser storage");
console.log("PASS: Admin PIN hashes are private and all Admin verification is server-side");

const managerAnalyticsGuard = readFileSync("supabase/migrations/20270101240000_enforce_manager_no_analytics.sql", "utf8");
assert.match(managerAnalyticsGuard, /not \(rm\.roles && array\['manager'\]::text\[\]\)/i, "manager membership must override any granular Analytics permission grant");
assert.match(managerAnalyticsGuard, /p_permission <> 'analytics\.permissions\.manage'/i, "only owners may manage Analytics permissions");
assert.match(managerAnalyticsGuard, /analytics settings owner only/i, "Analytics settings must be owner-only");
assert.match(managerAnalyticsGuard, /private\.has_restaurant_role\(restaurant_id, array\['owner'\]::text\[\]\)/i, "Analytics settings RLS must enforce owner-only access");
console.log("PASS: manager role is excluded from Analytics regardless of granular grants");

const privateEmployeePinMigration = readFileSync("supabase/migrations/20270101250000_atlas_private_employee_pin_storage.sql", "utf8");
assert.match(privateEmployeePinMigration, /create table if not exists private\.atlas_employee_pin_secrets/i, "employee PIN hashes must be stored in a private table");
assert.match(privateEmployeePinMigration, /payload = jsonb_set[\s\S]*?payload - 'employeePinHashes'/i, "legacy employee PIN hashes must be removed from the global payload");
assert.match(privateEmployeePinMigration, /grant execute on function public\.atlas_get_employee_pin_hashes\(uuid\) to service_role/i, "only trusted server code may enumerate employee PIN hashes");
assert.match(privateEmployeePinMigration, /atlas_prune_employee_pin_secrets/i, "deleted employee invitations must prune private PIN hashes");
assert.match(edge, /getEmployeePinHashes\(admin/, "kiosk PIN authentication must use private employee PIN storage");
assert.match(edge, /atlas_register_employee_pin/, "employee PIN registration must use the private PIN RPC");
assert.match(edge, /atlas_reset_employee_pin/, "Admin employee PIN reset must remove the private PIN hash");
assert.doesNotMatch(edge, /row\.payload\?\.employeePinHashes|payload\.employeePinHashes|found\.row\.payload\?\.employeePinHashes/, "PAD Edge Function must not read or write employee PIN hashes in the global payload");
assert.match(app, /employeePinConfigured/, "Admin may persist only a boolean employee PIN configured flag");
assert.doesNotMatch(app, /employeePinHashes\s*:/, "Admin browser must not write employee PIN hashes into app state");
assert.match(app, /delete saved\.employeePinHashes/, "legacy employee PIN hashes must be purged from browser storage");
console.log("PASS: employee PIN hashes are private and Admin stores only configured flags");

const pointageStart = edge.indexOf('if (action === "record-pointage")');
const pointageEnd = edge.indexOf('if (!/^[A-Za-z0-9_-]{6,80}$/.test(inviteId))', pointageStart);
assert.ok(pointageStart >= 0 && pointageEnd > pointageStart, "timeclock action must exist");
const pointageBlock = edge.slice(pointageStart, pointageEnd);
assert.match(pointageBlock, /const restaurantId = String\(body\?\.restaurantId \|\| ""\)/, "timeclock must require the restaurant selected by Admin");
assert.match(pointageBlock, /clientIp\(request\)/, "timeclock must use the trusted client IP extraction helper");
assert.match(pointageBlock, /authenticateKioskPin\(admin, pin, ip, restaurantId, true\)/, "timeclock PIN lookup must be scoped to the requested restaurant and permit clock-in for disabled accounts");
assert.doesNotMatch(pointageBlock, /authenticateKioskPin\(admin, pin, ip\)/, "timeclock must not search PINs across all restaurants");
assert.match(pointageBlock, /entries\.findIndex\(\(entry: any\) => String\(entry\?\.employeeId\) === auth\.inviteId && !entry\?\.endedAt\)/, "timeclock must detect an existing active shift for the authenticated employee");
assert.match(pointageBlock, /direction === "arrival" && activeIndex >= 0/, "duplicate arrivals must be rejected");
assert.match(pointageBlock, /direction === "departure" && activeIndex < 0/, "departures without an active arrival must be rejected");
assert.match(pointageBlock, /activeIndexes\.length > 1/, "duplicate active attendance entries must be rejected instead of silently closing only one");
assert.match(pointageBlock, /activeIndexes\[0\] \?\? -1/, "departure must use the unique active attendance entry only after duplicate detection");
assert.match(pointageBlock, /direction === "arrival" && entries\.length >= 20000/, "new timeclock entries must be bounded to prevent unbounded restaurant payload growth");
assert.match(pointageBlock, /only new arrivals are refused/, "the history cap must not prevent employees from clocking out");
assert.match(pointageBlock, /\.eq\("restaurant_id", row\.restaurant_id\)[\s\S]*?\.eq\("revision", currentRevision\)[\s\S]*?\.maybeSingle\(\)/, "timeclock writes must use compare-and-swap on the restaurant revision");
assert.match(pointageBlock, /if \(!updated\) return jsonResponse\(\{ ok: false, error: "Les données ont changé simultanément\. Réessaie\." \}, 409\)/, "concurrent timeclock updates must fail with a retry response instead of overwriting newer state");
assert.match(pointageBlock, /accessEnabled: direction === "arrival"/, "clock-in and clock-out must consistently update employee PAD access");
console.log("PASS: timeclock PIN authentication is scoped to the requested restaurant and trusted IP source");

const stateReadMigration = readFileSync("supabase/migrations/20270102101500_restrict_restaurant_app_state_reads.sql", "utf8");
assert.match(stateReadMigration, /drop policy if exists "restaurant_app_state_member_read"/i, "legacy broad global-state read policy must be removed");
assert.match(stateReadMigration, /create policy "restaurant_app_state_admin_read"/i, "global-state read policy must be recreated explicitly");
assert.match(stateReadMigration, /private\.has_restaurant_role\([\s\S]*array\['owner','manager'\]::text\[\]/i, "only active owner/manager memberships may read the global Admin payload");
assert.doesNotMatch(stateReadMigration, /using\s*\(\s*true\s*\)/i, "global Admin payload must never be readable by every authenticated user");
console.log("PASS: global restaurant payload reads are restricted to owner/manager Admin memberships");

const inviteAuthStart = employeeInvite.indexOf('.from("restaurant_members")');
const inviteAuthEnd = employeeInvite.indexOf('const { data: state', inviteAuthStart);
assert.ok(inviteAuthStart >= 0 && inviteAuthEnd > inviteAuthStart, "employee invitation must verify restaurant membership before reading invitation state");
const inviteAuthBlock = employeeInvite.slice(inviteAuthStart, inviteAuthEnd);
assert.match(inviteAuthBlock, /\.eq\("status", "active"\)/, "inactive restaurant members must not send employee invitations");
assert.match(inviteAuthBlock, /role === "owner" \|\| role === "manager"/, "only owners and managers may send employee invitations");
assert.match(adminSecurity, /if \(action === "set-pin" && !roles\.includes\("owner"\)\)/, "only the restaurant owner may change the Admin PIN");
assert.match(adminSecurity, /\.eq\("status", "active"\)/, "inactive members must not access Admin PIN security operations");
console.log("PASS: employee invitations and Admin PIN changes enforce active server-side roles");



const sharedRecordValidatorStart = edge.indexOf('function validateSharedRecordArray(');
const sharedRecordValidatorEnd = edge.indexOf('function mergeEmployeePayload(', sharedRecordValidatorStart);
assert.ok(sharedRecordValidatorStart >= 0 && sharedRecordValidatorEnd > sharedRecordValidatorStart, "PAD reservation/request snapshots must pass through a dedicated validator");
const sharedRecordValidator = edge.slice(sharedRecordValidatorStart, sharedRecordValidatorEnd);
assert.match(sharedRecordValidator, /new Set\(\["confirmed", "unassigned", "arrived", "cancelled", "no_show", "no-show"\]\)/, "reservation status values must be explicitly restricted");
assert.match(sharedRecordValidator, /new Set\(\["pending", "later", "accepted", "accepted-unassigned", "rejected"\]\)/, "request status values must be explicitly restricted");
assert.match(sharedRecordValidator, /!Number\.isFinite\(Date\.parse\(date\)\)/, "invalid reservation and request dates must be rejected");
assert.match(sharedRecordValidator, /!Number\.isInteger\(guests\).*guests < 1.*guests > 50/, "reservation and request covers must be bounded positive integers");
assert.match(sharedRecordValidator, /ids\.has\(id\)/, "duplicate IDs in a snapshot must be rejected instead of ambiguously overwriting records");
assert.match(sharedRecordValidator, /record\.history\.length > 200/, "unbounded request/reservation histories must be rejected");
assert.match(edge, /if \(reservations\) next\.reservations = reservations/, "invalid reservation snapshots must not replace the authoritative records");
assert.match(edge, /if \(requests\) next\.requests = requests/, "invalid request snapshots must not replace the authoritative records");
console.log("PASS: employee PAD reservation and request snapshots are validated atomically before replacing shared records");

const employeeFloorLockStart = employee.indexOf("function employeeTableLockKey(");
const employeeFloorLockEnd = employee.indexOf("let padTableLockTimer", employeeFloorLockStart);
assert.ok(employeeFloorLockStart >= 0 && employeeFloorLockEnd > employeeFloorLockStart, "PAD table lock identity helper must exist");
const employeeFloorLock = employee.slice(employeeFloorLockStart, employeeFloorLockEnd);
assert.match(employeeFloorLock, /return "floor:"\+floorTableId/, "PAD locks must use stable floor-plan table IDs when available");
assert.match(employeeFloorLock, /return "name:"\+normalized/, "legacy PAD sessions without a floor-plan ID must retain the normalized-name fallback");
const adminFloorLockStart = admin.indexOf("function adminTableLockKey(");
const adminFloorLockEnd = admin.indexOf("async function refreshAdminTableLock", adminFloorLockStart);
assert.ok(adminFloorLockStart >= 0 && adminFloorLockEnd > adminFloorLockStart, "Admin table lock identity helper must exist");
const adminFloorLock = admin.slice(adminFloorLockStart, adminFloorLockEnd);
assert.match(adminFloorLock, /return "floor:"\+floorTableId/, "Admin and PAD must lock the same stable floor-plan table identity");
assert.match(adminFloorLock, /return "name:"\+normalized/, "Admin must preserve legacy name-only table lock compatibility");
assert.match(employee, /claimEmployeeTable\?\.\(key,session\.id,session\.tableName,session\.floorTableId\|\|""\)/, "PAD must pass its stable floor-plan identity with the lock claim");
console.log("PASS: Admin and PAD table locks use stable floor-plan IDs, preventing duplicate table names across rooms from colliding");


// Duplicate labels in separate rooms must not collide in table locks or active sessions.
assert.match(employee, /const sameName=!snapshot\.floorTableId&&!lock\.floorTableId/, "PAD cleanup must not release another room's same-named table lock");
assert.match(admin, /const sameName=!session\.floorTableId&&!lock\.floorTableId/, "Admin cleanup must not release another room's same-named table lock");
assert.match(edge, /const sameName = !incomingTable\.floorTableId && !otherTable\.floorTableId/, "Server table ownership checks must allow same-named tables with distinct stable room identities");
assert.match(edge, /const sameTable = nextTable\.floorTableId[\s\S]*?!lock\.floorTableId && normalizeEmployeeTableName\(lock\.tableName\)/, "Server lock updates must compare stable IDs instead of colliding on labels across rooms");
assert.match(employee, /function chooseConfiguredEmployeeTable\(tableName\)[\s\S]*?matches\.length<=1/, "duplicate configured table labels must require explicit room selection");
assert.match(employee, /function employeeSessionMatchesConfiguredTable\(session,configuredTable,tableName\)/, "active table matching must use stable floor-plan identity");
assert.equal((employee.match(/item\.floorTableId&&(?:fresh|session)\.floorTableId/g)||[]).length, 3, "All PAD rename flows must merge by stable floor-table identity, not display name across rooms");
assert.match(employee, /const existing=\(sharedActiveTables\|\|\[\]\)\.find\(table=>employeeSessionMatchesConfiguredTable\(table,configured,tableName\)\)/, "manual table opening must not select a same-named table in another room");
assert.match(employee, /if\(existingSession&&!isCurrentOwner\)[\s\S]*?updateEmployeeTable\(String\(ownerId\),mergedSession,"save"\)/, "reservation arrivals must update the selected remote owner's existing table instead of creating a duplicate session");
assert.match(employee, /const existingShared=getAllEmployeeActiveTables\(\)\.find\(item=>employeeSessionMatchesConfiguredTable\(item,table,table\.name\)\)/, "floor-plan reopening must use the same room-aware identity rule");
console.log("PASS: duplicate table labels require room selection and stable room-aware session matching");

assert.ok(employee.includes("if(!/^[A-Za-z0-9_-]{1,160}$/.test(floorTableId))"), "PAD must reject malformed stable floor-plan table IDs before locking");
assert.ok(admin.includes("if(!/^[A-Za-z0-9_-]{1,160}$/.test(floorTableId))"), "Admin must reject malformed stable floor-plan table IDs before locking");

// Exercise the pure server-side payment subtotal guard against duplicate order copies,
// cancelled orders, menu-child rows and invalid monetary inputs.
const subtotalStart = edge.indexOf("function persistedEmployeeTableSubtotalCents(");
assert.ok(subtotalStart >= 0, "Server must derive the payable table subtotal from persisted orders");
const subtotalOpen = edge.indexOf("{", subtotalStart);
let subtotalDepth = 0, subtotalEnd = -1;
for (let index = subtotalOpen; index < edge.length; index++) {
  if (edge[index] === "{") subtotalDepth++;
  else if (edge[index] === "}" && --subtotalDepth === 0) { subtotalEnd = index + 1; break; }
}
assert.ok(subtotalEnd > subtotalOpen, "Server subtotal helper must be a complete function");
const subtotal = vm.runInNewContext("(" + edge.slice(subtotalStart, subtotalEnd) + ")");
const subtotalTable = {
  id: "session-test-123",
  tableName: "1",
  // A PAD-supplied snapshot may contain forged order prices; it is not authoritative.
  sentOrders: [{
    id: "order-test-1", source: "employee-pad", employeeSessionId: "session-test-123",
    items: [{ quantity: 99, price: 99 }]
  }]
};
const subtotalShared = [
  { id: "order-test-1", source: "employee-pad", employeeSessionId: "session-test-123", items: [
    { quantity: 2, price: 10, options: [{ price: 1 }] },
    { quantity: 3, price: 5, menuChild: true }
  ] },
  { id: "order-test-1", source: "employee-pad", employeeSessionId: "session-test-123", items: [{ quantity: 99, price: 99 }] },
  { id: "order-cancelled", source: "employee-pad", employeeSessionId: "session-test-123", cancelled: true, items: [{ quantity: 1, price: 500 }] },
  { id: "order-other-table", source: "employee-pad", employeeSessionId: "session-other", tableName: "1", items: [{ quantity: 1, price: 500 }] }
];
assert.equal(subtotal(subtotalTable, subtotalShared), 2200, "Server subtotal must deduplicate orders and ignore cancelled, unrelated and menu-child lines");
assert.equal(subtotal({ id: "session-test-123", tableName: "1", sentOrders: [{ id: "forged", source: "employee-pad", employeeSessionId: "session-test-123", items: [{ quantity: 1, price: 999 }] }] }, []), 0, "Client-only order snapshots must never establish a payable subtotal");
assert.equal(subtotal({ id: "session-test-123", tableName: "1" }, [{ id: "bad", source: "employee-pad", employeeSessionId: "session-test-123", items: [{ quantity: 1, price: -1 }] }]), -1, "Invalid prices in server-persisted orders must fail closed");
assert.match(edge, /if \(incomingByPaymentId\.size > 0\)[\s\S]*?totalPaidCents > tableSubtotalCents - incomingDiscountCents/, "PAD server must reject new payments that exceed the persisted table balance");
assert.doesNotMatch(cashClosing, /cashFundOverride/, "Cash closure UI must not allow a client-side opening fund override");

console.log("PASS: PAD payments cannot exceed the server-derived persisted table total");


