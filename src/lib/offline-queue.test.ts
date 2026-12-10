import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { acknowledgeOfflineEvent, addOfflineEvent, getOfflineDeviceId, readOfflineEvents, refusedRowFor, resolveOfflineEvent } from "./offline-queue";

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return { get length() { return values.size; }, clear: () => values.clear(), key: index => [...values.keys()][index] ?? null,
    getItem: key => values.get(key) ?? null, removeItem: key => { values.delete(key); }, setItem: (key, value) => { values.set(key, value); } };
}

function pending(actorUserId: string) {
  return { eventId: randomUUID(), leaseId: randomUUID(), actorUserId, membershipId: randomUUID(),
    eventAt: new Date().toISOString(), award: { quantity: 1 }, state: "pending" as const };
}

describe("bounded offline browser queue", () => {
  it("survives reload, scopes visible events to the signed-in actor, and never saves a scan credential", () => {
    const storage = memoryStorage();
    const actor = randomUUID();
    const device = getOfflineDeviceId(storage);
    expect(getOfflineDeviceId(storage)).toBe(device);
    const event = pending(actor);
    addOfflineEvent(storage, event);
    expect(readOfflineEvents(storage, actor)).toMatchObject([event]);
    expect(readOfflineEvents(storage, randomUUID())).toEqual([]);
    expect(JSON.stringify(readOfflineEvents(storage, actor))).not.toMatch(/sc_[A-Za-z0-9_-]{32}|card_[A-Za-z0-9_-]{32}/);
    expect(() => acknowledgeOfflineEvent(storage, event.eventId)).toThrow(/pending/i);
    resolveOfflineEvent(storage, event.eventId, { status: "accepted", balance: 1 });
    acknowledgeOfflineEvent(storage, event.eventId);
    expect(readOfflineEvents(storage, actor)).toEqual([]);
  });

  it("keeps only the human card number for display, never a scan code, and still reads older events without one", () => {
    const storage = memoryStorage();
    const actor = randomUUID();
    const older = pending(actor);
    addOfflineEvent(storage, older);
    const labelled = { ...pending(actor), cardLocator: "K-7QX2MA" };
    addOfflineEvent(storage, labelled);
    expect(readOfflineEvents(storage, actor).map(item => item.cardLocator)).toEqual([undefined, "K-7QX2MA"]);
    expect(() => addOfflineEvent(storage, { ...pending(actor), cardLocator: "sc_abcdefghijklmnopqrstuvwx" })).toThrow();
    expect(() => addOfflineEvent(storage, { ...pending(actor), cardLocator: "K-0O1IL2" })).toThrow();
    expect(readOfflineEvents(storage, actor)).toHaveLength(2);
  });

  it("caps unreviewed events and refuses a corrupt store instead of silently discarding awards", () => {
    const storage = memoryStorage();
    const actor = randomUUID();
    for (let index = 0; index < 20; index++) addOfflineEvent(storage, pending(actor));
    expect(() => addOfflineEvent(storage, pending(actor))).toThrow(/limit/i);
    storage.setItem("looplocal.offline.events.v1", "not-json");
    expect(() => readOfflineEvents(storage, actor)).toThrow(/unreadable/i);
  });
});

describe("the refused row an online award makes up for (Design, #451)", () => {
  const actor = randomUUID(), card = randomUUID();
  const refused = (minutesAgo: number, award: { quantity: number } | { purchaseAmountMinor: number; ruleVersionId: string }, membershipId = card) =>
    ({ ...pending(actor), membershipId, eventAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(), award, state: "rejected" as const, reason: "LEASE_EXPIRED" });

  it("checks off one row per award, so two refused stamps and one online stamp leave one reminder", () => {
    const storage = memoryStorage();
    const older = refused(10, { quantity: 1 }), newer = refused(5, { quantity: 1 });
    // Queued pending, then refused by the sync, as on the till.
    for (const item of [newer, older]) { addOfflineEvent(storage, { ...item, state: "pending", reason: undefined }); resolveOfflineEvent(storage, item.eventId, { status: "rejected", reason: "LEASE_EXPIRED" }); }
    const first = refusedRowFor(readOfflineEvents(storage, actor), card, { quantity: 1 });
    expect(first?.eventId).toBe(older.eventId);
    acknowledgeOfflineEvent(storage, first!.eventId);
    expect(readOfflineEvents(storage, actor).map(item => item.eventId)).toEqual([newer.eventId]);
  });

  it("checks off only a row with the same award, never another card's, a pending row, a closed card or a revoked cashier", () => {
    const rule = randomUUID();
    const two = refused(10, { quantity: 2 }), purchase = refused(8, { purchaseAmountMinor: 1670, ruleVersionId: rule }), one = refused(5, { quantity: 1 });
    const list = [two, purchase, one, refused(20, { quantity: 1 }, randomUUID()), { ...pending(actor), membershipId: card }];
    expect(refusedRowFor(list, card, { quantity: 1 })?.eventId).toBe(one.eventId);
    expect(refusedRowFor(list, card, { purchaseAmountMinor: 1670, ruleVersionId: randomUUID() })?.eventId).toBe(purchase.eventId);
    expect(refusedRowFor(list, card, { quantity: 3 })).toBeUndefined();
    expect(refusedRowFor(list, randomUUID(), { quantity: 1 })).toBeUndefined();
    // A 1-stamp award must not hide a refused 2-stamp row: one stamp is still owed.
    expect(refusedRowFor([two], card, { quantity: 1 })).toBeUndefined();
    const revoked = { ...refused(30, { quantity: 1 }), reason: "STAFF_REVOKED" }, closed = { ...refused(25, { quantity: 1 }), reason: "CARD_CLOSED" };
    expect(refusedRowFor([revoked, closed], card, { quantity: 1 })).toBeUndefined();
    expect(refusedRowFor([revoked, closed, one], card, { quantity: 1 })?.eventId).toBe(one.eventId);
  });
});
