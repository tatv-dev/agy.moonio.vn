---
name: dropdown-chevron-spacing
description: >-
  Use when creating, styling, or reviewing dropdowns, native selects, and
  combobox triggers. Keeps the down chevron away from the edge and the label.
---

# Dropdown chevron spacing

1. **Inset the chevron.** Leave 12 px from the chevron's outer edge to the trigger's inner border on the trailing side. Use the existing spacing token if it gives a comparable inset; do not position the icon flush against the border. Use logical CSS properties such as `inset-inline-end` so the spacing works in RTL as well.
2. **Reserve room for the label.** Leave at least 8 px between the text and icon. For an overlaid 16 px chevron with a 12 px inset, give the trigger at least `padding-inline-end: 36px`. For a flex trigger, use trailing padding and a gap instead. Long labels may truncate, but must never collide with the icon.
3. **Keep native behavior.** Prefer an existing styled dropdown. If replacing a native `<select>` arrow, hide the browser arrow only when a replacement is present. Mark the replacement icon `aria-hidden="true"` and use `pointer-events: none` for overlays so the icon area still opens the control. Keep the accessible label, keyboard interaction, and visible focus indicator.
4. **Verify.** Check the narrowest supported width with a long option selected. Confirm the icon remains vertically centered, retains its edge inset, and does not overlap the text. Check that clicking the icon area and using the keyboard still open and operate the dropdown.
