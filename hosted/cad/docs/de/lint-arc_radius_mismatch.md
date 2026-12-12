---
title: Bogen: Start- und Endradius passen nicht (arc_radius_mismatch)
group: lint
tags: [lint, arc_radius_mismatch, error]
synonyms: [arc radius mismatch, diagnostic, Diagnose, Prüfung]
---
Code `arc_radius_mismatch`, Schweregrad Fehler.

## Was es bedeutet

Bei einem `G2` oder `G3` ist der Abstand vom Mittelpunkt zum Startpunkt nicht der gleiche wie zum Endpunkt (über eine kleine Toleranz hinaus), oder der Radius `R` ist zu klein, um das Ziel zu erreichen.

## Warum es wichtig ist

Ein echter Bogen hat einen Radius. Die Steuerung verweigert die Zeile (GRBL-artige Firmware meldet einen Bogenfehler) oder zeichnet etwas anderes als gewollt.

## So behebst du es

Berechne die Mittelpunktabstände `I J K` oder das Ziel neu. Bei `R` mache ihn mindestens halb so groß wie den Abstand zwischen Start und Ende. Denke daran, dass `I J` Abstände vom Startpunkt sind, keine Koordinaten.

## Beispiel

Falsch:

```gcode
G0 X10 Y0
G2 X0 Y5 I-10 J0
```

Richtig:

```gcode
G0 X10 Y0
G3 X0 Y10 I-10 J0
```
