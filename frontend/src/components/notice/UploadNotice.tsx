import type { ReactNode } from "react";
import type { Translate } from "../../i18n";
import { uploadTitle, type UploadFailure } from "../../lib/uploadFailure";
import TransferNotice from "./TransferNotice";

/** A failed upload: the plane comes down as far along as the file did. */
export default function UploadNotice({
  t,
  failure,
  at,
  tone,
  actions,
}: {
  t: Translate;
  failure: UploadFailure;
  at: { name: string; percent: number } | null;
  tone: "share" | "request";
  actions?: ReactNode;
}) {
  if (failure.place === "files") return <TransferNotice tone={tone}>{t(failure.text, failure.params)}</TransferNotice>;
  const shown = failure.dropped ? at : null;
  return (
    <TransferNotice
      size="card"
      scene="upload"
      percent={shown?.percent}
      tone={tone}
      title={uploadTitle(t, shown)}
      actions={actions}
    >
      <p>{t(failure.text, failure.params)}</p>
    </TransferNotice>
  );
}
