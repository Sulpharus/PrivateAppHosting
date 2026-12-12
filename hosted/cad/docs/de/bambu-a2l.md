---
title: Bambu Lab A2L
group: machine
tags: [bambu, a2l, 3d-drucker, m620, ams, m1002]
synonyms: [Bambu Lab, A2L, printer, 3D printing, AMS, Filamentwechsel, filament change, Bambu Studio, Bauraum, build volume]
status: unverified
---
Dieser Artikel ist **ungeprüft**. Die Angaben stammen aus dem Gedächtnis und dem Plan des Besitzers; prüfe Bambus Dokumentation, bevor du dich darauf verlässt.

## Bauraum

Das eingebaute Profil nimmt einen Bauraum von 330 x 320 x 325 mm und eine Höchstgeschwindigkeit von 30000 mm/min an. Das sind änderbare Standardwerte, keine Messwerte. Vergleiche sie mit Bambus Spezifikation und ändere das Maschinenprofil.

## Woher der G-Code kommt

Bambu Studio und Orca-artige Slicer schreiben den G-Code und legen ihn in einer Projektdatei ab. Start- und Endblock enthalten maschinenspezifische Zeilen (Kalibrierung, Spülen, Filamentbehandlung). Änderungen daran können einen Druck zerstören: Ändere die Bewegungen, nicht den Startblock, außer du weißt, was eine Zeile tut.

## Herstellerbefehle

Der Dialekt kennt Befehle aus Bambu-Dateien, zum Beispiel `M620`/`M621` (Filamentwechsel-bezogen), `M1002` (ein Textbefehl), `M73` (Fortschritt), `M400` (warten, bis die Bewegungen fertig sind), `M900` (Pressure Advance, aus der Marlin-Familie), `G29.1`, `G39`. Was genau jeder tut, hängt von der Firmware-Version ab. Prüfe Bambus Dokumentation und teste mit einem kleinen Job. Der Linter behandelt unbekannte Befehle als Warnung, nicht als Fehler.

## Praktische Hinweise

- Lass `M82`/`M83`, wie der Slicer sie geschrieben hat.
- Entferne keine Referenz- oder Nivellierzeilen aus einer Datei, die der Slicer gemacht hat.
- Nutze den Simulator für Werkzeugweg und Zeitschätzung, den Linter für Temperaturen und Grenzen.
- Der Export ist byte-genau, siehe export.

Allgemeine Befehle stehen in fdm-basics.
