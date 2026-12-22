import test from "node:test";
import assert from "node:assert/strict";
import { buildSparkAttachment, commitDelivery } from "../../src/sparks/delivery.mjs";
import { createDeliveryLedger, DELIVERY_STATES } from "../../src/sparks/delivery-ledger.mjs";

const key = { scopeId: "scope", sessionId: "s", contextEpoch: 1, turnId: "turn" };
function attachment(turnKey = key) {
  return buildSparkAttachment({
    ...turnKey, match: {
      seeds: [{ id: "猫", content: "猫粮", revision: 3 }],
      related: [{ id: "杯", content: "水杯", revision: 1 }],
    },
  });
}
function empty(result) {
  assert.deepEqual(result.seenWrites, []);
  assert.deepEqual(result.hitUpdates, []);
}

test("只有 confirmed 产出一次真实 commitDelivery 的记账变更", () => {
  assert.ok(Object.isFrozen(DELIVERY_STATES));
  assert.deepEqual(Object.values(DELIVERY_STATES).sort(), ["confirmed", "handed_to_host", "matched", "unknown"]);
  let count = 0;
  const ledger = createDeliveryLedger({ commitFn(input) { count++; return commitDelivery(input); } });
  const delivery = attachment();
  const first = ledger.match(key, delivery);
  assert.equal(first.state, "matched");
  empty(first);
  assert.equal(ledger.match({ ...key }, delivery).duplicate, true);
  const host = ledger.handOff(key);
  assert.equal(host.state, "handed_to_host");
  empty(host);
  empty(ledger.get(key));
  assert.equal(ledger.match(key, delivery).duplicate, true);
  assert.equal(ledger.handOff(key).duplicate, true);
  assert.equal(count, 0);
  const confirmed = ledger.confirm(key);
  const expected = commitDelivery({ delivery, accepted: true });
  assert.equal(confirmed.state, "confirmed");
  assert.deepEqual(confirmed.seenWrites, expected.seenWrites);
  assert.deepEqual(confirmed.hitUpdates, expected.hitUpdates);
  assert.equal(confirmed.hitUpdates.length, 2);
  for (const again of [ledger.confirm(key), ledger.match(key, delivery), ledger.handOff(key)]) {
    assert.equal(again.duplicate, true);
    assert.equal(again.state, "confirmed");
    empty(again);
  }
  assert.equal(count, 1);
  assert.throws(() => ledger.markUnknown(key, "迟到超时"), { code: "INVALID_STATE" });
  assert.equal(ledger.get(key).state, "confirmed");
});

test("确认丢失只记 unknown，保留轮次、实际投递卡、原因和时间，迟到回调不能改写", () => {
  const ledger = createDeliveryLedger({ now: () => 705, commitFn: () => assert.fail("不能提交") });
  ledger.match(key, attachment());
  ledger.handOff(key);
  const result = ledger.markUnknown(key, "断连");
  assert.equal(result.state, "unknown");
  empty(result);
  for (const repeat of [ledger.match(key, attachment()), ledger.handOff(key), ledger.markUnknown(key, "超时")]) {
    assert.equal(repeat.duplicate, true);
    empty(repeat);
  }
  assert.throws(() => ledger.confirm(key), { code: "INVALID_STATE" });
  const record = ledger.get(key);
  assert.deepEqual(record.turnKey, key);
  assert.deepEqual(record.cardIds, ["猫", "杯"]);
  assert.equal(record.at, 705);
  assert.equal(record.reason, "断连");
  assert.equal(record.state, "unknown");
  empty(record);
});

