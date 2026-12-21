import { test } from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../web/app-store.js";

const ME = 0x7e57a0e7;
const ANA = 0x7e57c0a6;
const BO = 0x7e57b0ba;

function memoryStorage(initial = {}) {
  const items = { ...initial };
  return { getItem: (k) => items[k] ?? null, setItem: (k, v) => (items[k] = v), items };
}

const hello = { id: 101, from: ANA, to: ME, text: "hello", ts: 1000, mine: false };

test("a reaction attaches to the message it answers, once", () => {
  const store = createStore(ME, memoryStorage());
  store.add("dm:1", { ...hello });
  const like = { id: 201, from: BO, emoji: "👍", ts: 2000 };
  assert.equal(store.react("dm:1", 101, like), true);
  assert.equal(store.react("dm:1", 101, { ...like }), false); // heard twice
  assert.deepEqual(store.messages("dm:1")[0].reactions, [like]);
  assert.equal(store.messages("dm:1").length, 1); // not a message of its own
});

test("a reaction to a message that isn't here says so", () => {
  const store = createStore(ME, memoryStorage());
  store.add("dm:1", { ...hello });
  assert.equal(store.react("dm:1", 999, { id: 202, from: BO, emoji: "👍", ts: 2000 }), null);
  assert.equal(store.react("dm:2", 101, { id: 203, from: BO, emoji: "👍", ts: 2000 }), null); // another conversation
});

test("a reaction kept as a note isn't unread, and can't itself be reacted to", () => {
  const store = createStore(ME, memoryStorage());
  store.add("ch:0", { id: 301, from: ANA, to: 0xffffffff, text: "👍", ts: 3000, mine: false, reactionTo: 999 });
  assert.equal(store.unread("ch:0"), 0);
  assert.equal(store.react("ch:0", 301, { id: 302, from: BO, emoji: "❤️", ts: 3100 }), null);
  store.add("ch:0", { id: 303, from: ANA, to: 0xffffffff, text: "hi", ts: 3200, mine: false });
  assert.equal(store.unread("ch:0"), 1);
});

test("a reply finds the message it quotes, but not a note", () => {
  const store = createStore(ME, memoryStorage());
  store.add("ch:0", { id: 601, from: ANA, to: 0xffffffff, text: "radio check", ts: 6000, mine: false });
  store.add("ch:0", { id: 602, from: BO, to: 0xffffffff, text: "👍", ts: 6100, mine: false, reactionTo: 999 });
  assert.equal(store.find("ch:0", 601).text, "radio check");
  assert.equal(store.find("ch:0", 602), undefined);
  assert.equal(store.find("ch:1", 601), undefined);
});

test("our own reaction is updated, or taken back when it fails", () => {
  const store = createStore(ME, memoryStorage());
  store.add("dm:1", { ...hello });
  store.react("dm:1", 101, { id: 401, from: ME, emoji: "👍", ts: 4000, mine: true, status: "sending" });
  store.react("dm:1", 101, { id: 402, from: ME, emoji: "❤️", ts: 4100, mine: true, status: "sending" });
  store.updateMyReaction("dm:1", 101, 401, { status: "sent" });
  store.updateMyReaction("dm:1", 101, 402, null);
  assert.deepEqual(
    store.messages("dm:1")[0].reactions.map((r) => [r.emoji, r.status]),
    [["👍", "sent"]],
  );
});

test("a reaction still sending when the page closed comes back unconfirmed", () => {
  const key = `nm.v1.chat.${ME}`;
  const saved = { "dm:1": { lastRead: 0, messages: [{ ...hello, reactions: [{ id: 501, from: ME, emoji: "👍", ts: 5000, mine: true, status: "sending" }] }] } };
  const store = createStore(ME, memoryStorage({ [key]: JSON.stringify(saved) }));
  assert.equal(store.messages("dm:1")[0].reactions[0].status, "unknown");
});

test("deleting a conversation removes its messages and unread count", () => {
  const store = createStore(ME, memoryStorage());
  store.add("dm:1", { ...hello });
  assert.equal(store.unread("dm:1"), 1);
  store.forget("dm:1");
  assert.deepEqual(store.convKeys(), []);
  assert.equal(store.unread("dm:1"), 0);
  assert.deepEqual(store.messages("dm:1"), []);
});
