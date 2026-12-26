// tripllm in the browser. The page holds no state of its own: it asks the api for the trip and draws what it gets.
// Everything the planner writes, and everything that comes from Google, is put on the page as text, never as HTML.

import { THEMES, illustration, planIcon, themeFor, weatherIcon } from "./art.js";

const $ = (selector) => document.querySelector(selector);
const POLL_MS = 2500;
let tripId = null;
let current = null;
let pollTimer = null;
let theme = null;
// From the click until the server says it's done, nothing else can be clicked.
let pending = false;
let workStarted = null;
let workTimer = null;
const isWorking = () => pending || current?.status === "working";

// ---------- Talking to the api ----------

// CloudFront signs the requests it sends on to the api, and a signed POST must say what its body hashes to.
async function sha256(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function api(method, path, body) {
  const text = body === undefined ? "" : JSON.stringify(body);
  const headers = { "x-amz-content-sha256": await sha256(text) };
  if (text) headers["content-type"] = "application/json";
  let response;
  try {
    response = await fetch(`/api${path}`, { method, headers, body: text || undefined });
  } catch {
    return { status: 0, data: { error: "The planner can't be reached. Check your connection and try again." } };
  }
  const data = await response.json().catch(() => ({ error: `The planner answered with an error (${response.status}).` }));
  return { status: response.status, data };
}

// ---------- A small, safe way to build elements ----------

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "class") el.className = value;
    else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

// Only web links, and they open in a new tab without telling the other site where the visitor came from.
function safeUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : null;
  } catch {
    return null;
  }
}

function link(url, text) {
  const href = safeUrl(url);
  return href ? h("a", { href, target: "_blank", rel: "noopener noreferrer" }, text) : text;
}

// The planner writes a little markdown: bold, links, lists and tables. This draws just that, as text nodes.
function inline(text) {
  const parts = [];
  const pattern = /\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    parts.push(text.slice(last, match.index));
    parts.push(match[1] !== undefined ? h("strong", {}, match[1]) : link(match[3], match[2]));
    last = match.index + match[0].length;
  }
  parts.push(text.slice(last));
  return parts;
}

function markdown(text) {
  const out = document.createDocumentFragment();
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    if (/^\s*\|/.test(line)) {
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(lines[i++]);
      const cells = (row) => row.trim().replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim());
      const body = rows.filter((row) => !/^\s*\|[\s:|-]+\|\s*$/.test(row));
      const [head, ...rest] = body;
      out.append(
        h("table", {}, h("thead", {}, h("tr", {}, cells(head).map((cell) => h("th", {}, inline(cell))))), h("tbody", {}, rest.map((row) => h("tr", {}, cells(row).map((cell) => h("td", {}, inline(cell))))))),
      );
    } else if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*]|\d+\.)\s+/, ""));
      out.append(h(ordered ? "ol" : "ul", {}, items.map((item) => h("li", {}, inline(item)))));
    } else if (line.trim()) {
      const paragraph = [];
      while (i < lines.length && lines[i].trim() && !/^\s*(\||[-*]\s|\d+\.\s)/.test(lines[i])) paragraph.push(lines[i++].replace(/^#+\s*/, ""));
      out.append(h("p", {}, inline(paragraph.join(" "))));
    } else {
      i++;
    }
  }
  return out;
}

// ---------- Words and numbers ----------

const money = (amount, currency) => (amount === null || amount === undefined ? "" : `${Math.round(amount).toLocaleString("en-GB")} ${currency || ""}`.trim());
const day = (iso, options) => new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", ...options });
const found = (iso) => (iso ? `found ${day(iso, { day: "numeric", month: "short" })}, ${iso.slice(11, 16)} UTC` : "");
const LEGS = { outbound: "Going out", return: "Coming home", hotel: "Hotel" };

// ---------- Starting a trip ----------

async function startTrip(text) {
  const button = $("#start-form button");
  button.disabled = true;
  $("#start-error").hidden = true;
  const created = await api("POST", "/trips", { currency: $("#start-currency").value });
  if (created.status !== 201) {
    $("#start-error").textContent = created.data.error;
    $("#start-error").hidden = false;
    button.disabled = false;
    return;
  }
  history.pushState({}, "", `/trip/${created.data.tripId}`);
  tripId = created.data.tripId;
  showPlanner();
  await send("messages", { text });
  button.disabled = false;
}

