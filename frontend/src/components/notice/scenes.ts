/**
 * The notice drawings: the app's own paper plane and envelope, drawn as plain
 * SVG by functions of time. No framework, so the service worker's offline page
 * runs exactly the same code as the app.
 *
 * Each scene plays once and rests. `draw(dur)` is the finished picture, which is
 * also all that people who prefer reduced motion see.
 */

export type SceneName =
  | "blank" // the plane lands and unfolds into an empty sheet
  | "taken" // a sheet whose tear-off strips are all gone
  | "torn" // a sheet with its lower half missing
  | "postmarked" // a sheet that has been stamped as used
  | "grounded" // the plane stalls and comes down
  | "circling" // the plane waits in a holding pattern
  | "upload" // the plane comes down part of the way to the envelope
  | "seal" // the envelope's flap lifts, the seal holds
  | "locked"; // the seal is pressed down again

interface Scene {
  dur: number;
  size?(width: number, height: number): void;
  draw(t: number): void;
  /** Pointer position over the drawing; returns true while the paper is touched. */
  touches?(x: number, y: number): boolean;
  peek?(amount: number): void;
}

type Point = readonly [number, number];
type Facet = readonly [Point, Point, Point, Point];

// The four facets of the app's paper plane, turned so the nose is 0,0 and the
// tail points down. Every fold of a paper dart runs through its nose, so the
// same four facets open into an A4 sheet.
const DART: readonly Facet[] = [
  [[0, 0], [-58, 133], [-34, 116], [-10, 98]],
  [[0, 0], [-10, 98], [2, 105], [14, 112]],
  [[0, 0], [14, 112], [11.5, 100], [9, 87]],
  [[0, 0], [1, 92], [25, 85], [50, 77]],
];
const HALF: readonly Facet[] = [
  [[0, 0], [-52, 60], [-44, 100], [-34, 140]],
  [[0, 0], [-34, 140], [-20, 170], [4, 176]],
  [[0, 0], [4, 176], [24, 168], [36, 138]],
  [[0, 0], [36, 138], [46, 98], [50, 56]],
];
const FLAT: readonly Facet[] = [
  [[0, 0], [-75, 0], [-75, 90], [-75, 181]],
  [[0, 0], [-75, 181], [-75, 212], [0, 212]],
  [[0, 0], [0, 212], [75, 212], [75, 181]],
  [[0, 0], [75, 181], [75, 90], [75, 0]],
];
// Each facet's colour folded, half open and flat.
const INK = [
  ["fbf6e6", "fffbef", "fffdf6"],
  ["91b1ea", "c9d8f5", "eef2fb"],
  ["617fc2", "aebfe6", "f6f2e4"],
  ["dce8ff", "e6eeff", "e4ebfa"],
] as const;

/** The folded plane, for the small mark on inline notices. */
export const PLANE_FACETS = DART.map((facet, i) => ({
  points: facet.map((p) => p.join(",")).join(" "),
  fill: `#${INK[i][0]}`,
}));

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const seg = (t: number, start: number, length: number) => clamp((t - start) / length);
const out = (t: number) => 1 - (1 - t) ** 3;
const fall = (t: number) => t * t;
const inOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
/** A wobble that starts at `start` and dies away. */
const wobble = (t: number, start: number, decay: number, speed: number, size: number) =>
  t > start ? Math.exp(-(t - start) / decay) * Math.sin((t - start) / speed) * size : 0;
const mix = (a: string, b: string, t: number) =>
  `rgb(${[0, 2, 4]
    .map((i) => Math.round(lerp(parseInt(a.slice(i, i + 2), 16), parseInt(b.slice(i, i + 2), 16), t)))
    .join(",")})`;
const near = (angle: number, target: number) => {
  while (angle - target > 180) angle -= 360;
  while (target - angle > 180) angle += 360;
  return angle;
};

function set(el: Element, attributes: Record<string, string | number>) {
  for (const name in attributes) el.setAttribute(name, String(attributes[name]));
}

/** Position and heading (0 = nose up) at a fraction of a path. */
function along(path: SVGPathElement, length: number, u: number) {
  const p = path.getPointAtLength(length * u);
  const ahead = path.getPointAtLength(Math.min(length, length * u + 2));
  const behind = path.getPointAtLength(Math.max(0, length * u - 2));
  const heading = (Math.atan2(ahead.y - behind.y, ahead.x - behind.x) * 180) / Math.PI + 90;
  return { x: p.x, y: p.y, heading };
}

