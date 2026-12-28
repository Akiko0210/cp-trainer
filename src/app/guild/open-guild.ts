/** Make a guild the active one and go to it, or to a page in it. Resolves only on failure, to the message to show. */
export async function openGuild(guildId: number, path = "/guild"): Promise<string> {
  try {
    const res = await fetch("/api/guild", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ guildId }),
    });
    if (res.ok) {
      window.location.assign(path);
      return new Promise(() => {});
    }
    const body = await res.json().catch(() => null);
    return body?.error ?? "Could not open that guild.";
  } catch {
    return "Could not reach CP Trainer.";
  }
}