// ---------- The planner ----------

async function send(action, body, method = "POST") {
  if (isWorking()) return false;
  pending = true;
  if (current) draw(current);
  const result = await api(method, `/trips/${tripId}/${action}`, body).finally(() => (pending = false));
  if (result.status !== 202) {
    if (current) draw(current);
    showError(result.data.error);
    return false;
  }
  draw(result.data);
  poll();
  return true;
}

function showError(text) {
  $("#chat-error").textContent = text || "";
  $("#chat-error").hidden = !text;
}

async function load() {
  const result = await api("GET", `/trips/${tripId}`);
  if (result.status !== 200) {
    $("#messages").replaceChildren(h("li", { class: "message message-agent" }, result.data.error));
    return;
  }
  draw(result.data);
  if (result.data.status === "working") poll();
}

function poll() {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(async () => {
    const result = await api("GET", `/trips/${tripId}`);
    if (result.status === 200) draw(result.data);
    if (result.status !== 200 || result.data.status === "working") poll();
  }, POLL_MS);
}

function draw(view) {
  const firstDraw = !current;
  const grew = current && view.messages.length !== current.messages.length;
  current = view;
  const working = isWorking();
  if (working && !workStarted) workStarted = Date.now();
  if (!working) workStarted = null;
  clearInterval(workTimer);
  if (working) workTimer = setInterval(tick, 1000);

  drawMessages(view);
  $(".chat").setAttribute("aria-busy", String(working));
  drawActions(view, working);
  showError(view.error ? `That didn't work: ${view.error}` : "");
  $("#messages-left").textContent = view.messagesLeft > 0 ? `${view.messagesLeft} message${view.messagesLeft === 1 ? "" : "s"} left on this trip` : "No messages left on this trip. You can still pick, book and download.";
  $("#chat-form button").disabled = working || view.messagesLeft <= 0;
  $("#chat-text").disabled = view.messagesLeft <= 0;

  if (!theme) theme = savedTheme() || themeFor(view.trip?.request?.departDate);
  drawStamps();
  drawSheet();
  if (firstDraw || grew) $("#messages").scrollTop = $("#messages").scrollHeight;
}

function drawMessages(view) {
  const offers = Object.fromEntries((view.offers || []).map((offer) => [offer.id, offer]));
  const booked = view.trip?.booked || {};
  const items = view.messages.map((message) => {
    if (message.role === "user" && !message.typed) return h("li", { class: "message message-note" }, message.text);
    if (message.role === "user") return h("li", { class: "message message-user" }, message.text);
    return h(
      "li",
      { class: "message message-agent" },
      h("span", { class: "agent-name" }, "Planner"),
      markdown(message.text),
      (message.offers || []).map((id) => offers[id] && offerCards(offers[id], booked)),
    );
  });
  if (isWorking()) {
    items.push(
      h(
        "li",
        { class: "message message-agent message-working" },
        h("span", { class: "agent-name" }, "Planner"),
        h("span", { class: "working-line" }, h("span", { class: "progress-dot", "aria-hidden": "true" }), h("span", { role: "status" }, `${view.progress || (pending ? "Sending" : "Working")}…`), h("span", { class: "working-time", "aria-hidden": "true" }, seconds())),
        h("span", { class: "working-hint" }, "Hold on before you click anything else. Searches can take a minute."),
      ),
    );
  }
  $("#messages").replaceChildren(...items);
}

const seconds = () => (workStarted ? `${Math.round((Date.now() - workStarted) / 1000)} s` : "");
function tick() {
  const time = $(".working-time");
  if (time) time.textContent = seconds();
}

// Buttons above the message box, so the next step is always one click away.
function drawActions(view, working) {
  const trip = view.trip || {};
  const host = $("#actions");
  if (!trip.request) {
    host.replaceChildren();
    return;
  }
  const out = trip.flights?.outbound;
  const back = trip.flights?.return;
  const hotel = trip.hotel;
  // The flights set the dates. A hotel for other nights, or none yet, gets its own button.
  const hotelOff = Boolean(out && back && !trip.booked?.hotel && (!hotel || (hotel.checkIn && (hotel.checkIn !== out.date || hotel.checkOut !== back.date))));
  const noMessages = view.messagesLeft <= 0;
  const button = (action, label) => h("button", { type: "button", disabled: working || noMessages, onclick: () => send("ask", { action }) }, label);
  host.replaceChildren(
    ...[
      hotelOff && button("hotels", hotel ? "Find hotels for the new dates" : "Find hotels for these dates"),
      button("plan", trip.days?.length ? "Plan my days again" : "Plan my days"),
      button("forecast", "Check the forecast"),
    ].filter(Boolean),
  );
}

