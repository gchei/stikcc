// Reactions ("tapbacks"), as Meshtastic apps send them: a text message whose Data has `emoji`
// set and `reply_id` naming the message it answers, with the emoji as its text. Apps show
// them under that message rather than as messages of their own.

export const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
// Keycap numbers: the usual answer to a radio test is how many hops away it was heard, 0 for direct.
export const HOP_REACTIONS = ["0️⃣", "1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣", "7️⃣"];
const PORTNUM_TEXT = 1; // PortNum.TEXT_MESSAGE_APP
const MAX_GRAPHEMES = 4; // a reaction is one emoji; this keeps an odd one from flooding the chip

/**
 * The reaction fields of a raw MeshPacket, or null if it isn't a text message we can read.
 * The SDK's message event leaves them out, so they're read from the raw packet before it.
 */
export function textPacketMeta(mp) {
  const d = mp?.payloadVariant?.case === "decoded" ? mp.payloadVariant.value : null;
  if (d?.portnum !== PORTNUM_TEXT) return null;
  return { id: mp.id >>> 0, emoji: (d.emoji ?? 0) >>> 0, replyId: (d.replyId ?? 0) >>> 0 };
}

export const isReaction = (meta) => Boolean(meta?.emoji && meta?.replyId);

/** A reaction's text as shown: trimmed, and cut to a few characters. */
export function reactionText(text) {
  const t = String(text ?? "").trim();
  const parts = [...new Intl.Segmenter().segment(t)].map((s) => s.segment);
  return parts.length > MAX_GRAPHEMES ? parts.slice(0, MAX_GRAPHEMES).join("") + "…" : t;
}

/**
 * A message's reactions grouped by emoji, in the order each emoji first came. Each group lists
 * who reacted once, however often they sent it, and says whether one of them is us.
 * @param {Array<{emoji: string, from: number, mine?: boolean, status?: string}>} reactions
 * @returns {Array<{emoji: string, from: number[], mine: boolean, sending: boolean}>}
 */
export function groupReactions(reactions = []) {
  const groups = new Map();
  for (const r of reactions) {
    const g = groups.get(r.emoji) ?? { emoji: r.emoji, from: [], mine: false, sending: false };
    if (!g.from.includes(r.from)) g.from.push(r.from);
    if (r.mine) {
      g.mine = true;
      if (r.status === "sending") g.sending = true;
    }
    groups.set(r.emoji, g);
  }
  return [...groups.values()];
}

/** "Ana", "Ana and Bo", "Ana, Bo and Cy". */
export function joinNames(names) {
  if (names.length < 2) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
