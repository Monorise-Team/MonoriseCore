import { AddFirstKey } from "./AddFirstKey";

export const metadata = { title: "Dodaj klucz — Monorise dla operatorów" };

/** Strona z jednorazowego linku. Token jest po znaku #, więc czyta go dopiero przeglądarka. */
export default function AddKeyPage() {
  return <AddFirstKey />;
}
