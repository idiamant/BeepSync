import { VideoSample, VideoSampleSink, type InputVideoTrack } from 'mediabunny';

const DOLBY_VISION_FOURCCS = [
  [0x64, 0x76, 0x63, 0x43], // 'dvcC' (Dolby Vision Configuration Box, profiles 0-7)
  [0x64, 0x76, 0x76, 0x43], // 'dvvC' (Dolby Vision Configuration Box, profiles > 7 e.g. 8.1 / 8.4 Insta360 & iPhone)
  [0x64, 0x76, 0x77, 0x43], // 'dvwC'
  [0x64, 0x76, 0x68, 0x31], // 'dvh1'
  [0x64, 0x76, 0x68, 0x65], // 'dvhe'
] as const;

/**
 * Scans an MP4/MOV byte slice (e.g. moov header/footer) for valid ISO-BMFF Dolby Vision boxes
 * (`dvcC`, `dvvC`, `dvwC`, `dvh1`, `dvhe`), validating the preceding 32-bit big-endian box size
 * so random compressed payload bytes don't trigger false positives.
 */
export function detectDolbyVisionInBytes(bytes: Uint8Array): boolean {
  const end = bytes.length - 4;
  for (let i = 4; i <= end; i++) {
    const b0 = bytes[i];
    if (b0 !== 0x64) continue; // 'd'
    if (bytes[i + 1] !== 0x76) continue; // 'v'

    const b2 = bytes[i + 2];
    const b3 = bytes[i + 3];
    let matched = false;
    for (const sig of DOLBY_VISION_FOURCCS) {
      if (b2 === sig[2] && b3 === sig[3]) {
        matched = true;
        break;
      }
    }
    if (!matched) continue;

    // Validate plausible ISO-BMFF box length in [12 .. 65536] right before the 4-char type
    const boxSize =
      ((bytes[i - 4] << 24) | (bytes[i - 3] << 16) | (bytes[i - 2] << 8) | bytes[i - 1]) >>> 0;
    if (boxSize >= 12 && boxSize <= 65536) {
      return true;
    }
  }
  return false;
}

/**
 * Checks the head and tail of a media File (where MP4/MOV `moov`/`stsd` metadata resides)
 * for Dolby Vision configuration boxes (`dvvC` / `dvcC`).
 */
export async function detectDolbyVisionInFile(file: File): Promise<boolean> {
  const chunkSize = 2 * 1024 * 1024; // 2 MB head + 2 MB tail
  try {
    const headBuf = await file.slice(0, Math.min(file.size, chunkSize)).arrayBuffer();
    if (detectDolbyVisionInBytes(new Uint8Array(headBuf))) {
      return true;
    }
    if (file.size > chunkSize) {
      const tailStart = Math.max(0, file.size - chunkSize);
      const tailBuf = await file.slice(tailStart, file.size).arrayBuffer();
      if (detectDolbyVisionInBytes(new Uint8Array(tailBuf))) {
        return true;
      }
    }
  } catch {
    // Ignore slice read failures
  }
  return false;
}

/**
 * Pure TypeScript reference implementation of our ITU-R BT.2100 / BT.2408 HLG & PQ -> SDR
 * tone-mapping curve (mirrors FRAGMENT_SHADER_SRC for unit verification).
 */