function offerCards(offer, booked) {
  const part = offer.kind === "hotel" ? "hotel" : offer.leg;
  const locked = Boolean(booked[part]);
  const working = isWorking();
  const title = offer.kind === "hotel" ? "Pick a hotel" : `Pick a flight, ${LEGS[part]?.toLowerCase() || ""}`;
  return h(
    "div",
    { class: "offer" },
    h("p", { class: "offer-title" }, title),
    h(
      "div",
      { class: "cards" },
      offer.cards.map((card) => {
        const picked = offer.picked === card.id;
        return h(
          "button",
          {
            type: "button",
            class: `card${picked ? " card-picked" : ""}${locked && !picked ? " card-faded" : ""}`,
            disabled: locked || picked || working,
            "aria-pressed": picked ? "true" : "false",
            onclick: () => send("choose", { offerId: offer.id, cardId: card.id }),
          },
          h("span", { class: "card-title" }, card.title),
          h("span", { class: "card-sub" }, [card.subtitle, card.cheapestSite && `cheapest on ${card.cheapestSite}`].filter(Boolean).join(", ")),
          h("span", { class: "card-price" }, money(card.price, card.currency), h("small", {}, offer.kind === "hotel" ? "in total" : "one way")),
        );
      }),
    ),
    locked && h("p", { class: "offer-note" }, `You booked the ${part === "hotel" ? "hotel" : `flight ${LEGS[part].toLowerCase()}`}, so these are closed.`),
    offer.kind === "flight" && !locked && moreFlights(offer, working),
  );
}

// More flights to pick from: the rest of this day's search costs nothing, another day costs one search.
function moreFlights(offer, working) {
  const noMessages = current.messagesLeft <= 0;
  const ask = (when) => send("more", { offerId: offer.id, when });
  return h(
    "div",
    { class: "more-flights" },
    h("span", {}, "More flights:"),
    ["earlier", "same", "later"].map((when) =>
      h("button", { type: "button", disabled: working || noMessages, onclick: () => ask(when) }, { earlier: "Day before", same: "More this day", later: "Day after" }[when]),
    ),
  );
}

// ---------- The trip page ----------

function drawStamps() {
  const host = $(".stamps");
  if (host.childElementCount) {
    host.querySelectorAll(".stamp").forEach((stamp) => stamp.setAttribute("aria-checked", String(stamp.dataset.theme === theme)));
    return;
  }
  for (const [key, { name }] of Object.entries(THEMES)) {
    const stamp = h("button", { type: "button", class: "stamp", role: "radio", "aria-checked": String(key === theme), "data-theme": key, title: name, onclick: () => pickTheme(key) });
    const art = h("span", { "aria-hidden": "true" });
    art.innerHTML = illustration(key); // our own drawing, no outside text in it
    stamp.append(art, h("span", {}, name));
    host.append(stamp);
  }
}

// The look is the visitor's choice, kept in their own browser, one per trip.
function savedTheme() {
  const saved = localStorage.getItem(`theme:${tripId}`);
  return saved in THEMES ? saved : null;
}

function pickTheme(key) {
  theme = key;
  localStorage.setItem(`theme:${tripId}`, key);
  drawStamps();
  drawSheet();
}

function drawSheet() {
  $("#sheet-host").replaceChildren(sheet(current?.trip, theme, true));
}

