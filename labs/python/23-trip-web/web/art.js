// The illustrations: drawn by hand as SVG, in the theme's own colours, so they cost nothing and print sharp.
// They're the same for every trip with a theme. They show a mood, not the city.

const W = 800;
const H = 230;
const v = (name) => `var(--${name})`;

// A fixed sequence of "random" numbers, so a picture looks the same every time.
function seeded(seed) {
  let s = seed;
  return () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
}

function ridge(points, fill, extra = "") {
  return `<path d="M0 ${H} L${points.map(([x, y]) => `${x} ${y}`).join(" L")} L${W} ${H} Z" style="fill:${fill}" ${extra}/>`;
}

function frost() {
  const r = seeded(7);
  const flakes = Array.from({ length: 46 }, () => `<circle cx="${(r() * W).toFixed(0)}" cy="${(r() * 150).toFixed(0)}" r="${(1 + r() * 2.2).toFixed(1)}"/>`).join("");
  const back = ridge([[0, 150], [90, 92], [160, 128], [260, 60], [360, 120], [430, 96], [520, 140], [610, 70], [700, 118], [800, 88]], v("line"));
  const front = ridge([[0, 196], [120, 128], [210, 172], [330, 104], [450, 180], [560, 120], [690, 186], [800, 140]], v("accent"));
  const caps = [
    [120, 128, 24],
    [330, 104, 30],
    [560, 120, 26],
  ]
    .map(([x, y, w]) => `<path d="M${x - w} ${y + w * 0.75} L${x} ${y} L${x + w} ${y + w * 0.7} L${x + w * 0.45} ${y + w * 0.5} L${x} ${y + w * 0.78} L${x - w * 0.4} ${y + w * 0.5} Z" style="fill:${v("paper-edge")}"/>`)
    .join("");
  const houses = [610, 640, 668, 700]
    .map((x, i) => {
      const h = 22 + (i % 2) * 10;
      return `<rect x="${x}" y="${206 - h}" width="24" height="${h}" style="fill:${v("bg")}"/><path d="M${x - 3} ${206 - h} L${x + 12} ${190 - h} L${x + 27} ${206 - h}Z" style="fill:${v("bg")}"/>`;
    })
    .join("");
  const spire = `<path d="M736 206 V150 L746 112 L756 150 V206Z" style="fill:${v("bg")}"/>`;
  return `${sky(v("soft"), v("bg"))}${back}${front}${caps}${houses}${spire}<g style="fill:${v("paper-edge")}" opacity="0.9">${flakes}</g>`;
}

function coast() {
  const waves = [0, 1, 2, 3]
    .map((i) => {
      const y = 140 + i * 24;
      const d = Array.from({ length: 17 }, (_, k) => `Q${k * 50 + 25} ${y - 10 + (i % 2) * 4} ${k * 50 + 50} ${y}`).join(" ");
      return `<path d="M0 ${y} ${d} V${H} H0Z" style="fill:${i % 2 ? v("soft") : v("line")}" opacity="${0.75 + i * 0.08}"/>`;
    })
    .join("");
  const sun = `<circle cx="590" cy="104" r="54" style="fill:${v("accent")}"/>`;
  const rays = Array.from({ length: 12 }, (_, i) => {
    const a = (i / 12) * Math.PI * 2;
    return `<line x1="${590 + Math.cos(a) * 66}" y1="${104 + Math.sin(a) * 66}" x2="${590 + Math.cos(a) * 82}" y2="${104 + Math.sin(a) * 82}"/>`;
  }).join("");
  const boat = `<path d="M180 142 h70 l-12 14 h-48z" style="fill:${v("ink")}"/><path d="M214 140 V82 L250 136Z" style="fill:${v("paper-edge")}"/><path d="M210 140 V92 L184 136Z" style="fill:${v("accent")}" opacity="0.8"/>`;
  const birds = `<path d="M330 60 q8 -8 16 0 q8 -8 16 0 M380 44 q6 -6 12 0 q6 -6 12 0" style="fill:none;stroke:${v("ink")};stroke-width:2.2" opacity="0.6"/>`;
  return `${sky(v("soft"), v("bg"))}${sun}<g style="stroke:${v("accent")};stroke-width:4;stroke-linecap:round">${rays}</g>${birds}${boat}${waves}`;
}

