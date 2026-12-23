import { useState, useEffect, useRef } from "react";
import {
  publicApi,
  parseUtcDate,
  type PublicRequest,
  type FileInit,
} from "../lib/api";
import { describeUploadFailure, emptyFile, stoppedAt, type UploadFailure } from "../lib/uploadFailure";
import { useUpload } from "../hooks/useUpload";
import { useTranslation, type Locale } from "../i18n";
import FileDropzone from "./FileDropzone";
import ProgressBar from "./ProgressBar";
import PasswordInput from "./PasswordInput";
import TransferCover from "./TransferCover";
import TransferNotice from "./notice/TransferNotice";
import UploadNotice from "./notice/UploadNotice";
import type { DeadEnd } from "./notice/LinkNotice";
import {
  Loader2,
  Check,
  X,
  File as FileIcon,
  Upload,
  Lock,
  Clock,
} from "lucide-react";

const removeFileLabels: Record<Locale, string> = {
  en: "Remove file",
  es: "Quitar archivo",
  fr: "Retirer le fichier",
  pt: "Remover ficheiro",
  nl: "Bestand verwijderen",
  it: "Rimuovi il file",
  ca: "Treu el fitxer",
  pl: "Usuń plik",
  da: "Fjern fil",
  sv: "Ta bort fil",
};

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + " " + sizes[i];
}

/** What went wrong with the last try. A new `turn` shows and announces it again. */
type Problem = { turn: number } & (
  | { kind: "password" | "locked" }
  | { kind: "upload"; failure: UploadFailure }
  | { kind: "skipped"; count: number }
);

