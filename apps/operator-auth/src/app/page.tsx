import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getOperatorAccount } from "@/server/account";
import { auth } from "@/server/auth";
import { OperatorAccount } from "./OperatorAccount";

export const dynamic = "force-dynamic";
export const metadata = { title: "Twoje klucze — Monorise dla operatorów" };

export default async function HomePage() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const account = await getOperatorAccount(session.user.id);
  return <OperatorAccount name={session.user.name} email={session.user.email} {...account} />;
}
