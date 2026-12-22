---
name: airport-transfer
description: Find how to get between the airport and the city centre or a hotel by public transport, with times and lines. Use when the user asks how to get to or from an airport.
---

# Airport transfer

1. Use `transit_route` with the airport and the destination, and the time the user lands or needs to leave. If you only have a flight's arrival time, add 30 minutes for getting out of the airport.
2. Show the two fastest options: the departure time, the lines, where to change, and how long it takes in total.
3. Ticket prices are not in the route. If the user asks, read the "Get in" section of the city's Wikivoyage article with `wikivoyage`, and only give a price that is written there, with the source.
4. End with: "Routes: Transitous, https://transitous.org/sources/"
