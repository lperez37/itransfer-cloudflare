import { renderToStaticMarkup } from "react-dom/server";
import TransferNotice from "../components/notice/TransferNotice";
import logoSvg from "../assets/logo.svg?raw";
import { LOCALES } from "../i18n/types";
import { OFFLINE_KEYS } from "./texts";

const locales = import.meta.glob<Record<string, string>>("../i18n/locales/*.json", { eager: true, import: "default" });

/** Runs during the build. The result is one document without outside parts. */
export function renderOfflinePage({ styles, script }: { styles: string; script: string }): string {
  const texts = Object.fromEntries(
    LOCALES.map((locale) => {
      const messages = locales[`../i18n/locales/${locale}.json`];
      return [locale, OFFLINE_KEYS.map((key) => messages[key])];
    }),
  );
  if (Object.values(texts).flat().some((text) => !text)) throw new Error("offline page: a language misses a text");
  const [title, body, , , retry] = texts.en;
  const logo = `data:image/svg+xml,${encodeURIComponent(logoSvg)}`;
  const markup = renderToStaticMarkup(
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <meta name="color-scheme" content="light dark" />
        <link rel="icon" href={logo} />
        <title>iTransfer</title>
        <style dangerouslySetInnerHTML={{ __html: styles }} />
      </head>
      <body>
        <main className="transfer-page">
          <div className="transfer-page-column">
            <header className="transfer-page-header">
              <div className="transfer-page-brand">
                <img src={logo} alt="iTransfer" />
                <span aria-hidden="true">iTransfer</span>
              </div>
            </header>
            <TransferNotice
              size="page"
              scene="grounded"
              title={title}
              actions={<button type="button" className="notice__button">{retry}</button>}
            >
              <p>{body}</p>
            </TransferNotice>
          </div>
        </main>
        <script type="application/json" id="texts" dangerouslySetInnerHTML={{ __html: JSON.stringify(texts).replace(/</g, "\\u003c") }} />
        <script dangerouslySetInnerHTML={{ __html: script.replace(/<\/script/gi, "<\\/script") }} />
      </body>
    </html>,
  );
  return `<!doctype html>${markup}`;
}
