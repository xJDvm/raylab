import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";

/** Largest static file that is served, in bytes. */
export const MAX_STATIC_FILE_BYTES = 16 * 1024 * 1024;

/** Content types of the file extensions a viewer bundle uses. */
const CONTENT_TYPES: ReadonlyMap<string, string> = new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".map", "application/json; charset=utf-8"],
  [".txt", "text/plain; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".ico", "image/x-icon"],
  [".woff2", "font/woff2"],
]);

/** A static file read from disk, ready to be sent. */
export interface StaticFile {
  /** Complete file contents. */
  readonly body: Buffer;
  /** `content-type` value for the file extension. */
  readonly contentType: string;
}

/**
 * Returns the content type for a file name, from its extension. Unknown
 * extensions are `application/octet-stream`.
 *
 * @param filePath file name or path.
 */
export function contentTypeFor(filePath: string): string {
  return CONTENT_TYPES.get(path.extname(filePath).toLowerCase()) ?? "application/octet-stream";
}

/**
 * Maps a URL path onto a file below `root`. A directory path (ending in `/`)
 * maps to its `index.html`.
 *
 * The path is percent-decoded first, so encoded traversal such as `%2e%2e` is
 * seen. Paths that contain a `..` segment, any segment that starts with a dot
 * (dotfiles and dot directories), a backslash, a NUL byte, a Windows drive
 * letter or that do not start with `/` are rejected, and so is any result that
 * does not lie strictly inside `root`. This check is lexical; symbolic links
 * are checked by {@link loadStaticFile}.
 *
 * @param root absolute directory that holds the files, without a trailing separator.
 * @param pathname the path component of the request URL.
 * @returns the absolute file path, or `undefined` when the path must not be served.
 */
export function resolveStaticPath(root: string, pathname: string): string | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return undefined;
  }
  if (
    !decoded.startsWith("/") ||
    decoded.includes("\0") ||
    decoded.includes("\\") ||
    path.win32.isAbsolute(decoded.slice(1)) ||
    decoded.split("/").some((segment) => segment.startsWith("."))
  ) {
    return undefined;
  }
  const relative = decoded.endsWith("/") ? `${decoded}index.html` : decoded;
  const file = path.join(root, relative);
  return file.startsWith(root + path.sep) ? file : undefined;
}

/**
 * Reads the file that a URL path names below `root`.
 *
 * The file is served only when its real path, with symbolic links resolved,
 * lies strictly inside the real path of `root`, so a link inside the directory
 * cannot expose files outside it.
 *
 * @param root absolute directory that holds the files, without a trailing separator.
 * @param pathname the path component of the request URL.
 * @returns the file, or `undefined` when the path is rejected, the file does
 *   not exist (including when `root` itself is missing), it resolves outside
 *   `root`, it is not a regular file, or it is larger than
 *   {@link MAX_STATIC_FILE_BYTES}.
 */
export async function loadStaticFile(
  root: string,
  pathname: string,
): Promise<StaticFile | undefined> {
  const requested = resolveStaticPath(root, pathname);
  if (requested === undefined) {
    return undefined;
  }
  const file = await resolveInsideRoot(root, requested);
  if (file === undefined) {
    return undefined;
  }
  const info = await stat(file).catch(() => undefined);
  if (info === undefined || !info.isFile() || info.size > MAX_STATIC_FILE_BYTES) {
    return undefined;
  }
  return { body: await readFile(file), contentType: contentTypeFor(file) };
}

/**
 * Resolves symbolic links in `file` and returns the real path if it lies
 * strictly inside the real path of `root`; otherwise, or when either path does
 * not exist, returns `undefined`.
 */
async function resolveInsideRoot(root: string, file: string): Promise<string | undefined> {
  try {
    const [realRoot, realFile] = await Promise.all([realpath(root), realpath(file)]);
    return realFile.startsWith(realRoot + path.sep) ? realFile : undefined;
  } catch {
    return undefined;
  }
}
