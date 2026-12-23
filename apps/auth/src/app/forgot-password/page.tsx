import { isPhoneClient } from "@/server/return-to-product";
import { ForgotPasswordForm } from "./ForgotPasswordForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Zmiana hasła — Monorise" };

export default async function ForgotPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ client_id?: string | string[] }>;
}) {
  const { client_id: clientId } = await searchParams;
  return <ForgotPasswordForm phone={await isPhoneClient(clientId)} />;
}
