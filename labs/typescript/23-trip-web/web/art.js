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

function trail() {
  const r = seeded(5);
  const hill = ridge([[0, 170], [140, 110], [260, 140], [420, 52], [560, 128], [680, 96], [800, 132]], v("line"));
  const near = ridge([[0, 210], [200, 160], [380, 196], [560, 150], [800, 200]], v("soft"));
  // The path: a dashed line in zigzags up to the flag on the top.
  const path = `<path d="M90 228 L210 190 L150 168 L280 140 L230 118 L350 92 L320 76 L420 52" style="fill:none;stroke:${v("accent")};stroke-width:4;stroke-dasharray:10 8;stroke-linecap:round"/>`;
  const flag = `<path d="M420 52 V14" style="stroke:${v("ink")};stroke-width:3"/><path d="M420 14 L452 23 L420 32Z" style="fill:${v("accent")}"/>`;
  const pines = Array.from({ length: 14 }, (_, i) => {
    const x = i < 7 ? 470 + i * 46 + r() * 20 : 10 + (i - 7) * 30 + r() * 14;
    const y = i < 7 ? 176 + r() * 20 : 186 + r() * 16;
    const s = 0.7 + r() * 0.6;
    return `<path d="M${x} ${y - 46 * s} L${x + 15 * s} ${y} H${x - 15 * s}Z" style="fill:${v("ink")}" opacity="0.85"/>`;
  }).join("");
  const sun = `<circle cx="660" cy="56" r="26" style="fill:${v("accent")}" opacity="0.9"/>`;
  return `${sky(v("soft"), v("bg"))}${sun}${hill}${near}${path}${flag}${pines}`;
}

function oldTown() {
  const r = seeded(17);
  let x = 0;
  let houses = "";
  while (x < W) {
    const w = 46 + Math.round(r() * 30);
    const h = 70 + Math.round(r() * 60);
    const top = H - h;
    houses += `<rect x="${x}" y="${top}" width="${w}" height="${h}" style="fill:${r() > 0.5 ? v("line") : v("soft")}"/>`;
    houses += r() > 0.5
      ? `<path d="M${x - 2} ${top} L${x + w / 2} ${top - 26} L${x + w + 2} ${top}Z" style="fill:${v("accent")}"/>`
      : `<path d="M${x} ${top} h${w} v-10 h-8 v6 h-8 v-6 h-8 v6 h-8 v-6 h-${w - 32} Z" style="fill:${v("accent")}" opacity="0.75"/>`;
    for (let wy = top + 14; wy < H - 26; wy += 26) {
      for (let wx = x + 9; wx < x + w - 12; wx += 16) houses += `<path d="M${wx} ${wy + 12} v-6 a4 4 0 0 1 8 0 v6z" style="fill:${v("bg")}"/>`;
    }
    x += w;
  }
  // The clock tower stands in front of the houses, with its dome above the roofs.
  const dome = `<rect x="372" y="62" width="56" height="${H - 62}" style="fill:${v("paper-edge")};stroke:${v("line")};stroke-width:2"/><path d="M362 64 a38 34 0 0 1 76 0Z" style="fill:${v("accent")}"/><path d="M400 30 V4" style="stroke:${v("ink")};stroke-width:3"/><circle cx="400" cy="100" r="15" style="fill:${v("bg")};stroke:${v("ink")};stroke-width:2.5"/><path d="M400 100 V90 M400 100 L408 104" style="stroke:${v("ink")};stroke-width:2"/><path d="M388 ${H} v-34 a12 12 0 0 1 24 0 v34z" style="fill:${v("accent")}" opacity="0.7"/>`;
  const birds = `<path d="M560 54 q7 -7 14 0 q7 -7 14 0 M610 40 q5 -5 10 0 q5 -5 10 0" style="fill:none;stroke:${v("ink")};stroke-width:2" opacity="0.55"/>`;
  return `${sky(v("soft"), v("bg"))}${birds}${houses}${dome}`;
}

function roadTrip() {
  const hills = ridge([[0, 140], [180, 96], [360, 130], [540, 84], [800, 124]], v("line"));
  const field = ridge([[0, 170], [800, 150]], v("soft"));
  // The road comes towards us from the hills, with its middle line.
  const road = `<path d="M430 150 C 420 176, 300 196, 250 230 L520 230 C 500 200, 450 178, 446 150Z" style="fill:${v("ink")}" opacity="0.9"/>`;
  const line = `<path d="M438 152 C 436 178, 400 204, 385 230" style="fill:none;stroke:${v("accent")};stroke-width:4;stroke-dasharray:12 12"/>`;
  const car = `<g transform="translate(560 182)"><rect x="0" y="10" width="86" height="22" rx="7" style="fill:${v("accent")}"/><path d="M14 10 L26 -6 H62 L74 10Z" style="fill:${v("accent")}"/><path d="M28 -2 H44 V9 H22Z M48 -2 H60 L68 9 H48Z" style="fill:${v("bg")}"/><circle cx="20" cy="33" r="9" style="fill:${v("ink")}"/><circle cx="66" cy="33" r="9" style="fill:${v("ink")}"/></g>`;
  const sign = `<path d="M150 200 V140" style="stroke:${v("ink")};stroke-width:3"/><rect x="122" y="118" width="56" height="26" rx="4" style="fill:${v("accent")}"/>`;
  const clouds = `<g style="fill:${v("bg")}" opacity="0.9"><ellipse cx="160" cy="54" rx="44" ry="14"/><ellipse cx="190" cy="46" rx="30" ry="14"/><ellipse cx="620" cy="40" rx="50" ry="13"/></g>`;
  return `${sky(v("soft"), v("bg"))}${clouds}${hills}${field}${road}${line}${sign}${car}`;
}

