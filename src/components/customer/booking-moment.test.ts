import { afterEach, describe, expect, it, vi } from "vitest";
import { FIRST_OPEN_WINDOW_MS, invitePrompt, JOINED_WINDOW_MS, joinedPill, keepShare, laterMark, markJoined, MOMENT_PILL_MS, momentFor, peekJoined, readSeen, referralHoldFor, referralPlace, takeJoined, unseenAwards } from "./booking-moment";

const now = Date.parse("2026-11-10T12:00:00Z");
const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
const award = (minutesAgo: number, delta = 1) => ({ kind: "award", delta, createdAt: at(minutesAgo) });
// What the server adds to a card read while STAMP_ANIMATION_ENABLED is on.
const on = { referralDue: false };

describe("the bookings a device has not shown yet", () => {
  it("adds up every booking since the record, bonuses included", () => {
    expect(unseenAwards([award(1), award(1, 1), award(300)], at(60), now)).toEqual({ credited: 2, newest: at(1) });
  });
  it("shows nothing twice: a booking at or before the record is seen", () => {
    expect(unseenAwards([award(5)], at(5), now).credited).toBe(0);
  });
  it("never plays for a redemption or a correction, and stops counting below one", () => {
    expect(unseenAwards([{ kind: "redemption", delta: -8, createdAt: at(1) }, award(2)], at(60), now).credited).toBe(0);
    expect(unseenAwards([award(1, 24), { kind: "reversal", delta: -1, createdAt: at(2) }, award(3)], at(60), now).credited).toBe(24);
    expect(unseenAwards([{ kind: "award", delta: 0, createdAt: at(1) }], at(60), now).credited).toBe(0);
  });
  it("on a device without a record, plays only for a booking from the last ten minutes", () => {
    expect(unseenAwards([award(9)], null, now).credited).toBe(1);
    expect(unseenAwards([award(FIRST_OPEN_WINDOW_MS / 60_000 + 1)], null, now).credited).toBe(0);
  });
  it("names the newest entry as the next record, whatever it is, and none for an empty card", () => {
    expect(unseenAwards([{ kind: "redemption", delta: -8, createdAt: at(1) }, award(2)], null, now).newest).toBe(at(1));
    expect(unseenAwards([], null, now)).toEqual({ credited: 0, newest: null });
  });
});

describe("what one read of the card may celebrate", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it("with the card open: a booking plays, never for more than the balance grew", () => {
    expect(momentFor({ activity: [award(0)], balance: 5, stampMoment: on }, { balance: 4, seenAt: at(30) }, now).credited).toBe(1);
    expect(momentFor({ activity: [award(0), award(0)], balance: 5, stampMoment: on }, { balance: 4, seenAt: at(30) }, now).credited).toBe(1);
  });
  it("an undone redemption or a correction grows the balance and plays nothing", () => {
    const undo = { kind: "reversal", delta: 8, createdAt: at(0) };
    expect(momentFor({ activity: [undo, award(40)], balance: 9, stampMoment: on }, { balance: 1, seenAt: at(30) }, now).credited).toBe(0);
  });
  it("a booking the tap page already showed does not play again on the open card", () => {
    expect(momentFor({ activity: [award(1)], balance: 5, stampMoment: on }, { balance: 4, seenAt: laterMark(at(30), at(-1)) }, now).credited).toBe(0);
  });
  it("on the first read the record decides; with storage blocked nothing plays, on any reload", () => {
    expect(momentFor({ activity: [award(2)], balance: 5, stampMoment: on }, { balance: null, seenAt: at(30) }, now).credited).toBe(1);
    expect(momentFor({ activity: [award(2)], balance: 5, stampMoment: on }, { balance: null, seenAt: null }, now).credited).toBe(1);
    expect(momentFor({ activity: [award(2)], balance: 5, stampMoment: on }, { balance: null, seenAt: undefined }, now).credited).toBe(0);
  });
  it("with storage blocked the open card still plays a booking that arrives", () => {
    expect(momentFor({ activity: [award(0), award(20)], balance: 5, stampMoment: on }, { balance: 4, seenAt: laterMark(at(20), undefined) }, now).credited).toBe(1);
  });
  it("tells a missing record from blocked storage", () => {
    vi.stubGlobal("localStorage", { getItem: () => null });
    expect(readSeen("K-TEST01")).toBeNull();
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("blocked"); } });
    expect(readSeen("K-TEST01")).toBeUndefined();
  });
  it("takes the later of two marks", () => {
    expect(laterMark(at(5), at(1))).toBe(at(1));
    expect(laterMark(null, at(3))).toBe(at(3));
    expect(laterMark(undefined, null)).toBeNull();
  });
});

