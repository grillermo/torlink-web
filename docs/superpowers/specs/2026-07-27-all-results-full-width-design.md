# Full-width `/all` results — design

**Date:** 2026-07-27

## Goal

Make the Search and Results panels on `/all` fill the complete available content column, from the sidebar to the right edge of the viewport.

## Scope

- Apply the full-width treatment only when the active section is `all`.
- Include both the SearchBar and Results Panel, including the details state.
- Preserve the existing sidebar, mobile layout, result table columns, interactions, and fixed-width panels in Downloads and Seeding.

## Implementation

The route already identifies the active section on `.content-slot` through its `data-section` attribute. Add a scoped CSS rule for `data-section="all"` that makes the existing panel custom width resolve to the full available content width. No component API, routing, state, or search behavior changes are needed.

The result grid continues to use its current flexible name column, so the additional horizontal space increases the readable title area while leaving metadata columns aligned.

## Verification

- Add or update a focused UI test that asserts the `/all` content container exposes the full-width layout hook.
- Run the affected test suite and TypeScript typecheck.

## Out of scope

- Widening Downloads or Seeding.
- Changing responsive breakpoints or result-table structure.
- Altering search, filtering, sorting, or download behavior.