export default function RequestPage({
  requestId,
  initialRequest,
  onDeadEnd,
}: {
  requestId: string;
  initialRequest: PublicRequest;
  /** The link stopped working while it was open here. */
  onDeadEnd: (kind: DeadEnd) => void;
}) {
  const { t, locale } = useTranslation();
  const [req, setReq] = useState(initialRequest);
  const [files, setFiles] = useState<File[]>([]);
  const [message, setMessage] = useState("");
  const [password, setPassword] = useState("");
  const [step, setStep] = useState<"select" | "uploading" | "failed" | "done">("select");
  const [problem, setProblem] = useState<Problem | null>(null);
  const passwordArea = useRef<HTMLDivElement>(null);
  const dropArea = useRef<HTMLDivElement>(null);
  const sendAgain = useRef<HTMLButtonElement>(null);
  // Files that are all in storage while the server's receipt went missing. A
  // retry only asks for the receipt again, so nothing is sent or counted twice.
  const unconfirmed = useRef<string[] | null>(null);
  // Maps each selected local File to its server-assigned file_id (the key of
  // the useUpload progress Map) so progress is looked up directly, not by
  // positional index into the Map's keys.
  const [fileIdByFile, setFileIdByFile] = useState<Map<File, string>>(new Map());

  const { uploadFiles, progress, isUploading } = useUpload();

  const isExhausted = req.remaining_uploads != null && req.remaining_uploads <= 0;
  useEffect(() => {
    if (isExhausted && step === "select") onDeadEnd("full");
  }, [isExhausted, step, onDeadEnd]);

  useEffect(() => {
    if (problem?.kind === "password") {
      // Typing again replaces the wrong password.
      const input = passwordArea.current?.querySelector("input");
      input?.focus({ preventScroll: true });
      input?.select();
      passwordArea.current?.scrollIntoView({ block: "nearest" });
    } else if (problem?.kind === "upload" && step === "failed") {
      sendAgain.current?.focus({ preventScroll: true });
    }
  }, [problem, step]);

  const showProblem = (next: DistributiveOmit<Problem, "turn">) =>
    setProblem((previous) => ({ ...next, turn: (previous?.turn ?? 0) + 1 }));

  // Size filtering happens in FileDropzone (the single filtering layer); here we
  // just append the already-accepted files.
  const handleAddFiles = (newFiles: File[]) => {
    unconfirmed.current = null;
    setFiles((prev) => [...prev, ...newFiles]);
  };

  const handleRejectedFiles = (rejected: File[]) => showProblem({ kind: "skipped", count: rejected.length });

  const handleRemove = (idx: number) => {
    unconfirmed.current = null;
    setFiles((prev) => prev.filter((_, i) => i !== idx));
    // A note about one file has been dealt with, or will come back on the next try.
    setProblem((current) => (current?.kind === "upload" || current?.kind === "skipped" ? null : current));
  };

  const handleUpload = async () => {
    if (files.length === 0) return;
    const empty = emptyFile(files);
    if (empty) {
      showProblem({ kind: "upload", failure: empty });
      setStep("select");
      return;
    }
    setStep("uploading");

    try {
      if (!unconfirmed.current) {
        // A failure before the first byte must not show how far the last try got.
        setFileIdByFile(new Map());
        const fileInits: FileInit[] = files.map((f) => ({
          filename: f.name,
          content_type: f.type || "application/octet-stream",
          size: f.size,
        }));

        const res = await publicApi.uploadToRequest(requestId, fileInits, message || undefined, password || undefined);

        const configs = res.files.map((serverFile, idx) => ({
          file_id: serverFile.file_id,
          file: files[idx],
          upload_url: serverFile.upload_url,
          multipart: serverFile.multipart,
        }));

        // Build the local File -> server file_id map so progress renders by id.
        setFileIdByFile(new Map(configs.map((c) => [c.file, c.file_id])));

        await uploadFiles(
          requestId,
          configs,
          publicApi.completeMultipart
        );
        unconfirmed.current = res.files.map((f) => f.file_id);
      }

      await publicApi.confirmUpload(requestId, unconfirmed.current, message || undefined);

      unconfirmed.current = null;
      setProblem(null);
      setStep("done");
    } catch (err) {
      const { kind, failure } = describeUploadFailure(err, files, unconfirmed.current ? "confirm" : "send");
      // Only a missing receipt can be asked for again; any other answer means starting over.
      if (!["offline", "network", "server", "busy"].includes(kind)) unconfirmed.current = null;
      if (kind === "gone") onDeadEnd("gone");
      else if (kind === "limit") onDeadEnd("full");
      else if (kind === "password" || kind === "locked") {
        showProblem({ kind });
        setStep("select");
      } else {
        showProblem({ kind: "upload", failure });
        setStep(failure.place === "upload" ? "failed" : "select");
      }
    }
  };

  const chooseOthers = () => {
    setProblem(null);
    setStep("select");
    requestAnimationFrame(() => dropArea.current?.querySelector("button")?.focus());
  };

  if (isExhausted && step === "select") return null;

  const expiry = req.expires_at && parseUtcDate(req.expires_at).toLocaleDateString(locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

  return (
    <>
      <TransferCover variant="request" title={req.title} headingLevel={1} />
      <div className="transfer-page-panel grid gap-5">
        {step === "done" && (
          <div className="text-center">
            <div role="status">
              <div className="mx-auto mb-3 grid size-12 place-items-center rounded-xl bg-success/15 text-success">
                <Check className="size-6" aria-hidden="true" />
              </div>
              <h2 className="text-xl font-bold">{t("request.filesUploaded")}</h2>
              <p className="mt-1 text-sm text-text-secondary">{t("request.filesDelivered")}</p>
            </div>
            {req.allow_incremental && (
              <button
                type="button"
                onClick={() => {
                  setStep("select");
                  setProblem(null);
                  setFiles([]);
                  setMessage("");
                  setFileIdByFile(new Map());
                  publicApi.getRequest(requestId).then(setReq).catch(() => {});
                }}
                className="btn-secondary transfer-page-action mt-5"
              >
                {t("request.uploadMore")}
              </button>
            )}
          </div>
        )}

        {step === "failed" && problem?.kind === "upload" && (
          <UploadNotice
            key={problem.turn}
            t={t}
            tone="request"
            failure={problem.failure}
            at={stoppedAt(files.map((file) => ({ file, progress: progress.get(fileIdByFile.get(file) ?? "") })))}
            actions={
              <>
                <button ref={sendAgain} type="button" className="btn-primary transfer-page-action transfer-page-action--fit" onClick={handleUpload}>
                  {t("notice.upload.again")}
                </button>
                <button type="button" className="min-h-11 font-semibold text-accent underline-offset-4 hover:underline" onClick={chooseOthers}>
                  {t("notice.upload.change")}
                </button>
              </>
            }
          />
        )}

        {step === "uploading" && (
          <section className="grid gap-4">
            <div role="status" className="flex items-start gap-3">
              <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-accent/10 text-accent">
                <Loader2 className="size-5 animate-spin" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-xl font-bold">{t("request.uploading")}</h2>
                <p className="text-sm text-text-secondary">{t("request.keepOpen")}</p>
              </div>
            </div>

            <ul className="grid gap-2.5" role="list">
              {files.map((file, idx) => {
                const fileId = fileIdByFile.get(file);
                const p = (fileId ? progress.get(fileId) : undefined) || {
                  loaded: 0,
                  total: file.size,
                  status: "pending" as const,
                };
                const pct = p.total > 0 ? (p.loaded / p.total) * 100 : 0;
                const statusText = p.status === "done"
                  ? t("request.complete")
                  : p.status === "uploading"
                    ? `${Math.round(pct)}%`
                    : p.status === "error"
                      ? t("request.uploadFailed")
                      : t("request.waiting");
                return (
                  <li key={idx} className="grid gap-2 rounded-xl border border-border bg-surface-light p-3">
                    <div className="flex items-start justify-between gap-3">
                      <span className="min-w-0 text-sm font-medium">{file.name}</span>
                      <span className="max-w-[45%] shrink-0 text-right text-xs tabular-nums text-text-secondary">{statusText}</span>
                    </div>
                    <ProgressBar
                      value={pct}
                      label={file.name}
                      valueText={statusText}
                      color={
                        p.status === "done"
                          ? "success"
                          : p.status === "error"
                            ? "danger"
                            : "accent"
                      }
                    />
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {step === "select" && (
          <>
            {req.message && (
              <p className="whitespace-pre-wrap text-sm leading-relaxed text-text-secondary">
                {req.message}
              </p>
            )}
            {(expiry || req.remaining_uploads != null || !!req.max_file_size) && (
              <ul className="transfer-page-metadata" role="list">
                {expiry && (
                  <li>
                    <Clock className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>{t("request.expires", { date: expiry })}</span>
                  </li>
                )}
                {req.remaining_uploads != null && (
                  <li>{t("request.uploadsRemaining", { count: req.remaining_uploads })}</li>
                )}
                {!!req.max_file_size && (
                  <li>{t("request.maxFileSize", { size: formatBytes(req.max_file_size) })}</li>
                )}
              </ul>
            )}

            {req.password_required && (
              <div ref={passwordArea} className="grid gap-5">
                {(problem?.kind === "password" || problem?.kind === "locked") && (
                  <TransferNotice
                    key={problem.turn}
                    size="card"
                    scene={problem.kind === "locked" ? "locked" : "seal"}
                    tone="request"
                    title={t(`notice.${problem.kind}.title`)}
                  >
                    <p>{t(`notice.${problem.kind}.body`)}</p>
                  </TransferNotice>
                )}
                <div>
                  <label htmlFor="public-request-password" className="mb-1.5 flex items-center gap-1.5 text-sm font-semibold">
                    <Lock className="size-3.5 shrink-0 text-text-muted" aria-hidden="true" />
                    {t("request.passwordRequired")}
                  </label>
                  <PasswordInput
                    id="public-request-password"
                    showLabel={t("common.showPassword")}
                    hideLabel={t("common.hidePassword")}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={t("request.passwordPlaceholder")}
                    aria-invalid={problem?.kind === "password" || undefined}
                  />
                </div>
              </div>
            )}

            <div>
              <label htmlFor="public-request-message" className="mb-1.5 block text-sm font-semibold">
                {t("request.message")} <span className="font-normal text-text-muted">{t("request.messageOptional")}</span>
              </label>
              <textarea
                id="public-request-message"
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                rows={2}
                className="input-field block resize-y"
                placeholder={t("request.messagePlaceholder")}
              />
            </div>

            <div ref={dropArea}>
              <FileDropzone
                onFiles={handleAddFiles}
                onRejected={handleRejectedFiles}
                maxFileSize={req.max_file_size}
                dropLabel={t("dropzone.drop")}
                dragLabel={t("dropzone.drag")}
                browseLabel={t("dropzone.browse")}
              />
            </div>

            {problem?.kind === "skipped" && (
              <TransferNotice key={problem.turn} tone="request">
                {t("request.filesTooLarge", { count: problem.count, size: formatBytes(req.max_file_size ?? 0) })}
              </TransferNotice>
            )}
            {problem?.kind === "upload" && (
              <UploadNotice key={problem.turn} t={t} tone="request" failure={problem.failure} at={null} />
            )}

            {files.length > 0 && (
              <>
                <ul className="max-h-48 divide-y divide-border overflow-y-auto rounded-xl border border-border bg-surface-light" role="list">
                  {files.map((file, i) => (
                    <li key={i} className="flex items-center gap-2 px-3 py-1.5 sm:gap-3">
                      <div className="grid size-9 shrink-0 place-items-center rounded-lg bg-accent/10 text-accent">
                        <FileIcon className="size-4.5" aria-hidden="true" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p id={`request-file-${i}`} className="text-sm font-medium">{file.name}</p>
                        <p className="text-xs tabular-nums text-text-muted">{formatBytes(file.size)}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleRemove(i)}
                        aria-label={removeFileLabels[locale]}
                        aria-describedby={`request-file-${i}`}
                        className="grid size-11 shrink-0 place-items-center rounded-xl text-text-muted transition-colors hover:bg-danger/10 hover:text-danger"
                      >
                        <X className="size-4" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  onClick={handleUpload}
                  disabled={isUploading || (req.password_required && !password)}
                  className="btn-primary transfer-page-action"
                >
                  <Upload className="size-5 shrink-0" aria-hidden="true" />
                  {t("request.uploadButton", { count: files.length })}
                </button>
              </>
            )}

            {req.allow_incremental && req.files && req.files.length > 0 && (
              <section className="grid gap-2">
                <h2 className="text-base font-semibold">{t("request.previousFiles")}</h2>
                <ul className="max-h-40 divide-y divide-border overflow-y-auto rounded-xl border border-border bg-surface-light" role="list">
                  {req.files.map((file) => (
                    <li key={file.id} className="flex items-center gap-3 px-3 py-2.5">
                      <FileIcon className="size-4 shrink-0 text-text-muted" aria-hidden="true" />
                      <span className="min-w-0 flex-1 text-sm text-text-secondary">{file.original_filename}</span>
                      <span className="shrink-0 text-xs tabular-nums text-text-muted">{formatBytes(file.file_size)}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
    </>
  );
}
