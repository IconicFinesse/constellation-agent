# Menu — module notes

## Purpose

The onscreen_menu equivalent: contributes the frame navigation items into
the frame-menu seam, ordered by data-order. No view, no
store, no server — pure contribution. Items are plain anchors to module
routes; the shell routes hash changes. Since 0.82.0 the seam is hosted
by the _core/topbar module, where the items render as the bar's
horizontal menu row (they were rows in a shell dropdown before).