export function toneMapHdrPixelToSrgb(
  rPrime: number,
  gPrime: number,
  bPrime: number,
  transfer: 'hlg' | 'pq',
  bt2020Primaries = true,
): [number, number, number] {
  const hlgInv = (e: number) => {
    const a = 0.17883277;
    const b = 0.28466892;
    const c = 0.55991073;
    return e <= 0.5 ? (e * e) / 3.0 : (Math.exp((e - c) / a) + b) / 12.0;
  };
  const pqInv = (n: number) => {
    const m1 = 0.1593017578125;
    const m2 = 78.84375;
    const c1 = 0.8359375;
    const c2 = 18.8515625;
    const c3 = 18.6875;
    const np = Math.pow(Math.max(0, n), 1 / m2);
    const num = Math.max(np - c1, 0);
    const den = Math.max(1e-6, c2 - c3 * np);
    return Math.pow(num / den, 1 / m1);
  };
  const linToSrgb = (c: number) => {
    const v = Math.max(0, Math.min(1, c));
    return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
  };

  let lr = 0;
  let lg = 0;
  let lb = 0;
  let maxWhite = 4.926;

  if (transfer === 'pq') {
    lr = pqInv(rPrime) / 0.0203;
    lg = pqInv(gPrime) / 0.0203;
    lb = pqInv(bPrime) / 0.0203;
    maxWhite = 12.0;
  } else {
    const er = hlgInv(rPrime);
    const eg = hlgInv(gPrime);
    const eb = hlgInv(bPrime);
    const ys = Math.max(1e-6, 0.2627 * er + 0.678 * eg + 0.0593 * eb);
    const ootf = Math.pow(ys, 0.2);
    lr = (er * ootf) / 0.203;
    lg = (eg * ootf) / 0.203;
    lb = (eb * ootf) / 0.203;
    maxWhite = 4.926;
  }

  lr *= 1.15;
  lg *= 1.15;
  lb *= 1.15;

  const yIn = Math.max(
    1e-6,
    bt2020Primaries
      ? 0.2627 * lr + 0.678 * lg + 0.0593 * lb
      : 0.2126 * lr + 0.7152 * lg + 0.0722 * lb,
  );
  const w2 = maxWhite * maxWhite;
  const yOut = (yIn * (1 + yIn / w2)) / (1 + yIn);
  const scale = yOut / yIn;

  let tr = lr * scale;
  let tg = lg * scale;
  let tb = lb * scale;

  const t = Math.max(0, Math.min(1, (yIn - 0.85) / (3.5 - 0.85)));
  const hf = t * t * (3 - 2 * t) * 0.35;
  tr = tr * (1 - hf) + yOut * hf;
  tg = tg * (1 - hf) + yOut * hf;
  tb = tb * (1 - hf) + yOut * hf;

  let sr = tr;
  let sg = tg;
  let sb = tb;
  if (bt2020Primaries) {
    sr = 1.660491 * tr - 0.587641 * tg - 0.072849 * tb;
    sg = -0.12455 * tr + 1.1329 * tg - 0.008349 * tb;
    sb = -0.018151 * tr - 0.100579 * tg + 1.11873 * tb;
  }

  return [linToSrgb(sr), linToSrgb(sg), linToSrgb(sb)];
}

const VERTEX_SHADER_SRC = `#version 300 es
precision highp float;
out vec2 v_uv;

void main() {
  vec2 pos = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  v_uv = vec2(pos.x, 1.0 - pos.y);
  gl_Position = vec4(pos * 2.0 - 1.0, 0.0, 1.0);
}
`;

/**
 * ITU-R BT.2100 / BT.2408 HDR & Dolby Vision (HLG Profile 8.4 / PQ Profile 8.1) -> SDR (BT.709 / sRGB)
 * tone-mapping and wide-gamut compression shader.
 *
 * u_mode:
 *   1 = Unclipped HLG code values [0..1] (re-tagged YUV plane upload)
 *   2 = Unclipped PQ code values [0..1] (re-tagged YUV plane upload)
 *   3 = Opaque GPU VideoFrame uploaded into RGBA16F HALF_FLOAT texture (extended-range linear/sRGB)
 *   4 = Opaque GPU VideoFrame RGBA8 fallback (when a mobile driver disallows RGBA16F VideoFrame upload)
 */
const FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;

uniform sampler2D u_tex;
uniform int u_mode;
uniform int u_primaries; // 1 = BT.2020, 0 = BT.709/already-converted

in vec2 v_uv;
out vec4 outColor;

vec3 srgbToLinearExtended(vec3 c) {
  vec3 absC = max(c, vec3(0.0));
  vec3 lo = absC / 12.92;
  vec3 hi = pow((absC + 0.055) / 1.055, vec3(2.4));
  return mix(lo, hi, step(vec3(0.04045), absC));
}

vec3 linearToSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}

vec3 linearToBt709Code(vec3 L) {
  L = clamp(L, 0.0, 1.0);
  vec3 lo = 4.5 * L;
  vec3 hi = 1.099 * pow(L, vec3(0.45)) - 0.099;
  return mix(lo, hi, step(vec3(0.018), L));
}

