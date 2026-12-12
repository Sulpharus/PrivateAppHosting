---
title: CAD
category: apps
order: 78
summary: Konstruktionspläne und 3D-Modelle für 3D-Druck und CNC, mit Gewinden, realistischer Ansicht, Baugruppen, G-Code-Editor mit Simulator und KI-Assistent
---

**CAD** (`cad.<deine Domain>`) zeichnet Konstruktionspläne (2D) und baut 3D-Modelle für den 3D-Druck und die CNC-Fräse. Jedes Projekt hat eine Zeichnung und ein 3D-Modell; alles ist privat. Wie es gebaut ist, steht in `hosted/cad/README.md`.

## Zeichnen und modellieren

- **Zeichnung:** Linie, Polylinie, Rechteck, Kreis, Bogen, Maß und Text. Exakte Werte tippst du unten ein (`50,20` ist ein Punkt, `@40,0` geht 40 mm nach rechts, `30<45` geht 30 mm im 45°-Winkel) oder rechts unter *Eigenschaften*.
- **3D-Modell:** Quader, Zylinder, Kugel, Kegel, Extrusionen von Skizzen und Bohrungen. **Gewinde** sind echte ISO-Gewinde (Schraubenlinie mit 60°-Flanken), als Bolzen oder Gewindeloch, mit Spiel für den Druck.
- **Darstellung:** *Schnell* oder *Realistisch* (Materialien wie PLA mit Schichtlinien, Aluminium, Stahl, Messing, Holz; Schatten und Spiegelungen). Das Material ändert nur das Aussehen, nicht die Exporte.
- **Zeichnung aus 3D** erzeugt Vorder-, Drauf- und Seitenansicht mit verdeckten Kanten und Maßen; **Drucken** gibt sie im Maßstab mit Schriftfeld aus, auch als PDF.

## Baugruppen

Eine Baugruppe besteht aus **Teilen**. Die Bohrungen eines Teils schneiden nur dieses Teil, so steckt zum Beispiel ein Bolzen in der Bohrung eines anderen Teils, ohne angeschnitten zu werden.

- **Mehrere Dateien importieren** (STL/OBJ auf einmal): Jede Datei wird ein Teil. *Wie in den Dateien* lässt die Teile an ihrer Position (für Baugruppen, die zusammen exportiert wurden); *Nebeneinander* stellt sie einzeln auf die Platte.
- **Projekt einfügen** kopiert die Körper eines anderen Projekts als bearbeitbare Teile hinein; das andere Projekt bleibt unverändert.
- Ein Klick auf ein Teil wählt es aus: verschieben (exakt in ΔX, ΔY, ΔZ), drehen, Material, ausblenden, auflösen, löschen oder **als STL exportieren**. Ist ein Teil ausgewählt, kommen neue Körper und Bohrungen in dieses Teil.
- **Passung prüfen** zeigt, wo sich Teile überschneiden, mit dem Volumen, und markiert die Stellen rot. Sehr große Netze (über 20.000 Flächen) werden dabei als „nicht geprüft“ gemeldet.

## Import und Export

- Import: STL, OBJ (Teile), DXF (in die Zeichnung), G-Code (als Werkzeugbahn).
- Export: STL und OBJ (geschlossen, ohne Löcher im Netz), DXF, SVG, G-Code für die Fräse (außen, innen oder auf der Linie, Zustellung, Bohrungen) und PDF über *Drucken*.

## KI-Assistent

Unter *KI-Assistent* beschreibst du, was du bauen oder ändern möchtest. Die KI schlägt Schritte vor, die grün in der Vorschau erscheinen; geändert wird erst mit **Übernehmen** (rückgängig machbar). Standard ist das genaue Modell (Claude Sonnet), umschaltbar in den Einstellungen; das Budget sind 5 € im Monat.

## G-Code-Editor

Im Editor wählst du oben den Modus **G-Code** (neben Zeichnung und 3D-Modell). Dort schreibst, prüfst und simulierst du G-Code-Programme für deine zwei Maschinen, den Bambu Lab A2L und die Lowrider-Fräse mit FluidNC. Die Programme gehören zum Projekt und werden von selbst gespeichert. Scheitert das Speichern beim Verlassen des Projekts (zum Beispiel ohne Verbindung), sagt die App das und behält das Programm als *ungespeicherten Entwurf*: Öffnest du das Projekt wieder, steht es im Modus G-Code und wird erneut gespeichert. Ein Neuladen der Seite verliert den Entwurf; solange etwas ungespeichert ist, fragt der Browser davor.

