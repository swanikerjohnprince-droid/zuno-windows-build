/**
 * Browser stand-in for `@tauri-apps/plugin-dialog`.
 *
 * The desktop build returns a filesystem *path* from a native picker, and the app then
 * stores that path and hands it back later to read the file, read its tags, or scan a
 * folder.
 *
 * A browser cannot do that. The File System Access API hands back an opaque
 * `FileSystemHandle` that only survives if it is kept somewhere — so the picker
 * registers the handle and returns a short id instead of a path. The app stores and
 * passes the id around exactly as it passed a path, and the bridge resolves it back to
 * the handle when the file is actually read.
 *
 * Chromium browsers get the real thing (`showOpenFilePicker`, `showDirectoryPicker`,
 * `showSaveFilePicker`). Everywhere else this falls back to an `<input type="file">` for
 * reading and a download for saving.
 */

import { registerHandle } from "./core";

export type DialogFilter = {
  name: string;
  extensions: string[];
};

export type OpenDialogOptions = {
  title?: string;
  multiple?: boolean;
  directory?: boolean;
  defaultPath?: string;
  filters?: DialogFilter[];
  canCreateDirectories?: boolean;
};

export type SaveDialogOptions = {
  title?: string;
  defaultPath?: string;
  filters?: DialogFilter[];
};

export type MessageDialogOptions = {
  title?: string;
  kind?: "info" | "warning" | "error";
  message: string;
};

function acceptFor(options: OpenDialogOptions): string {
  if (!options.filters?.length) return "";
  const extensions = options.filters.flatMap((filter) => filter.extensions);
  return extensions.length ? `.${extensions.join(",.")}` : "";
}

function hasFileSystemAccess(): boolean {
  return typeof window.showOpenFilePicker === "function";
}

/** The `<input type="file">` fallback, for browsers without the File System Access API. */
function pickWithInput(accept: string, multiple: boolean): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.multiple = multiple;
    input.style.display = "none";
    document.body.appendChild(input);

    let settled = false;
    const finish = (files: File[]) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(files);
    };

    input.addEventListener("change", () => {
      finish(input.files ? Array.from(input.files) : []);
    });
    // A cancelled picker fires `cancel` in Chromium; older browsers just leave the
    // dialog open, in which case the promise resolves empty when the page changes.
    input.addEventListener("cancel", () => finish([]));
    window.addEventListener("focus", () => {
      window.setTimeout(() => {
        if (!input.files?.length) finish([]);
      }, 500);
    }, { once: true });

    input.click();
  });
}

export async function open(options: OpenDialogOptions = {}): Promise<string | string[] | null> {
  try {
    if (options.directory) {
      if (typeof window.showDirectoryPicker === "function") {
        const handle = await window.showDirectoryPicker({ id: "zuno-music-folder" });
        return registerHandle(handle);
      }
      // A browser without directory access can still pick files.
      const files = await pickWithInput(acceptFor(options), false);
      return files.length ? registerHandle(files[0] as unknown as FileSystemHandle) : null;
    }

    if (hasFileSystemAccess()) {
      const pick = window.showOpenFilePicker;
      if (!pick) return null;
      const handles = await pick({
        multiple: options.multiple ?? false,
        types: options.filters?.length
          ? options.filters.map((filter) => ({
            description: filter.name,
            accept: { "application/octet-stream": filter.extensions.map((ext) => `.${ext}`) },
          }))
          : undefined,
      });
      const ids = handles.map((handle) => registerHandle(handle));
      if (!ids.length) return null;
      return options.multiple ? ids : ids[0];
    }

    const files = await pickWithInput(acceptFor(options), options.multiple ?? false);
    if (!files.length) return null;
    const ids = files.map((file) => registerHandle(file as unknown as FileSystemHandle));
    return options.multiple ? ids : ids[0];
  } catch (error) {
    // A cancelled picker throws; that is not an error the app should report.
    if (error instanceof DOMException && error.name === "AbortError") return null;
    throw error;
  }
}

export async function save(options: SaveDialogOptions = {}): Promise<string | null> {
  try {
    if (typeof window.showSaveFilePicker === "function") {
      const handle = await window.showSaveFilePicker({
        suggestedName: options.defaultPath,
        types: options.filters?.length
          ? options.filters.map((filter) => ({
            description: filter.name,
            accept: { "application/octet-stream": filter.extensions.map((ext) => `.${ext}`) },
          }))
          : undefined,
      });
      return registerHandle(handle);
    }

    // No save picker: the caller writes through `write_text_file`, which needs a handle,
    // so the fallback hands back a fresh, empty file the browser will download.
    const name = options.defaultPath ?? "download.txt";
    const blob = new Blob([], { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    URL.revokeObjectURL(url);
    return null;
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return null;
    throw error;
  }
}

export async function message(options: MessageDialogOptions): Promise<void> {
  window.alert(options.message);
}

export async function confirm(options: MessageDialogOptions): Promise<boolean> {
  return window.confirm(options.message);
}

export async function ask(_options: MessageDialogOptions): Promise<string | null> {
  return window.prompt(_options.message) ?? null;
}
