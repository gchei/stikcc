// Chat history in localStorage, kept per node identity. The firmware doesn't hold
// messages for the client, so without this every chat would be empty after a
// reload or a node restart.

const MAX_PER_CONV = 300;

/** @param {number} myNum  this node's number; history is kept per identity */
export function createStore(myNum, storage = globalThis.localStorage) {
  const key = `nm.v1.chat.${myNum >>> 0}`;
  let data = {};
  try {
    data = JSON.parse(storage.getItem(key) || "{}");
  } catch {
    data = {};
  }
  // A send still "sending" when the page went away never got its answer.
  for (const c of Object.values(data))
    for (const m of c.messages) {
      if (m.status === "sending") m.status = "unknown";
      for (const r of m.reactions ?? []) if (r.status === "sending") r.status = "unknown";
    }

  let timer = null;
  function save() {
    clearTimeout(timer);
    timer = setTimeout(saveNow, 300);
  }
  function saveNow() {
    clearTimeout(timer);
    try {
      storage.setItem(key, JSON.stringify(data));
    } catch (e) {
      console.warn("chat history not saved:", e);
    }
  }
  const conv = (k) => (data[k] ??= { messages: [], lastRead: 0 });
  // What counts as unread: a message from someone else. A reaction to a message we don't have
  // (kept as a note, with reactionTo) doesn't.
  const isNew = (m, c) => !m.mine && m.reactionTo == null && m.ts > c.lastRead;
  /** The message a reaction answers, by packet id; the newest if two share one. */
  const reactedTo = (k, id) => data[k]?.messages.findLast((m) => m.id === id && !m.unreadable && m.reactionTo == null);

  return {
    convKeys: () => Object.keys(data),
    messages: (k) => data[k]?.messages ?? [],
    lastMessage: (k) => data[k]?.messages.at(-1),
    unread(k) {
      const c = data[k];
      return c ? c.messages.filter((m) => isNew(m, c)).length : 0;
    },
    markRead(k) {
      const c = data[k];
      if (!c || !c.messages.some((m) => isNew(m, c))) return;
      c.lastRead = Date.now();
      save();
    },
    /** Adds a message; returns false if this packet was already stored. */
    add(k, msg) {
      const c = conv(k);
      if (c.messages.some((m) => m.id === msg.id && m.from === msg.from)) return false;
      c.messages.push(msg);
      if (c.messages.length > MAX_PER_CONV) c.messages.splice(0, c.messages.length - MAX_PER_CONV);
      save();
      return true;
    },
    /** A message in the conversation by packet id (what a reply or reaction points at), or undefined. */
    find: (k, id) => reactedTo(k, id),
    /**
     * Adds a reaction to the message it answers. Returns true if added, false if it was already
     * there, or null if that message isn't in the conversation.
     * @param {{id: number, from: number, emoji: string, ts: number, mine?: boolean, status?: string}} r
     */
    react(k, messageId, r) {
      const m = reactedTo(k, messageId);
      if (!m) return null;
      m.reactions ??= [];
      if (m.reactions.some((x) => x.id === r.id && x.from === r.from)) return false;
      m.reactions.push(r);
      save();
      return true;
    },
    /** Updates one of our own reactions, found by packet id, or removes it when patch is null. */
    updateMyReaction(k, messageId, id, patch) {
      const list = reactedTo(k, messageId)?.reactions;
      const i = list?.findIndex((x) => x.mine && x.id === id) ?? -1;
      if (i < 0) return;
      if (patch) Object.assign(list[i], patch);
      else list.splice(i, 1);
      save();
    },
    /** Deletes a conversation and its messages. */
    forget(k) {
      if (!(k in data)) return;
      delete data[k];
      save();
    },
    /** Updates one of our own sent messages, found by packet id. */
    updateMine(k, id, patch) {
      const m = data[k]?.messages.find((x) => x.mine && x.id === id);
      if (!m) return;
      Object.assign(m, patch);
      save();
    },
    saveNow,
  };
}