function city() {
  const r = seeded(11);
  let x = 0;
  let back = "";
  let front = "";
  let windows = "";
  while (x < W) {
    const w = 34 + Math.round(r() * 40);
    const h = 70 + Math.round(r() * 90);
    back += `<rect x="${x}" y="${H - h - 30}" width="${w}" height="${h + 30}"/>`;
    x += w + 4;
  }
  x = -10;
  while (x < W) {
    const w = 40 + Math.round(r() * 46);
    const h = 40 + Math.round(r() * 80);
    front += `<rect x="${x}" y="${H - h}" width="${w}" height="${h}"/>`;
    for (let wy = H - h + 10; wy < H - 12; wy += 16) {
      for (let wx = x + 8; wx < x + w - 10; wx += 14) {
        if (r() > 0.62) windows += `<rect x="${wx}" y="${wy}" width="6" height="8"/>`;
      }
    }
    x += w + 3;
  }
  const r2 = seeded(3);
  const stars = Array.from({ length: 30 }, () => `<circle cx="${(r2() * W).toFixed(0)}" cy="${(r2() * 90).toFixed(0)}" r="${(0.8 + r2() * 1.3).toFixed(1)}"/>`).join("");
  const moon = `<circle cx="150" cy="64" r="30" style="fill:${v("accent")}"/><circle cx="163" cy="56" r="27" style="fill:${v("bg")}"/>`;
  return `<rect width="${W}" height="${H}" style="fill:${v("bg")}"/><g style="fill:${v("muted")}" opacity="0.7">${stars}</g>${moon}<g style="fill:${v("line")}">${back}</g><g style="fill:${v("soft")}">${front}</g><g style="fill:${v("accent")}" opacity="0.9">${windows}</g>`;
}

function sky(top, bottom) {
  return `<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:${top}"/><stop offset="1" style="stop-color:${bottom}"/></linearGradient></defs><rect width="${W}" height="${H}" fill="url(#sky)"/>`;
}

export const THEMES = {
  frost: { name: "Frost", draw: frost },
  coast: { name: "Coast", draw: coast },
  city: { name: "City", draw: city },
};

export function illustration(theme) {
  return `<svg class="sheet-art" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice" role="img" aria-label="${THEMES[theme].name} illustration">${THEMES[theme].draw()}</svg>`;
}

// Winter months get frost, summer months the coast, and the rest the city at night.
export function themeFor(dateText) {
  const month = Number((dateText || "").slice(5, 7));
  if ([12, 1, 2].includes(month)) return "frost";
  if ([6, 7, 8].includes(month)) return "coast";
  return "city";
}

// Small weather signs for the days, from the typical weather or the forecast.
export function weatherIcon(day) {
  const snow = day?.snow_days ?? day?.snowDays ?? 0;
  const wet = day?.wet_days ?? day?.wetDays ?? day?.precipitationMm ?? 0;
  const path = snow >= 0.4
    ? `<path d="M14 3v22M4.5 8.5l19 11M4.5 19.5l19-11" stroke-width="2" stroke-linecap="round"/>`
    : wet >= 0.4
      ? `<path d="M7 15a5 5 0 0 1 1-9.9A6 6 0 0 1 20 7a4.5 4.5 0 0 1 0 8z" fill="currentColor" stroke="none" opacity="0.35"/><path d="M9 19l-1.5 4M15 19l-1.5 4M21 19l-1.5 4" stroke-width="2" stroke-linecap="round"/>`
      : `<circle cx="14" cy="14" r="5.5" fill="currentColor" stroke="none"/><path d="M14 2v3M14 23v3M2 14h3M23 14h3M5.5 5.5l2 2M20.5 20.5l2 2M5.5 22.5l2-2M20.5 7.5l2-2" stroke-width="2" stroke-linecap="round"/>`;
  return `<svg viewBox="0 0 28 28" fill="none" stroke="currentColor" aria-hidden="true">${path}</svg>`;
}
