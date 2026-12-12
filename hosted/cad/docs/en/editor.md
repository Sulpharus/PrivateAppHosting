---
title: The G-code editor
group: tools
tags: [editor, diagnostics, highlighting, dialect, machine]
synonyms: [Bearbeiten, Editor, Hervorhebung, Diagnose, Fehler, Warnung, dialect, Dialekt, Maschine, machine, profile, Profil, Zeilennummern]
---
The editor shows G-code with line numbers and colours: commands, axis words, numbers and comments each have their own style.

## Machine and dialect

Pick a machine profile. It sets the dialect (which commands are known), the work area, the feed and spindle limits and the heads. The linter checks against it and does not guess. If something is missing, edit the profile.

## Diagnostics

Problems appear as marks in the gutter and as a list. Errors (red) will probably break the job, warnings (yellow) deserve a look, info is just a note. Each entry has a short code such as `out_of_bounds`; select it to open its article (see the `lint-` articles).

## Editing

Large files are shown line by line, only the visible part is rendered. Lowercase code, Windows line endings, a missing final newline and a leading BOM are all read correctly. Lines with `%` markers and comments in `;` or `( )` are handled.

## Undo and the AI

Every change from the assistant is a patch you can review and undo. See ai-gcode.

## Tips

- Keep a start block with `G21 G90` so the units and the distance mode are explicit.
- Fix errors from top to bottom: a first mistake can cause follow-up diagnostics.