describe("STAMP_ANIMATION_ENABLED off: the read carries no stampMoment (ENG-206)", () => {
  it("plays no moment and names no record to store, on the first read and on a later one", () => {
    expect(momentFor({ activity: [award(1)], balance: 5 }, { balance: null, seenAt: null }, now)).toEqual({ credited: 0, newest: null });
    expect(momentFor({ activity: [award(0)], balance: 5 }, { balance: 4, seenAt: at(30) }, now)).toEqual({ credited: 0, newest: null });
  });
  it("keeps the referral block where it was, whatever the card's bookings", () => {
    expect(referralPlace(undefined)).toBe("below");
  });
});

describe("the referral block while the flag is on", () => {
  const share = { shareUrl: "https://example.test/join/x?ref=ref_1" };
  it("is neither rendered nor fetched before the second team-confirmed booking, and stands under the card from it on", () => {
    expect(referralPlace({ referralDue: false })).toBeNull();
    expect(referralPlace({ referralDue: true, referral: share })).toBe("card");
  });
  it("is not rendered when the read brings nothing to share (the shop has referrals off)", () => {
    expect(referralPlace({ referralDue: true })).toBeNull();
  });
  it("keeps the share across the open card's timed re-reads, which bring none (ENG-218)", () => {
    const untimed = { balance: 3, stampMoment: { referralDue: true, referralNew: false, referral: share } };
    const timed = { balance: 4, stampMoment: { referralDue: true, referralNew: false } };
    expect(keepShare(timed, share)).toEqual({ balance: 4, stampMoment: { referralDue: true, referralNew: false, referral: share } });
    expect(referralPlace(keepShare(timed, share).stampMoment)).toBe("card");
    // A read that brings its own share keeps it; nothing held means nothing added; a card that is no longer due gets none.
    const fresher = { shareUrl: "https://example.test/join/x?ref=ref_2" };
    expect(keepShare({ ...untimed, stampMoment: { ...untimed.stampMoment, referral: fresher } }, share).stampMoment.referral).toBe(fresher);
    expect(keepShare(timed, undefined)).toBe(timed);
    const undone = { balance: 1, stampMoment: { referralDue: false, referralNew: false } };
    expect(keepShare(undone, share)).toBe(undone);
    // With the flag off there is no field and nothing changes.
    const off: { balance: number; stampMoment?: { referralDue: boolean; referralNew: boolean } } = { balance: 4 };
    expect(keepShare(off, share)).toBe(off);
  });
  it("is held shut only on the visit whose booking is the second, until that stamp has landed", () => {
    expect(referralHoldFor({ referralNew: true }, { stepped: false })).toBe("held");
    expect(referralHoldFor({ referralNew: true }, { stepped: true })).toBe("released");
  });
  it("stands in the first paint on the third booking's visit and on every visit without a moment", () => {
    expect(referralHoldFor({ referralNew: false }, { stepped: false })).toBe("none");
    expect(referralHoldFor({ referralNew: true }, null)).toBe("none");
    expect(referralHoldFor(undefined, { stepped: false })).toBe("none");
    // ENG-218: due on a timed re-read, the share is still on its way. The block stands shut in its place and opens once,
    // with the stamp or when the share is there, never in a single frame.
    expect(referralPlace({ referralDue: true }, true)).toBe("card");
    expect(referralPlace({ referralDue: false }, true)).toBeNull();
    expect(referralPlace(undefined, true)).toBe("below");
    expect(referralHoldFor({ referralNew: true }, { stepped: false }, true)).toBe("held");
    expect(referralHoldFor({ referralNew: false }, { stepped: false }, true)).toBe("released");
    expect(referralHoldFor({ referralNew: true }, null, true)).toBe("released");
  });
});

