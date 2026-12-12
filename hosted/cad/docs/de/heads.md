---
title: Köpfe: Fräse, Laser, Messer, Tufting, Pick and Place, Drehachse, Brandmalerei
group: machine
tags: [köpfe, fräse, laser, otk, tuft, pnp, rotary, pyro]
synonyms: [heads, tool head, router, Fräser, Laser, Messer, Tangentialmesser, tangential knife, Tufting, Pick and Place, Rotationsachse, Brandmalerei, pyrography, C-Achse, C axis]
status: unverified
---
Dieser Artikel ist **ungeprüft**. Er beschreibt die Köpfe des Besitzers allgemein aus dem Gedächtnis; prüfe deine eigene Konfiguration und die Werkzeugdokumentation.

Ein Kopf ist ein Werkzeug, das du an die Maschine montierst. Das Profil listet, welche Köpfe es gibt, damit die App passende Befehle und Prüfungen anbieten kann.

- **router**: eine Spindel mit Fräser. `M3 S...`, `M5`. Es gelten Vorschub- und Eintauchregeln (siehe spindle, feed).
- **laser**: Leistung mit `S`, nutze `M4` für dynamische Leistung im GRBL-artigen Lasermodus, damit Ecken nicht verbrennen. Bei Leerfahrten ausschalten.
- **otk** (oszillierendes Tangentialmesser): Die Klinge muss in Bahnrichtung zeigen. Eine Drehachse `C` dreht das Messer in die Bahnrichtung. Das Profil hat eine Grenze für `C` (360 Grad). Darüber hinaus können sich Kabel oder Halterung verklemmen (lint-c_axis_limit). Hebe das Messer an und drehe es an scharfen Ecken, statt es zu schleifen.
- **tuft**: eine Tufting-Pistole. Behandle sie wie eine Fräse mit eigenem Ein/Aus-Befehl; prüfe die Werkzeugdokumentation.
- **pnp** (Pick and Place): über das Teil fahren, absenken, Vakuum oder Greifer schalten, anheben. Die Ein/Aus-Befehle kommen aus deinen eigenen Makros.
- **rotary**: eine Drehachse, oft `A`, die für Rundteile Y ersetzt. Die Einheit ist Grad; der Vorschub ist dann in der Logik der Steuerung in Grad pro Minute. Prüfe die Firmware.
- **pyro** (Brandmalerei): ein beheizter Stift. Ein langsamer Vorschub steuert den Brand; rechne Aufheiz- und Abkühlzeiten ins Programm ein.

Weil Köpfe über die Makros oder M-Codes der Maschine geschaltet werden, teste immer mit einem Trockenlauf über dem Material.
