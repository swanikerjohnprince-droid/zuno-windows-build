/**
 * Browser stand-in for `@tauri-apps/api/app`.
 */

import { BUILD_VERSION } from "./buildTarget";

/** The web build's version, read from the injected build constant. */
export async function getVersion(): Promise<string> {
  return BUILD_VERSION;
}

export async function getName(): Promise<string> {
  return "Zuno";
}

export async function getTauriVersion(): Promise<string> {
  return "web";
}
