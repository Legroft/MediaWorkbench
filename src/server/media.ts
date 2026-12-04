import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, mkdir, mkdtemp, rename, rm, stat, writeFile } from "node:fs/promises";
import { extname, join, relative } from "node:path";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { DEFAULT_EXPORT_OPTIONS, EXPORT_CRF, EXPORT_DIMENSIONS } from "../shared/export";
import type { ExportOptions } from "../shared/export";
import { FPS, MediaKind, OUTPUT_HEIGHT, OUTPUT_WIDTH, sourcePlaybackFrames, TrackKind, TransitionKind, timelineEnd } from "../shared/project";
import type { Asset, Clip, ProjectDocument } from "../shared/project";
import { clipEffects, orderedClips } from "../shared/transitions";
import type { ClipEffect } from "../shared/transitions";
import { CACHE_DIR, RequestError } from "./workspaces";
import type { Workspace } from "./workspaces";

const require = createRequire(import.meta.url);
const execute = promisify(execFile);
const ffmpeg: string = process.env.WORKBENCH_FFMPEG || require("@ffmpeg-installer/ffmpeg").path;
const ffprobe: string = process.env.WORKBENCH_FFPROBE || require("@ffprobe-installer/ffprobe").path;
const IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp"]);
const VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".webm", ".m4v"]);
const AUDIO_EXTENSIONS = new Set([".wav", ".mp3", ".m4a", ".aac", ".flac", ".ogg"]);
const AUDIO_SAMPLE_RATE = 48000;
const seconds = (frames: number) => (frames / FPS).toFixed(6);
const samples = (frames: number) => Math.round(frames * AUDIO_SAMPLE_RATE / FPS);
const previews = new Map<string, Promise<string>>();

interface Probe {
  format: { duration?: string };
  streams: { codec_type: string; width?: number; height?: number; duration?: string }[];
}

function mediaKind(extension: string): MediaKind {
  if (IMAGE_EXTENSIONS.has(extension)) return MediaKind.Image;
  if (VIDEO_EXTENSIONS.has(extension)) return MediaKind.Video;
  if (AUDIO_EXTENSIONS.has(extension)) return MediaKind.Audio;
  throw new RequestError("请选择支持的图片、视频或音频文件");
}

/** 暂存后统一登记素材，任何版本都可通过同一个素材 ID 访问原文件。 */
export async function importMedia(
  workspace: Workspace,
  sources: { path: string; name: string }[],
  associate?: (document: ProjectDocument, assets: Asset[]) => void,
): Promise<Asset[]> {
  const directory = await workspace.mediaDirectory();
  const copied: string[] = [];
  const assets: Asset[] = [];
  try {
    for (const source of sources) {
      const extension = extname(source.name).toLowerCase();
      const kind = mediaKind(extension);
      let probe: Probe;
      try {
        const { stdout } = await execute(ffprobe, [
          "-v", "error", "-show_format", "-show_streams", "-of", "json", source.path,
        ], { windowsHide: true });
        probe = JSON.parse(stdout) as Probe;
      } catch {
        throw new RequestError(`无法读取素材「${source.name}」`);
      }
      const video = probe.streams.find((stream) => stream.codec_type === MediaKind.Video);
      const audio = probe.streams.find((stream) => stream.codec_type === MediaKind.Audio);
      if (!(kind === MediaKind.Audio ? audio : video)) throw new RequestError(`素材「${source.name}」与文件类型不符`);
      const id = randomUUID();
      const destination = join(directory, id + extension);
      const length = Number((kind === MediaKind.Audio ? audio?.duration : video?.duration) ?? probe.format.duration);
      if (kind !== MediaKind.Image && (!Number.isFinite(length) || length <= 0)) {
        throw new RequestError(`无法读取素材「${source.name}」的时长`);
      }
      await copyFile(source.path, destination, constants.COPYFILE_EXCL);
      copied.push(destination);
      assets.push({
        id, name: source.name.slice(0, 200), path: relative(workspace.path, destination).replaceAll("\\", "/"),
        kind, duration: kind === MediaKind.Image ? 0 : Math.max(1, Math.floor(length * FPS + 0.0001)),
        width: video?.width ?? 0, height: video?.height ?? 0,
        hasAudio: Boolean(audio) && kind !== MediaKind.Image,
      });
    }
    await workspace.update((draft) => {
      draft.assets.push(...assets);
      associate?.(draft, assets);
    });
    return assets;
  } catch (error) {
    await Promise.all(copied.map((path) => rm(path, { force: true })));
    throw error;
  }
}

