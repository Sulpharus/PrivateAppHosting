---
title: Simulator und Werkzeugweg-Ansicht
group: tools
tags: [simulator, werkzeugweg, zeit, vorschau, 3d]
synonyms: [simulation, toolpath, preview, time, estimate, Schätzung, Laufzeit, Ansicht, view, orbit, scrub, Zeitleiste]
---
Der Simulator liest den G-Code und zeichnet den Werkzeugweg in 3D. Er steuert keine Maschine und ist keine physikalische Simulation: Er zeigt, wohin das Werkzeug fährt.

## Was du siehst

- Eilgänge und Vorschubbewegungen in verschiedenen Farben; extrudierende Bewegungen bei Druckern.
- Ein Regler (Scrub) entlang des Programms. Die aktuelle Zeile wird im Editor markiert und umgekehrt.
- Die Bounding Box, die Weglänge, die Zahl der Schichten und eine Zeitschätzung.

## Wie die Zeit geschätzt wird

Die Schätzung addiert die Länge jeder Bewegung geteilt durch ihren Vorschub, mit einfacher Beschleunigung. Echte Maschinen können langsamer (Vorausschau, Firmware-Grenzen) oder schneller sein. Sieh sie als Anhaltspunkt, nicht als Zusage.

## Große Programme

Sehr lange Programme werden begrenzt. Bei Erreichen der Grenze ist die Ansicht als abgeschnitten markiert, und der Linter meldet lint-too_large. Der Anfang des Programms wird weiter gezeigt.

## Kamera

Ziehen zum Drehen, Scrollen zum Zoomen. Alles ist in Millimetern; Zoll-Programme (`G20`) werden umgerechnet.

## Vor dem Lauf nutzen

Prüfe die Bounding Box gegen den Arbeitsbereich, achte auf unerwartete Sprünge (ein fehlendes `G90`, ein falsches Vorzeichen) und vergleiche die Schätzung mit deiner Erwartung. Die Diagnoseliste steht in editor.