function sheet(trip, themeName, interactive) {
  const request = trip?.request;
  const art = h("div");
  art.innerHTML = illustration(themeName); // our own drawing, no outside text in it
  const head = h(
    "div",
    { class: "sheet-head" },
    h(
      "div",
      {},
      h("h2", { class: "sheet-city" }, request?.city || "Your trip"),
      h("p", { class: "sheet-sub" }, request ? `${request.origin} to ${request.destination}, ${request.travellers} traveller${request.travellers === 1 ? "" : "s"}, budget ${money(request.budget, request.currency)}` : "The trip fills in here as you plan it."),
    ),
    request &&
      h(
        "div",
        { class: "postmark", "aria-label": `From ${day(request.departDate, { day: "numeric", month: "long" })} to ${day(request.returnDate, { day: "numeric", month: "long", year: "numeric" })}` },
        h("div", {}, h("b", {}, `${day(request.departDate, { day: "numeric" })}–${day(request.returnDate, { day: "numeric", month: "short" })}`), h("span", {}, day(request.returnDate, { year: "numeric" }))),
      ),
  );

  const main = h("div", { class: "sheet-main" }, flightsPart(trip, interactive), daysPart(trip));
  const side = h("div", { class: "sheet-side" }, hotelPart(trip, interactive), weatherPart(trip), moneyPart(trip), transferPart(trip));
  const foot = h(
    "footer",
    { class: "sheet-foot" },
    h("span", {}, "Prices are what Google showed when they were found, and they change. The planner never books or pays. You do."),
    h("span", {}, `tripllm.devlex.org${trip?.updatedAt ? `, ${day(trip.updatedAt, { day: "numeric", month: "short", year: "numeric" })}` : ""}`),
  );
  return h("article", { class: "sheet", "data-theme": themeName }, h("div", { class: "sheet-inner" }, art.firstElementChild, head, h("div", { class: "sheet-body" }, main, side), foot));
}

function status(trip, part) {
  const booked = trip?.booked?.[part];
  if (booked) return h("span", { class: "status status-booked" }, booked.paid != null ? `Booked, ${money(booked.paid, booked.currency)}` : "Booked");
  return h("span", { class: "status status-picked" }, "Not booked yet");
}

function partActions(trip, part, bookUrl, bookText, interactive) {
  const booked = trip?.booked?.[part];
  return h(
    "div",
    { class: "part-actions" },
    !booked && bookUrl && link(bookUrl, bookText),
    interactive && !booked && h("button", { type: "button", disabled: isWorking(), onclick: () => openBooked(part) }, "I booked it"),
    interactive && booked && h("button", { type: "button", disabled: isWorking(), onclick: () => send(`booked/${part}`, undefined, "DELETE") }, "I didn't book it after all"),
  );
}

const duration = (minutes) => (minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`);

// "1 h 30 min in Amsterdam", so a long wait or a night in an airport shows before anyone books.
function stopovers(flight) {
  if (flight.stops === 0) return "direct";
  const stops = flight.layovers || [];
  if (!stops.length) return `${flight.stops} stop${flight.stops > 1 ? "s" : ""}`;
  return stops.map((stop) => `${stop.minutes ? `${duration(stop.minutes)} in ` : "stop in "}${stop.airport || stop.id}${stop.overnight ? ", overnight" : ""}`).join(", ");
}

function flightsPart(trip, interactive) {
  const legs = ["outbound", "return"].map((leg) => {
    const flight = trip?.flights?.[leg];
    if (!flight) return h("div", { class: "empty-part" }, `${LEGS[leg]}: no flight picked yet.`);
    const stops = stopovers(flight);
    const hours = flight.durationMinutes ? `${duration(flight.durationMinutes)} in all` : "";
    return h(
      "div",
      {},
      h(
        "div",
        { class: "stub" },
        h(
          "div",
          { class: "stub-main" },
          h("div", { class: "stub-leg" }, `${LEGS[leg]}, ${day(flight.date, { weekday: "short", day: "numeric", month: "short" })}`),
          h("div", { class: "stub-times" }, flight.departure.slice(11), h("i", {}, "to"), flight.arrival.slice(11)),
          h("div", { class: "stub-detail" }, [flight.route, (flight.flights || []).join(" + "), stops, hours].filter(Boolean).join(", ")),
        ),
        h("div", { class: "stub-side" }, h("div", { class: "price" }, money(flight.price, flight.currency), h("small", {}, found(flight.fetchedAt))), status(trip, leg)),
      ),
      partActions(trip, leg, flight.googleFlightsUrl, "See it on Google Flights", interactive),
    );
  });
  return h("section", { class: "part-flights" }, h("h3", {}, "Flights"), legs);
}

function hotelPart(trip, interactive) {
  const hotel = trip?.hotel;
  if (!hotel) return h("section", { class: "part-hotel" }, h("h3", {}, "Where you sleep"), h("div", { class: "empty-part" }, "No hotel picked yet."));
  const city = trip.request?.city || "";
  const search = `https://www.google.com/travel/hotels?q=${encodeURIComponent(`${hotel.name} ${city}`)}`;
  const meta = [hotel.stars && `${hotel.stars} stars`, hotel.rating && `rated ${hotel.rating}${hotel.reviews ? ` by ${hotel.reviews.toLocaleString("en-GB")} guests` : ""}`, hotel.address].filter(Boolean).join(". ");
  return h(
    "section",
    { class: "part-hotel" },
    h("h3", {}, "Where you sleep"),
    h(
      "div",
      { class: "keycard" },
      h("div", { class: "keycard-name" }, hotel.name),
      h("div", { class: "price" }, money(hotel.totalPrice, hotel.currency), h("small", {}, hotel.pricePerNight ? `${money(hotel.pricePerNight, hotel.currency)} a night` : "in total")),
      meta && h("div", { class: "keycard-meta keycard-wide" }, meta),
      hotel.sites?.length && h("ul", { class: "sites keycard-wide" }, hotel.sites.slice(0, 4).map((site) => h("li", {}, h("span", {}, site.site), h("span", {}, money(site.totalPrice, hotel.currency))))),
      h("div", { class: "keycard-wide", style: "display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:6px" }, h("span", { class: "keycard-meta" }, found(hotel.fetchedAt)), status(trip, "hotel")),
    ),
    partActions(trip, "hotel", hotel.website || search, hotel.website ? "The hotel's own site" : "Find it on Google Hotels", interactive),
  );
}

