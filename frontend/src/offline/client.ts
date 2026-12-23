/** Runs inside the offline page: language, words and the same drawing as the app. */
import { playScene } from "../components/notice/scenes";
import { detectLanguage } from "../i18n/detect";

const find = <T extends Element>(selector: string) => document.querySelector(selector) as T;
const locale = detectLanguage();
const texts = JSON.parse(find("#texts").textContent ?? "{}") as Record<string, string[]>;
const [offlineTitle, offlineBody, networkTitle, networkBody, retry] = texts[locale];
// The page also appears when the device is online but iTransfer can't be reached.
const offline = navigator.onLine === false;
const heading = find<HTMLElement>(".notice__title");
const button = find<HTMLButtonElement>(".notice__button");

document.documentElement.lang = locale;
heading.textContent = offline ? offlineTitle : networkTitle;
find(".notice__body p").textContent = offline ? offlineBody : networkBody;
button.textContent = retry;
button.onclick = () => location.reload();
window.addEventListener("online", () => location.reload());

playScene(find<SVGSVGElement>(".notice__art"), "grounded");
heading.focus({ preventScroll: true });