- **Programme:** Oben wählst du die Datei, legst ein *Neues Programm* an, benennst es um oder löschst es. *Importieren* liest eine Datei und speichert sie sofort als Programm. Text, Umlaute und eine BOM bleiben erhalten. Bei den Zeilenenden schreibt die App ein einheitliches Ende zurück: Hat die Datei irgendwo CRLF, werden alle Zeilen CRLF, sonst LF. Eine Datei nur mit CRLF oder nur mit LF bleibt also Byte für Byte gleich; gemischte Zeilenenden werden CRLF, reine CR-Zeilenenden (alte Macs) werden LF. Eine Datei, die kein UTF-8 ist, wird als Windows-1252 gelesen (das meldet die App) und danach als UTF-8 gespeichert und exportiert; Umlaute haben dann zwei Bytes.
- **Maschine:** Im Feld *Maschine* wählst du, wogegen geprüft wird: Dialekt (Bambu Lab, Marlin, Klipper, FluidNC, GRBL, LinuxCNC, Fanuc-ähnlich), Arbeitsbereich, Vorschübe, Spindel und Werkzeugköpfe. **Maschinen verwalten** kopiert die mitgelieferten Maschinen zu eigenen, legt neue an und kann eine **FluidNC config.yaml importieren**. Die Werte füllen das Formular nur aus; du prüfst sie und speicherst selbst.
- **Meldungen:** Beim Tippen prüft die App das Programm. *Fehler*, *Warnungen* und *Hinweise* stehen am Rand der Zeile, unter dem Code und im Reiter **Meldungen**; ein Klick springt zur Zeile. Beispiele: Bewegung außerhalb des Arbeitsbereichs, Bogen ohne Mittelpunkt, Schneiden bei ausgeschalteter Spindel, unbekannter Befehl für den Dialekt.
- **Werkzeugweg und Simulation:** Der Reiter **Werkzeugweg** zeigt die Bahn in 3D (Ansichten 3D, Oben, Vorne, Rechts; Pfeiltasten drehen, Plus und Minus zoomen, 0 passt ein). Durchgezogen ist Schneiden oder Extrudieren, gestrichelt sind Eilgänge. *Farbe nach* Art der Bewegung, Vorschub oder Schicht. Der **Schieberegler Simulation** läuft Bewegung für Bewegung durch das Programm; die zugehörige Zeile im Code ist markiert, und ein Klick auf die Bahn springt zur Zeile. Darunter stehen Zeit (≈), Weg, Ausdehnung, Schnittlänge oder Filament und Schichten. Die Zeit ist eine Schätzung aus Vorschub und Beschleunigung, keine Messung.
- **Dokumentation:** Der Reiter **Doku** durchsucht deutsche und englische Artikel zu Befehlen, Dialekten, Maschinen und jeder Meldung; **F1** im Code öffnet die Doku zum Befehl unter dem Cursor. Artikel, deren Angaben noch nicht mit der Herstellerdoku verglichen sind, tragen den Vermerk *Noch nicht mit der Herstellerdoku geprüft*.
- **KI-Assistent:** Im Reiter **KI** fragst du nach Erklärungen oder Änderungen (Markierte Zeilen begrenzen die Änderung; Schnellfragen wie *Behebe die Fehler* oder *Füge ein sicheres Programmende ein*). Die KI schlägt eine Änderung vor, die App wendet sie auf eine Kopie an, prüft sie mit denselben Regeln und gibt der KI neue Fehler zurück, bis zu drei Runden. Du siehst die geänderten Zeilen, die Fehler vorher und nachher und entscheidest: **Übernehmen** oder **Verwerfen**. Die Änderung ist ein Schritt, **Strg+Z** nimmt sie zurück. Bringt der Vorschlag neue Fehler, fragt die App vor *Trotzdem übernehmen*. Hat sich das Programm seit dem Vorschlag geändert, wird er nicht übernommen. *Doku fragen* antwortet aus der Doku mit Quellen. Modell: Claude Sonnet (genau, Standard), Gemini Flash (schnell) oder Gemini Pro (gründlich); die Kosten zählen zum KI-Budget.
- **Export:** *Exportieren* schreibt das Programm, wie es im Editor steht (UTF-8, Zeilenenden wie beim Import beschrieben): nichts wird umformatiert, keine Kopfzeile hinzugefügt; nur eine fehlende letzte Zeilenschaltung wird ergänzt, und mit CRLF-Maschinen werden die Zeilenenden Windows-üblich. Hat das Programm Fehler oder wurde es nur teilweise geprüft (sehr große Programme), fragt die App vorher.

### Grenzen

- Sehr große Programme: Die Analyse endet nach 1.000.000 Bewegungen; dann weist die App darauf hin, dass Vorschau, Zeiten und Prüfung nur den Anfang umfassen.
- Die KI wendet nur bei Programmen bis 50.000 Zeilen Änderungen an; darüber beantwortet sie nur Fragen. Teile ein größeres Programm.
- Der Editor zeigt bei Programmen über 2.000 Zeilen nur einen Ausschnitt; Strg+A, Kopieren, Ausschneiden und Einfügen betreffen trotzdem das ganze Programm.
- Nicht berücksichtigt werden Nullpunktverschiebungen (G54 bis G59, G10, G53), Wiederholungen bei Bohrzyklen und die Drehachsen A und B.
- Die Prüfung ersetzt keinen Probelauf.

### Was geprüft ist und was nicht

Geprüft sind Parser, Dialekt-Daten, Analyse, Prüfregeln, Export, Doku-Suche und die KI-Schleife mit automatischen Tests. **Nicht geprüft** sind: Die Befehlsangaben für Bambu und FluidNC und die Grenzen der mitgelieferten Maschinen stammen aus dem Gedächtnis und deinem Plan, nicht aus der Herstellerdoku. Die Datenbanktabellen (`machines`, `gcode_files`) wurden nicht lokal mit pgTAP getestet (CI tut es). Die KI lief nur gegen Testantworten, nicht gegen ein echtes Modell. Und kein Programm lief auf einer echten Maschine. Importiere darum deine FluidNC-`config.yaml` unter *Maschinen verwalten*, vergleiche den Arbeitsbereich mit deiner Lowrider und lass jedes Programm im Simulator laufen, bevor du es auf der Maschine startest. Exportiert wird zurzeit nur einfaches `.gcode`; ein `.gcode.3mf` für Bambu Studio gibt es noch nicht.
