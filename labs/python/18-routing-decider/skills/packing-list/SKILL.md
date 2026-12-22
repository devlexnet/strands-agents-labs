---
name: packing-list
description: Make a packing list for a trip from the forecast and the number of days. Use when the user asks what to pack or bring.
---

# Packing list

1. Read `references/basics.md` with the `read` tool. It's in the same folder as this SKILL.md, see Location below, and `read` needs the full path. Every list starts from it. If you can't read it, tell the user, and don't make the list.
2. Get the forecast for the trip days with `get_forecast`. If the forecast doesn't reach the trip, say so, and pack for the usual weather of the season in that place, clearly marked as a guess.
3. Add what the weather needs: rain gear if the chance of rain is over 40%, warm layers below 5°C.
4. Keep to what fits the baggage the user has. If the flight only allows a personal item, say what to leave out.
