import type { InferenceSession, Tensor, TypedTensor } from 'onnxruntime-web';
import { groupByLine, isUpright, minAreaBox, type Point, type TextBox } from './geometry';

export interface Pixels {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface TextLine {
  text: string;
  confidence: number;
  box: TextBox;
}

/** Text that belongs together, such as everything on one spine. */
export interface TextGroup {
  text: string;
  lines: TextLine[];
  bounds: { x: number; y: number; width: number; height: number };
}

type MakeTensor = (data: Float32Array, dims: number[]) => TypedTensor<'float32'>;

const PIXEL_THRESHOLD = 0.2;
const BOX_THRESHOLD = 0.45;
const UNCLIP = 1.4;
const LINE_HEIGHT = 48;
const MIN_CONFIDENCE = 0.6;

const run = async (session: InferenceSession, input: Tensor) => {
  const out = await session.run({ [session.inputNames[0]!]: input });
  return out[session.outputNames[0]!] as TypedTensor<'float32'>;
};

export class OcrEngine {
  constructor(
    private detector: InferenceSession,
    private recognizer: InferenceSession,
    private chars: string[],
    private tensor: MakeTensor,
  ) {}

  /** `detail` is the longest side, in pixels, that text is searched for at. */
  async read(image: Pixels, detail: number, onProgress?: (done: number, total: number) => void) {
    const boxes = await this.detect(image, detail);
    const lines: TextLine[] = [];
    // Spines nearly always run the same way on one shelf, so try that way first.
    let down = 0;
    let up = 0;
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i]!;
      let line: { text: string; confidence: number };
      if (isUpright(box)) {
        const downFirst = down >= up;
        line = await this.recognize(image, box, !downFirst);
        let usedDown = downFirst;
        if (down + up < 6 || line.confidence < 0.8) {
          const other = await this.recognize(image, box, downFirst);
          if (other.confidence > line.confidence) {
            line = other;
            usedDown = !downFirst;
          }
        }
        if (line.confidence > 0.8) usedDown ? down++ : up++;
      } else {
        line = await this.recognize(image, box, false);
      }
      if (line.confidence >= MIN_CONFIDENCE && /[\p{L}\p{N}]/u.test(line.text)) lines.push({ ...line, box });
      onProgress?.(i + 1, boxes.length);
    }
    return lines;
  }

  private async detect(image: Pixels, detail: number): Promise<TextBox[]> {
    const scale = Math.min(1, detail / Math.max(image.width, image.height));
    const w = Math.max(32, Math.round((image.width * scale) / 32) * 32);
    const h = Math.max(32, Math.round((image.height * scale) / 32) * 32);
    const sx = image.width / w;
    const sy = image.height / h;
    const input = new Float32Array(3 * w * h);
    const mean = [0.485, 0.456, 0.406];
    const std = [0.229, 0.224, 0.225];
    // Average the source pixels under each target pixel, so small text survives.
    for (let y = 0; y < h; y++) {
      const y0 = Math.floor(y * sy);
      const y1 = Math.max(y0 + 1, Math.min(image.height, Math.floor((y + 1) * sy)));
      for (let x = 0; x < w; x++) {
        const x0 = Math.floor(x * sx);
        const x1 = Math.max(x0 + 1, Math.min(image.width, Math.floor((x + 1) * sx)));
        let r = 0, g = 0, b = 0;
        for (let yy = y0; yy < y1; yy++) {
          for (let xx = x0; xx < x1; xx++) {
            const k = (yy * image.width + xx) * 4;
            r += image.data[k]!;
            g += image.data[k + 1]!;
            b += image.data[k + 2]!;
          }
        }
        const n = (y1 - y0) * (x1 - x0) * 255;
        const at = y * w + x;
        input[at] = (b / n - mean[0]!) / std[0]!;
        input[w * h + at] = (g / n - mean[1]!) / std[1]!;
        input[2 * w * h + at] = (r / n - mean[2]!) / std[2]!;
      }
    }
    const map = (await run(this.detector, this.tensor(input, [1, 3, h, w]))).data;
    return boxesFromMap(map, w, h).map((b) => scaleBox(b, sx, sy));
  }

  private async recognize(image: Pixels, box: TextBox, flip: boolean) {
    const ratio = box.long / box.short;
    const w = Math.max(LINE_HEIGHT, Math.min(1600, Math.round((LINE_HEIGHT * ratio) / 8) * 8));
    const h = LINE_HEIGHT;
    const input = new Float32Array(3 * h * w);
    // The text direction. Upright text reads top to bottom unless flipped.
    let angle = box.angle;
    if (isUpright(box) && angle < 0) angle += Math.PI;
    if (flip) angle += Math.PI;
    const ux = (Math.cos(angle) * box.long) / w;
    const uy = (Math.sin(angle) * box.long) / w;
    const vx = (-Math.sin(angle) * box.short) / h;
    const vy = (Math.cos(angle) * box.short) / h;
    const { data, width, height } = image;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const du = x + 0.5 - w / 2;
        const dv = y + 0.5 - h / 2;
        const px = Math.min(width - 1.001, Math.max(0, box.cx + du * ux + dv * vx));
        const py = Math.min(height - 1.001, Math.max(0, box.cy + du * uy + dv * vy));
        const ix = Math.floor(px);
        const iy = Math.floor(py);
        const fx = px - ix;
        const fy = py - iy;
        const k = (iy * width + ix) * 4;
        const row = width * 4;
        for (let c = 0; c < 3; c++) {
          const top = data[k + c]! * (1 - fx) + data[k + 4 + c]! * fx;
          const bottom = data[k + row + c]! * (1 - fx) + data[k + row + 4 + c]! * fx;
          // The model expects blue, green, red.
          input[(2 - c) * h * w + y * w + x] = (top * (1 - fy) + bottom * fy) / 127.5 - 1;
        }
      }
    }
    const out = await run(this.recognizer, this.tensor(input, [1, 3, h, w]));
    return decode(out.data, out.dims[1]!, out.dims[2]!, this.chars);
  }
}

