---
title: Derselbe Buchstabe doppelt in einer Zeile (duplicate_word)
group: lint
tags: [lint, duplicate_word, error]
synonyms: [duplicate word, diagnostic, Diagnose, Prüfung]
---
Code `duplicate_word`, Schweregrad Fehler.

## Was es bedeutet

Eine Zeile enthält denselben Buchstaben zweimal, zum Beispiel zwei `X`-Wörter oder zwei `F`-Wörter.

## Warum es wichtig ist

Die Steuerung verweigert die Zeile oder nutzt nur eines davon. Fast immer ist es ein Kopierfehler.

## So behebst du es

Behalte den gewünschten Wert. Wolltest du zwei Bewegungen, teile sie auf zwei Zeilen.

## Beispiel

Falsch:

```gcode
G1 X10 X20 F1000
```

Richtig:

```gcode
G1 X20 F1000
```
