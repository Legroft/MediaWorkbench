const SNAP_DISTANCE_PX = 8;

/** 按屏幕距离排列候选位置，让放大或缩小时间线时吸附手感一致。 */
export function snapCandidates(edges: number[], targets: Iterable<number>, shift: number, pixelsPerFrame: number) {
  const candidates: { frame: number; shift: number; distance: number }[] = [];
  for (const frame of targets) {
    for (const edge of edges) {
      const offset = frame - edge;
      const distance = Math.abs(offset - shift) * pixelsPerFrame;
      if (distance <= SNAP_DISTANCE_PX) candidates.push({ frame, shift: offset, distance });
    }
  }
  return candidates.sort((a, b) => a.distance - b.distance);
}
