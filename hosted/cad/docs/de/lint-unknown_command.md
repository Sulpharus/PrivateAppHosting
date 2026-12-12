---
title: Unbekannter Befehl (unknown_command)
group: lint
tags: [lint, unknown_command, warning]
synonyms: [unknown command, diagnostic, Diagnose, Prüfung]
---
Code `unknown_command`, Schweregrad Warnung.

## Was es bedeutet

Die Zeile enthält einen G- oder M-Code, den dieser Dialekt nicht kennt. Der Linter kennt ihn nicht und kann seine Parameter nicht prüfen.

## Warum es wichtig ist

Firmware ignoriert oder verweigert unbekannte Codes, manchmal mit einem Fehler, der den Job stoppt, manchmal überspringt sie still einen Schritt (ein fehlender Heiz- oder Spindelbefehl). Ein Tippfehler wie `M33` statt `M3` ändert die Bedeutung völlig.

## So behebst du es

Prüfe die Schreibweise im Handbuch deiner Firmware. Ist der Befehl für deine Maschine gültig (ein eigenes Makro, ein neuer Herstellercode), kannst du ihn behalten; sonst ersetze ihn. Wähle im Maschinenprofil den richtigen Dialekt.

## Beispiel

Falsch:

```gcode
M50 S100
```

Richtig:

```gcode
M3 S100
```
