"use client";
import { createContext, useContext, type ReactNode } from "react";
import type { MailApi } from "./api";

const ApiContext = createContext<MailApi | null>(null);

export function ApiProvider({ api, children }: { api: MailApi; children: ReactNode }) {
  return <ApiContext.Provider value={api}>{children}</ApiContext.Provider>;
}

export function useApi(): MailApi {
  const api = useContext(ApiContext);
  if (!api) throw new Error("useApi outside ApiProvider");
  return api;
}
