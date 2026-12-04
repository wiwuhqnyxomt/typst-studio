import {
  type EditorView,
  ViewPlugin,
  type ViewUpdate,
  type Tooltip,
  type TooltipView,
  showTooltip,
} from '@codemirror/view';
import { StateEffect, StateField, MapMode, type Extension } from '@codemirror/state';

export interface InteractiveTooltipSpec {
  pos: number;
  end?: number;
  above?: boolean;
  hideOnChange?: boolean;
  create: (view: EditorView) => TooltipView;
}

export type InteractiveHoverSource = (
  view: EditorView,
  pos: number,
  side: number
) => Promise<InteractiveTooltipSpec | null> | InteractiveTooltipSpec | null;

export interface InteractiveHoverOptions {
  hoverTime?: number; // Milliseconds pointer must stay still before opening (default: 300)
  graceTime?: number; // Milliseconds before closing when cursor leaves (default: 650)
}

const setInteractiveTooltip = StateEffect.define<Tooltip | null>();

export const interactiveTooltipField = StateField.define<Tooltip | null>({
  create() {
    return null;
  },
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setInteractiveTooltip)) {
        return effect.value;
      }
    }
    if (value && tr.docChanged) {
      const newPos = tr.changes.mapPos(value.pos, -1, MapMode.TrackDel);
      if (newPos == null) return null;
      const newEnd = value.end != null ? tr.changes.mapPos(value.end) : undefined;
      return { ...value, pos: newPos, end: newEnd };
    }
    return value;
  },
  provide: (f) => showTooltip.from(f),
});

class InteractiveHoverPlugin {
  private hoverTimer: any = null;
  private graceTimer: any = null;
  private currentTooltip: (InteractiveTooltipSpec & { hideOnChange?: boolean }) | null = null;
  private currentRange: { from: number; to: number } | null = null;
  private tooltipDom: HTMLElement | null = null;
  private isMouseInsideTooltip = false;
  private lastMousePos = { x: 0, y: 0 };
  private activeRequestId = 0;

  private readonly hoverTime: number;
  private readonly graceTime: number;

  constructor(
    private readonly view: EditorView,
    private readonly source: InteractiveHoverSource,
    options: InteractiveHoverOptions = {}
  ) {
    this.hoverTime = options.hoverTime ?? 300;
    this.graceTime = options.graceTime ?? 650;

    this.onMouseMove = this.onMouseMove.bind(this);
    this.onMouseLeave = this.onMouseLeave.bind(this);
    this.onScroll = this.onScroll.bind(this);
    this.onKeyDown = this.onKeyDown.bind(this);

    view.dom.addEventListener('mousemove', this.onMouseMove);
    view.dom.addEventListener('mouseleave', this.onMouseLeave);
    view.scrollDOM.addEventListener('scroll', this.onScroll);
    window.addEventListener('keydown', this.onKeyDown);
  }

  private isOverActiveRange(x: number, y: number): boolean {
    if (!this.currentRange) return false;
    const { from, to } = this.currentRange;

    const pos = this.view.posAtCoords({ x, y });
    if (pos !== null && pos >= from && pos <= to) {
      return true;
    }

    // Also check bounding box of the range with a generous 10px breathing room
    try {
      const startCoords = this.view.coordsAtPos(from);
      const endCoords = this.view.coordsAtPos(to);
      if (startCoords && endCoords) {
        const left = Math.min(startCoords.left, endCoords.left) - 4;
        const right = Math.max(startCoords.right, endCoords.right) + 4;
        const top = Math.min(startCoords.top, endCoords.top) - 4;
        const bottom = Math.max(startCoords.bottom, endCoords.bottom) + 4;
        if (x >= left && x <= right && y >= top && y <= bottom) {
          return true;
        }
      }
    } catch {
      // Ignore coordinate lookup errors during rapid scroll/edits
    }

    return false;
  }

  private isNearTooltip(x: number, y: number): boolean {
    if (!this.tooltipDom) return false;
    const rect = this.tooltipDom.getBoundingClientRect();
    const margin = 6;
    return (
      x >= rect.left - margin &&
      x <= rect.right + margin &&
      y >= rect.top - margin &&
      y <= rect.bottom + margin
    );
  }

  private onMouseMove(e: MouseEvent) {
    this.lastMousePos = { x: e.clientX, y: e.clientY };

    // If mouse is inside the tooltip DOM, the user is actively reading or clicking links
    if (this.isMouseInsideTooltip) {
      if (this.graceTimer) {
        clearTimeout(this.graceTimer);
        this.graceTimer = null;
      }
      return;
    }

    // Check if mouse is over active range or near the tooltip card
    const overRange = this.isOverActiveRange(e.clientX, e.clientY);
    const nearTooltip = this.isNearTooltip(e.clientX, e.clientY);

    if (this.currentTooltip) {
      if (overRange || nearTooltip) {
        // User is hovering the word or moving towards the tooltip
        if (this.graceTimer) {
          clearTimeout(this.graceTimer);
          this.graceTimer = null;
        }
      } else {
        // Cursor moved away: start grace timer instead of closing immediately
        if (!this.graceTimer) {
          this.graceTimer = setTimeout(() => {
            if (!this.isMouseInsideTooltip && !this.isOverActiveRange(this.lastMousePos.x, this.lastMousePos.y)) {
              this.closeTooltip();
            }
            this.graceTimer = null;
          }, this.graceTime);
        }
      }
    }

    // If not hovering the current active range, schedule a hover check for a new target
    if (!overRange) {
      clearTimeout(this.hoverTimer);
      this.hoverTimer = setTimeout(() => {
        this.checkHoverAtCoords(this.lastMousePos.x, this.lastMousePos.y);
      }, this.hoverTime);
    }
  }

