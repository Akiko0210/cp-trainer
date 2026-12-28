import { startConnect, startSignIn } from "@/lib/oauth";

// GitHub. GET signs in; POST connects GitHub to the signed-in account.
export const GET = (req: Request) => startSignIn(req, "github");
export const POST = (req: Request) => startConnect(req, "github");