// ---------- The day plan ----------

const KINDS = { travel: "Getting there", hotel: "The hotel", sight: "To see", food: "Food and drink", free: "Free time" };
const degrees = (celsius) => `${Math.round(celsius) || 0}°`.replace("-", "−");
const sentence = (text) => text.charAt(0).toUpperCase() + text.slice(1).replace(/\.$/, "");

// Cuts a line in two at the first of the separators that isn't inside brackets.
function cut(text, separators) {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")") depth = Math.max(0, depth - 1);
    const separator = i > 0 && !depth && separators.find((s) => text.startsWith(s, i));
    if (separator) return [text.slice(0, i).trim(), text.slice(i + separator.length).trim()];
  }
  return [text, ""];
}

const looksLikePrice = (text) => text.length <= 32 && (/\bfree\b/i.test(text) || /\d\s?(?:[A-Z]{3}\b|kr\b|[€$£])|[€$£]\s?\d/.test(text));

// The first match wins, so "Lunch by the bus station" is a meal, and "Bus to the museum" is travel.
const KIND_WORDS = [
  ["food", /\b(breakfast|brunch|lunch|dinner|supper|coffee|caf[eé]|kaffeehaus|restaurant|food|eat|drinks?|bar)\b/i],
  ["travel", /\b(depart|arrive|land|fly|flight|airport|bus|train|tram|metro|subway|taxi|ferry|transfer|head (to|back)|make your way)\b/i],
  ["hotel", /\b(check[- ]?(in|out)|hotel|hostel|bags|luggage)\b/i],
  ["sight", /\b(tour|museum|gallery|cathedral|church|castle|palace|concert|opera)\b/i],
  ["free", /\b(stroll|walk|wander|leisure|free time|relax|rest|shop(ping)?|browse)\b/i],
];
const kindOf = (title) => KIND_WORDS.find(([, words]) => words.test(title))?.[0] || "sight";

// A plan from before the plan had fields is lines of text, like "~09:00 Oslo City Hall (Free) — murals and the Nobel hall".
// This takes such a line apart as well as it can: the time, the name, the price, and the rest as the detail.
function itemFromText(line) {
  const timed = line.match(/^\s*(~|ca\.?\s*|about\s+|around\s+)?(\d{1,2})[:.](\d{2})(?:\s*[–—-]\s*(\d{1,2})[:.](\d{2}))?\s*[:,]?\s+(.+)$/i);
  const clock = (hour, minute) => `${hour.padStart(2, "0")}:${minute}`;
  const time = timed ? `${timed[1] ? "~" : ""}${clock(timed[2], timed[3])}${timed[4] ? `–${clock(timed[4], timed[5])}` : ""}` : "";
  let [title, about] = cut(timed ? timed[6] : line.trim(), [" — ", " – ", " - "]);
  const notes = [];
  if (title.length > 44) {
    const [first, rest] = cut(title, [", ", "; "]);
    if (rest) [title, notes[0]] = [first, rest];
  }
  let price = "";
  const bracket = title.match(/^(.+?)\s*\(([^()]+)\)$/);
  if (bracket) {
    title = bracket[1];
    if (looksLikePrice(bracket[2])) price = bracket[2];
    else notes.unshift(bracket[2]);
  }
  if (about) notes.push(about);
  return { time, title, detail: notes.map(sentence).join(". "), price, kind: kindOf(title) };
}

