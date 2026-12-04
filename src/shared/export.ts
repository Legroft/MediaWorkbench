import { z } from "zod";

export const ExportResolution = { Hd: "720p", FullHd: "1080p", UltraHd: "2160p" } as const;
export const EXPORT_DIMENSIONS = {
  [ExportResolution.Hd]: { width: 1280, height: 720 },
  [ExportResolution.FullHd]: { width: 1920, height: 1080 },
  [ExportResolution.UltraHd]: { width: 3840, height: 2160 },
} as const;

export const ExportQuality = { Compact: "compact", Standard: "standard", High: "high" } as const;
export const EXPORT_CRF = { [ExportQuality.Compact]: 26, [ExportQuality.Standard]: 20, [ExportQuality.High]: 16 } as const;
export const EXPORT_FRAME_RATES = [24, 25, 30, 50, 60] as const;

/** 区间沿用工程的 30 fps 帧编号，出点不参与导出。 */
export const exportOptionsSchema = z.strictObject({
  resolution: z.enum(ExportResolution).default(ExportResolution.Hd),
  frameRate: z.literal(EXPORT_FRAME_RATES).default(30),
  quality: z.enum(ExportQuality).default(ExportQuality.Standard),
  captions: z.boolean().default(true),
  range: z.strictObject({ start: z.int().nonnegative(), end: z.int().positive() })
    .refine(({ start, end }) => start < end, "结束位置必须晚于起始位置").optional(),
});

export type ExportOptions = z.infer<typeof exportOptionsSchema>;
export const DEFAULT_EXPORT_OPTIONS = exportOptionsSchema.parse({});
