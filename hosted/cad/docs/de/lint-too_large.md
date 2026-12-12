---
title: Programm zu groß für die volle Analyse (too_large)
group: lint
tags: [lint, too_large, info]
synonyms: [too large, diagnostic, Diagnose, Prüfung]
---
Code `too_large`, Schweregrad Info.

## Was es bedeutet

Das Programm hat mehr Bewegungen als die Analysegrenze (eine Million). Die Analyse hört dort auf, das Ergebnis ist als abgeschnitten markiert.

## Warum es wichtig ist

Simulation, Bounding Box, Zeitschätzung und Diagnosen betreffen nur den Anfang der Datei. Probleme im Rest werden nicht gefunden.

## So behebst du es

Prüfe den Rest, indem du das Programm teilst, oder senke die Auflösung im CAM (größere Toleranz), damit weniger kurze Segmente entstehen.

## Beispiel

Falsch:

```text
(eine Datei mit mehreren Millionen Zeilen)
```

Richtig:

```text
(in Teile teilen oder Bögen und Punkte reduzieren)
```
