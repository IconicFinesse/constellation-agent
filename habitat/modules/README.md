# Product modules (source)

First-party CA 2.0 modules live under `_core/<name>/` in this tree. They are
editable product source: L1 places them at `/l1/system/modules/_core/` in the
habitat. L0 carries the compiled module host, not a product copy.

Private modules live in L2 at `modules/<author>/<name>/` and never ship in the
image or enter GitHub. See `modules/_core/documentation/docs/overview.md` and
`docs/system-layer.md` for the layer contract.
