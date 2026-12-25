"use client";

import { useEffect } from "react";

/** Usuwa kod z adresu, żeby nie został w historii przeglądarki. */
export function ForgetQrCode() {
  useEffect(() => {
    if (window.location.hash) window.history.replaceState(window.history.state, "", window.location.pathname);
  }, []);
  return null;
}
