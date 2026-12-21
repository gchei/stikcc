import { test } from "node:test";
import assert from "node:assert/strict";
import { HOP_REACTIONS, groupReactions, isReaction, joinNames, reactionText, textPacketMeta } from "../web/reactions.js";

const textPacket = (data) => ({ id: 0x80000001, payloadVariant: { case: "decoded", value: { portnum: 1, ...data } } });

test("a text packet's reaction fields come from the raw packet", () => {
  assert.deepEqual(textPacketMeta(textPacket({ emoji: 1, replyId: 0x90000002 })), {
    id: 0x80000001,
    emoji: 1,
    replyId: 0x90000002,
  });
  assert.deepEqual(textPacketMeta(textPacket({})), { id: 0x80000001, emoji: 0, replyId: 0 });
  // Not text, or not readable: nothing to say.
  assert.equal(textPacketMeta({ id: 1, payloadVariant: { case: "decoded", value: { portnum: 70 } } }), null);
  assert.equal(textPacketMeta({ id: 1, payloadVariant: { case: "encrypted", value: new Uint8Array(4) } }), null);
  assert.equal(textPacketMeta(undefined), null);
});

test("a reaction needs both the emoji flag and the message it answers", () => {
  assert.equal(isReaction({ emoji: 1, replyId: 5 }), true);
  assert.equal(isReaction({ emoji: 0, replyId: 5 }), false); // a reply, not a reaction
  assert.equal(isReaction({ emoji: 1, replyId: 0 }), false);
  assert.equal(isReaction(null), false);
});

test("reactions group by emoji, each person counted once", () => {
  const me = 0x7e57a0e7;
  const groups = groupReactions([
    { emoji: "👍", from: 0x7e57c0a6 },
    { emoji: "❤️", from: 0x7e57b0ba },
    { emoji: "👍", from: me, mine: true, status: "sending" },
    { emoji: "👍", from: 0x7e57c0a6 }, // the same person again
  ]);
  assert.deepEqual(groups, [
    { emoji: "👍", from: [0x7e57c0a6, me], mine: true, sending: true },
    { emoji: "❤️", from: [0x7e57b0ba], mine: false, sending: false },
  ]);
  assert.deepEqual(groupReactions(undefined), []);
});

test("an odd reaction is cut short; real emoji, joined ones included, are kept whole", () => {
  assert.equal(reactionText(" 👍 "), "👍");
  assert.equal(reactionText("👨‍👩‍👧"), "👨‍👩‍👧"); // one family emoji, five code points
  assert.equal(reactionText("hahahaha"), "haha…");
  for (const n of HOP_REACTIONS) assert.equal(reactionText(n), n); // keycaps are one character each
});

test("the hop numbers are the keycap emoji 0 to 7", () => {
  assert.deepEqual(
    HOP_REACTIONS.map((e) => [...e].map((c) => c.codePointAt(0).toString(16))),
    [0, 1, 2, 3, 4, 5, 6, 7].map((n) => [(0x30 + n).toString(16), "fe0f", "20e3"]),
  );
});

test("names read as a list", () => {
  assert.equal(joinNames([]), "");
  assert.equal(joinNames(["You"]), "You");
  assert.equal(joinNames(["Ana", "You"]), "Ana and You");
  assert.equal(joinNames(["Ana", "Bo", "You"]), "Ana, Bo and You");
});
