---
name: city-guide
description: Suggest what to see, do and eat in a city, fitted to the weather and the user's budget. Use when the user asks what to do, see or eat on a trip.
---

# City guide

1. Get the forecast for the trip days with `get_forecast`. If the forecast doesn't reach the trip yet, say so, and plan for both indoor and outdoor.
2. Read the city's Wikivoyage article with `wikivoyage`, the sections "See", "Do" and "Eat". Ask for one section at a time.
   Big cities split their places into district articles. If a section lists no places, read the city's "Districts" section, and then the same section of the district the user stays in or visits, e.g. `Vienna/Innere Stadt`. The old town is usually the right district for a first visit.
3. Pick three to five places per day, no more. Rain, snow or below 5°C: mostly indoor. Dry and mild: mostly outdoor.
4. Fit the budget. If the user wants to spend little, prefer free sights and the budget part of "Eat".
5. Only use what Wikivoyage says. Never make up opening hours, prices or addresses. If Wikivoyage has no price, say "price not listed".
6. End with: "Source: Wikivoyage, CC BY-SA."
