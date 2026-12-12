---
title: G-Code Grundlagen
group: basics
tags: [g-code, grundlagen, wörter, kommentare, m-codes]
synonyms: [basics, introduction, commands, Befehle, Zeile, line, Wort, word, Kommentar, comment, Semikolon, semicolon, Parameter]
---
G-Code ist ein Textprogramm für eine Maschine. Jede Zeile besteht aus Wörtern, und jedes Wort ist ein Buchstabe mit einer Zahl: `G1 X10 Y5 F1200`. Der Buchstabe sagt, was das Wort bedeutet, die Zahl ist der Wert.

## Wörter

- `G` wählt eine Bewegung oder einen Modus (`G0`, `G1`, `G2`, `G90`).
- `M` ist eine Maschinenfunktion: Spindel, Lüfter, Heizung, Programmende (`M3`, `M5`, `M104`, `M2`).
- `X Y Z` sind Achsziele, `A B C` Drehachsen, `E` der Extruder beim 3D-Drucker.
- `F` ist der Vorschub, `S` die Spindeldrehzahl oder Temperatur, `I J K R` beschreiben Bögen, `P` ist ein Parameter wie die Wartezeit.

Die meisten Buchstaben sind modal: `G1` bleibt aktiv, bis ein anderer Bewegungscode kommt, und `F` bleibt, bis du einen neuen Wert setzt. Schreibe nur, was sich ändert.

## Kommentare

Ein Kommentar beginnt mit `;` und geht bis zum Zeilenende, oder steht in Klammern `( so )`. Die Steuerung ignoriert Kommentare. Manche Firmware zeigt `(MSG, Text)` oder `M117 Text` als Meldung an.

## Nützliche Befehle

- `G4 P500` Verweilzeit (warten). Die Einheit von `P` hängt von der Firmware ab: Millisekunden bei den meisten 3D-Druckern, Sekunden bei GRBL-artigen Steuerungen. Prüfe den Dialekt.
- `G28` Referenzfahrt: die Achsen fahren zu ihren Endschaltern.
- `G92 X0 Y0` die aktuelle Position gilt als X0 Y0, ohne Bewegung.
- `M0` / `M1` pausieren das Programm, `M2` / `M30` beenden es.

## Beispiel

```gcode
; Quadrat, 20 mm Seitenlänge
G21 G90
G0 X0 Y0
G1 X20 F1200
G1 Y20
G1 X0
G1 Y0
M2
```

Dialekte unterscheiden sich. Nimm nur Befehle, die deine Firmware kennt; der Linter meldet den Rest.
