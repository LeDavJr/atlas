import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../js/admin-tables.js", import.meta.url), "utf8");
const match = source.match(/function applyCreditUses\(transactions,targetCents\)\{[\s\S]*?\n\}/);
assert.ok(match, "Admin payment credit allocator must exist");
const applyCreditUses = vm.runInNewContext(`(${match[0]})`);

test("credit reuse never exceeds the outstanding balance across multiple payments", () => {
  const transactions = [
    { id: "pay-credit-a", amountCents: 6000, creditRemainingCents: 6000 },
    { id: "pay-credit-b", amountCents: 6000, creditRemainingCents: 6000 }
  ];
  const uses = applyCreditUses(transactions, 10000);
  assert.deepEqual(JSON.parse(JSON.stringify(uses)), [
    { transactionId: "pay-credit-a", amountCents: 6000 },
    { transactionId: "pay-credit-b", amountCents: 4000 }
  ]);
  assert.equal(transactions[0].creditRemainingCents, 0);
  assert.equal(transactions[1].creditRemainingCents, 2000);
  assert.equal(uses.reduce((sum, item) => sum + item.amountCents, 0), 10000);
});

test("voided, empty and exhausted credits are ignored", () => {
  const transactions = [
    { id: "pay-voided", amountCents: 5000, voidedAt: "2027-01-01T00:00:00Z" },
    { id: "pay-empty", amountCents: 0, creditRemainingCents: 0 },
    { id: "pay-valid", amountCents: 2500, creditRemainingCents: 2500 },
    { id: "pay-malformed", amountCents: "Infinity", creditRemainingCents: "Infinity" },
    { id: "pay-unsafe", amountCents: Number.MAX_SAFE_INTEGER + 1 }
  ];
  const uses = applyCreditUses(transactions, 4000);
  assert.deepEqual(JSON.parse(JSON.stringify(uses)), [
    { transactionId: "pay-valid", amountCents: 2500 }
  ]);
  assert.equal(transactions[0].creditRemainingCents, undefined);
  assert.equal(transactions[2].creditRemainingCents, 0);
  assert.equal(transactions[3].creditRemainingCents, "Infinity");
  assert.equal(transactions[4].creditRemainingCents, undefined);
});

test("no credit is consumed when the target balance is zero or invalid", () => {
  const transactions = [{ id: "pay-credit", amountCents: 3000 }];
  assert.deepEqual(JSON.parse(JSON.stringify(applyCreditUses(transactions, 0))), []);
  assert.deepEqual(JSON.parse(JSON.stringify(applyCreditUses(transactions, -10))), []);
  assert.deepEqual(JSON.parse(JSON.stringify(applyCreditUses(transactions, Infinity))), []);
  assert.equal(transactions[0].creditRemainingCents, undefined);
});
