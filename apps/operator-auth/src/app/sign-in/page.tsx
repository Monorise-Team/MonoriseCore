import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/server/auth";
import { SignInForm } from "./SignInForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Zaloguj się — Monorise dla operatorów" };

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Z parametrami OAuth zawsze pokazujemy przycisk: po użyciu klucza osoba wraca do MonoriseAdmin
  const fromAdmin = typeof (await searchParams).client_id === "string";
  if (!fromAdmin && (await auth.api.getSession({ headers: await headers() }))) redirect("/");
  return <SignInForm fromAdmin={fromAdmin} />;
}
