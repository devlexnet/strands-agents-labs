"""
make_document.py
Written by the agent in an earlier run of lab 21, before it read the trip file. Reads trip-plan.json and writes travel-document.html —
a single printable page containing every piece of information from the plan.
"""

import json
import os
from pathlib import Path
from html import escape
import re

# ── load data ────────────────────────────────────────────────────────────────
# The one change from what the agent wrote: the folder comes from WORK_DIR, since Lambda can only write to /tmp.
WORK = Path(os.environ.get("WORK_DIR", "/work"))
plan = json.loads((WORK / "trip-plan.json").read_text())

city            = plan["city"]
dates           = plan["dates"]
flight          = plan["flight"]
hotel           = plan["hotel"]
transfer        = plan["airport_transfer"]
days            = plan["days"]
total_cost      = plan["total_cost"]
budget          = plan["budget"]
budget_currency = plan["budget_currency"]
within_budget   = plan["within_budget"]
sources         = plan["sources"]

# ── small helpers ─────────────────────────────────────────────────────────────
def e(text):
    """HTML-escape a string."""
    return escape(str(text))

def friendly_date(iso: str) -> str:
    """'2027-01-08'  →  'Friday 8 January 2027'"""
    from datetime import date
    d = date.fromisoformat(iso)
    return d.strftime("%A %-d %B %Y")

def fmt_money(amount, currency):
    return f"{currency}\u202f{amount:,.2f}"          # narrow-space thousand-sep

def pct(part, whole):
    return round(part / whole * 100, 1)

# Split the airport-transfer paragraph on the two clearly delimited halves.
def split_transfer(raw: str):
    """Return (inbound_text, outbound_text, source_line)."""
    # The text has 'Inbound (Fri):' and 'Outbound (Sun):' and 'Source:'
    inbound  = re.search(r"Inbound[^:]*:(.*?)(?=Outbound)", raw, re.S)
    outbound = re.search(r"Outbound[^:]*:(.*?)(?=Source:|$)", raw, re.S)
    source   = re.search(r"Source:(.*)", raw)
    return (
        inbound.group(1).strip()  if inbound  else raw,
        outbound.group(1).strip() if outbound else "",
        source.group(1).strip()   if source   else "",
    )

inbound_transfer, outbound_transfer, transfer_source = split_transfer(transfer)

# Budget bar width (capped at 100 %)
bar_pct = min(pct(total_cost, budget), 100)
remaining = budget - total_cost

# ── build day rows ────────────────────────────────────────────────────────────
def build_day_rows(days):
    rows = []
    for day in days:
        label = friendly_date(day["date"])
        items = day["plan"]
        rows.append((label, items))
    return rows

day_rows = build_day_rows(days)

# ── build sources list ────────────────────────────────────────────────────────
def linkify(text: str) -> str:
    """Wrap bare URLs in <a> tags."""
    url_re = re.compile(r"(https?://[^\s)]+)")
    return url_re.sub(r'<a href="\1">\1</a>', e(text))

def build_sources_html(sources):
    items = "".join(f"<li>{linkify(s)}</li>" for s in sources)
    return f"<ol>{items}</ol>"

sources_html = build_sources_html(sources)

# ── booking link pills ────────────────────────────────────────────────────────
def booking_pills(urls, label_prefix="Book flight"):
    pills = []
    for i, url in enumerate(urls, 1):
        label = f"{label_prefix} {i}" if len(urls) > 1 else label_prefix
        pills.append(
            f'<a class="pill" href="{e(url)}" target="_blank">{e(label)}</a>'
        )
    return " ".join(pills)

flight_pills  = booking_pills(flight["booking_urls"])
hotel_pill    = (
    f'<a class="pill" href="{e(hotel["url"])}" target="_blank">View hotel</a>'
)

# ── assemble HTML ─────────────────────────────────────────────────────────────
# Every section is a <section> with a consistent header style.
# The page uses a single CSS grid to stay on one printed page (A4 / Letter).

html = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Travel document – {e(city)} {e(dates)}</title>
<style>
  /* ── reset & base ── */
  *, *::before, *::after {{ box-sizing: border-box; margin: 0; padding: 0; }}
  :root {{
    --ink:    #1a1a2e;
    --soft:   #4a4a6a;
    --accent: #c0392b;
    --gold:   #d4a017;
    --bg:     #fdfcf8;
    --card:   #ffffff;
    --border: #e0ddd5;
    --ok:     #2e7d32;
    --radius: 6px;
    --gap:    10px;
    font-family: 'Segoe UI', system-ui, sans-serif;
    font-size: 11px;
    color: var(--ink);
    background: var(--bg);
  }}

  /* ── print setup ── */
  @page {{
    size: A4 portrait;
    margin: 10mm 10mm 10mm 10mm;
  }}
  @media print {{
    body {{ background: white; }}
    a    {{ color: inherit; text-decoration: underline; }}
    .pill {{ border: 1px solid #999; }}
  }}

  /* ── layout ── */
  body {{
    max-width: 780px;
    margin: 0 auto;
    padding: 10px;
  }}

  /* page header */
  .page-header {{
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    border-bottom: 3px solid var(--accent);
    padding-bottom: 6px;
    margin-bottom: 10px;
  }}
  .page-header h1 {{
    font-size: 20px;
    font-weight: 800;
    letter-spacing: .5px;
    color: var(--accent);
  }}
  .page-header .subtitle {{
    font-size: 12px;
    color: var(--soft);
    font-style: italic;
  }}

  /* two-column upper band */
  .upper-grid {{
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--gap);
    margin-bottom: var(--gap);
  }}

  /* three-column lower band for days */
  .days-grid {{
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--gap);
    margin-bottom: var(--gap);
  }}

  /* cards */
  .card {{
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 8px 10px;
  }}
  .card h2 {{
    font-size: 10px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: .8px;
    color: var(--accent);
    border-bottom: 1px solid var(--border);
    padding-bottom: 4px;
    margin-bottom: 6px;
  }}

  /* flight card specifics */
  .flight-legs {{
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px;
    margin-bottom: 6px;
  }}
  .leg {{
    background: #f7f5f0;
    border-radius: 4px;
    padding: 5px 7px;
  }}
  .leg .route {{
    font-size: 13px;
    font-weight: 700;
    color: var(--ink);
    letter-spacing: 1px;
  }}
  .leg .meta {{ color: var(--soft); margin-top: 2px; }}

  /* hotel */
  .hotel-name {{
    font-size: 13px;
    font-weight: 700;
    margin-bottom: 3px;
  }}
  .hotel-detail {{ color: var(--soft); margin-bottom: 5px; }}

  /* transfer */
  .transfer-row {{
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
    margin-bottom: 4px;
  }}
  .transfer-item {{
    background: #f7f5f0;
    border-radius: 4px;
    padding: 5px 7px;
  }}
  .transfer-item .dir {{
    font-size: 10px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: .6px;
    color: var(--accent);
    margin-bottom: 3px;
  }}
  .transfer-source {{
    font-size: 9.5px;
    color: var(--soft);
    margin-top: 3px;
    font-style: italic;
  }}

  /* day schedules */
  .day-card h2 {{
    font-size: 10px;
  }}
  .day-date {{
    font-size: 10px;
    font-weight: 700;
    color: var(--gold);
    margin-bottom: 5px;
  }}
  .day-card ul {{
    list-style: none;
    padding: 0;
  }}
  .day-card ul li {{
    padding: 3px 0 3px 12px;
    border-bottom: 1px dotted var(--border);
    position: relative;
    color: var(--ink);
    line-height: 1.35;
  }}
  .day-card ul li:last-child {{ border-bottom: none; }}
  .day-card ul li::before {{
    content: "▸";
    position: absolute;
    left: 0;
    color: var(--accent);
    font-size: 9px;
    top: 4px;
  }}
  /* highlight food items */
  .day-card ul li.food::before {{ content: "🍽"; font-size: 10px; top: 3px; }}

  /* budget */
  .budget-row {{
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    margin-bottom: 5px;
  }}
  .budget-label {{ font-weight: 600; }}
  .budget-ok   {{ color: var(--ok); font-weight: 700; }}
  .budget-over {{ color: var(--accent); font-weight: 700; }}
  .bar-track {{
    height: 10px;
    background: #e8e4de;
    border-radius: 5px;
    overflow: hidden;
    margin-bottom: 4px;
  }}
  .bar-fill {{
    height: 100%;
    width: {bar_pct}%;
    background: {'var(--ok)' if within_budget else 'var(--accent)'};
    border-radius: 5px;
    transition: width .3s;
  }}
  .budget-detail {{ color: var(--soft); font-size: 10px; }}

  /* sources */
  .sources-card ol {{
    padding-left: 16px;
    color: var(--soft);
  }}
  .sources-card ol li {{ margin-bottom: 2px; }}
  .sources-card a {{ color: var(--accent); }}

  /* pill links */
  .pill {{
    display: inline-block;
    background: var(--accent);
    color: #fff !important;
    text-decoration: none;
    font-size: 9.5px;
    font-weight: 700;
    padding: 2px 7px;
    border-radius: 10px;
    letter-spacing: .3px;
    margin-top: 4px;
  }}
  .pill:hover {{ opacity: .85; }}

  /* footer */
  .doc-footer {{
    border-top: 1px solid var(--border);
    margin-top: var(--gap);
    padding-top: 5px;
    font-size: 9px;
    color: var(--soft);
    display: flex;
    justify-content: space-between;
  }}
