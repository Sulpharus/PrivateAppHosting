---
title: Vorschub (F) und Geschwindigkeit
group: motion
tags: [f, vorschub, geschwindigkeit, mm/min, m220]
synonyms: [feed, feedrate, speed, tempo, schnell, langsam, slow, fast, mm/min, F, Eilgang, Fräsen, milling]
---
`F` setzt den Vorschub: wie schnell sich das Werkzeug bei `G1`, `G2` und `G3` auf der Bahn bewegt. Die Einheit ist **mm pro Minute** (Zoll pro Minute nach `G20`). `F1200` sind 20 mm pro Sekunde.

## Regeln

- `F` ist modal. Er bleibt, bis du ihn änderst. Setze ihn vor dem ersten Schnitt.
- `G0` ignoriert `F`, er fährt mit der maximalen Eilganggeschwindigkeit der Maschine.
- Eine Schnittbewegung ohne jedes `F` ist bei CNC-Maschinen ein Fehler (lint-feed_missing).
- Ein `F` über dem Maximalvorschub der Maschine wird gemeldet (lint-feed_too_high). Die Maschine begrenzt ihn oder läuft an ihre Grenze.
- `F0` ist bei den meisten Steuerungen kein gültiger Vorschub.

## Vorschub wählen

Beim Fräsen hängt der Vorschub von Material, Fräser, Drehzahl und Schnitttiefe ab. Tauche langsamer ein, als du seitlich schneidest. Fange niedrig an und steigere, wenn Klang und Schnittbild gut sind. Beim 3D-Druck wählt der Slicer den Vorschub je Bereich (Außenwand langsam, Füllung schnell).

## Override

Bei Druckern skaliert `M220 S50` alle Vorschübe auf 50 Prozent, bis `M220 S100` es zurücksetzt. CNC-Steuerungen haben meist einen Vorschub-Override am Bedienfeld.

```gcode
G1 Z-1 F200     ; eintauchen
G1 X80 F1500    ; schneiden
G1 X0           ; weiter mit F1500
```

Die Zeitschätzung im Simulator nutzt deine Vorschübe und die Beschleunigung der Maschine, sie ist also ungefähr.
