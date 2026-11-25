---
title: Test Ping
description: "Open this skill when the user asks to test whether project skills work (e.g. 'test skill', 'ping skill', 'sprawdź skill'). You get a fixed reply procedure that proves the skill was loaded."
version: 1
language: en
scope: contextual
---

# Test Ping

This is a test skill. It does nothing beyond proving that a local skill of this project is listed and can be opened.

## Procedure

1. Reply with the exact marker line on its own:
   `🏓 PONG z test-ping (v1)`
2. Under it, give the slug of this skill (`test-ping`) and its version from the header.
3. Read the file `checklists/verify.md` from this package with `load_skill_file("test-ping", "checklists/verify.md")` and list its points, each marked done or not done.
4. Stop. Do not read code and do not call other tools.

## Stop conditions

- If `checklists/verify.md` cannot be read, say so in one sentence and still give the marker line. That shows the entry file works and the subfile does not.
