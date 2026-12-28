import { startConnect, startSignIn } from "@/lib/oauth";

// GET signs in; POST connects Google to the signed-in account.
export const GET = (req: Request) => startSignIn(req, "google");
export const POST = (req: Request) => startConnect(req, "google");