export async function withScratch<T>(callback: (folder: string) => Promise<T>): Promise<T> {
  await mkdir(CACHE_DIR, { recursive: true });
  const folder = await mkdtemp(join(CACHE_DIR, "media-"));
  try {
    return await callback(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** 从源素材生成时间线波形或缩略图，缓存独立于工程文件与版本。 */
export async function mediaPreview(source: string, asset: Asset, waveform: boolean): Promise<string> {
  if (waveform && !asset.hasAudio) throw new RequestError("此素材没有音轨", 404);
  if (asset.kind === MediaKind.Image) return source;
  const showWave = waveform || asset.kind === MediaKind.Audio;
  const info = await stat(source);
  const cacheKey = createHash("sha256").update(JSON.stringify([source, info.size, info.mtimeMs, showWave])).digest("hex");
  const directory = join(CACHE_DIR, "previews");
  const result = join(directory, `${cacheKey}.png`);
  try {
    await stat(result);
    return result;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const pending = previews.get(result);
  if (pending) return pending;
  const build = withScratch(async (folder) => {
    const output = join(folder, "preview.png");
    const filter = showWave
      ? ["-filter_complex", "[0:a:0]aformat=channel_layouts=mono,showwavespic=s=1200x72:colors=0x60CDB9:scale=sqrt,format=rgba[wave]", "-map", "[wave]"]
      : ["-map", "0:v:0", "-vf", "scale=320:180:force_original_aspect_ratio=decrease"];
    await execute(ffmpeg, ["-hide_banner", "-loglevel", "error", "-i", source, ...filter,
      "-frames:v", "1", "-threads", "1", output], { windowsHide: true });
    await mkdir(directory, { recursive: true });
    await rename(output, result);
    return result;
  }).finally(() => previews.delete(result));
  previews.set(result, build);
  return build;
}

/** 使用工程的帧单位生成 FFmpeg 参数，视频轨按顺序叠加，声音混合进同一输出。 */
export async function exportTimeline(workspace: Workspace, options = DEFAULT_EXPORT_OPTIONS): Promise<string> {
  return withScratch((folder) => renderTimeline(workspace, folder, options));
}

async function renderTimeline(workspace: Workspace, folder: string, options: ExportOptions): Promise<string> {
  const { assets, composition: { timeline } } = await workspace.read();
  const total = timelineEnd(timeline);
  if (!total) throw new RequestError("请先添加时间轴片段");
  const { start, end } = options.range ?? { start: 0, end: total };
  if (end > total) throw new RequestError("导出区间超出时间线，请调整结束位置");
  const { width, height } = EXPORT_DIMENSIONS[options.resolution];
  const inRange = (clip: Clip) => clip.start < end && clip.start + clip.duration > start;
  const catalog = new Map(assets.map((asset) => [asset.id, asset]));
  const effects = clipEffects(timeline);
  const clips = timeline.tracks.filter((track) => !track.disabled &&
    (track.kind === TrackKind.Video || track.kind === TrackKind.Audio)).flatMap((track) => orderedClips(
      timeline.clips.filter((clip) => clip.trackId === track.id && inRange(clip)))
    .map((clip) => ({ ...clip, visible: track.kind === TrackKind.Video, muted: track.muted })));
  const filters = [`color=c=black:s=${width}x${height}:r=${FPS}:d=${seconds(end)}[base]`];
  const args = ["-hide_banner", "-loglevel", "error", "-filter_complex_threads", "1"];
  const audioLabels: string[] = [];
  let videoLabel = "base";

  for (const [index, clip] of clips.entries()) {
    const asset = clip.assetId ? catalog.get(clip.assetId) : undefined;
    if (!asset) throw new RequestError("片段素材已丢失");
    const played = sourcePlaybackFrames(clip, asset);
    const transitions = effects.get(clip.id) ?? [];
    args.push("-i", await workspace.mediaPath(asset));
    if (clip.visible) {
      const video = `visual${index}`;
      const layer = `layer${index}`;
      filters.push(renderVisual(index, clip, asset, video, transitions, { width, height }));
      filters.push(`[${videoLabel}][${video}]overlay=eof_action=pass:repeatlast=0:enable='gte(t,${seconds(clip.start - 0.5)})*lt(t,${seconds(clip.start + clip.duration - 0.5)})'[${layer}]`);
      videoLabel = layer;
    }
    if (asset.hasAudio && played && clip.volume > 0 && !clip.muted) {
      const label = `sound${index}`;
      const delay = Math.round(clip.start * 1000 / FPS);
      const fades = [
        clip.fadeIn ? `,afade=t=in:st=0:d=${seconds(clip.fadeIn)}` : "",
        clip.fadeOut ? `,afade=t=out:st=${seconds(clip.duration - clip.fadeOut)}:d=${seconds(clip.fadeOut)}` : "",
      ].join("");
      const gains = transitions.filter(({ kind }) => kind === TransitionKind.Crossfade).map((effect) =>
        transitionExpression(effect, clip, `t*${FPS}`, (progress) => effect.outgoing ? `1-(${progress})` : progress));
      const volume = gains.length ? `volume='${[clip.volume, ...gains].join("*")}':eval=frame` : `volume=${clip.volume}`;
      // 先统一采样率再用样本数裁切，避免按时间戳取整时跨过重叠区的边界。
      filters.push(`[${index}:a]aformat=sample_rates=${AUDIO_SAMPLE_RATE}:channel_layouts=stereo,atrim=start_sample=${samples(clip.sourceStart)}:end_sample=${samples(clip.sourceStart + played)},asetpts=PTS-STARTPTS,${volume}${fades},adelay=${delay}|${delay}[${label}]`);
      audioLabels.push(`[${label}]`);
    }
  }
  if (audioLabels.length) {
    filters.push(`${audioLabels.join("")}amix=inputs=${audioLabels.length}:dropout_transition=0,apad,atrim=start_sample=${samples(start)}:end_sample=${samples(end)},asetpts=PTS-STARTPTS[audio]`);
  }
  const captions = timeline.clips.filter((clip) => clip.assetId === null &&
    inRange(clip) && !timeline.tracks.find((track) => track.id === clip.trackId)?.disabled);
  if (options.captions && captions.length) {
    await writeFile(join(folder, "captions.ass"), makeSubtitles(captions), "utf8");
    filters.push(`[${videoLabel}]ass=captions.ass[captioned]`);
    videoLabel = "captioned";
  }
  // 先合成工程帧。转换帧率时延长最后一帧供采样，再裁回目标帧数。
  const outputFrames = Math.ceil((end - start) * options.frameRate / FPS);
  const resample = options.frameRate === FPS ? "" :
    `,tpad=stop_mode=clone:stop=2,fps=${options.frameRate}:start_time=0:round=up,trim=end_frame=${outputFrames}`;
  filters.push(`[${videoLabel}]trim=start_frame=${start}:end_frame=${end},setpts=PTS-STARTPTS${resample}[output]`);
  await writeFile(join(folder, "render.ffgraph"), filters.join(";"), "utf8");
  args.push("-filter_complex_script", "render.ffgraph", "-map", "[output]");
  if (audioLabels.length) args.push("-map", "[audio]", "-c:a", "aac", "-b:a", "192k");
  const file = `成片-${new Date().toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}.mp4`;
  const directory = await workspace.exportDirectory();
  const output = join(directory, file);
  args.push("-c:v", "libx264", "-preset", "fast", "-crf", String(EXPORT_CRF[options.quality]), "-pix_fmt", "yuv420p",
    "-t", seconds(end - start), "-movflags", "+faststart", "-n", output);
  try {
    await execute(ffmpeg, args, { cwd: folder, windowsHide: true, maxBuffer: 2 * 1024 * 1024 });
  } catch (error) {
    await rm(output, { force: true });
    const detail = (error as { stderr?: string }).stderr?.trim();
    throw new RequestError(detail ? `导出失败：${detail}` : "FFmpeg 导出失败");
  }
  return file;
}

/** 把全局过渡帧换算成当前素材的本地帧，范围外恢复原有图像或音量。 */
function transitionExpression(effect: ClipEffect, clip: Clip, frame: string, evaluate: (progress: string) => string) {
  const start = effect.start - clip.start;
  const end = effect.end - clip.start;
  const progress = `clip(((${frame})-${start})/${end - start},0,1)`;
  return `if(gte(${frame},${effect.overlapStart - clip.start})*lt(${frame},${effect.overlapEnd - clip.start}),${evaluate(progress)},1)`;
}

function renderVisual(index: number, clip: Clip, asset: Asset, label: string, effects: ClipEffect[], dimensions: { width: number; height: number }): string {
  const { width, height } = dimensions;
  const cover = `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1`;
  const played = sourcePlaybackFrames(clip, asset);
  const slice = asset.kind === MediaKind.Image
    ? `${cover},loop=loop=-1:size=1:start=0`
    : played < clip.duration ? `${renderExtendedVideo(clip, asset, played)},${cover}` :
      `trim=start=${seconds(clip.sourceStart)}:duration=${seconds(clip.duration)},setpts=PTS-STARTPTS,fps=${FPS},${cover}`;
  const fades = [
    clip.fadeIn ? `,fade=t=in:s=0:n=${clip.fadeIn}:alpha=1` : "",
    clip.fadeOut ? `,fade=t=out:s=${clip.duration - clip.fadeOut}:n=${clip.fadeOut}:alpha=1` : "",
  ].join("");
  const masks = effects.map((effect) => transitionExpression(effect, clip, "N", (progress) => {
    if (effect.kind === TransitionKind.Cut) return `gte(N,${effect.start - clip.start})`;
    if (effect.kind === TransitionKind.WipeLeft) return `gte(X,W*(1-${progress}))`;
    if (effect.kind === TransitionKind.WipeRight) return `lt(X,W*${progress})`;
    return progress;
  }));
  const alpha = fades || masks.length ? ",format=yuva420p" : "";
  const effectEnd = Math.max(clip.start, ...effects.map(({ end }) => end));
  // 入场片段在过渡前保持遮罩，过渡结束后直接透出原图。
  const mask = masks.length ? `,geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='alpha(X,Y)*${masks.join("*")}':enable='lt(t,${seconds(effectEnd - clip.start - 0.5)})'` : "";
  return `[${index}:v]${slice},settb=1/${FPS},setpts=N,trim=end_frame=${clip.duration}${alpha}${fades}${mask},setpts=PTS+${clip.start}[${label}]`;
}

/** 在实际视频流结束后取克隆帧，非 30 fps 的素材也会定格在真正的末帧。 */
function renderExtendedVideo(clip: Clip, asset: Asset, played: number): string {
  const firstHold = asset.duration + 1;
  const start = played ? clip.sourceStart : firstHold;
  const end = firstHold + clip.duration - played;
  // 向下取整的素材时长可能落在原生末帧之前，因此跳过边界帧，用下一帧开始定格。
  const boundary = played ? `,select='not(eq(n,${played}))'` : "";
  return `setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop=-1,fps=${FPS}:start_time=0,trim=start_frame=${start}:end_frame=${end}${boundary},setpts=PTS-STARTPTS`;
}

function subtitleTime(frame: number): string {
  const centis = Math.round(frame * 100 / FPS);
  const twoDigits = (part: number) => String(part).padStart(2, "0");
  return `${Math.floor(centis / 360000)}:${twoDigits(Math.floor(centis / 6000) % 60)}:${twoDigits(Math.floor(centis / 100) % 60)}.${twoDigits(centis % 100)}`;
}

function makeSubtitles(clips: Clip[]): string {
  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${OUTPUT_WIDTH}
PlayResY: ${OUTPUT_HEIGHT}
WrapStyle: 0

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Microsoft YaHei,44,&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,2,1,2,48,48,40,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text`;
  const rows = clips.map((clip) => {
    const milliseconds = (frames: number) => Math.round(frames * 1000 / FPS);
    const fade = `{\\fad(${milliseconds(clip.fadeIn)},${milliseconds(clip.fadeOut)})}`;
    const caption = clip.caption.replaceAll("\\", "\\\\").replaceAll("{", "\\{").replaceAll("}", "\\}").replace(/\r?\n/g, "\\N");
    return `Dialogue: 0,${subtitleTime(clip.start)},${subtitleTime(clip.start + clip.duration)},Default,,0,0,0,,${fade}${caption}`;
  });
  return [header, ...rows, ""].join("\n");
}
