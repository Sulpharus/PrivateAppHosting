---
title: G-Code exportieren
group: tools
tags: [export, download, datei, zeilenende, nc, gcode]
synonyms: [exportieren, speichern, save, file, line ending, CRLF, LF, Dateiendung, extension, byte-exact]
---
Der Export speichert dein Programm als Datei für die Maschine.

## Byte für Byte

Die Datei ist genau der Text im Editor. Nichts wird umformatiert, und es wird kein Kopf oder Fuß ergänzt, außer du verlangst den Start- und Endblock der Maschine. Was du siehst, liest die Steuerung.

## Dateiname und Endung

Druckerprogramme nutzen `.gcode`, CNC-Programme für FluidNC `.nc`. Der Name kommt vom Programmtitel; Sonderzeichen werden ersetzt, weil viele Steuerungen Leerzeichen und Umlaute in Dateinamen nicht mögen. Halte Namen kurz für SD-Karten und die FluidNC-Weboberfläche.

## Zeilenenden

Das Maschinenprofil speichert LF oder CRLF. FluidNC und Marlin lesen beides; Windows-Werkzeuge wollen manchmal CRLF. Der Programmtext ändert sich beim Öffnen einer Datei nicht, nur beim Export, wenn du ein anderes Ende gewählt hast.

## Bevor du sendest

1. Prüfe die Diagnosen (siehe editor): keine roten Einträge.
2. Schau in den Simulator: Die Bounding Box passt in den Arbeitsbereich, keine seltsamen Sprünge.
3. Fahre den ersten Job in der Luft, mit dem Werkzeug über dem Material und dem Laser bei geringer Leistung.

Der Assistent exportiert nie für dich. Siehe ai-gcode.
