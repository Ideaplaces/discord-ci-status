// The orchestration: given inputs, env and a client, post or clean up.
// Returns what it did so the entry point and the tests can report it.

import { failurePayload, parseWebhook, staleMessages, streamKey } from "./lib.js";

export async function run({ inputs, env, event, client, log = console.log, warn = console.warn }) {
  const status = (inputs.status || "").toLowerCase();
  if (!inputs.webhook) {
    log("no webhook configured, nothing to do");
    return { action: "none" };
  }
  const { id, token } = parseWebhook(inputs.webhook);
  const key = inputs.key || streamKey(env);

  if (status === "failure") {
    // A red that repeats a red already in the channel (a nightly failing a
    // second night) replaces it and mentions nobody: the ping is for the
    // moment something breaks, and the channel is the list of what is broken
    // now, one message per key. Without a bot token the channel cannot be read,
    // so every red posts and pings, as before.
    const earlier = inputs.botToken ? await sameKeyMessages(client, inputs.botToken, id, token, key) : [];
    const repeat = earlier.length > 0;
    const payload = failurePayload({
      env,
      event,
      key,
      title: inputs.title,
      description: inputs.description,
      footer: inputs.footer,
      mention: repeat ? "" : inputs.mention,
    });
    const posted = await client.post(id, token, payload);
    for (const m of earlier) {
      await client.deleteOwn(id, token, m.id);
      log(`replaced earlier failure ${m.id} for ${key}`);
    }
    log(`posted failure ${posted?.id || ""} for ${key}${repeat ? " (a repeat: no mention)" : ""}`);
    return { action: repeat ? "replaced" : "posted", key, messageId: posted?.id, deleted: earlier.map((m) => m.id) };
  }

  if (status !== "success") {
    log(`status ${status || "(empty)"}: nothing to post, nothing to clear`);
    return { action: "none", key };
  }

  if (!inputs.botToken) {
    warn("success, but no bot-token given: earlier failures stay in the channel");
    return { action: "none", key };
  }
  const stale = await sameKeyMessages(client, inputs.botToken, id, token, key);
  for (const m of stale) {
    await client.deleteOwn(id, token, m.id);
    log(`deleted failure ${m.id} (${m.embeds?.[0]?.title || ""})`);
  }
  log(`cleared ${stale.length} earlier failure${stale.length === 1 ? "" : "s"} for ${key}`);
  return { action: "cleared", key, deleted: stale.map((m) => m.id) };
}

// The messages this webhook posted for this key, read from the channel with the bot token.
async function sameKeyMessages(client, botToken, id, token, key) {
  const info = await client.webhookInfo(id, token);
  const messages = await client.channelMessages(botToken, info.channel_id);
  return staleMessages(messages, id, key);
}
