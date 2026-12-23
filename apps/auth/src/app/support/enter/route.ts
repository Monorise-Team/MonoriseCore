import { APIError } from "better-auth/api";
import { type NextRequest, NextResponse } from "next/server";
import { auth } from "@/server/auth";
import { config } from "@/server/config";
import { findSignInReturn } from "@/server/return-to-product";
import { isAdminOrigin } from "@/server/support";

const redirect = (target: string | URL) =>
  NextResponse.redirect(target, { status: 303, headers: { "Cache-Control": "no-store" } });

/**
 * Operator wchodzi do aplikacji firmy w trybie wsparcia (ADR-0119): formularz `POST` z MonoriseAdmin z jednorazowym
 * biletem w polu `ticket`. Potem zwykłe logowanie tej aplikacji, od razu z sesją wsparcia.
 */
export async function POST(request: NextRequest) {
  const refused = () => redirect(new URL("/support/expired", config.authUrl));
  if (!(await isAdminOrigin(request.headers.get("origin")))) return refused();
  const ticket = await request.formData().then(
    (form) => form.get("ticket"),
    () => null,
  );
  if (typeof ticket !== "string") return refused();
  try {
    const { response, headers } = await auth.api.enterSupport({
      body: { ticket },
      headers: request.headers,
      returnHeaders: true,
    });
    const product = await findSignInReturn(response.clientId);
    if (!product) return refused();
    const next = redirect(product.url);
    for (const cookie of headers.getSetCookie()) next.headers.append("set-cookie", cookie);
    return next;
  } catch (error) {
    if (error instanceof APIError) return refused();
    throw error;
  }
}