/** 0 = folded plane, 1 = flat sheet. */
function fold(facets: ArrayLike<Element>, u: number) {
  const half = inOut(clamp(u * 2));
  const open = (y: number) => inOut(clamp((u - lerp(0.42, 0.26, y / 212)) / 0.58));
  const flat = open(120);
  for (let f = 0; f < 4; f++) {
    const points = DART[f].map((p, i) => {
      const [fx, fy] = FLAT[f][i];
      const k = open(fy);
      const x = lerp(lerp(p[0], HALF[f][i][0], half), fx, k);
      const y = lerp(lerp(p[1], HALF[f][i][1], half), fy, k);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    set(facets[f], {
      points: points.join(" "),
      fill: flat > 0 ? mix(INK[f][1], INK[f][2], flat) : mix(INK[f][0], INK[f][1], half),
    });
  }
}

const one = <T extends Element>(root: Element, selector: string) => root.querySelector(selector) as T;
const TRAIL = 'fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-dasharray="3 7"';
const FACETS = "<polygon/><polygon/><polygon/><polygon/>";
const RINGS =
  '<g data-rings fill="none" stroke="#fff" stroke-opacity=".12"><circle r="64"/><circle r="80"/><circle r="96"/></g>';
/** The flight path and a mask that uncovers it behind the plane. */
const flightPath = (id: string) =>
  `<defs><mask id="${id}m" maskUnits="userSpaceOnUse" x="-50" y="-200" width="1000" height="1200"><path data-mask fill="none" stroke="#fff" stroke-width="9"/></mask></defs>` +
  `${RINGS}<path data-trail mask="url(#${id}m)" stroke-opacity=".57" ${TRAIL}/>`;

function flight(svg: SVGSVGElement) {
  const trail = one<SVGPathElement>(svg, "[data-trail]");
  const mask = one<SVGPathElement>(svg, "[data-mask]");
  let length = 1;
  return {
    set(d: string) {
      trail.setAttribute("d", d);
      mask.setAttribute("d", d);
      length = trail.getTotalLength();
      mask.setAttribute("stroke-dasharray", String(length));
    },
    to(u: number) {
      mask.setAttribute("stroke-dashoffset", String(length * (1 - u)));
      return along(trail, length, u);
    },
  };
}

/** Where the paper goes: beside the words, or above them on a narrow card. */
function stage(svg: SVGSVGElement, w: number, h: number) {
  const thin = w < 590; // the same limit as in transfer-notice.css
  one(svg, "[data-rings]").setAttribute("transform", `translate(${w - 26} 4)`);
  return { w, h, thin, k: thin ? 1 : 1.2, base: thin ? 262 : h };
}

interface SheetExtra {
  markup: string;
  /** `open` runs 0 to 1 while the sheet unfolds. */
  start(svg: SVGSVGElement, id: string): (t: number, open: number) => void;
}

/** The plane flies in and unfolds; `extra` then does something to the sheet. */
function sheet(svg: SVGSVGElement, id: string, extra?: SheetExtra): Scene {
  svg.innerHTML =
    flightPath(id) +
    '<g data-shadow><polygon data-shade points="-75,0 75,0 75,212 -75,212"/></g>' +
    `<g data-craft><g data-sheet>${FACETS}<path data-crease d="M0 0-75 181M0 0 75 181M0 0V212M0 0-75 75M0 0 75 75" fill="none" stroke="#8fa3d6" stroke-width=".8"/></g>${extra?.markup ?? ""}</g>`;
  const path = flight(svg);
  const facets = svg.querySelectorAll("[data-sheet] > polygon");
  const craft = one(svg, "[data-craft]");
  const crease = one(svg, "[data-crease]");
  const shadow = one(svg, "[data-shadow]");
  const after = extra?.start(svg, id);
  const [fly, from, unfold] = after ? [540, 500, 640] : [640, 600, 800];
  let nose = { x: 0, y: 0, k: 1 };
  let folded = 0;
  return {
    dur: 1500,
    size(width, height) {
      const { w, h, thin, k, base } = stage(svg, width, height);
      const x = w * (thin ? 0.56 : 0.775);
      const y = thin ? 22 : (h - 212 * k) / 2 - 4;
      const loop = w * (thin ? 0.2 : 0.585);
      nose = { x, y, k };
      path.set(
        `M${thin ? -30 : w * 0.47} ${base + (thin ? -30 : 70)}` +
          `C${loop - 20} ${base * 0.86} ${loop + 62} ${base * 0.74} ${loop + 44} ${base * 0.5}` +
          `C${loop + 30} ${base * 0.33} ${loop - 26} ${base * 0.42} ${loop - 6} ${base * 0.6}` +
          `C${loop + 18} ${base * 0.8} ${x - 46 * k} ${base * 0.62} ${x} ${y}`,
      );
    },
    draw(t) {
      const u = 1 - (1 - seg(t, 0, fly)) ** 1.7;
      const { x, y, heading } = path.to(u);
      const open = seg(t, from, unfold);
      const landed = from + unfold * 0.8;
      const turn = lerp(near(heading, 6), 6, inOut(clamp(open * 1.4))) + wobble(t, landed, 90, 38, 1.6);
      fold(facets, open - folded * 0.17);
      craft.setAttribute(
        "transform",
        `translate(${x} ${y}) rotate(${turn}) scale(${nose.k * lerp(lerp(0.4, 0.94, u * u), 1, open)})`,
      );
      crease.setAttribute("opacity", String(clamp((open - 0.75) * 4) * (1 - folded) * 0.75));
      set(shadow, {
        opacity: clamp((open - 0.35) * 2) * (1 - folded * 0.5),
        transform: `translate(${x + 7} ${y + 9}) rotate(${turn}) scale(${nose.k * lerp(0.9, 1, open)})`,
      });
      after?.(t, open);
    },
    // Touch the empty sheet and it starts to fold itself again.
    touches: after
      ? undefined
      : (x, y) => Math.abs(x - nose.x + 8) < 80 * nose.k && y > nose.y && y < nose.y + 214 * nose.k,
    peek(amount) {
      folded = amount;
    },
  };
}

const LINES =
  '<g data-print fill="#a3b4e2"><rect x="-54" y="30" width="78" height="9" rx="2"/><rect x="-54" y="54" width="108" height="4" rx="2"/><rect x="-54" y="66" width="96" height="4" rx="2"/><rect x="-54" y="78" width="104" height="4" rx="2"/></g>';

const clipBoth = (svg: SVGSVGElement, id: string, on: boolean) => {
  for (const part of svg.querySelectorAll("[data-sheet],[data-shade]"))
    if (on) part.setAttribute("clip-path", `url(#${id}c)`);
    else part.removeAttribute("clip-path");
};

const TORN_AT = [184, 181, 186, 182, 185, 180];
const taken: SheetExtra = {
  markup:
    `${LINES}<path data-slits fill="none" stroke="#8fa3d6" stroke-width=".9" d="${[-50, -25, 0, 25, 50].map((x) => `M${x} 172V183`).join("")}"/>` +
    `<g data-strips>${TORN_AT.map((_, i) => `<rect x="${-75 + i * 25}" y="181" width="25" height="31" fill="${i < 3 ? "#eef2fb" : "#f6f2e4"}" stroke="#8fa3d6" stroke-width=".6"/>`).join("")}</g>`,
  start(svg, id) {
    one(svg, "defs").insertAdjacentHTML(
      "beforeend",
      `<clipPath id="${id}c"><path d="M-90-20H90V${TORN_AT[5]}${TORN_AT.map((_, n) => {
        const i = 5 - n;
        const x = -75 + i * 25;
        return `L${x + 25} ${TORN_AT[i]}L${x + 12} ${TORN_AT[i] + 3}L${x} ${TORN_AT[i] - 1}`;
      }).join("")}H-90Z"/></clipPath>`,
    );
    const strips = svg.querySelectorAll("[data-strips] > rect");
    const print = one(svg, "[data-print]");
    const slits = one(svg, "[data-slits]");
    const order = [2, 0, 4, 1, 5, 3];
    return (t, open) => {
      const ready = clamp((open - 0.75) * 4);
      print.setAttribute("opacity", String(ready));
      slits.setAttribute("opacity", String(ready));
      clipBoth(svg, id, open >= 1);
      strips.forEach((strip, i) => {
        const u = seg(t, 1150 + order[i] * 24, 220);
        set(strip, {
          opacity: open < 1 ? 0 : 1 - u,
          transform: `translate(${(i - 2.5) * 5 * u} ${46 * fall(u)}) rotate(${(i % 2 ? 1 : -1) * 30 * u} ${-62 + i * 25} 196)`,
        });
      });
    };
  },
};

const TEAR = "L52 111L38 104L20 119L4 112L-14 126L-30 119L-48 133L-75 127";
const torn: SheetExtra = {
  markup:
    `${LINES}<path data-missing stroke-opacity=".55" ${TRAIL} d="M-75 140V212H75V118"/>` +
    `<path data-lost fill="#f1f2f3" d="M75 106${TEAR}V212H75Z"/>`,
  start(svg, id) {
    one(svg, "defs").insertAdjacentHTML(
      "beforeend",
      `<clipPath id="${id}c"><path d="M-90-20H90V106H75${TEAR}H-90Z"/></clipPath>`,
    );
    const print = one(svg, "[data-print]");
    const missing = one(svg, "[data-missing]");
    const lost = one(svg, "[data-lost]");
    return (t, open) => {
      const u = seg(t, 1150, 340);
      print.setAttribute("opacity", String(clamp((open - 0.75) * 4)));
      clipBoth(svg, id, open >= 1);
      missing.setAttribute("opacity", String(u));
      set(lost, {
        opacity: open < 1 ? 0 : 1 - u,
        transform: `translate(${10 * u} ${54 * fall(u)}) rotate(${13 * u} 0 160)`,
      });
    };
  },
};

const WAVES = [0, 1, 2, 3].map((i) => `M-52 ${33 + i * 8}q6-5 12 0t12 0t12 0t12 0`).join("");
const postmarked: SheetExtra = {
  markup:
    '<g data-print><rect x="30" y="18" width="30" height="36" rx="2" fill="#e9aa63"/><path d="M36 41 54 27 44 46 42 40Z" fill="#fff7e5"/>' +
    '<g fill="#a3b4e2"><rect x="-32" y="112" width="70" height="5" rx="2"/><rect x="-32" y="126" width="84" height="5" rx="2"/><rect x="-32" y="140" width="52" height="5" rx="2"/></g></g>' +
    `<g data-mark fill="none" stroke="#294ac6" stroke-width="2.2" stroke-linecap="round"><circle cx="22" cy="46" r="22"/><circle cx="22" cy="46" r="15"/><path d="${WAVES}"/><path d="M14 46H30"/></g>`,
  start(svg) {
    const print = one(svg, "[data-print]");
    const mark = one(svg, "[data-mark]");
    return (t, open) => {
      const u = seg(t, 1180, 190);
      const k = lerp(1.7, 1, fall(u));
      print.setAttribute("opacity", String(clamp((open - 0.75) * 4)));
      set(mark, { opacity: u * 0.9, transform: `translate(${10 * (1 - k)} ${46 * (1 - k)}) scale(${k}) rotate(-8 10 46)` });
    };
  },
};

/** The plane climbs, stalls and comes down nose first. */
function grounded(svg: SVGSVGElement, id: string): Scene {
  svg.innerHTML =
    `${flightPath(id)}<path data-floor stroke="#fff" stroke-opacity=".34" stroke-width="2" stroke-linecap="round"/>` +
    `<path data-drop stroke-opacity=".34" ${TRAIL}/><g data-craft>${FACETS}</g>`;
  const path = flight(svg);
  const craft = one(svg, "[data-craft]");
  const facets = svg.querySelectorAll("[data-craft] > polygon");
  let at = { top: 0, floor: 0, k: 1 };
  fold(facets, 0);
  return {
    dur: 1450,
    size(width, height) {
      const { w, h, thin, k, base } = stage(svg, width, height);
      const x = w * (thin ? 0.5 : 0.75);
      const floor = thin ? 232 : h / 2 + 106 * k;
      const top = floor - 158 * k;
      at = { top, floor, k };
      path.set(
        `M${thin ? -30 : w * 0.46} ${base + (thin ? -46 : 60)}` +
          `C${w * (thin ? 0.12 : 0.58)} ${base * (thin ? 0.86 : 0.98)} ${x - 92 * k} ${top + 120 * k} ${x - 58 * k} ${top + 34 * k}` +
          `S${x - 22 * k} ${top - 8 * k} ${x} ${top}`,
      );
      one(svg, "[data-floor]").setAttribute("d", `M${x - 88 * k} ${floor}H${Math.min(w - 16, x + 116 * k)}`);
    },
    draw(t) {
      const u = 1 - (1 - seg(t, 0, 640)) ** 1.6;
      const { x, y, heading } = path.to(u);
      const f = seg(t, 640, 430);
      const drift = 26 * at.k;
      const landing = (q: number) => ({ x: x + drift * out(q), y: lerp(y, at.floor, fall(q)) });
      const now = landing(f);
      const turn = lerp(heading, 197, inOut(clamp(f * 1.15))) + wobble(t, 1070, 100, 26, 7);
      craft.setAttribute(
        "transform",
        `translate(${now.x} ${now.y}) rotate(${turn}) scale(${at.k * lerp(0.42, 0.9, u * u)})`,
      );
      let d = "M-9-9";
      if (f > 0) {
        d = `M${x} ${y}`;
        for (let i = 1; i <= 12; i++) {
          const q = landing((f * i) / 12);
          d += `L${q.x} ${q.y}`;
        }
      }
      one(svg, "[data-drop]").setAttribute("d", d);
    },
  };
}

/** The plane goes round once and waits its turn. */
function circling(svg: SVGSVGElement, id: string): Scene {
  svg.innerHTML =
    `${flightPath(id)}<ellipse data-lap ${TRAIL} stroke-opacity=".3"/>` + `<g data-craft>${FACETS}</g>`;
  const path = flight(svg);
  const craft = one(svg, "[data-craft]");
  let k = 1;
  fold(svg.querySelectorAll("[data-craft] > polygon"), 0);
  return {
    dur: 1500,
    size(width, height) {
      const { w, h, thin, k: scale } = stage(svg, width, height);
      k = scale;
      const cx = w * (thin ? 0.5 : 0.76);
      const cy = thin ? 138 : h / 2;
      const rx = (thin ? 96 : 84) * k;
      const ry = 66 * k;
      set(one(svg, "[data-lap]"), { cx, cy, rx, ry });
      // Joins the holding pattern on the left, one lap, then a little further.
      path.set(
        `M${thin ? -30 : w * 0.44} ${cy + (thin ? 104 : 180)}` +
          `C${cx - rx - 40 * k} ${cy + ry * 1.6} ${cx - rx} ${cy + ry * 0.7} ${cx - rx} ${cy}` +
          `A${rx} ${ry} 0 0 1 ${cx + rx} ${cy}A${rx} ${ry} 0 0 1 ${cx - rx} ${cy}` +
          `A${rx} ${ry} 0 0 1 ${cx - rx * 0.31} ${cy - ry * 0.951}`,
      );
    },
    draw(t) {
      const u = 1 - (1 - seg(t, 0, 1500)) ** 1.9;
      const { x, y, heading } = path.to(u);
      // The path runs through the middle of the plane, not its nose.
      craft.setAttribute(
        "transform",
        `translate(${x} ${y}) rotate(${heading}) scale(${k * 0.62}) translate(0 -62)`,
      );
    },
  };
}

/** The app's envelope, as on the request cover. */
const ENVELOPE =
  '<path d="M44 57 96 19 147 57Z" fill="#7bbeaa"/><path d="M44 57H147V103H44Z" fill="#7bbeaa"/><rect x="57" y="36" width="78" height="51" rx="3" fill="#fff7e5"/><rect x="116" y="42" width="11" height="12" rx="1" fill="#e9aa63"/><path d="M65 50H92" stroke="#819d99" stroke-width="2" stroke-linecap="round"/><path d="M65 56H84" stroke="#a6bab1" stroke-width="2" stroke-linecap="round"/><path d="M44 57 96 81 44 103Z" fill="#afe2ce"/><path d="M147 57 147 103 96 81Z" fill="#bfebd9"/><path d="M44 103 96 72 147 103Z" fill="#e2f3e8"/>';

/** The plane flies the same share of the way as the file did. */
function upload(svg: SVGSVGElement, _id: string, percent?: number): Scene {
  svg.innerHTML =
    '<path data-floor stroke="#fff" stroke-opacity=".3" stroke-width="1.5"/>' +
    '<path data-plan fill="none" stroke="#fff" stroke-opacity=".32" stroke-width="2" stroke-linecap="round" stroke-dasharray="1 8"/>' +
    `<path data-flown stroke-opacity=".85" ${TRAIL}/><g data-envelope>${ENVELOPE}</g><path data-drop stroke-opacity=".85" ${TRAIL}/>` +
    `<g data-craft>${FACETS}</g><text text-anchor="middle"></text>`;
  const plan = one<SVGPathElement>(svg, "[data-plan]");
  const craft = one(svg, "[data-craft]");
  const label = one(svg, "text");
  const reached = percent === undefined ? 0.14 : clamp(percent / 100, 0.08, 0.86);
  const floor = 150;
  let w = 0;
  let length = 1;
  if (percent !== undefined) label.textContent = `${percent}%`;
  fold(svg.querySelectorAll("[data-craft] > polygon"), 0);
  return {
    dur: 1420,
    size(width) {
      w = width;
      const end = w - 74;
      one(svg, "[data-floor]").setAttribute("d", `M0 ${floor}H${w}`);
      one(svg, "[data-envelope]").setAttribute("transform", `translate(${w - 129} 90) scale(.58)`);
      plan.setAttribute(
        "d",
        `M${Math.min(58, w * 0.14)} ${floor - 6}C${w * 0.24} 62 ${w * 0.42} 46 ${w * 0.6} 54S${end - 20} 80 ${end} 108`,
      );
      length = plan.getTotalLength();
    },
    draw(t) {
      const u = reached * (1 - (1 - seg(t, 0, 720)) ** 1.5);
      const { x, y, heading } = along(plan, length, u);
      const f = seg(t, 720, 400);
      const drift = w * 0.045;
      const trail: string[] = [];
      for (let i = 0; i <= 30; i++) {
        const q = plan.getPointAtLength((length * u * i) / 30);
        trail.push(`${q.x.toFixed(1)} ${q.y.toFixed(1)}`);
      }
      one(svg, "[data-flown]").setAttribute("d", `M${trail.join("L")}`);
      let drop = "M-9-9";
      if (f > 0) {
        drop = `M${x} ${y}`;
        for (let i = 1; i <= 12; i++) {
          const q = (f * i) / 12;
          drop += `L${x + drift * out(q)} ${lerp(y, floor + 3, fall(q))}`;
        }
      }
      one(svg, "[data-drop]").setAttribute("d", drop);
      const turn = lerp(heading, 158, out(clamp(f * 1.3))) + wobble(t, 1120, 80, 24, 7);
      craft.setAttribute(
        "transform",
        `translate(${x + drift * out(f)} ${lerp(y, floor + 3, fall(f))}) rotate(${turn}) scale(.5)`,
      );
      set(label, { x: x + 2, y: y - 15, opacity: seg(t, 960, 160) });
    },
  };
}

/** The flap lifts and the seal holds, or the seal is pressed down for good. */
function seal(svg: SVGSVGElement, _id: string, _percent?: number, locked = false): Scene {
  svg.setAttribute("viewBox", "0 0 132 112");
  svg.innerHTML =
    '<g data-note><rect x="24" y="28" width="84" height="58" rx="2" fill="#fbf6e6"/><path data-hole fill="#1b2f7c" d="M24 28H108L66 62Z"/><path data-slip fill="#fff"/><path d="M24 86 66 54 108 86Z" fill="#e9e6da"/><path d="M24 28 60 58 24 86ZM108 28 72 58 108 86Z" fill="#f3eedd"/><path data-flap/>' +
    `<g data-seal><rect width="15" height="15" rx="2" fill="#e9aa63"/>${locked ? '<path d="M4.8 7V5.4a2.7 2.7 0 0 1 5.4 0V7" fill="none" stroke="#5a380d" stroke-width="1.3"/><rect x="3.8" y="6.8" width="7.4" height="5" rx="1" fill="#5a380d"/>' : ""}</g></g>`;
  const part = (name: string) => one(svg, `[data-${name}]`);
  return {
    dur: locked ? 700 : 1150,
    draw(t) {
      const pull = (start: number, length: number, size: number) =>
        size * Math.sin(Math.PI * seg(t, start, length)) ** 1.3;
      const lift = locked ? 0 : pull(90, 480, 1) + pull(560, 340, 0.5);
      const shake = locked ? wobble(t, 300, 80, 22, 2) : wobble(t, 900, 70, 20, 1.4);
      const press = locked ? lerp(2.1, 1.25, fall(seg(t, 60, 240))) : 1;
      const tip = lerp(62, 41, lift);
      part("hole").setAttribute("opacity", String(clamp(lift * 6)));
      set(part("slip"), {
        d: `M34 28H98L${lerp(84, 82, lift)} ${lerp(28, 42, lift)}H${lerp(48, 50, lift)}Z`,
        opacity: clamp(lift * 3),
      });
      set(part("flap"), { d: `M24 28H108L66 ${tip}Z`, fill: mix("fffaf0", "dce8ff", lift) });
      set(part("seal"), {
        opacity: locked ? seg(t, 60, 90) : 1,
        transform: `translate(66 ${tip - 0.5}) scale(${press}) rotate(${lift * -9 + shake * 2}) translate(-7.5 -7.5)`,
      });
      part("note").setAttribute("transform", `translate(0 ${-lift * 2.5 + shake}) rotate(${-4 + lift * 1.5} 66 56)`);
    },
  };
}

const SCENES: Record<SceneName, (svg: SVGSVGElement, id: string, percent?: number) => Scene> = {
  blank: (svg, id) => sheet(svg, id),
  taken: (svg, id) => sheet(svg, id, taken),
  torn: (svg, id) => sheet(svg, id, torn),
  postmarked: (svg, id) => sheet(svg, id, postmarked),
  grounded,
  circling,
  upload,
  seal,
  locked: (svg, id) => seal(svg, id, undefined, true),
};

let count = 0;

/** Draws a scene into `svg`, sized to its parent, plays it once and cleans up. */
export function playScene(svg: SVGSVGElement, name: SceneName, percent?: number): () => void {
  const host = svg.parentElement as HTMLElement;
  const scene = SCENES[name](svg, `notice-${++count}`, percent);
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let frame = 0;
  let last = 0;
  let playing = false;

  const draw = (t: number) => {
    last = t;
    scene.draw(t);
  };
  const measure = () => {
    if (!host.clientWidth) return;
    scene.size?.(host.clientWidth, host.clientHeight);
    if (!playing) draw(last);
  };
  const rest = () => {
    playing = false;
    svg.dataset.motion = "done";
  };

  scene.size?.(host.clientWidth || 1, host.clientHeight || 1);
  if (reduced.matches) {
    draw(scene.dur);
    rest();
  } else {
    draw(0);
    playing = true;
    svg.dataset.motion = "playing";
    let start: number | undefined;
    const step = (now: number) => {
      start ??= now;
      const t = Math.min(now - start, scene.dur);
      draw(t);
      if (t < scene.dur) frame = requestAnimationFrame(step);
      else rest();
    };
    frame = requestAnimationFrame(step);
  }

  let peek = 0;
  let target = 0;
  const lean = (to: number) => {
    if (reduced.matches || playing || to === target) return;
    target = to;
    cancelAnimationFrame(frame);
    const step = () => {
      peek += (target - peek) * 0.16;
      if (Math.abs(target - peek) < 0.004) peek = target;
      scene.peek?.(peek);
      draw(last);
      if (peek !== target) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  };
  const onMove = (event: PointerEvent) => {
    const box = host.getBoundingClientRect();
    lean(scene.touches?.(event.clientX - box.left, event.clientY - box.top) ? 1 : 0);
  };
  const onLeave = () => lean(0);
  if (scene.touches) {
    host.addEventListener("pointermove", onMove);
    host.addEventListener("pointerleave", onLeave);
  }

  const resize = new ResizeObserver(measure);
  resize.observe(host);
  return () => {
    cancelAnimationFrame(frame);
    resize.disconnect();
    host.removeEventListener("pointermove", onMove);
    host.removeEventListener("pointerleave", onLeave);
    svg.replaceChildren();
  };
}
