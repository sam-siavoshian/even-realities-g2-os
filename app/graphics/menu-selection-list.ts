import type { MenuHighlightAnimation } from '../ui/menu-highlight-motion';
import { DrawExpression as E } from './draw-expression';
import { DrawOp, type DisplayList, type ListCall, type ListImage } from './display-list';
import type { GrayImage } from './image';

/** A row's glyph and icon draws: their wire form (glyph-wire's encodeReplayDraws) and the image they were recorded in. */
export type RowReplay = { records: Uint8Array; count: number; source: GrayImage };

/**
 * Menu policy and easing live in TypeScript; the bridge carries only generic calls/expressions.
 *
 * With `replay`, the glasses draw the row from the glyphs they already hold instead of an
 * uploaded image, over a black box that hides the unselected row the menu keeps underneath.
 * Moving the selection then changes none of the menu's own pixels.
 */
export function menuSelectionList(image: ListImage, background: number, border: number, radius: number,
    animation?: MenuHighlightAnimation, replay?: RowReplay): DisplayList {
  const coordinate = (delta: number) => {
    if (!animation || !delta) return 0;
    const progress = E.progress(animation.durationMs).ease();
    return progress.lerp(E.i32(delta).toFloat(), E.f32(0)).toInt();
  };
  const q = (n: number) => Math.min(15, (n + 8) >> 4);
  const highlight: ListCall = { op: DrawOp.ROUNDED_RECT, x: coordinate(animation?.dx ?? 0), y: coordinate(animation?.dy ?? 0),
    width: image.width, height: image.height, radius, background: q(background), border: q(border) };
  if (!replay) {
    return { resources: [image], timeline: animation,
      calls: [highlight, { op: DrawOp.IMAGE, resource: 0, x: 0, y: 0, transparent: true }] };
  }
  const clip = { x: 0, y: 0, width: image.width, height: image.height };
  return { resources: [], timeline: animation,
    // The highlight goes last: its fill only brightens, so it also covers the glyph edges too faint
    // for the text's brightness, which replay as black where the uploaded image left them out.
    calls: [{ op: DrawOp.CLEAR, color: 0, clip }, { op: DrawOp.DRAWS, x: 0, y: 0, ...replay, image, clip }, highlight] };
}