/** Turns the recognizer's per-step scores into text. Index 0 means "no character". */
export function decode(scores: Float32Array, steps: number, classes: number, chars: string[]) {
  let text = '';
  let total = 0;
  let count = 0;
  let last = 0;
  for (let t = 0; t < steps; t++) {
    let best = 0;
    let value = -Infinity;
    for (let c = 0; c < classes; c++) {
      const s = scores[t * classes + c]!;
      if (s > value) {
        value = s;
        best = c;
      }
    }
    if (best !== 0 && best !== last) {
      text += chars[best - 1] ?? ' ';
      total += value;
      count++;
    }
    last = best;
  }
  return { text: text.trim(), confidence: count ? total / count : 0 };
}

function boxesFromMap(map: Float32Array, w: number, h: number): TextBox[] {
  const seen = new Uint8Array(w * h);
  const stack: number[] = [];
  const boxes: TextBox[] = [];
  for (let start = 0; start < map.length; start++) {
    if (seen[start] || map[start]! < PIXEL_THRESHOLD) continue;
    const edge: Point[] = [];
    let sum = 0;
    let count = 0;
    stack.push(start);
    seen[start] = 1;
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % w;
      const y = (i - x) / w;
      sum += map[i]!;
      count++;
      let border = false;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) {
            border = true;
            continue;
          }
          const j = ny * w + nx;
          if (map[j]! < PIXEL_THRESHOLD) border = true;
          else if (!seen[j]) {
            seen[j] = 1;
            stack.push(j);
          }
        }
      }
      if (border) edge.push([x, y]);
    }
    if (count < 12 || sum / count < BOX_THRESHOLD) continue;
    const box = minAreaBox(edge);
    if (box.short < 3) continue;
    // The model marks a shrunken core of each line, so grow it back.
    const grow = (box.long * box.short * UNCLIP) / (2 * (box.long + box.short));
    box.long += grow * 2;
    box.short += grow * 2;
    boxes.push(box);
  }
  return boxes;
}

const scaleBox = (b: TextBox, sx: number, sy: number): TextBox => ({
  ...b,
  cx: b.cx * sx,
  cy: b.cy * sy,
  long: b.long * ((sx + sy) / 2),
  short: b.short * ((sx + sy) / 2),
});

export function groupLines(lines: TextLine[], image: { width: number; height: number }): TextGroup[] {
  return groupByLine(lines.map((l) => l.box))
    .map((indices) => {
      const members = indices.map((i) => lines[i]!);
      let left = Infinity, top = Infinity, right = 0, bottom = 0;
      for (const { box } of members) {
        const ex = (Math.abs(Math.cos(box.angle)) * box.long + Math.abs(Math.sin(box.angle)) * box.short) / 2;
        const ey = (Math.abs(Math.sin(box.angle)) * box.long + Math.abs(Math.cos(box.angle)) * box.short) / 2;
        left = Math.min(left, box.cx - ex);
        right = Math.max(right, box.cx + ex);
        top = Math.min(top, box.cy - ey);
        bottom = Math.max(bottom, box.cy + ey);
      }
      left = Math.max(0, left);
      top = Math.max(0, top);
      return {
        text: members.map((m) => m.text).join(' '),
        lines: members,
        bounds: {
          x: left,
          y: top,
          width: Math.min(image.width, right) - left,
          height: Math.min(image.height, bottom) - top,
        },
      };
    })
    .sort((a, b) => a.bounds.y + a.bounds.height / 2 - (b.bounds.y + b.bounds.height / 2) || a.bounds.x - b.bounds.x);
}