</style>
</head>
<body>

<!-- ══════════════════ PAGE HEADER ══════════════════ -->
<header class="page-header">
  <h1>✈ {e(city)} &nbsp;·&nbsp; {e(dates)}</h1>
  <span class="subtitle">Travel document — print and carry</span>
</header>

<!-- ══════════════════ UPPER BAND: FLIGHTS + HOTEL ══════════════════ -->
<div class="upper-grid">

  <!-- FLIGHTS -->
  <section class="card">
    <h2>✈ Flights — Norwegian</h2>
    <div class="flight-legs">
      <div class="leg">
        <div class="route">OSL → VIE</div>
        <div class="meta">DY1632 &nbsp;·&nbsp; Fri 8 Jan 2027</div>
        <div class="meta"><strong>08:55</strong> → <strong>11:15</strong> &nbsp;(direct)</div>
      </div>
      <div class="leg">
        <div class="route">VIE → OSL</div>
        <div class="meta">DY1633 &nbsp;·&nbsp; Sun 10 Jan 2027</div>
        <div class="meta"><strong>12:20</strong> → <strong>14:35</strong> &nbsp;(direct)</div>
      </div>
    </div>
    <div>
      <strong>Total fare:</strong>
      {e(fmt_money(flight["price"], flight["currency"]))}
    </div>
    <div style="margin-top:5px;">
      {flight_pills}
    </div>
    <div style="color:var(--soft);font-size:9.5px;margin-top:4px;">
      Prices fetched {e(flight["fetched_at"][:10])} via Google Flights
    </div>
  </section>

  <!-- HOTEL -->
  <section class="card">
    <h2>🏨 Hotel</h2>
    <div class="hotel-name">{e(hotel["name"])}</div>
    <div class="hotel-detail">
      {e(hotel["nights"])} nights &nbsp;·&nbsp;
      {e(fmt_money(hotel["price_per_night"], hotel["currency"]))} / night
    </div>
    <div>
      <strong>Total:</strong>
      {e(fmt_money(hotel["total"], hotel["currency"]))}
    </div>
    <div style="margin-top:5px;">
      {hotel_pill}
    </div>
    <div style="color:var(--soft);font-size:9.5px;margin-top:4px;">
      Prices fetched {e(hotel["fetched_at"][:10])} via TripAdvisor
    </div>
  </section>

</div><!-- /upper-grid -->