describe("what opens „Freunde einladen“ by itself", () => {
  it("is the second booking, then a reward just redeemed, each its own prompt; anything else opens nothing", () => {
    const redeemed = { kind: "redeem", createdAt: "2026-12-10T10:00:00.000Z" };
    expect(invitePrompt({ stampMoment: { referralNew: true }, activity: [redeemed] })).toBe("second-visit");
    expect(invitePrompt({ stampMoment: { referralNew: false }, activity: [redeemed] })).toBe("redeem:2026-12-10T10:00:00.000Z");
    expect(invitePrompt({ activity: [redeemed] })).toBe("redeem:2026-12-10T10:00:00.000Z");
    expect(invitePrompt({ stampMoment: { referralNew: false }, activity: [{ kind: "award", createdAt: "2026-12-10T11:00:00.000Z" }, redeemed] })).toBeUndefined();
    expect(invitePrompt({ activity: [] })).toBeUndefined();
  });
});

describe("the card page after the join page (ENG-205)", () => {
  it("opens as a return once, within a few seconds of the join, and keeps the mark in the page's memory only", () => {
    const stored: string[] = [];
    const spy = { getItem: () => null, setItem: (key: string) => { stored.push(key); }, removeItem: () => {} };
    vi.stubGlobal("sessionStorage", spy);
    vi.stubGlobal("localStorage", spy);
    const at = Date.parse("2026-11-10T12:00:00Z");
    expect(peekJoined(at)).toBe(false);
    markJoined(at);
    // Nothing is written to the browser's storage: no card link, no card number, not even the time (ENG-214).
    expect(stored).toEqual([]);
    // Peeking (the card page's paint before its read) does not use the mark up.
    expect([peekJoined(at + 500), peekJoined(at + 900)]).toEqual([true, true]);
    expect(takeJoined(at + 1000)).toBe(true);
    expect([takeJoined(at + 1100), peekJoined(at + 1100)]).toEqual([false, false]);
    // A mark older than the window (the tab was left open, another card is opened later) no longer counts.
    markJoined(at);
    expect([peekJoined(at + JOINED_WINDOW_MS), takeJoined(at + JOINED_WINDOW_MS)]).toEqual([false, false]);
    expect(takeJoined(at + 1)).toBe(true); // leave no mark behind for the next test
    vi.unstubAllGlobals();
  });
  it("celebrates nothing on that first read: a booking made before the join page's mark counts as seen", () => {
    const now = Date.parse("2026-11-10T12:00:00Z");
    const read = { balance: 2, activity: [{ kind: "award", delta: 2, createdAt: new Date(now - 1500).toISOString() }], stampMoment: {} };
    expect(momentFor(read, { balance: null, seenAt: null }, now).credited).toBe(2);
    expect(momentFor(read, { balance: null, seenAt: new Date(now).toISOString() }, now).credited).toBe(0);
  });
  it("ENG-207: carries the Startbonus pill to the card page for the rest of its 6 s, in the page's memory only", () => {
    const stored: string[] = [];
    const spy = { getItem: () => null, setItem: (key: string) => { stored.push(key); }, removeItem: () => {} };
    vi.stubGlobal("sessionStorage", spy);
    vi.stubGlobal("localStorage", spy);
    const at = Date.parse("2026-11-10T12:00:00Z");
    // The pill dropped in 220 ms after the answer; the join page marks 600 ms later, when it leaves.
    markJoined(at + 820, { credited: 2, points: false, at: at + 220 });
    expect(stored).toEqual([]);
    expect(joinedPill(at + 900)).toEqual({ credited: 2, points: false, until: at + 220 + MOMENT_PILL_MS });
    // The same object on every read, so the card page's store read is stable; taking the return leaves the pill its time.
    expect(joinedPill(at + 901)).toBe(joinedPill(at + 902));
    expect(takeJoined(at + 1000)).toBe(true);
    expect(joinedPill(at + 220 + MOMENT_PILL_MS - 1)?.credited).toBe(2);
    expect(joinedPill(at + 220 + MOMENT_PILL_MS)).toBeNull();
    // A join without a Startbonus hands nothing over, and clears an older pill.
    markJoined(at + 2000);
    expect(joinedPill(at + 2001)).toBeNull();
    expect(takeJoined(at + 2001)).toBe(true);
    vi.unstubAllGlobals();
  });
});