  private async checkHoverAtCoords(x: number, y: number) {
    // If the mouse is currently inside or near the active tooltip, don't interrupt
    if (this.isMouseInsideTooltip || this.isNearTooltip(x, y)) {
      return;
    }

    const pos = this.view.posAtCoords({ x, y });
    if (pos == null) return;

    // Check side
    let side = 1;
    const coords = this.view.coordsAtPos(pos);
    if (coords && x < coords.left) {
      side = -1;
    }

    const requestId = ++this.activeRequestId;
    try {
      const spec = await this.source(this.view, pos, side);
      if (this.activeRequestId !== requestId) return;

      if (!spec) {
        return;
      }

      this.openTooltip(spec);
    } catch {
      // Ignored
    }
  }

  private openTooltip(spec: InteractiveTooltipSpec) {
    // Clear any pending grace close
    if (this.graceTimer) {
      clearTimeout(this.graceTimer);
      this.graceTimer = null;
    }

    const originalCreate = spec.create;
    const wrappedCreate = (v: EditorView): TooltipView => {
      const res = originalCreate(v);
      const dom = res.dom;
      this.tooltipDom = dom;

      // Keep open when cursor enters tooltip DOM
      dom.addEventListener('mouseenter', () => {
        this.isMouseInsideTooltip = true;
        if (this.graceTimer) {
          clearTimeout(this.graceTimer);
          this.graceTimer = null;
        }
      });

      // Start grace period only when cursor actually leaves tooltip DOM
      dom.addEventListener('mouseleave', (e: MouseEvent) => {
        this.isMouseInsideTooltip = false;
        // If moving back to the word in the editor, keep it open
        if (this.isOverActiveRange(e.clientX, e.clientY)) {
          return;
        }
        if (!this.graceTimer) {
          this.graceTimer = setTimeout(() => {
            if (!this.isMouseInsideTooltip && !this.isOverActiveRange(this.lastMousePos.x, this.lastMousePos.y)) {
              this.closeTooltip();
            }
            this.graceTimer = null;
          }, this.graceTime);
        }
      });

      return res;
    };

    const from = spec.pos;
    const to = spec.end ?? spec.pos;
    this.currentRange = { from, to };
    this.currentTooltip = spec;

    const tooltipPayload: Tooltip = {
      pos: spec.pos,
      end: spec.end,
      above: spec.above,
      create: wrappedCreate,
    };

    this.view.dispatch({
      effects: setInteractiveTooltip.of(tooltipPayload),
    });
  }

  private closeTooltip() {
    if (this.graceTimer) {
      clearTimeout(this.graceTimer);
      this.graceTimer = null;
    }
    this.isMouseInsideTooltip = false;
    this.currentTooltip = null;
    this.currentRange = null;
    this.tooltipDom = null;

    this.view.dispatch({
      effects: setInteractiveTooltip.of(null),
    });
  }

  private onMouseLeave(e: MouseEvent) {
    clearTimeout(this.hoverTimer);
    // If moving to the tooltip DOM itself, don't close
    if (this.tooltipDom?.contains(e.relatedTarget as Node)) {
      this.isMouseInsideTooltip = true;
      return;
    }
    if (this.currentTooltip && !this.isMouseInsideTooltip) {
      if (!this.graceTimer) {
        this.graceTimer = setTimeout(() => {
          this.closeTooltip();
        }, this.graceTime);
      }
    }
  }

  private onScroll() {
    if (!this.isMouseInsideTooltip) {
      this.closeTooltip();
    }
  }

  private onKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      this.closeTooltip();
    }
  }

  update(update: ViewUpdate) {
    if (update.docChanged && this.currentTooltip?.hideOnChange) {
      queueMicrotask(() => this.closeTooltip());
    }
  }

  destroy() {
    clearTimeout(this.hoverTimer);
    if (this.graceTimer) clearTimeout(this.graceTimer);
    this.view.dom.removeEventListener('mousemove', this.onMouseMove);
    this.view.dom.removeEventListener('mouseleave', this.onMouseLeave);
    this.view.scrollDOM.removeEventListener('scroll', this.onScroll);
    window.removeEventListener('keydown', this.onKeyDown);
  }
}

/**
 * Creates an interactive hover tooltip extension with a generous grace period
 * and seamless hover bridge, so users can comfortably move their cursor onto the
 * tooltip card to click links or buttons without it disappearing.
 */
export function interactiveHoverTooltip(
  source: InteractiveHoverSource,
  options: InteractiveHoverOptions = {}
): Extension {
  return [
    interactiveTooltipField,
    ViewPlugin.define((view) => new InteractiveHoverPlugin(view, source, options)),
  ];
}
