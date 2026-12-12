---
title: Schnittbewegung ohne Vorschub (feed_missing)
group: lint
tags: [lint, feed_missing, error]
synonyms: [feed missing, diagnostic, Diagnose, Prüfung]
---
Code `feed_missing`, Schweregrad Fehler.

## Was es bedeutet

Ein `G1`, `G2` oder `G3` kam, bevor je ein `F` gesetzt wurde.

## Warum es wichtig ist

Die Steuerung hat keinen gültigen Vorschub. Manche nehmen den letzten Vorschub eines früheren Jobs, manche verweigern die Bewegung. Beides ist nicht vorhersagbar, und ein falscher Wert kann für den Fräser viel zu schnell sein.

## So behebst du es

Schreibe ein `F` in oder vor die erste Schnittbewegung. Es bleibt danach aktiv.

## Beispiel

Falsch:

```gcode
G1 Z-1
G1 X50
```

Richtig:

```gcode
G1 Z-1 F300
G1 X50 F1200
```
