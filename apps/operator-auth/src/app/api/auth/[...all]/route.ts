import { toNextJsHandler } from "better-auth/next-js";
import { auth } from "@/server/auth";

// Tylko trasy z ALLOWED_PATHS (operator-rules.ts); reszta biblioteki odpowiada 404.
export const { GET, POST } = toNextJsHandler(auth);
