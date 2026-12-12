---
title: Working with the AI assistant on G-code
group: tools
tags: [ai, assistant, patch, lint, confirm]
synonyms: [KI, Assistent, Änderungsvorschlag, Patch, bestätigen, confirm, fragen, ask, prompt, Hilfe, help, Fehler beheben, fix]
---
The assistant helps you write and change G-code. It does not replace your judgement, and it never touches the machine.

## How to ask

Say what you want in plain words and name the machine or dialect if it matters. Good: "Add a roughing pass at Z-2 and Z-4, feed 1200, then finish at Z-5" or "Why does line 42 stop the spindle?". Select lines first if the change should only affect them.

## How it edits

The assistant does not rewrite the file. It answers with a **patch**: a list of changes on specific lines (replace, insert, delete), with a short reason. The app checks that the line numbers exist and do not overlap, applies the patch to a copy and runs the linter and the analysis on the result. A patch that breaks the program, for example with new errors, is rejected or sent back to the assistant for a retry.

## You confirm

Nothing is applied silently. You see the patch as a diff next to the diagnostics, and you accept or reject it. After accepting, you can undo it.

## What it knows

The assistant gets your machine profile, your program (or the selected part), the current diagnostics and short extracts of these help articles. It can still be wrong about vendor details; articles marked unverified carry the same warning.

## Good habits

- Ask for small changes, then check the simulator.
- Re-run the linter. Errors you did not have before are a sign the patch is wrong.
- Never run AI-edited G-code on a machine without a dry run.
