---
title: Einheiten, Maßangabe und Ebenen
group: basics
tags: [g20, g21, g90, g91, einheiten, absolut, relativ, ebene]
synonyms: [units, inch, Zoll, Millimeter, millimetre, absolute, relative, incremental, inkremental, plane, G17, G18, G19, G53, Koordinatensystem]
---
Drei Modi ändern, wie Zahlen gelesen werden. Setze sie am Anfang jedes Programms, denn die Steuerung kann sie vom letzten Job behalten.

## Einheiten: G20 und G21

`G21` bedeutet Millimeter, `G20` Zoll. Eine falsche Einheit macht alles 25,4-mal zu klein oder zu groß. Der Simulator rechnet intern in Millimetern, deshalb wird auch ein Wechsel mitten im Programm richtig gezeigt.

## Maßangabe: G90 und G91

`G90` absolut: `X10` heißt die Position 10. `G91` relativ: `X10` heißt 10 weiter fahren. Relativ ist praktisch für wiederholte Durchgänge, aber ein vergessenes `G91` verschiebt den Rest des Programms. Mit `G90` schaltest du zurück.

```gcode
G21 G90
G0 X10 Y10
G91
G1 X5 F600     ; jetzt bei X15
G90
G1 X5          ; zurück auf X5
```

Beim 3D-Drucker hat der Extruder einen eigenen Modus: `M82` absolutes `E`, `M83` relatives `E` (siehe fdm-basics). `G91` ändert X, Y, Z; prüfe, ob deine Firmware auch E ändert.

## Ebene: G17, G18, G19

Die Ebene bestimmt, wo Bögen gezeichnet werden: XY, XZ oder YZ (siehe g2-g3).

## Maschinenkoordinaten: G53

`G53 G0 Z0` fährt in Maschinenkoordinaten und ignoriert Werkstücknullpunkte. Befehle mit `G53` dürfen legitim unter null fahren.

## Nullpunkte

`G54` bis `G59` wählen gespeicherte Werkstückkoordinatensysteme (GRBL-artige Steuerungen). `G92` setzt bei Druckern vorübergehend einen Versatz. Wisse, welches deine Maschine nutzt.
