import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { useTranslation } from "../../i18n";
import { parseLinkName } from "../../lib/linkName";
import type { SceneName } from "./scenes";
import TransferNotice from "./TransferNotice";

/** Why a public link leads nowhere, or not right now. */
export type DeadEnd =
  | "gone" // expired, removed, hidden, unfinished or never existed: the server doesn't say which
  | "limit" // every download is used
  | "full" // every upload is used
  | "expired" // ran out while it was open here, so this visitor already knows it existed
  | "offline"
  | "network"
  | "server"
  | "busy";

const PAGES: Record<DeadEnd, { text: string; scene: SceneName; note?: string }> = {
  gone: { text: "blank", scene: "blank", note: "notice.note.text" },
  limit: { text: "limit", scene: "taken", note: "notice.limit.note" },
  full: { text: "full", scene: "taken", note: "notice.full.note" },
  expired: { text: "expired", scene: "postmarked", note: "notice.note.text" },
  offline: { text: "offline", scene: "grounded" },
  network: { text: "network", scene: "grounded" },
  server: { text: "server", scene: "grounded" },
  busy: { text: "busy", scene: "circling" },
};

export default function LinkNotice({
  kind,
  id,
  retrying = false,
  onRetry,
}: {
  kind: DeadEnd;
  id: string;
  retrying?: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const { text, scene, note } = PAGES[kind];

  useEffect(() => {
    if (kind !== "offline") return;
    window.addEventListener("online", onRetry);
    return () => window.removeEventListener("online", onRetry);
  }, [kind, onRetry]);

  return (
    <>
      <TransferNotice
        size="page"
        scene={scene}
        tone={kind === "full" ? "request" : "share"}
        title={t(`notice.${text}.title`)}
        actions={
          note ? (
            <CopyNote text={t(note, { url: `${window.location.origin}/${encodeURIComponent(id)}` })} />
          ) : (
            // Stays focusable while it works, so keyboard users keep their place.
            <button type="button" className="notice__button" aria-disabled={retrying} onClick={() => !retrying && onRetry()}>
              {retrying && <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden="true" />}
              {t("notice.retry")}
            </button>
          )
        }
      >
        <p>{t(`notice.${text}.body`)}</p>
      </TransferNotice>
      {kind === "gone" && <AddressCorrection id={id} onUnchanged={onRetry} />}
    </>
  );
}

function CopyNote({ text }: { text: string }) {
  const { t } = useTranslation();
  const [result, setResult] = useState<"copied" | "blocked" | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setResult("copied");
    } catch {
      setResult("blocked");
    }
  };
  return (
    <div className="w-full">
      <button type="button" className="notice__button" onClick={copy}>{t("notice.note.copy")}</button>
      <div className="notice__said">
        <p role="status">{result && t(`notice.note.${result}`)}</p>
        {result === "blocked" && (
          <textarea readOnly rows={3} aria-label={t("notice.note.copy")} value={text} onFocus={(e) => e.target.select()} />
        )}
      </div>
    </div>
  );
}

/** Lets the visitor fix a typo. It only ever opens another link name on this site. */
function AddressCorrection({ id, onUnchanged }: { id: string; onUnchanged: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const field = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const errorId = useId();
  const [value, setValue] = useState(id);
  const [invalid, setInvalid] = useState(0);
  const changed = value.trim() !== "" && value.trim() !== id;

  const open = (event: FormEvent) => {
    event.preventDefault();
    if (!changed) {
      // Enter in the untouched field asks for the same address again.
      onUnchanged();
      return;
    }
    const name = parseLinkName(value, window.location.host);
    if (!name) {
      setInvalid((n) => n + 1);
      field.current?.focus();
    } else if (name === id) onUnchanged();
    else navigate(`/${name}`);
  };

  return (
    <form className="notice-address transfer-page-panel" noValidate onSubmit={open}>
      <div>
        <label htmlFor={inputId}>
          <span className="notice-address__label">{t("notice.address.label")}</span>
          <span className="notice-address__host">{window.location.host}/</span>
        </label>
        <input
          ref={field}
          id={inputId}
          className="notice-address__field"
          style={{ "--length": Math.max(12, value.length) } as React.CSSProperties}
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            setInvalid(0);
          }}
          type="text"
          inputMode="url"
          enterKeyHint="go"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={invalid > 0}
          aria-describedby={invalid ? errorId : undefined}
        />
      </div>
      {invalid > 0 && (
        <TransferNotice key={invalid} id={errorId}>{t("notice.address.invalid")}</TransferNotice>
      )}
      {changed ? (
        <button key="open" type="submit" className="btn-primary transfer-page-action">{t("notice.address.open")}</button>
      ) : (
        <button
          key="edit"
          type="button"
          className="btn-secondary transfer-page-action"
          onClick={() => {
            field.current?.focus();
            field.current?.select();
          }}
        >
          {t("notice.address.edit")}
        </button>
      )}
    </form>
  );
}
