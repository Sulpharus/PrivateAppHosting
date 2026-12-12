---
title: Exporting G-code
group: tools
tags: [export, download, file, line-endings, nc, gcode]
synonyms: [Exportieren, Download, Speichern, save, Datei, file, Zeilenende, line ending, CRLF, LF, Dateiendung, extension, byte-exact]
---
Export saves your program as a file for the machine.

## Byte for byte

The file is exactly the text in the editor. Nothing is reformatted, and no header or footer is added unless you ask for the machine's start and end block. What you see is what the controller reads.

## File name and extension

Printer programs use `.gcode`, CNC programs for FluidNC use `.nc`. The name comes from the program title; special characters are replaced, because many controllers dislike spaces and umlauts in file names. Keep names short for SD cards and the FluidNC web interface.

## Line endings

The machine profile stores LF or CRLF. FluidNC and Marlin read either; Windows tools sometimes want CRLF. The program text is not changed when you open a file, only on export when you chose a different ending.

## Before you send it

1. Check the diagnostics (see editor): no red entries.
2. Look at the simulator: the bounding box fits the work area, no strange jumps.
3. Run the first job in the air, with the tool above the material and the laser at low power.

The assistant never exports for you. See ai-gcode.
