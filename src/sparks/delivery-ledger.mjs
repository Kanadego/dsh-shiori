import { fail, requireObject } from "../core/errors.mjs";
import { commitDelivery } from "./delivery.mjs";

export const DELIVERY_STATES = Object.freeze({
  MATCHED: "matched", HANDED_TO_HOST: "handed_to_host", CONFIRMED: "confirmed", UNKNOWN: "unknown",
});
const { MATCHED, HANDED_TO_HOST, CONFIRMED, UNKNOWN } = DELIVERY_STATES;
const VALID_STATES = new Set(Object.values(DELIVERY_STATES));

function keyOf(turnKey) {
  requireObject(turnKey, "turnKey");
  const { scopeId, sessionId, contextEpoch, turnId } = turnKey;
  if (![scopeId, sessionId, turnId].every(id => typeof id === "string" && id.trim())
    || !Number.isSafeInteger(contextEpoch) || contextEpoch < 0) {
    fail("INVALID_INPUT", "Invalid delivery turn key");
  }
  // 元组编码不依赖分隔符；额外字段、属性顺序不影响去重。
  return JSON.stringify([scopeId, sessionId, contextEpoch, turnId]);
}

function snapshot(turnKey, delivery) {
  requireObject(delivery, "delivery");
  const { kind, scopeId, sessionId, contextEpoch, delivered } = delivery;
  if (kind !== "spark-attachment" || scopeId !== turnKey.scopeId || sessionId !== turnKey.sessionId
    || contextEpoch !== turnKey.contextEpoch || !Array.isArray(delivered)) {
    fail("INVALID_INPUT", "Delivery does not match turn");
  }
  const ids = new Set();
  const cards = Array.from(delivered, card => {
    requireObject(card, "delivered card");
    const { id, revision } = card;
    if (typeof id !== "string" || !id || ids.has(id) || !Number.isInteger(revision) || revision < 0) {
      fail("INVALID_INPUT", "Invalid or duplicate delivered card");
    }
    ids.add(id);
    return { id, revision };
  });
  // 仅保留 commitDelivery 消费的字段，不把附件正文长期留在内存中。
  return { kind, scopeId, sessionId, contextEpoch, delivered: cards };
}

// 同步、进程内账本。只有第一次 confirm 返回可执行的变更，查询与重复回调永不重放。
export function createDeliveryLedger({ commitFn = commitDelivery, now = Date.now } = {}) {
  const records = new Map();
  function view(record, duplicate = false) {
    const { turnKey, cardIds, state, at, reason } = record;
    return { turnKey: { ...turnKey }, cardIds: [...cardIds], state, at, reason, duplicate, seenWrites: [], hitUpdates: [] };
  }
  function lookup(key) {
    const record = records.get(keyOf(key));
    if (!record) fail("INVALID_STATE", "No matching turn");
    return record;
  }
  function transition(record, state, reason = null) {
    record.at = now();
    record.state = state;
    record.reason = reason;
    if (state === CONFIRMED || state === UNKNOWN) record.delivery = null;
    return view(record);
  }
  return {
    get(key) {
      const record = records.get(keyOf(key));
      return record ? view(record) : null;
    },
    list(options = {}) {
      requireObject(options, "options");
      const { state } = options;
      if (state !== undefined && !VALID_STATES.has(state)) fail("INVALID_INPUT", "Invalid delivery state");
      const result = [];
      for (const record of records.values()) {
        if (state === undefined || record.state === state) result.push(view(record));
      }
      return result;
    },
    match(key, delivery) {
      const id = keyOf(key);
      if (records.has(id)) return view(records.get(id), true);
      const copy = snapshot(key, delivery);
      const { scopeId, sessionId, contextEpoch, turnId } = key;
      const record = {
        turnKey: { scopeId, sessionId, contextEpoch, turnId },
        cardIds: copy.delivered.map(card => card.id), delivery: copy, committing: false,
      };
      const result = transition(record, MATCHED);
      records.set(id, record);
      return result;
    },
    handOff(key) {
      const record = lookup(key);
      if (record.state !== MATCHED) return view(record, true);
      return transition(record, HANDED_TO_HOST);
    },
    markUnknown(key, reason) {
      const record = lookup(key);
      if (record.state === UNKNOWN) return view(record, true);
      if (record.state !== HANDED_TO_HOST || record.committing) fail("INVALID_STATE", "Cannot mark unknown");
      if (typeof reason !== "string" || !reason.trim()) fail("INVALID_INPUT", "Missing reason");
      return transition(record, UNKNOWN, reason);
    },
    confirm(key) {
      const record = lookup(key);
      if (record.state === CONFIRMED || record.committing) return view(record, true);
      if (record.state !== HANDED_TO_HOST) fail("INVALID_STATE", "Cannot confirm this turn");
      record.committing = true;
      try {
        const { seenWrites, hitUpdates } = commitFn({ delivery: record.delivery, accepted: true });
        if (!Array.isArray(seenWrites) || !Array.isArray(hitUpdates)) fail("INVALID_STATE", "Invalid synchronous commit");
        return { ...transition(record, CONFIRMED), seenWrites, hitUpdates };
      } catch (error) {
        // 无法证明提交完整，保留人工核对记录；禁止重试导致重复记账。
        transition(record, UNKNOWN, "commit-failed");
        throw error;
      } finally {
        record.committing = false;
      }
    },
  };
}