function tropical() {
  const sun = `<circle cx="400" cy="150" r="70" style="fill:${v("accent")}"/>`;
  const sea = `<rect x="0" y="150" width="${W}" height="80" style="fill:${v("line")}"/>`;
  const glints = [170, 184, 198, 212].map((y, i) => `<rect x="${330 + i * 8}" y="${y}" width="${140 - i * 16}" height="3" rx="1.5" style="fill:${v("accent")}" opacity="${0.7 - i * 0.12}"/>`).join("");
  const island = `<path d="M560 152 Q640 118 760 152Z" style="fill:${v("ink")}"/>`;
  const palm = (x, y, s, lean) => {
    const trunk = `<path d="M${x} ${y} Q${x + lean * 0.4} ${y - 60 * s} ${x + lean} ${y - 110 * s}" style="fill:none;stroke:${v("ink")};stroke-width:${7 * s};stroke-linecap:round"/>`;
    const top = [x + lean, y - 110 * s];
    const leaves = [-150, -110, -60, -20, 20]
      .map((a) => {
        const rad = (a * Math.PI) / 180;
        const ex = top[0] + Math.cos(rad) * 70 * s;
        const ey = top[1] + Math.sin(rad) * 40 * s + 26 * s;
        return `<path d="M${top[0]} ${top[1]} Q${(top[0] + ex) / 2} ${top[1] - 22 * s} ${ex} ${ey}" style="fill:none;stroke:${v("ink")};stroke-width:${9 * s};stroke-linecap:round"/>`;
      })
      .join("");
    return trunk + leaves;
  };
  const sand = `<path d="M0 ${H} V196 Q160 176 320 210 L320 ${H}Z" style="fill:${v("soft")}"/>`;
  return `${sky(v("soft"), v("bg"))}${sun}${sea}${glints}${island}${palm(690, 150, 0.45, 12)}${sand}${palm(110, 222, 1, 40)}${palm(200, 226, 0.75, -26)}`;
}

// Each drawing gets its own gradient id: the page shows several at once, and an id must be unique on a page.
let skies = 0;
function sky(top, bottom) {
  const id = `sky-${++skies}`;
  return `<defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:${top}"/><stop offset="1" style="stop-color:${bottom}"/></linearGradient></defs><rect width="${W}" height="${H}" fill="url(#${id})"/>`;
}

export const THEMES = {
  frost: { name: "Frost", draw: frost },
  coast: { name: "Coast", draw: coast },
  city: { name: "City", draw: city },
  trail: { name: "Trail", draw: trail },
  oldtown: { name: "Old town", draw: oldTown },
  roadtrip: { name: "Road trip", draw: roadTrip },
  tropical: { name: "Tropical", draw: tropical },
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

// Small signs for what a thing in the day plan is. A flight gets the paper plane, and other travel a bus.
const PLAN_ICONS = {
  flight: `<path d="M3 13.5 25 4l-6.5 20-4.6-7.6z" fill="currentColor" stroke-linejoin="round"/><path d="M25 4 13.9 16.4" style="stroke:var(--bg)" stroke-width="1.6"/>`,
  travel: `<rect x="6" y="4.5" width="16" height="15.5" rx="3.5"/><path d="M6 13h16M10 20v3M18 20v3"/>`,
  hotel: `<path d="M4 7v15M4 18h20v4M24 18v-3.5a3.5 3.5 0 0 0-3.5-3.5H13v7"/><circle cx="8.5" cy="13.5" r="1.9"/>`,
  sight: `<path d="M4 11.5 14 5l10 6.5zM7.5 12v8.5M12 12v8.5M16 12v8.5M20.5 12v8.5M4 22.5h20" stroke-linejoin="round"/>`,
  food: `<path d="M7 4v6.5a3 3 0 0 0 6 0V4M10 4v20M20 24V4c-2.8 2.5-3.8 6-3.8 10.5H20"/>`,
  free: `<circle cx="7" cy="21" r="2.6" fill="currentColor"/><circle cx="21" cy="7" r="2.6" fill="currentColor"/><path d="M10.5 19.5c5-1 1.5-9.5 8-11" stroke-dasharray="1.5 4"/>`,
};

export function planIcon(kind) {
  return `<svg viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true">${PLAN_ICONS[kind] || PLAN_ICONS.sight}</svg>`;
}
