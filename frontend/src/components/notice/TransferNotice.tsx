import { Fragment, useEffect, useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { PLANE_FACETS, playScene, type SceneName } from "./scenes";
import "./transfer-notice.css";

interface TransferNoticeProps {
  /**
   * page: a dead end that replaces the page, with the full drawing.
   * card: a failed upload or a wrong password, with the smaller drawing.
   * inline: a calm slip inside a form or a signed-in page.
   */
  size?: "page" | "card" | "inline";
  /** The drawing for page and card notices. */
  scene?: SceneName;
  /** How far an upload got, for the upload scene. */
  percent?: number;
  tone?: "share" | "request";
  title?: ReactNode;
  /** What happened and what to do. */
  children?: ReactNode;
  actions?: ReactNode;
  /** Inline and card notices interrupt by default; page notices take focus instead. */
  role?: "alert" | "status";
  id?: string;
  className?: string;
}

/** Keeps each sentence of a large heading together, so a line breaks between them if it can. */
function bySentence(title: ReactNode): ReactNode {
  const sentences = typeof title === "string" ? title.split(". ") : [];
  if (sentences.length < 2) return title;
  return sentences.map((sentence, i) => (
    <Fragment key={i}>
      <span className="notice__sentence">{i < sentences.length - 1 ? `${sentence}.` : sentence}</span>{" "}
    </Fragment>
  ));
}

/** Every error and dead end in the app. Give it a new `key` to announce and play again. */
export default function TransferNotice({
  size = "inline",
  scene = "blank",
  percent,
  tone = "share",
  title,
  children,
  actions,
  role = "alert",
  id,
  className = "",
}: TransferNoticeProps) {
  const art = useRef<SVGSVGElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const bodyId = useId();

  useLayoutEffect(() => {
    if (size === "inline" || !art.current) return;
    return playScene(art.current, scene, percent);
  }, [size, scene, percent]);

  // A page notice replaces what was there, so focus moves to its heading. That
  // reads the heading and its description once; a live region would repeat them.
  useEffect(() => {
    if (size === "page") heading.current?.focus({ preventScroll: true });
  }, [size]);

  const drawing = <svg ref={art} className="notice__art" aria-hidden="true" focusable="false" />;
  const frame = { id, "data-tone": tone, className: `notice notice--${size} ${className}` };

  if (size === "page") {
    return (
      <section {...frame} data-scene={scene}>
        {drawing}
        <div className="notice__words">
          <h1 ref={heading} tabIndex={-1} aria-describedby={bodyId} className="notice__title">{bySentence(title)}</h1>
          <div id={bodyId} className="notice__body">{children}</div>
          {actions && <div className="notice__actions">{actions}</div>}
        </div>
      </section>
    );
  }

  if (size === "card") {
    return (
      <div {...frame} data-scene={scene}>
        <div className="notice__stage">{drawing}</div>
        <div role={role} className="notice__text">
          <h2 className="notice__title">{title}</h2>
          <div className="notice__body">{children}</div>
        </div>
        {actions && <div className="notice__actions">{actions}</div>}
      </div>
    );
  }

  return (
    <div {...frame}>
      <span className="notice__chip" aria-hidden="true">
        <svg viewBox="-60 -8 120 150" focusable="false">
          {PLANE_FACETS.map((facet) => <polygon key={facet.fill} {...facet} />)}
        </svg>
      </span>
      <div role={role} className="notice__text">
        {title && <p className="notice__title">{title}</p>}
        <div className="notice__body">{children}</div>
      </div>
      {actions && <div className="notice__actions">{actions}</div>}
    </div>
  );
}