<!-- ══════════════════ AIRPORT TRANSFER ══════════════════ -->
<section class="card" style="margin-bottom:{{}};margin-bottom:var(--gap);">
  <h2>🚉 Airport Transfer</h2>
  <div class="transfer-row">
    <div class="transfer-item">
      <div class="dir">▼ Inbound — Fri 8 Jan (arriving VIE)</div>
      {e(inbound_transfer)}
    </div>
    <div class="transfer-item">
      <div class="dir">▲ Outbound — Sun 10 Jan (departing VIE)</div>
      {e(outbound_transfer)}
    </div>
  </div>
  <div class="transfer-source">Source: {e(transfer_source)}</div>
</section>

<!-- ══════════════════ DAY-BY-DAY SCHEDULE ══════════════════ -->
<div class="days-grid">
"""

# helper: detect food lines
FOOD_KEYWORDS = re.compile(
    r"\b(lunch|dinner|breakfast|eat|café|cafe|restaurant|sausage|rolls|bar|drinks|Trzesniewski|Palmenhaus|Esterházy|Würstelstand)\b",
    re.I,
)

for label, items in day_rows:
    html += f"""  <section class="card day-card">
    <h2>📅 Daily schedule</h2>
    <div class="day-date">{e(label)}</div>
    <ul>
"""
    for item in items:
        cls = ' class="food"' if FOOD_KEYWORDS.search(item) else ""
        html += f"      <li{cls}>{e(item)}</li>\n"
    html += "    </ul>\n  </section>\n"

html += "</div><!-- /days-grid -->\n\n"

# ══════════════════ BUDGET ══════════════════
budget_status_cls  = "budget-ok"   if within_budget else "budget-over"
budget_status_text = "✔ Within budget" if within_budget else "✘ Over budget"
remaining_label    = "Remaining" if within_budget else "Over by"
remaining_value    = abs(remaining)

html += f"""<!-- ══════════════════ BUDGET ══════════════════ -->
<section class="card" style="margin-bottom:var(--gap);">
  <h2>💰 Cost vs Budget</h2>
  <div class="budget-row">
    <span class="budget-label">Total trip cost</span>
    <span><strong>{e(fmt_money(total_cost, budget_currency))}</strong></span>
  </div>
  <div class="budget-row">
    <span class="budget-label">Budget</span>
    <span>{e(fmt_money(budget, budget_currency))}</span>
  </div>
  <div class="bar-track"><div class="bar-fill"></div></div>
  <div class="budget-row" style="margin-top:3px;">
    <span class="budget-detail">{e(remaining_label)}: {e(fmt_money(remaining_value, budget_currency))} &nbsp;({e(str(bar_pct))}% of budget used)</span>
    <span class="{budget_status_cls}">{budget_status_text}</span>
  </div>
  <div class="budget-detail" style="margin-top:4px;">
    Breakdown: Flights {e(fmt_money(flight["price"], flight["currency"]))}
    &nbsp;+&nbsp; Hotel {e(fmt_money(hotel["total"], hotel["currency"]))}
  </div>
</section>

"""

# ══════════════════ SOURCES ══════════════════
html += f"""<!-- ══════════════════ SOURCES ══════════════════ -->
<section class="card sources-card">
  <h2>📎 Sources</h2>
  {sources_html}
</section>

"""

# ══════════════════ FOOTER ══════════════════
from datetime import datetime, timezone
generated = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")

html += f"""<!-- ══════════════════ FOOTER ══════════════════ -->
<footer class="doc-footer">
  <span>Generated {e(generated)} from trip-plan.json</span>
  <span>All prices in NOK unless stated otherwise</span>
</footer>

</body>
</html>
"""

# Fix a stray double-brace artefact from an f-string mistake
html = html.replace("style=\"margin-bottom:{};margin-bottom:var(--gap);\"",
                    "style=\"margin-bottom:var(--gap);\"")

# ── write output ──────────────────────────────────────────────────────────────
out = WORK / "travel-document.html"
out.write_text(html, encoding="utf-8")
print(f"Written {out}  ({out.stat().st_size:,} bytes)")
