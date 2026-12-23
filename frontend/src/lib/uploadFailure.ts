import type { FileProgress } from "../hooks/useUpload";
import type { Translate } from "../i18n";
import { ApiError } from "./api";
import { logFailure, type FailureKind } from "./failure";

export interface UploadFailure {
  /** The failed-upload drawing for a whole upload, or a note about one file to fix first. */
  place: "upload" | "files";
  text: string;
  params?: Record<string, string>;
  /** The connection was lost on the way, so the drawing can show how far the file got. */
  dropped?: boolean;
}

const LONG_NAME = 44;

/** Long file names keep their start and their extension. */
export function shortFileName(name: string): string {
  return name.length <= LONG_NAME ? name : `${name.slice(0, LONG_NAME - 15)}…${name.slice(-14)}`;
}

/** What the server says about single files, before or after the upload. */
function fileProblem(message: string, files: File[]): UploadFailure | null {
  // Names each file by its place in the request.
  const field = /^files\.(\d+)\.size/.exec(message);
  if (field) return { place: "files", text: "notice.files.empty", params: { name: shortFileName(files[Number(field[1])]?.name ?? "") } };
  if (/^files: /.test(message)) return { place: "files", text: "notice.files.tooMany" };
  const named = /^File '([\s\S]*)' (exceeds maximum size|is larger than|was not uploaded)/.exec(message);
  if (!named) return null;
  const params = { name: shortFileName(named[1]) };
  return named[2] === "exceeds maximum size"
    ? { place: "files", text: "notice.files.tooLarge", params }
    : { place: "upload", text: "notice.upload.incomplete", params };
}

/** `stage` is "confirm" once every file is in storage and only the receipt is missing. */
export function describeUploadFailure(
  err: unknown,
  files: File[],
  stage: "send" | "confirm",
): { kind: FailureKind; failure: UploadFailure } {
  const kind = logFailure("Upload failed", err);
  const about = err instanceof ApiError && kind === "rejected" ? fileProblem(err.message, files) : null;
  if (about) return { kind, failure: about };
  if (stage === "confirm" && ["offline", "network", "server"].includes(kind))
    return { kind, failure: { place: "upload", text: "notice.upload.unsure" } };
  const text = kind === "offline" || kind === "storage" || kind === "busy" || kind === "rejected" || kind === "server" ? kind : "network";
  return {
    kind,
    failure: { place: "upload", text: `notice.upload.${text}`, dropped: kind === "offline" || kind === "network" },
  };
}

/** An empty file can't be sent; saying so first saves a round trip. */
export function emptyFile(files: File[]): UploadFailure | null {
  const file = files.find((f) => f.size === 0);
  return file ? { place: "files", text: "notice.files.empty", params: { name: shortFileName(file.name) } } : null;
}

/** The file that was on its way when the upload stopped. */
export function stoppedAt(files: { file: File; progress?: FileProgress }[]): { name: string; percent: number } | null {
  const current = files.find(({ progress }) => progress && progress.status !== "done" && progress.loaded > 0);
  if (!current?.progress?.total) return null;
  const percent = Math.round((current.progress.loaded / current.progress.total) * 100);
  return percent > 0 && percent < 100 ? { name: shortFileName(current.file.name), percent } : null;
}

export function uploadTitle(t: Translate, at: { name: string; percent: number } | null): string {
  return at ? t("notice.upload.fell", at) : t("notice.upload.failed");
}