vec3 hlgInverseOetf(vec3 ePrime) {
  const float a = 0.17883277;
  const float b = 0.28466892;
  const float c = 0.55991073;
  vec3 lo = (ePrime * ePrime) / 3.0;
  vec3 hi = (exp((ePrime - c) / a) + b) / 12.0;
  return mix(lo, hi, step(vec3(0.5), ePrime));
}

vec3 pqEotf(vec3 N) {
  const float m1 = 0.1593017578125;
  const float m2 = 78.84375;
  const float c1 = 0.8359375;
  const float c2 = 18.8515625;
  const float c3 = 18.6875;
  vec3 Np = pow(max(N, vec3(0.0)), vec3(1.0 / m2));
  vec3 num = max(Np - c1, vec3(0.0));
  vec3 den = c2 - c3 * Np;
  return pow(num / max(den, vec3(1e-6)), vec3(1.0 / m1));
}

const mat3 BT2020_TO_BT709 = mat3(
   1.660491, -0.124550, -0.018151,
  -0.587641,  1.132900, -0.100579,
  -0.072849, -0.008349,  1.118730
);

void main() {
  vec3 sampled = texture(u_tex, v_uv).rgb;

  if (u_mode == 4) {
    // RGBA8 fallback: pull down the ~2.25x linear over-exposure curve applied by 80-nit SDR conversion
    vec3 lin = srgbToLinearExtended(sampled) / 2.15;
    outColor = vec4(linearToSrgb(lin), 1.0);
    return;
  }

  vec3 linearHdr;
  float maxWhite = 4.926;
  int applyBt2020Matrix = u_primaries;

  if (u_mode == 3) {
    // Opaque GPU VideoFrame uploaded into RGBA16F: browser converted BT.2020 -> sRGB primaries
    // and expanded HDR luminance relative to 80-100 nit SDR white (~2.25x brighter than 203-nit reference white).
    linearHdr = srgbToLinearExtended(sampled) / 2.25;
    maxWhite = 5.5;
    applyBt2020Matrix = 0;
  } else if (u_mode == 2) {
    vec3 ePrime = linearToBt709Code(srgbToLinearExtended(sampled));
    linearHdr = pqEotf(ePrime) / 0.0203;
    maxWhite = 12.0;
  } else {
    vec3 ePrime = linearToBt709Code(srgbToLinearExtended(sampled));
    vec3 sceneE = hlgInverseOetf(ePrime);
    float ys = max(1e-6, dot(sceneE, vec3(0.2627, 0.6780, 0.0593)));
    vec3 displayFd = sceneE * pow(ys, 0.2);
    linearHdr = displayFd / 0.203;
    maxWhite = 4.926;
  }

  vec3 lumaWeights = (applyBt2020Matrix == 1)
    ? vec3(0.2627, 0.6780, 0.0593)
    : vec3(0.2126, 0.7152, 0.0722);

  linearHdr *= 1.15;
  float yIn = max(1e-6, dot(linearHdr, lumaWeights));
  float w2 = maxWhite * maxWhite;
  float yTonemapped = (yIn * (1.0 + yIn / w2)) / (1.0 + yIn);

  vec3 rgbTonemapped = linearHdr * (yTonemapped / yIn);

  float highlightFactor = smoothstep(0.85, 3.5, yIn) * 0.35;
  rgbTonemapped = mix(rgbTonemapped, vec3(yTonemapped), highlightFactor);

  vec3 linearSdr = (applyBt2020Matrix == 1) ? (BT2020_TO_BT709 * rgbTonemapped) : rgbTonemapped;
  linearSdr = clamp(linearSdr, 0.0, 1.0);

  outColor = vec4(linearToSrgb(linearSdr), 1.0);
}
`;

function createCanvas2DOrOffscreen(
  width: number,
  height: number,
): HTMLCanvasElement | OffscreenCanvas {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(width, height);
  }
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  return c;
}

class WebGlHdrToneMapper {
  private readonly glCanvas: HTMLCanvasElement | OffscreenCanvas;
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly texture: WebGLTexture;
  private readonly uMode: WebGLUniformLocation | null;
  private readonly uPrimaries: WebGLUniformLocation | null;

  private readonly outCanvas: HTMLCanvasElement | OffscreenCanvas;
  private readonly outCtx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  private copyBuffer: Uint8Array<ArrayBuffer> | null = null;
  private halfFloatBroken = false;
  private verifiedHalfFloat = false;

  constructor(outWidth: number, outHeight: number) {
    this.glCanvas = createCanvas2DOrOffscreen(outWidth, outHeight);
    const gl = this.glCanvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
    }) as WebGL2RenderingContext | null;

    if (!gl) {
      throw new Error('WebGL2 unavailable for HDR tone-mapping.');
    }
    this.gl = gl;

    // Request float extensions when available for broad mobile GPU support
    gl.getExtension('EXT_color_buffer_half_float');
    gl.getExtension('EXT_color_buffer_float');
    gl.getExtension('OES_texture_half_float_linear');

    const vs = this.compileShader(gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
    const fs = this.compileShader(gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
    const prog = gl.createProgram()!;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(prog) || 'HDR shader link failed.');
    }
    this.program = prog;
    this.uMode = gl.getUniformLocation(prog, 'u_mode');
    this.uPrimaries = gl.getUniformLocation(prog, 'u_primaries');

    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.texture = tex;

    this.outCanvas = createCanvas2DOrOffscreen(outWidth, outHeight);
    this.outCtx = this.outCanvas.getContext('2d', { alpha: false }) as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D;
    this.outCtx.imageSmoothingEnabled = true;
    this.outCtx.imageSmoothingQuality = 'high';
  }

  private compileShader(type: number, source: string): WebGLShader {
    const s = this.gl.createShader(type)!;
    this.gl.shaderSource(s, source);
    this.gl.compileShader(s);
    if (!this.gl.getShaderParameter(s, this.gl.COMPILE_STATUS)) {
      throw new Error(this.gl.getShaderInfoLog(s) || 'Shader compile error');
    }
    return s;
  }

  public async renderSample(
    sample: VideoSample,
    fallbackTransfer: string | null | undefined,
    fallbackPrimaries: string | null | undefined,
    fit: 'contain' | 'fill' = 'contain',
  ): Promise<HTMLCanvasElement | OffscreenCanvas> {
    const rawFrame = sample.toVideoFrame();
    const cs = rawFrame.colorSpace;
    const transfer =
      (cs?.transfer as string | null | undefined) ??
      (sample.colorSpace.transfer as string | null | undefined) ??
      fallbackTransfer ??
      'hlg';
    const primaries =
      (cs?.primaries as string | null | undefined) ??
      (sample.colorSpace.primaries as string | null | undefined) ??
      fallbackPrimaries ??
      'bt2020';

    let retaggedFrame: VideoFrame | null = null;

    if (rawFrame.format !== null) {
      try {
        const needed = rawFrame.allocationSize();
        if (!this.copyBuffer || this.copyBuffer.byteLength < needed) {
          this.copyBuffer = new Uint8Array(new ArrayBuffer(needed));
        }
        const dstSlice = this.copyBuffer.subarray(0, needed);
        const layout = await rawFrame.copyTo(dstSlice);
        const rawMatrix =
          (cs?.matrix as string | null | undefined) ??
          (sample.colorSpace.matrix as string | null | undefined) ??
          'bt2020-ncl';

        retaggedFrame = new VideoFrame(dstSlice, {
          format: rawFrame.format,
          codedWidth: rawFrame.codedWidth,
          codedHeight: rawFrame.codedHeight,
          visibleRect: rawFrame.visibleRect ?? undefined,
          displayWidth: rawFrame.displayWidth,
          displayHeight: rawFrame.displayHeight,
          timestamp: rawFrame.timestamp,
          layout,
          colorSpace: {
            primaries: 'bt709',
            transfer: 'bt709',
            matrix: rawMatrix as VideoMatrixCoefficients,
            fullRange: cs?.fullRange ?? sample.colorSpace.fullRange ?? false,
          },
        });
      } catch {
        retaggedFrame = null;
      }
    }

    try {
      const gl = this.gl;
      const uploadTarget = retaggedFrame ?? rawFrame;
      const srcW = Math.max(2, uploadTarget.displayWidth || sample.squarePixelWidth);
      const srcH = Math.max(2, uploadTarget.displayHeight || sample.squarePixelHeight);

      // Shade directly at target output scale (e.g. 1080p or PiP width) rather than allocating
      // full 4K (3840x2160) WebGL2 framebuffers, saving >75-95% of mobile GPU unified memory.
      const maxTargetEdge = Math.max(64, Math.max(this.outCanvas.width, this.outCanvas.height));
      const shadeScale = Math.min(1, maxTargetEdge / Math.max(srcW, srcH));
      const shadeW = Math.max(2, Math.round(srcW * shadeScale));
      const shadeH = Math.max(2, Math.round(srcH * shadeScale));

      if (this.glCanvas.width !== shadeW || this.glCanvas.height !== shadeH) {
        this.glCanvas.width = shadeW;
        this.glCanvas.height = shadeH;
      }

      gl.viewport(0, 0, shadeW, shadeH);
      gl.useProgram(this.program);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL);
      gl.uniform1i(this.uPrimaries, primaries === 'bt2020' ? 1 : 0);

      if (retaggedFrame) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, retaggedFrame);
        gl.uniform1i(this.uMode, transfer === 'pq' ? 2 : 1);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      } else {
        // Opaque hardware CVPixelBuffer path (iPhone / macOS VideoToolbox):
        // Try RGBA16F HALF_FLOAT first; verify on frame 0 that Safari didn't emit a GL error or zeroed texture.
        let usedHalfFloat = false;
        if (!this.halfFloatBroken) {
          while (gl.getError() !== gl.NO_ERROR) {
            // Clear prior errors
          }
          try {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, rawFrame);
            if (gl.getError() === gl.NO_ERROR) {
              gl.uniform1i(this.uMode, 3);
              gl.drawArrays(gl.TRIANGLES, 0, 3);
              usedHalfFloat = true;

              if (!this.verifiedHalfFloat) {
                this.verifiedHalfFloat = true;
                const probe = new Uint8Array(4 * 4 * 4);
                gl.readPixels(
                  Math.max(0, (shadeW >> 1) - 2),
                  Math.max(0, (shadeH >> 1) - 2),
                  4,
                  4,
                  gl.RGBA,
                  gl.UNSIGNED_BYTE,
                  probe,
                );
                let nonZero = false;
                for (let p = 0; p < probe.length; p += 4) {
                  if (probe[p] > 0 || probe[p + 1] > 0 || probe[p + 2] > 0) {
                    nonZero = true;
                    break;
                  }
                }
                if (!nonZero) {
                  // Check if RGBA8 has non-zero content (guards against Safari silent zero upload on RGBA16F)
                  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, rawFrame);
                  gl.uniform1i(this.uMode, 4);
                  gl.drawArrays(gl.TRIANGLES, 0, 3);
                  gl.readPixels(
                    Math.max(0, (shadeW >> 1) - 2),
                    Math.max(0, (shadeH >> 1) - 2),
                    4,
                    4,
                    gl.RGBA,
                    gl.UNSIGNED_BYTE,
                    probe,
                  );
                  for (let p = 0; p < probe.length; p += 4) {
                    if (probe[p] > 0 || probe[p + 1] > 0 || probe[p + 2] > 0) {
                      this.halfFloatBroken = true;
                      break;
                    }
                  }
                }
              }
            } else {
              this.halfFloatBroken = true;
            }
          } catch {
            this.halfFloatBroken = true;
          }
        }

        if (!usedHalfFloat) {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, rawFrame);
          gl.uniform1i(this.uMode, 4);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
        }
      }

      const outW = this.outCanvas.width;
      const outH = this.outCanvas.height;
      const ctx = this.outCtx;
      const rot = sample.rotation || 0;
      const flip = sample.flip || false;

      const rotW = rot % 180 === 0 ? srcW : srcH;
      const rotH = rot % 180 === 0 ? srcH : srcW;

      ctx.save();
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, outW, outH);

      let drawW = outW;
      let drawH = outH;
      if (fit === 'contain') {
        const scale = Math.min(outW / Math.max(1, rotW), outH / Math.max(1, rotH));
        drawW = rotW * scale;
        drawH = rotH * scale;
      }

      ctx.translate(outW * 0.5, outH * 0.5);
      if (flip) {
        ctx.scale(-1, 1);
      }
      if (rot !== 0) {
        ctx.rotate((rot * Math.PI) / 180);
      }

      const preRotW = rot % 180 === 0 ? drawW : drawH;
      const preRotH = rot % 180 === 0 ? drawH : drawW;
      ctx.drawImage(this.glCanvas, -preRotW * 0.5, -preRotH * 0.5, preRotW, preRotH);
      ctx.restore();

      return this.outCanvas;
    } finally {
      retaggedFrame?.close();
      rawFrame.close();
    }
  }

  public dispose(): void {
    this.copyBuffer = null;
    this.gl.deleteTexture(this.texture);
    this.gl.deleteProgram(this.program);
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
    this.glCanvas.width = 1;
    this.glCanvas.height = 1;
    this.outCanvas.width = 1;
    this.outCanvas.height = 1;
  }
}

export async function isVideoTrackHdrOrDolbyVision(
  track: InputVideoTrack,
  file?: File,
): Promise<{
  isHdr: boolean;
  isDolbyVision: boolean;
  transfer: string | null | undefined;
  primaries: string | null | undefined;
}> {
  const [hdr, cs, codecParam, hasDvBox] = await Promise.all([
    track.hasHighDynamicRange().catch(() => false),
    track.getColorSpace().catch(() => null),
    track.getCodecParameterString().catch(() => null),
    file ? detectDolbyVisionInFile(file) : Promise.resolve(false),
  ]);

  const transfer = cs?.transfer as string | null | undefined;
  const primaries = cs?.primaries as string | null | undefined;
  const isDolbyCodec =
    typeof codecParam === 'string' &&
    (codecParam.startsWith('dvh1') || codecParam.startsWith('dvhe'));
  const isMain10WithoutSdrTag =
    typeof codecParam === 'string' &&
    (codecParam.startsWith('hvc1.2.') || codecParam.startsWith('hev1.2.')) &&
    transfer !== 'bt709' &&
    transfer !== 'iec61966-2-1' &&
    transfer !== 'smpte170m';

  const isDolbyVision = hasDvBox || isDolbyCodec;
  const isHdr =
    hdr ||
    isDolbyVision ||
    isMain10WithoutSdrTag ||
    transfer === 'hlg' ||
    transfer === 'pq' ||
    primaries === 'bt2020';

  return { isHdr, isDolbyVision, transfer, primaries };
}

/**
 * Yields tone-mapped SDR canvases at `timestamps` for an HDR / Dolby Vision `InputVideoTrack`.
 */
export async function* createHdrToneMappedCanvasIterator(
  videoTrack: InputVideoTrack,
  timestamps: Iterable<number>,
  options: {
    width: number;
    height?: number;
    fit?: 'contain' | 'fill';
    fallbackTransfer?: string | null;
    fallbackPrimaries?: string | null;
    hardwareAcceleration?: 'no-preference' | 'prefer-hardware' | 'prefer-software';
  },
): AsyncGenerator<
  { canvas: HTMLCanvasElement | OffscreenCanvas; timestamp: number } | null,
  void,
  unknown
> {
  const dispW = await videoTrack.getDisplayWidth();
  const dispH = await videoTrack.getDisplayHeight();
  const aspect = dispW > 0 && dispH > 0 ? dispW / dispH : 16 / 9;
  const outW = Math.max(2, Math.round(options.width));
  const outH = Math.max(2, Math.round(options.height ?? outW / aspect));

  const mapper = new WebGlHdrToneMapper(outW, outH);
  const sampleSink = new VideoSampleSink(videoTrack, {
    hardwareAcceleration: options.hardwareAcceleration ?? 'no-preference',
  });

  try {
    for await (const sample of sampleSink.samplesAtTimestamps(timestamps, {
      verifyKeyPackets: true,
    })) {
      if (!sample) {
        yield null;
        continue;
      }
      try {
        const canvas = await mapper.renderSample(
          sample,
          options.fallbackTransfer,
          options.fallbackPrimaries,
          options.fit ?? 'contain',
        );
        yield { canvas, timestamp: sample.timestamp };
      } finally {
        sample.close();
      }
    }
  } finally {
    mapper.dispose();
  }
}
