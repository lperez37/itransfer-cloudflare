import { useState, useEffect, useCallback, type ReactNode } from "react";
import { useParams } from "react-router-dom";
import {
  publicApi,
  type PublicShare,
  type PublicRequest,
} from "../lib/api";
import { failureKind, logFailure } from "../lib/failure";
import { useTranslation } from "../i18n";
import LanguageSwitcher from "./LanguageSwitcher";
import SharePage from "./SharePage";
import RequestPage from "./RequestPage";
import LinkNotice, { type DeadEnd } from "./notice/LinkNotice";
import { Loader2 } from "lucide-react";
import logoSvg from "../assets/logo.svg";
import "./transfer-page.css";

type Resolved =
  | { type: "share"; share: PublicShare }
  | { type: "request"; request: PublicRequest }
  // `turn` grows with every failed lookup, so a repeated notice is announced again.
  | { type: "deadEnd"; kind: DeadEnd; turn: number };

function deadEnd(err: unknown): DeadEnd {
  const kind = logFailure("Could not open the link", err);
  switch (kind) {
    case "gone":
    case "limit":
    case "offline":
    case "network":
    case "busy":
      return kind;
    default:
      return "server";
  }
}

export default function PublicResolver() {
  const { id } = useParams<{ id: string }>();
  return <ResolvedPublicPage key={id} id={id ?? ""} />;
}

function ResolvedPublicPage({ id }: { id: string }) {
  const { locale, ready } = useTranslation();
  const [resolved, setResolved] = useState<Resolved | null>(null);
  const [looking, setLooking] = useState(true);
  const [lookup, setLookup] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLooking(true);

    (async (): Promise<Resolved | null> => {
      try {
        return { type: "share", share: await publicApi.getShare(id) };
      } catch (shareErr) {
        if (cancelled) return null;
        // Not a share - the id may belong to a request. Every other answer is final.
        if (failureKind(shareErr) !== "gone") return { type: "deadEnd", kind: deadEnd(shareErr), turn: lookup };
        try {
          return { type: "request", request: await publicApi.getRequest(id) };
        } catch (requestErr) {
          return { type: "deadEnd", kind: deadEnd(requestErr), turn: lookup };
        }
      }
    })().then((result) => {
      if (cancelled || !result) return;
      setResolved(result);
      setLooking(false);
    });

    return () => {
      cancelled = true;
    };
  }, [id, lookup]);

  const retry = useCallback(() => setLookup((n) => n + 1), []);
  const fail = useCallback((kind: DeadEnd) => setResolved({ type: "deadEnd", kind, turn: -1 }), []);

  let content: ReactNode;
  if (!resolved || !ready) {
    content = (
      <div className="grid min-h-32 place-items-center" aria-busy="true">
        <Loader2 className="size-8 animate-spin text-primary" aria-hidden="true" />
      </div>
    );
  } else if (resolved.type === "deadEnd") {
    content = (
      <LinkNotice
        key={`${resolved.kind}:${resolved.turn}`}
        kind={resolved.kind}
        id={id}
        retrying={looking}
        onRetry={retry}
      />
    );
  } else if (resolved.type === "share") {
    content = <SharePage shareId={id} share={resolved.share} onDeadEnd={fail} />;
  } else {
    content = <RequestPage requestId={id} initialRequest={resolved.request} onDeadEnd={fail} />;
  }

  const request = resolved?.type === "request" || (resolved?.type === "deadEnd" && resolved.kind === "full");
  return (
    <main lang={locale} className="transfer-page" data-variant={request ? "request" : resolved?.type === "share" ? "share" : undefined}>
      <div className="transfer-page-column">
        <header className="transfer-page-header">
          <div className="transfer-page-brand">
            <img src={logoSvg} alt="iTransfer" />
            <span aria-hidden="true">iTransfer</span>
          </div>
          <LanguageSwitcher />
        </header>
        {content}
      </div>
    </main>
  );
}
