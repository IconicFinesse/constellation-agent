# Dashboard — module notes

## Purpose

The home surface (v1's dashboard, ported): a thin shell of seams. Its own
view is nearly empty — the content is panels contributed by other modules
into `dashboard-main`, composed by the host in `data-order`. If the
dashboard grows its own features, that's the smell: panels belong to the
modules that own the underlying thing.

## Surfaces

- Seams opened: `dashboard-main`.
- Store: one status line from the record (engine + module counts).
