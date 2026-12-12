---
title: Ungültige Zahl (bad_number)
group: lint
tags: [lint, bad_number, error]
synonyms: [bad number, diagnostic, Diagnose, Prüfung]
---
Code `bad_number`, Schweregrad Fehler.

## Was es bedeutet

Ein Buchstabe hat keine Zahl, oder die Zahl ist kaputt: `G1 X`, `X1.2.3`, `F-100`. Parameterausdrücke wie `X[#1+2]` werden von diesem Werkzeug nicht ausgewertet.

## Warum es wichtig ist

Die Steuerung kann die Zeile nicht lesen, und ein kaputter Wert wird nie eine gültige Position. Dieses Werkzeug ignoriert das Wort, damit nie NaN in den Werkzeugweg kommt.

## So behebst du es

Schreibe eine einfache Dezimalzahl mit Punkt. Entferne das überzählige Vorzeichen oder den Punkt. Ersetze Ausdrücke durch berechnete Werte.

## Beispiel

Falsch:

```gcode
G1 X1.2.3 F-100
```

Richtig:

```gcode
G1 X1.23 F100
```
