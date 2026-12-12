---
title: Mit dem KI-Assistenten an G-Code arbeiten
group: tools
tags: [ki, assistent, patch, lint, bestätigen]
synonyms: [AI, assistant, Änderungsvorschlag, confirm, fragen, ask, prompt, Hilfe, help, Fehler beheben, fix]
---
Der Assistent hilft dir, G-Code zu schreiben und zu ändern. Er ersetzt dein Urteil nicht und berührt nie die Maschine.

## So fragst du

Sage in einfachen Worten, was du willst, und nenne die Maschine oder den Dialekt, wenn es zählt. Gut: "Füge einen Schruppdurchgang bei Z-2 und Z-4 ein, Vorschub 1200, dann schlichten bei Z-5" oder "Warum hält Zeile 42 die Spindel an?". Markiere vorher Zeilen, wenn die Änderung nur sie betreffen soll.

## Wie er ändert

Der Assistent schreibt die Datei nicht um. Er antwortet mit einem **Patch**: eine Liste von Änderungen an bestimmten Zeilen (ersetzen, einfügen, löschen) mit einer kurzen Begründung. Die App prüft, dass die Zeilennummern existieren und sich nicht überlappen, wendet den Patch auf eine Kopie an und lässt Linter und Analyse über das Ergebnis laufen. Ein Patch, der das Programm kaputt macht, etwa mit neuen Fehlern, wird abgelehnt oder zum Wiederholen an den Assistenten zurückgegeben.

## Du bestätigst

Nichts wird still angewendet. Du siehst den Patch als Diff neben den Diagnosen und nimmst ihn an oder lehnst ihn ab. Nach dem Annehmen kannst du ihn rückgängig machen.

## Was er weiß

Der Assistent bekommt dein Maschinenprofil, dein Programm (oder den markierten Teil), die aktuellen Diagnosen und kurze Auszüge aus diesen Hilfeartikeln. Bei Herstellerdetails kann er trotzdem irren; als ungeprüft markierte Artikel tragen dieselbe Warnung.

## Gute Gewohnheiten

- Bitte um kleine Änderungen und prüfe dann den Simulator.
- Lass den Linter erneut laufen. Neue Fehler sind ein Zeichen, dass der Patch falsch ist.
- Fahre KI-bearbeiteten G-Code nie ohne Trockenlauf auf einer Maschine.
