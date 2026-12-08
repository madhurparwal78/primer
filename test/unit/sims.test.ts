import { describe, expect, it } from "vitest";
import { consistentHashing, lru, matchSim, parseSequence, tokenBucket } from "@/components/sims/logic";
import { asMethod, scoreBullet } from "@/components/bullet-coach";

describe("consistentHashing", () => {
  it("mod N moves about N/(N+1) of keys, the ring about 1/(N+1)", () => {
    const r = consistentHashing(5000, 4);
    expect(r.keys).toHaveLength(5000);
    expect(r.naivePct).toBeGreaterThan(70);
    expect(r.naivePct).toBeLessThan(90);
    expect(r.ringPct).toBeGreaterThan(12);
    expect(r.ringPct).toBeLessThan(28);
    // Keys that move on the ring only ever move to the new server.
    for (const k of r.keys) if (k.ringBefore !== k.ringAfter) expect(k.ringAfter).toBe(4);
  });
  it("is deterministic", () => {
    expect(consistentHashing(300, 3)).toEqual(consistentHashing(300, 3));
  });
});

describe("tokenBucket", () => {
  it("lets a full bucket absorb a burst, then only refill", () => {
    expect(tokenBucket(5, 0, 10, 0).allowed).toBe(5);
    // 5 up front; 20 requests 100 ms apart span 1.9 s, refilling 3.8 tokens -> 3 more whole tokens.
    const r = tokenBucket(5, 2, 20, 100);
    expect(r.allowed).toBe(8);
    expect(r.rejected).toBe(12);
    expect(r.steps[0]).toMatchObject({ t: 0, before: 5, after: 4, accepted: true });
  });
  it("never exceeds capacity", () => {
    const r = tokenBucket(3, 10, 5, 1000);
    expect(r.allowed).toBe(5);
    for (const s of r.steps) expect(s.before).toBeLessThanOrEqual(3);
  });
});

describe("lru", () => {
  it("counts hits and evicts the least recently used", () => {
    const r = lru(3, parseSequence("A B C A D B E A B C"));
    // A B C miss; A hit; D evicts B; B miss evicts C; E evicts A; A miss evicts D; B hit; C miss.
    expect(r.hits).toBe(2);
    expect(r.misses).toBe(8);
    expect(r.steps[4]).toMatchObject({ key: "D", hit: false, evicted: "B", cache: ["D", "A", "C"] });
  });
  it("parses sequences loosely", () => expect(parseSequence(" a,b  c ")).toEqual(["A", "B", "C"]));
});

describe("matchSim", () => {
  it("maps topics to sims", () => {
    expect(matchSim("Consistent hashing")).toBe("hashing");
    expect(matchSim(null, "Database sharding strategies")).toBe("hashing");
    expect(matchSim("API throttling")).toBe("rate-limit");
    expect(matchSim("Caching strategies")).toBe("lru");
    expect(matchSim("Load balancers")).toBeNull();
  });
});

describe("scoreBullet", () => {
  it("flags a weak bullet and builds the XYZ hint from its own words", () => {
    const s = scoreBullet("Built a chatbot");
    expect(s).toMatchObject({ result: false, measure: false, method: false, label: "Weak" });
    expect(s?.hint).toBe("Try: Accomplished [result] as measured by [number], by building a chatbot.");
  });
  it("labels Good and Strong", () => {
    expect(scoreBullet("Reduced support wait time 40% by building a chatbot with Dialogflow")).toMatchObject({ result: true, measure: true, method: true, label: "Strong", hint: null });
    expect(scoreBullet("Reduced support wait time by 40%")).toMatchObject({ method: false, label: "Good" });
    expect(scoreBullet("Cut page load time 30% across the site")).toMatchObject({ result: true, measure: true, method: false, label: "Good" });
    expect(scoreBullet("Increased signups by redesigning onboarding using React")).toMatchObject({ measure: false, label: "Good" });
  });
  it("ignores empty bullets", () => expect(scoreBullet("  ")).toBeNull());
  it("turns past-tense verbs into the method", () => {
    expect(asMethod("Developed an API.")).toBe("developing an API");
    expect(asMethod("Led a team")).toBe("leading a team");
  });
});