function planItem(item) {
  if (typeof item === "string") return itemFromText(item);
  const title = String(item?.title || "");
  return { time: String(item?.time || "").trim(), title, detail: String(item?.detail || ""), price: String(item?.price || ""), kind: Object.hasOwn(KINDS, item?.kind) ? item.kind : kindOf(title) };
}

// The weather for a day is the forecast if we have it, or else what that date usually has. Both are numbers from Open-Meteo.
function dayWeather(forecast, typical) {
  const known = forecast || typical;
  if (!known) return null;
  const wet = forecast ? forecast.rainChance >= 40 : typical.wetDays >= 0.4;
  const snowy = forecast ? forecast.snowCm > 0 || (wet && forecast.highC <= 1) : typical.snowDays >= 0.4;
  const words = forecast
    ? `Forecast${forecast.rainChance ? `, ${Math.round(forecast.rainChance)}% ${snowy || forecast.highC <= 1 ? "snow" : "rain"}` : ""}`
    : `Usually ${snowy ? "snow" : wet ? "rain" : "dry"}`;
  const icon = h("span");
  icon.innerHTML = weatherIcon({ wetDays: wet ? 1 : 0, snowDays: snowy ? 1 : 0 }); // our own drawing
  return h(
    "div",
    { class: "day-sky", role: "img", "aria-label": `${words}. High ${degrees(known.highC)}, low ${degrees(known.lowC)}.` },
    h("div", { class: "day-temp" }, icon.firstElementChild, h("b", {}, degrees(known.highC)), h("span", {}, `/ ${degrees(known.lowC)}`)),
    h("small", {}, words),
  );
}

function planRow(item) {
  const flight = item.kind === "travel" && /\b(fly|flight|depart|arrive|land|take[- ]?off)\b/i.test(item.title);
  const mark = h("span", { class: "item-mark", title: KINDS[item.kind] });
  mark.innerHTML = planIcon(flight ? "flight" : item.kind); // our own drawing
  const [start, end] = item.time.split(/\s*[–—-]\s*/);
  return h(
    "li",
    { class: `item item-${item.kind}` },
    h("div", { class: "item-time" }, start && h("time", {}, start), end && h("small", {}, `–${end}`)),
    mark,
    h(
      "div",
      { class: "item-body" },
      h("div", { class: "item-top" }, h("span", { class: "item-title" }, item.title), item.price && h("span", { class: `item-price${/^free\b/i.test(item.price) ? " item-price-free" : ""}` }, item.price)),
      item.detail && h("p", { class: "item-detail" }, item.detail),
    ),
  );
}

