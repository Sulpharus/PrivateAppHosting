---
title: Der G-Code-Editor
group: tools
tags: [editor, diagnose, hervorhebung, dialekt, maschine]
synonyms: [edit, bearbeiten, highlighting, diagnostics, Fehler, Warnung, dialect, machine, Maschine, profile, Profil, Zeilennummern]
---
Der Editor zeigt G-Code mit Zeilennummern und Farben: Befehle, Achswörter, Zahlen und Kommentare haben je einen eigenen Stil.

## Maschine und Dialekt

Wähle ein Maschinenprofil. Es legt den Dialekt fest (welche Befehle bekannt sind), den Arbeitsbereich, die Vorschub- und Spindellimits und die Köpfe. Der Linter prüft dagegen und rät nicht. Fehlt etwas, ändere das Profil.

## Diagnosen

Probleme erscheinen als Markierungen am Rand und als Liste. Fehler (rot) brechen den Job wahrscheinlich ab, Warnungen (gelb) verdienen einen Blick, Infos sind nur ein Hinweis. Jeder Eintrag hat einen kurzen Code wie `out_of_bounds`; wähle ihn, um seinen Artikel zu öffnen (siehe die `lint-`-Artikel).

## Bearbeiten

Große Dateien werden zeilenweise gezeigt, nur der sichtbare Teil wird gezeichnet. Kleinbuchstaben, Windows-Zeilenenden, eine fehlende letzte Zeile und ein BOM am Anfang werden richtig gelesen. Zeilen mit `%` und Kommentare in `;` oder `( )` werden verarbeitet.

## Rückgängig und die KI

Jede Änderung des Assistenten ist ein Patch, den du prüfen und rückgängig machen kannst. Siehe ai-gcode.

## Tipps

- Halte einen Startblock mit `G21 G90`, damit Einheiten und Maßangabe ausdrücklich sind.
- Behebe Fehler von oben nach unten: Ein erster Fehler kann Folgemeldungen auslösen.