test("轮次键各维度独立，分隔符无碰撞，外部改动不影响内部快照", () => {
  const ledger = createDeliveryLedger();
  const keys = [key, { ...key, turnId: "b" }, { ...key, contextEpoch: 2 },
    { ...key, sessionId: "s:b" }, { ...key, scopeId: "scope:s", sessionId: "b" }];
  for (const k of keys) {
    const turn = { ...k };
    const delivery = attachment(k);
    const r = ledger.match(turn, delivery);
    assert.equal(r.duplicate, false);
    turn.scopeId = "evil";
    delivery.delivered.length = 0;
    r.turnKey.sessionId = "evil";
    ledger.get(k).cardIds.pop();
    assert.deepEqual(ledger.get(k).turnKey, k);
    ledger.handOff(k);
    assert.equal(ledger.confirm(k).hitUpdates.length, 2);
  }
});

test("拒绝跨轮附件、非法键和跳步，查无记录返回 null", () => {
  const ledger = createDeliveryLedger();
  assert.equal(ledger.get(key), null);
  for (const invalid of [null, {}, { ...key, scopeId: " " }, { ...key, turnId: "" },
    { ...key, sessionId: 9 }, { ...key, contextEpoch: -1 }, { ...key, contextEpoch: 1.5 }]) {
    assert.throws(() => ledger.get(invalid), { code: "INVALID_INPUT" });
  }
  assert.throws(() => ledger.match(key, { ...attachment(), contextEpoch: 4 }), { code: "INVALID_INPUT" });
  assert.throws(() => ledger.handOff(key), { code: "INVALID_STATE" });
  ledger.match(key, attachment());
  assert.throws(() => ledger.confirm(key), { code: "INVALID_STATE" });
  assert.throws(() => ledger.markUnknown(key, "跳步"), { code: "INVALID_STATE" });
});

test("确认回调同步重入不重记，提交失败只能保留待核对记录", () => {
  let calls = 0;
  const ledger = createDeliveryLedger({ commitFn() {
    calls++;
    assert.equal(ledger.confirm(key).duplicate, true);
    throw new Error("提交失败");
  } });
  ledger.match(key, attachment());
  ledger.handOff(key);
  assert.throws(() => ledger.confirm(key), /提交失败/);
  assert.equal(ledger.get(key).state, "unknown");
  empty(ledger.get(key));
  assert.throws(() => ledger.confirm(key), { code: "INVALID_STATE" });
  assert.equal(calls, 1);
});

test("list 支持全量与按状态筛选，校验非法状态并返回隔离快照", () => {
  const ledger = createDeliveryLedger({ now: () => 888 });
  const k1 = { ...key, turnId: "t1" };
  const k2 = { ...key, turnId: "t2" };
  const k3 = { ...key, turnId: "t3" };
  ledger.match(k1, attachment(k1));
  ledger.match(k2, attachment(k2));
  ledger.handOff(k2);
  ledger.confirm(k2);
  ledger.match(k3, attachment(k3));
  ledger.handOff(k3);
  ledger.markUnknown(k3, "回调丢失");

  const all = ledger.list();
  assert.equal(all.length, 3);
  assert.deepEqual(all.map(r => [r.turnKey.turnId, r.state]), [["t1", "matched"], ["t2", "confirmed"], ["t3", "unknown"]]);
  for (const entry of all) {
    assert.equal(entry.duplicate, false);
    empty(entry);
  }

  const unknowns = ledger.list({ state: DELIVERY_STATES.UNKNOWN });
  assert.equal(unknowns.length, 1);
  assert.deepEqual(unknowns[0], ledger.get(k3));

  unknowns[0].turnKey.turnId = "tampered";
  unknowns[0].cardIds.pop();
  unknowns[0].state = DELIVERY_STATES.CONFIRMED;
  assert.deepEqual(ledger.get(k3).turnKey, k3);
  assert.deepEqual(ledger.get(k3).cardIds, ["猫", "杯"]);
  assert.equal(ledger.get(k3).state, DELIVERY_STATES.UNKNOWN);

  for (const bad of [{ state: "bogus" }, { state: null }, { state: 1 }, null]) {
    assert.throws(() => ledger.list(bad), { code: "INVALID_INPUT" });
  }
});
