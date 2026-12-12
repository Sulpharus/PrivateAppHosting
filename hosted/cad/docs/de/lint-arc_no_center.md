---
title: Bogen ohne Mittelpunkt (arc_no_center)
group: lint
tags: [lint, arc_no_center, error]
synonyms: [arc no center, diagnostic, Diagnose, Prüfung]
---
Code `arc_no_center`, Schweregrad Fehler.

## Was es bedeutet

Ein `G2` oder `G3` hat weder `I J K` noch `R`, oder der Startpunkt ist der Mittelpunkt, oder `R` ist null oder der Bogen hat mit `R` die Länge null.

## Warum es wichtig ist

Ohne Mittelpunkt ist der Bogen nicht definiert. Steuerungen verweigern die Zeile oder fahren stattdessen gerade.

## So behebst du es

Ergänze `I`, `J` (und `K` in anderen Ebenen) oder `R`. Ein Vollkreis braucht `I J`: `R` kann ihn nicht beschreiben.

## Beispiel

Falsch:

```gcode
G2 X10 Y0
```

Richtig:

```gcode
G2 X10 Y0 I-5 J0
```
