import type { DragEvent as ReactDragEvent } from 'react';

/**
 * Full-item HTML drag ghost for the dashboard. The native drag image of a
 * table row is a transparent mangle of the cell text in Chromium (no layout,
 * no chrome), and card ghosts otherwise depend on whatever the browser
 * decides to snapshot. Instead: clone the WHOLE item at its rendered box —
 * generic fallback thumbnail included — park the clone offscreen and use it
 * as the drag image with a pointer-accurate offset, then remove it when the
 * drag ends. One helper for every dashboard drag source (folder/project ×
 * card/row); rows are wrapped in a skeleton table (a <tr> outside a table
 * lays out as nothing) with the live column widths pinned onto the clone.
 */

let live: HTMLElement | null = null;

function endItemDrag(): void {
  live?.remove();
  live = null;
}

let wired = false;
const OUR_PAYLOADS = ['application/x-typst-project', 'application/x-typst-folder'];
const isOurDrag = (e: DragEvent): boolean => {
  const types = e.dataTransfer ? e.dataTransfer.types : null;
  return !!types && OUR_PAYLOADS.some((t) => types.includes(t));
};
function ensureCleanup(): void {
  if (wired) return;
  wired = true;
  const end = () => endItemDrag();
  // capture phase: the ghost dies even if a drop handler stops propagation
  document.addEventListener('dragend', end, true);
  document.addEventListener('drop', end, true);
  // A drop that lands on nothing valid is REJECTED — Chromium then plays
  // the snap-back (revert) animation of the drag image, and the native
  // drag session stays open until it finishes, swallowing the next drag
  // attempt for a few hundred ms (the "can't drag again right away"
  // cooldown). Accept drops anywhere while one of OUR drags is in flight
  // (identified by payload type): the session then ends instantly at
  // release, with no return flight. Specific targets (folder cards,
  // breadcrumbs) run their own drop handlers first via bubbling; anywhere
  // else the drop is accepted and canceled — the item simply stays put.
  document.addEventListener('dragover', (e) => {
    if (isOurDrag(e)) e.preventDefault();
  });
  document.addEventListener('drop', (e) => {
    if (isOurDrag(e)) e.preventDefault();
  });
}

export function beginItemDrag(e: ReactDragEvent): void {
  endItemDrag(); // safety: never accumulate ghosts across drags
  ensureCleanup();
  const source = e.currentTarget as HTMLElement;
  const rect = source.getBoundingClientRect();
  const clone = source.cloneNode(true) as HTMLElement;
  clone.classList.add('dash-drag-ghost');
  // A freshly inserted clone otherwise starts the thumbnail's fade-in at
  // opacity zero, exactly when the browser snapshots the drag image.
  clone.querySelectorAll<HTMLElement>('.dash-card-thumb').forEach((thumb) => {
    thumb.style.transition = 'none';
  });
  const thumbnails = source.querySelectorAll<HTMLImageElement>('.dash-card-thumb img, .dash-table-thumb-img');
  clone.querySelectorAll<HTMLImageElement>('.dash-card-thumb img, .dash-table-thumb-img').forEach((image, index) => {
    const original = thumbnails[index];
    if (!original?.complete || !original.naturalWidth || !original.naturalHeight) return;
    const canvas = document.createElement('canvas');
    canvas.width = original.naturalWidth;
    canvas.height = original.naturalHeight;
    canvas.className = image.className;
    canvas.style.cssText = image.style.cssText;
    const context = canvas.getContext('2d');
    if (!context) {
      console.error('Could not render the thumbnail drag preview.');
      return;
    }
    try {
      context.drawImage(original, 0, 0);
      image.replaceWith(canvas);
    } catch (error) {
      console.error('Could not render the thumbnail drag preview:', error);
    }
  });

  let ghost: HTMLElement;
  if (source.tagName === 'TR') {
    const table = document.createElement('table');
    table.className = 'dash-projects dash-table-view dash-drag-ghost-row';
    const tbody = document.createElement('tbody');
    tbody.appendChild(clone);
    table.appendChild(tbody);
    const cells = source.querySelectorAll('td');
    const ghostCells = clone.querySelectorAll('td');
    cells.forEach((c, i) => {
      const g = ghostCells[i] as HTMLElement | undefined;
      if (!g) return;
      const w = `${Math.round(c.getBoundingClientRect().width)}px`;
      g.style.width = w;
      g.style.minWidth = w;
      g.style.maxWidth = w;
    });
    ghost = table;
  } else {
    ghost = clone;
  }
  ghost.style.position = 'fixed';
  ghost.style.left = '0';
  ghost.style.top = '0';
  ghost.style.width = `${Math.round(rect.width)}px`;
  ghost.style.margin = '0';
  ghost.style.zIndex = '-1';
  ghost.style.pointerEvents = 'none';
  document.body.appendChild(ghost);
  live = ghost;
  // Chrome takes the drag-image snapshot synchronously at setDragImage —
  // force a style+layout flush of the freshly-appended clone first, or the
  // snapshot comes out blank and the drag falls back to the browser's
  // default feedback (the text+URL chip for link drags).
  ghost.getBoundingClientRect();
  // keep the pointer on the same spot of the item as when the drag began
  const dx = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
  const dy = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
  e.dataTransfer.setDragImage(ghost, Math.round(dx), Math.round(dy));
}