function daysPart(trip) {
  if (!trip?.days?.length) return h("section", { class: "part-days" }, h("h3", {}, "Day by day"), h("div", { class: "empty-part" }, "Ask the planner to plan the days, and they show up here."));
  const days = trip.days.map((d) => ({ ...d, items: (d.plan || []).map(planItem), instead: d.ifBadWeather || [] }));
  const forecast = Object.fromEntries((trip.weather?.forecast?.days || []).map((d) => [d.date, d]));
  const typical = Object.fromEntries((trip.weather?.typical?.days || []).map((d) => [d.date, d]));
  // On paper the days share one A4 page with the rest. Long days leave their details out there, so it stays one page.
  // More than three days stand closer, four or five across, without their bad-weather plans.
  const lines = (d) => d.items.reduce((sum, item) => sum + 1 + Math.ceil(item.detail.length / 42), 0) + d.instead.reduce((sum, text) => sum + Math.ceil(text.length / 42), 0);
  const tight = days.length > 3 || Math.max(...days.map(lines)) > 22;
  const across = days.length <= 3 ? 3 : days.length <= 5 ? days.length : Math.min(5, Math.ceil(days.length / 2));
  return h(
    "section",
    { class: "part-days" },
    h("h3", {}, "Day by day"),
    h(
      "ol",
      { class: `days${tight ? " days-tight" : ""}${days.length > 3 ? " days-many" : ""}`, style: `--across:${across}` },
      days.map((d) => {
        const weather = dayWeather(forecast[d.date], typical[d.date]);
        const rain = h("span");
        rain.innerHTML = weatherIcon({ wetDays: 1 }); // our own drawing
        return h(
          "li",
          { class: "day" },
          h(
            "div",
            { class: "day-head" },
            h("div", { class: "day-leaf" }, h("b", {}, day(d.date, { day: "numeric" })), h("span", {}, day(d.date, { month: "short" }))),
            h("div", { class: "day-name" }, h("b", {}, day(d.date, { weekday: "long" })), d.title && h("span", {}, d.title)),
            weather,
          ),
          !weather && d.weather && h("p", { class: "day-weather" }, d.weather),
          h("ol", { class: "plan" }, d.items.map(planRow)),
          d.instead.length > 0 && h("aside", { class: "rainy" }, h("div", { class: "rainy-title" }, rain.firstElementChild, "If the weather turns"), h("ul", {}, d.instead.map((text) => h("li", {}, text)))),
        );
      }),
    ),
  );
}

function weatherPart(trip) {
  const weather = trip?.weather;
  const source = weather?.forecast || weather?.typical;
  if (!source) return null;
  return h(
    "section",
    { class: "part-weather" },
    h("h3", {}, weather.forecast ? "The forecast" : "The weather it usually has"),
    h(
      "div",
      { class: "temps" },
      source.days.map((d) => h("div", { class: "temp" }, h("b", {}, degrees(d.highC)), `${day(d.date, { weekday: "short" })}, low ${degrees(d.lowC)}`)),
    ),
    h("p", { class: "source" }, weather.forecast ? `${source.source}, ${found(source.fetchedAt)}` : `${source.source}. Ask for the forecast closer to the trip.`),
  );
}

function moneyPart(trip) {
  const budget = trip?.budget;
  if (!budget) return null;
  const spent = Math.min(budget.flightsAndHotel, budget.total);
  const paid = Object.values(trip.booked || {}).reduce((sum, b) => sum + (b.paid || 0), 0);
  const paidShare = Math.min(paid, spent);
  return h(
    "section",
    { class: "part-money" },
    h("h3", {}, "Money"),
    h(
      "div",
      { class: "money-bar", role: "img", "aria-label": `${money(budget.flightsAndHotel, budget.currency)} of ${money(budget.total, budget.currency)} on flights and hotel` },
      h("span", { style: `width:${(paidShare / budget.total) * 100}%` }),
      h("span", { style: `width:${((spent - paidShare) / budget.total) * 100}%` }),
    ),
    h(
      "dl",
      { class: "money-rows" },
      h("dt", {}, "Budget"),
      h("dd", {}, money(budget.total, budget.currency)),
      h("dt", {}, "Flights and hotel"),
      h("dd", {}, money(budget.flightsAndHotel, budget.currency)),
      paid > 0 && [h("dt", {}, "Of that, paid by you"), h("dd", {}, money(paid, budget.currency))],
      h("dt", {}, "Left for everything else"),
      h("dd", {}, money(budget.left, budget.currency)),
      h("dt", {}, "That's per day"),
      h("dd", {}, money(budget.leftPerDay, budget.currency)),
    ),
    !budget.complete && h("p", { class: "source" }, "Not all flights and the hotel are picked yet, so this isn't the whole cost."),
  );
}

function transferPart(trip) {
  if (!trip?.airportTransfer) return null;
  return h("section", { class: "part-transfer" }, h("h3", {}, "From the airport"), h("p", { class: "transfer" }, trip.airportTransfer));
}

// ---------- "I booked it" ----------

function openBooked(part) {
  const dialog = $("#booked-dialog");
  const chosen = part === "hotel" ? current.trip.hotel : current.trip.flights[part];
  $("#booked-title").textContent = part === "hotel" ? "You booked the hotel" : `You booked the flight, ${LEGS[part].toLowerCase()}`;
  $("#booked-currency").textContent = chosen.currency;
  $("#booked-paid").value = "";
  $("#booked-paid").placeholder = String(part === "hotel" ? chosen.totalPrice : chosen.price);
  dialog.returnValue = "";
  dialog.onclose = () => {
    if (dialog.returnValue !== "save") return;
    const paid = $("#booked-paid").value === "" ? null : Number($("#booked-paid").value);
    send("booked", { part, paid, currency: chosen.currency });
  };
  dialog.showModal();
}

