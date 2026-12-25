import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import Editor from "./Editor";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ problem?: string; round?: string }>;
}) {
  const user = await getSessionUser();
  if (!user) redirect("/signin");
  const params = await searchParams;
  return (
    <Editor
      user={user.id}
      initial={params.problem ?? ""}
      round={params.round ? Number(params.round) : undefined}
    />
  );
}
