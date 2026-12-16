import { act } from "@testing-library/react";

/**
 * Lets the live regions of the rendered tree receive their message. Since @mairie360/lib-components 2.15
 * (MAIR-1215, RGAA 7.5), a `role="status"` region is inserted empty and its message is written on the next
 * animation frame, so that screen readers announce it: a test reads the message only after that frame.
 * Same helper as the library's own `test-utils/announcements.ts`, which the package does not export.
 */
export async function flushAnnouncements() {
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => resolve()));
  });
}