// ---------- Keeping the page ----------

let docCss = null;
let fontCss = null;

// The downloaded page carries its fonts inside it, so it looks the same offline and asks nobody for anything.
async function embeddedFonts() {
  const css = await fetch("/fonts.css").then((r) => r.text());
  let out = css;
  for (const [, path] of css.matchAll(/url\((\/fonts\/[^)]+)\)/g)) {
    const bytes = new Uint8Array(await fetch(path).then((r) => r.arrayBuffer()));
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    out = out.replace(path, `data:font/woff2;base64,${btoa(binary)}`);
  }
  return out;
}

async function download() {
  docCss ??= await fetch("/doc.css").then((r) => r.text());
  fontCss ??= await embeddedFonts();
  const page = sheet(current?.trip, theme, false);
  const city = current?.trip?.request?.city || "trip";
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeText(city)}, your trip</title>
<style>${fontCss}body{margin:0;padding:24px 12px;background:#edf1f2}${docCss}</style></head>
<body>${page.outerHTML}</body></html>`;
  const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  const a = h("a", { href: url, download: `${city.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-trip.html` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- Sharing ----------

// The link to a trip is the only key to it, so sharing the trip is sharing the link. Nothing is sent from here:
// the link goes to the clipboard, or into a new email in the traveller's own mail app.
function tripLink() {
  return `${location.origin}/trip/${tripId}#trip`;
}

function tripTitle() {
  const request = current?.trip?.request;
  if (!request?.destination) return "Our trip";
  const dates = request.departDate && request.returnDate ? `, ${request.departDate} to ${request.returnDate}` : "";
  return `Trip to ${request.destination}${dates}`;
}

async function copyLink() {
  const button = $("#share");
  try {
    await navigator.clipboard.writeText(tripLink());
    button.textContent = "Link copied";
  } catch {
    // No clipboard, for example on a page that isn't https. Show the link so it can be copied by hand.
    window.prompt("Copy the link to this trip:", tripLink());
  }
  setTimeout(() => (button.textContent = "Copy link"), 2000);
}

function emailLink() {
  // A mailto link can't carry a file, so the email gets the link, and the trip page opens from it.
  const body = `${tripTitle()}:\n${tripLink()}\n\nPlanned with tripllm.devlex.org.`;
  location.href = `mailto:?subject=${encodeURIComponent(tripTitle())}&body=${encodeURIComponent(body)}`;
}

function escapeText(text) {
  return String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

// ---------- Which screen ----------

function showPlanner() {
  $("#start").hidden = true;
  $("#planner").hidden = false;
  showPane(location.hash === "#trip" ? "trip" : "chat");
}

// On a phone there's room for one at a time. A link ending in #trip opens on the trip.
function showPane(pane) {
  $("#planner").dataset.pane = pane;
  document.querySelectorAll(".switch button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.pane === pane)));
}

function route() {
  const match = location.pathname.match(/^\/trip\/([A-Za-z0-9_-]{16})$/);
  if (match) {
    tripId = match[1];
    showPlanner();
    load();
  } else {
    $("#start").hidden = false;
    $("#planner").hidden = true;
  }
}

$("#start-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const text = $("#start-text").value.trim();
  if (text) startTrip(text);
});
document.querySelectorAll(".example").forEach((button) => button.addEventListener("click", () => (($("#start-text").value = button.textContent), $("#start-text").focus())));

$("#chat-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = $("#chat-text").value.trim();
  if (!text) return;
  $("#chat-form button").disabled = true;
  if (await send("messages", { text })) $("#chat-text").value = "";
});
for (const area of [$("#chat-text"), $("#start-text")]) {
  area.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      area.form.requestSubmit();
    }
  });
}

document.querySelectorAll(".switch button").forEach((button) => button.addEventListener("click", () => showPane(button.dataset.pane)));
$("#share").addEventListener("click", copyLink);
$("#share-email").addEventListener("click", emailLink);
$("#download").addEventListener("click", download);
$("#print").addEventListener("click", () => window.print());
window.addEventListener("popstate", route);
route();
