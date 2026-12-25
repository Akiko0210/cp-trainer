"use client";

import { useEffect } from "react";
import { useGuildLive } from "@/components/GuildLive";

/* Another browser tab can switch guilds while Next keeps this tab's layout mounted. */
export default function GuildTabSync({ activeId }: { activeId: number }) {
  const { guildId: streamGuildId } = useGuildLive();
  useEffect(() => {
    if (streamGuildId !== activeId) window.location.reload();
  }, [streamGuildId, activeId]);
  return null;
}
