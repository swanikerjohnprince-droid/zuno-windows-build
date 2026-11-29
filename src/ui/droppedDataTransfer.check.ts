/**
 * Self-check for reading external drags (browser links, OS files) through a DataTransfer.
 * No test runner in this project, so:
 *
 *   npm run check
 *
 * The cases that matter: a uri-list whose comment lines come first (Firefox) or last
 * (Chrome), a dropped file's "/C:/..." entry path normalized to "C:/...", folders passing
 * through alongside files, and string items (a link drag) never counted as files.
 */
export {};

import { droppedPaths, droppedUrl, normalizeDroppedPath } from "./droppedDataTransfer";

function equal(actual: unknown, expected: unknown, message: string): void {
  if (actual !== expected) {
    throw new Error(`FAILED: ${message}\n  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`);
  }
}

function stubDataTransfer(
  data: Record<string, string>,
  items: unknown[] = [],
  files: unknown[] = [],
): DataTransfer {
  return {
    getData: (type: string) => data[type] ?? "",
    items,
    files,
  } as unknown as DataTransfer;
}

function equalArray(actual: unknown[], expected: unknown[], message: string): void {
  equal(JSON.stringify(actual), JSON.stringify(expected), message);
}

function fileItem(entryFullPath: string | null, filePath?: string): unknown {
  return {
    kind: "file",
    webkitGetAsEntry: () => (entryFullPath === null ? null : { fullPath: entryFullPath }),
    getAsFile: () => (filePath === undefined ? null : { path: filePath }),
  };
}

// --- normalizeDroppedPath ---

equal(normalizeDroppedPath("/C:/Music/a.mp3"), "C:/Music/a.mp3", "chromium-style windows path loses its leading slash");
equal(normalizeDroppedPath("/D:\\tunes\\b.flac"), "D:\\tunes\\b.flac", "backslash drive path keeps its form");
equal(normalizeDroppedPath("C:/already.mp3"), "C:/already.mp3", "plain windows path is untouched");
equal(normalizeDroppedPath("/home/user/a.mp3"), "/home/user/a.mp3", "posix path is untouched");

// --- droppedUrl ---

equal(
  droppedUrl(stubDataTransfer({ "text/uri-list": "https://youtu.be/dQw4w9WgXcQ\r\n# chrome comment" })),
  "https://youtu.be/dQw4w9WgXcQ",
  "uri-list url wins over its trailing comment line",
);
equal(
  droppedUrl(stubDataTransfer({ "text/uri-list": "# firefox comment\r\nhttps://www.youtube.com/watch?v=dQw4w9WgXcQ" })),
  "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  "uri-list url wins over its leading comment line",
);
equal(
  droppedUrl(stubDataTransfer({ "text/plain": "https://youtu.be/dQw4w9WgXcQ" })),
  "https://youtu.be/dQw4w9WgXcQ",
  "single-line text/plain is a url",
);
equal(
  droppedUrl(stubDataTransfer({ "text/plain": "two words dragged" })),
  null,
  "multi-word plain text is not a url",
);
equal(
  droppedUrl(stubDataTransfer({
    "text/plain": "some text",
    "text/html": '<a href="https://music.youtube.com/watch?v=dQw4w9WgXcQ">song</a>',
  })),
  "https://music.youtube.com/watch?v=dQw4w9WgXcQ",
  "the html anchor's href is the fallback",
);
equal(droppedUrl(stubDataTransfer({})), null, "an empty drag has no url");

// --- droppedPaths ---

equalArray(
  droppedPaths(stubDataTransfer({}, [fileItem("/C:/Music/a.mp3"), fileItem("/C:/Music/album")])),
  ["C:/Music/a.mp3", "C:/Music/album"],
  "dropped file and folder entries become plain windows paths",
);
equalArray(
  droppedPaths(stubDataTransfer({}, [fileItem(null, "E:/x.mp3")])),
  ["E:/x.mp3"],
  "an item without an entry falls back to the file's own path",
);
equalArray(
  droppedPaths(stubDataTransfer({}, [{ kind: "string" }])),
  [],
  "a link drag's string items are not files",
);
equalArray(
  droppedPaths(stubDataTransfer({}, [], [{ path: "F:/y.wav" }])),
  ["F:/y.wav"],
  "files list is the fallback when no item yielded a path",
);
equalArray(droppedPaths(stubDataTransfer({})), [], "an empty drag has no paths");
