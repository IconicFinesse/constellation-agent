# _core/browser — module notes

The Browser surface (visual-parity pass, 2026-12-17). In v1 the menu's
Browser item opens the embedded-browser window; on the web that window
is a stub — "Embedded browser only works in native desktop apps for
now." with a Download native App button — because v1's embedded
browser needs the native shell. 2.0's web window carries the same
stub page so the route matches v1's; there is no browser engine behind
it (the agent's web capability is the core `web_read` tool). If a
native 2.0 shell ever exists, this page is where its browser lands.

- OS-3 (0.115.0): `shell.launcher: false` while CA 2.0 has no native
  desktop shell. The app route stays addressable (`#/m/_core/browser`)
  but the dead-end stub is no longer a launcher tile in the Dock,
  Applications menu, or Add-application picker on the web. Flip
  `launcher` back to true when a native shell can actually embed a
  browser.
