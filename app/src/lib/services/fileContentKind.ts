import type { DocumentContentKind } from "../domain/contracts";

export type FileContentKind = "text" | "image" | "pdf" | "binary";

const IMAGE_EXTENSIONS = [
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".svg",
  ".ico",
  ".bmp",
  ".avif",
  ".heic",
  ".heif",
] as const;

const BINARY_SAMPLE_BYTES = 8192;

export function isPdfFilePath(filePath: string): boolean {
  return filePath.toLowerCase().endsWith(".pdf");
}

export function isImageFilePath(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return IMAGE_EXTENSIONS.some((extension) => lower.endsWith(extension));
}

/**
 * Extensions whose content is never text. Skipped before any `stat`/read so
 * the scan does not spend IPC round trips decoding archives, media or build
 * output. Anything else is sniffed (NUL bytes) after reading.
 */
const BINARY_EXTENSIONS = new Set([
  // archives / packages
  "zip", "gz", "tgz", "bz2", "xz", "7z", "rar", "tar", "jar", "war", "apk", "aab", "ipa",
  "dmg", "iso", "pkg", "deb", "rpm", "msi", "nupkg", "unitypackage",
  // executables / objects / bytecode
  "exe", "dll", "so", "dylib", "a", "lib", "o", "obj", "pdb", "class", "pyc", "pyo", "wasm",
  "bin", "dat", "node",
  // media
  "mp3", "wav", "ogg", "flac", "aac", "m4a", "aiff", "mp4", "m4v", "mov", "avi", "mkv", "webm",
  "wmv", "flv",
  // images / textures not handled by the image preview
  "tga", "dds", "ktx", "ktx2", "hdr", "exr", "tif", "tiff", "psd", "psb", "xcf", "raw",
  // fonts
  "ttf", "otf", "woff", "woff2", "eot",
  // documents / databases
  "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "key", "numbers", "pages",
  "sqlite", "sqlite3", "db", "mdb",
  // 3D / design assets
  "fbx", "blend", "3ds", "max", "glb", "sketch", "fig",
]);

/** Lowercase extensions (no dot) left out of the file catalog: binary formats without a preview. */
export const CATALOG_EXCLUDED_EXTENSIONS: readonly string[] = [...BINARY_EXTENSIONS];

/** Lowercase extensions (no dot) never scanned for text: binary formats, images, PDF. */
export const NON_TEXT_EXTENSIONS: readonly string[] = [
  ...BINARY_EXTENSIONS,
  ...IMAGE_EXTENSIONS.map((extension) => extension.slice(1)),
  "pdf",
];

/** True when a path's extension marks it as non-text content (never scanned for text). */
export function isKnownBinaryPath(path: string): boolean {
  if (isImageFilePath(path) || isPdfFilePath(path)) {
    return true;
  }
  const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const name = path.slice(slash + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 && BINARY_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

/**
 * Workspace file catalog eligibility (Quick Open, Find in Project): every file
 * the editor or a preview can open. Text is detected from content when opened,
 * so there is no extension allow-list — only known binary formats without a
 * preview are left out.
 */
export function isCatalogFilePath(path: string): boolean {
  return isImageFilePath(path) || isPdfFilePath(path) || !isKnownBinaryPath(path);
}

export function isBinaryBytes(bytes: Uint8Array): boolean {
  const sample = bytes.subarray(0, Math.min(bytes.length, BINARY_SAMPLE_BYTES));
  if (sample.length === 0) {
    return false;
  }
  if (sample.includes(0)) {
    return true;
  }
  let controlChars = 0;
  for (const byte of sample) {
    if (byte < 9 || (byte > 13 && byte < 32)) {
      controlChars += 1;
    }
  }
  return controlChars / sample.length > 0.3;
}

export function sniffImageFilePath(bytes: Uint8Array): boolean {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return true;
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return true;
  }
  if (bytes.length >= 6) {
    const signature = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]);
    if (signature === "GIF87a" || signature === "GIF89a") {
      return true;
    }
  }
  if (bytes.length >= 12) {
    const riff = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
    const webp = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    if (riff === "RIFF" && webp === "WEBP") {
      return true;
    }
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return true;
  }
  const trimmed = new TextDecoder("utf-8", { fatal: false })
    .decode(bytes.subarray(0, Math.min(bytes.length, 256)))
    .trimStart();
  if (trimmed.startsWith("<svg") || trimmed.startsWith("<?xml")) {
    return true;
  }
  return false;
}

export function inferFileContentKind(filePath: string, bytes: Uint8Array): FileContentKind {
  if (isPdfFilePath(filePath) || new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-") {
    return "pdf";
  }
  if (isImageFilePath(filePath) || sniffImageFilePath(bytes)) {
    return "image";
  }
  if (isBinaryBytes(bytes)) {
    return "binary";
  }
  return "text";
}

export function isEditableContentKind(contentKind: DocumentContentKind | undefined): boolean {
  return (contentKind ?? "text") === "text";
}

export function isPreviewContentKind(contentKind: DocumentContentKind | undefined): boolean {
  return (
    contentKind === "image" ||
    contentKind === "pdf" ||
    contentKind === "binary" ||
    contentKind === "large_pending"
  );
}
