import { useState, useEffect, useRef } from "react";
import { publicApi, parseUtcDate, type PublicShare } from "../lib/api";
import { downloadFiles } from "../lib/download";
import { logFailure } from "../lib/failure";
import { useTranslation } from "../i18n";
import PasswordInput from "./PasswordInput";
import TransferCover from "./TransferCover";
import TransferNotice from "./notice/TransferNotice";
import type { DeadEnd } from "./notice/LinkNotice";
import {
  Download,
  File as FileIcon,
  Lock,
  Loader2,
  Clock,
  Check,
  Unlock,
} from "lucide-react";

function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + " " + sizes[i];
}

interface UnlockedFile {
  id: string;
  original_filename: string;
  file_size: number;
  content_type: string;
  created_at: string;
}

/** What went wrong with the last try. A new `turn` shows and announces it again. */
type Problem = { during: "unlock" | "download"; kind: "password" | "locked" | "busy" | "network" | "server"; turn: number };

export default function SharePage({
  shareId,
  share,
  onDeadEnd,
}: {
  shareId: string;
  share: PublicShare;
  /** The link stopped working while it was open here. */
  onDeadEnd: (kind: DeadEnd) => void;
}) {
  const { t, locale } = useTranslation();
  const [password, setPassword] = useState("");
  const [unlocking, setUnlocking] = useState(false);
  const [unlocked, setUnlocked] = useState(false);
  const [unlockedFiles, setUnlockedFiles] = useState<UnlockedFile[]>([]);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [downloadStarted, setDownloadStarted] = useState(false);
  const passwordArea = useRef<HTMLDivElement>(null);

  const isExpired = parseUtcDate(share.expires_at).getTime() < Date.now();
  const isExhausted = share.downloads_remaining != null && share.downloads_remaining <= 0;
  const deadEnd = isExpired ? "expired" : isExhausted ? "limit" : null;

  useEffect(() => {
    if (deadEnd) onDeadEnd(deadEnd);
  }, [deadEnd, onDeadEnd]);

  // After a wrong password, typing again replaces it.
  useEffect(() => {
    if (problem?.kind !== "password") return;
    const input = passwordArea.current?.querySelector("input");
    input?.focus({ preventScroll: true });
    input?.select();
    passwordArea.current?.scrollIntoView({ block: "nearest" });
  }, [problem]);

  const fail = (during: Problem["during"], err: unknown) => {
    const kind = logFailure(`Share ${during} failed`, err);
    if (kind === "gone" || kind === "limit") {
      // The page knows when this link was due to end; the server's answer doesn't say.
      onDeadEnd(kind === "gone" && parseUtcDate(share.expires_at).getTime() < Date.now() ? "expired" : kind);
      return;
    }
    setDownloadStarted(false);
    // The password no longer fits: show its field again.
    if (kind === "password" || kind === "locked") setUnlocked(false);
    setProblem((previous) => ({
      during,
      kind: kind === "password" || kind === "locked" || kind === "busy" ? kind
        : kind === "offline" || kind === "network" ? "network" : "server",
      turn: (previous?.turn ?? 0) + 1,
    }));
  };

  const handleUnlock = async () => {
    if (!password) return;
    setUnlocking(true);
    try {
      const res = await publicApi.unlockShare(shareId, password);
      setUnlockedFiles(res.files);
      setUnlocked(true);
      setProblem(null);
    } catch (err) {
      fail("unlock", err);
    } finally {
      setUnlocking(false);
    }
  };

  const handleDownload = async () => {
    setDownloading(true);
    try {
      const res = await publicApi.download(
        shareId,
        share.password_required ? password : undefined
      );

      await downloadFiles(res.files, share.title || shareId);
      setDownloadStarted(true);
      setProblem(null);
    } catch (err) {
      fail("download", err);
    } finally {
      setDownloading(false);
    }
  };

  if (deadEnd) return null;

  // Determine which files to display
  const displayFiles = share.password_required ? unlockedFiles : share.files;
  const needsPassword = share.password_required && !unlocked;
  const canDownload = !share.password_required || unlocked;
  const fileCount = displayFiles.length > 0 ? displayFiles.length : share.file_count;
  const totalBytes = displayFiles.reduce((sum, file) => sum + (file.file_size || 0), 0);
  let expiryDetail: string | undefined;
  if (share.expires_at) {
    const expiry = parseUtcDate(share.expires_at);
    const msLeft = expiry.getTime() - Date.now();
    const minsLeft = Math.ceil(msLeft / 60000);
    const hoursLeft = Math.ceil(msLeft / 3600000);
    const daysLeft = Math.ceil(msLeft / 86400000);
    const date = expiry.toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric" });
    const timeLeft = minsLeft < 60
      ? t("share.minutesLeft", { count: minsLeft })
      : hoursLeft < 24
        ? t("share.hoursLeft", { count: hoursLeft })
        : t("share.daysLeft", { count: daysLeft });
    expiryDetail = `${t("share.expires", { date })} ${timeLeft}`;
  }

  return (
    <>
      <TransferCover title={share.title || t("share.defaultTitle")} headingLevel={1} />
      <div className="transfer-page-panel grid gap-5">
        <ul className="transfer-page-metadata" role="list">
          <li>
            <span>
              {t("share.fileCount", { count: fileCount })}
              {displayFiles.length > 0 && <> &middot; {formatBytes(totalBytes)}</>}
            </span>
          </li>
          {share.downloads_remaining != null && (
            <li>{t("share.downloadsLeft", { count: share.downloads_remaining })}</li>
          )}
          {expiryDetail && (
            <li>
              <Clock className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{expiryDetail}</span>
            </li>
          )}
        </ul>

        {needsPassword && (
          <div ref={passwordArea} className="grid gap-5">
            {problem?.kind === "password" || problem?.kind === "locked" ? (
              <TransferNotice
                key={problem.turn}
                size="card"
                scene={problem.kind === "locked" ? "locked" : "seal"}
                title={t(`notice.${problem.kind}.title`)}
              >
                <p>{t(`notice.${problem.kind}.body`)}</p>
              </TransferNotice>
            ) : (
              <div className="flex items-center gap-3 rounded-xl border border-border bg-surface-light px-4 py-3 text-sm text-text-secondary">
                <div className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
                  <Lock className="size-4.5" aria-hidden="true" />
                </div>
                <p>{t("share.lockedFiles", { count: share.file_count })}</p>
              </div>
            )}

            <form className="grid gap-4" onSubmit={(e) => {
              e.preventDefault();
              if (!unlocking) void handleUnlock();
            }}>
              <div>
                <label htmlFor="public-share-password" className="mb-1.5 block text-sm font-semibold">
                  {t("share.password")}
                </label>
                <PasswordInput
                  id="public-share-password"
                  showLabel={t("common.showPassword")}
                  hideLabel={t("common.hidePassword")}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={t("share.passwordPlaceholder")}
                  disabled={unlocking}
                  aria-invalid={problem?.kind === "password" || undefined}
                />
              </div>

              {problem?.during === "unlock" && !["password", "locked"].includes(problem.kind) && (
                <TransferNotice key={problem.turn}>
                  {t(problem.kind === "busy" ? "notice.busy.short" : `notice.unlock.${problem.kind}`)}
                </TransferNotice>
              )}

              <button type="submit" disabled={unlocking || !password} className="btn-primary transfer-page-action">
                {unlocking ? (
                  <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden="true" />
                ) : (
                  <Unlock className="size-5 shrink-0" aria-hidden="true" />
                )}
                {t(unlocking ? "share.verifying" : "share.unlock")}
              </button>
            </form>
          </div>
        )}

        {!needsPassword && displayFiles.length > 0 && (
          <ul className="max-h-[35dvh] divide-y divide-border overflow-y-auto rounded-xl border border-border bg-surface-light" role="list">
            {displayFiles.map((file) => (
              <li key={file.id} className="flex items-center gap-3 px-3 py-2.5 sm:px-4">
                <div className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
                  <FileIcon className="size-4.5" aria-hidden="true" />
                </div>
                <p className="min-w-0 flex-1 text-sm font-medium">{file.original_filename}</p>
                <p className="shrink-0 text-xs tabular-nums text-text-muted">
                  {formatBytes(file.file_size || 0)}
                </p>
              </li>
            ))}
          </ul>
        )}

        {!needsPassword && problem?.during === "download" && (
          <TransferNotice key={problem.turn}>
            {t(problem.kind === "busy" ? "notice.busy.short" : `notice.download.${problem.kind}`)}
          </TransferNotice>
        )}

        {downloadStarted && (
          <div role="status" className="flex items-start gap-2 rounded-xl border border-success/20 bg-success/10 px-4 py-3 text-sm text-success">
            <Check className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {t("share.downloadStarted")}
          </div>
        )}

        {canDownload && (
          <button type="button" onClick={handleDownload} disabled={downloading} className="btn-primary transfer-page-action">
            {downloading ? (
              <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden="true" />
            ) : (
              <Download className="size-5 shrink-0" aria-hidden="true" />
            )}
            {t(downloading ? "share.preparing" : "share.downloadAll")}
          </button>
        )}
      </div>
    </>
  );
}
