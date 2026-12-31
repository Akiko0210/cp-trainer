import { finish } from "@/lib/oauth";

export const GET = (req: Request) => finish(req, "google");
