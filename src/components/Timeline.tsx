import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Media } from "../media";

type Post = {
  id: string;
  date: Date;
  caption?: string;
  url?: string;
  tags: string[];
  media: Media[];
};

type Point = [number, number];

type Lines = {
  // The line across the first screen, which draws itself in, and the rest of it, which appears once it has
  main: string;
  rest: string;
  // The loop around the picked tag, the stroke that crosses its end into an ×, and where that × is
  tagMark: { loop: string; cross: string; crossAt: Point } | null;
};

// Tilt of the name, matching its CSS rotate
const NAME_TILT = (-28 * Math.PI) / 180;

// When the filter changes, the posts that change crossfade to the new ones, while the line reshapes
// from its old shape to its new one through this many points along it. FADE_MS matches the
// transitions on .post and .posts-copy in styles.css.
const FADE_MS = 300;
const MORPH_MS = 500;
const MORPH_POINTS = 300;
const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;

// How fast the line draws itself in when the page loads, in pixels per second
const PEN_SPEED = 2000;

// How often a post gets a loop-de-loop in the line
const LOOP_DE_LOOP_CHANCE = 0.2;

const xy = ([x, y]: Point) => `${x.toFixed(1)} ${y.toFixed(1)}`;

// How finely a pen stroke is traced while smoothing it, and how far its final curves can stray from
// the smoothed trace, in pixels
const TRACE_STEP = 2;
const TRACE_TOLERANCE = 0.25;

// A fluid pen stroke near the points, with a slight hand wobble. It starts as a centripetal
// Catmull-Rom curve through them, which doesn't overshoot into bumps or cusps where the points are
// unevenly spaced (like a tight loop followed by a long run). That still bends sharply at some points,
// so it's then traced and blurred along its length, which rounds every bend off the way a hand
// carries a pen through it. `smoothing` is how far along the stroke that reaches. The seed keeps the
// wobble the same between redraws.
//
// The points before `start` are a lead-in: the stroke is smoothed as if it came from there, but only
// drawn from `start`. Two strokes that meet end to end, each led in by the other, curve into one another
// the way a single stroke would.
function sketch(points: Point[], seed: string, smoothing = 14, start = 0) {
  const random = seededRandom(seed);
  const p: Point[] = [];
  let pStart = 0;

  // The first and last points, and the lead-in, stay exact, so strokes start and end where they're
  // meant to (joining up, or reaching an edge). Closely spaced points (round a tight curve) wobble
  // less, so the curve doesn't come out dented.
  for (const [i, [x, y]] of points.entries()) {
    const previous = points[i - 1];
    const exact = i <= start || i === points.length - 1;
    const wobble = exact ? 0 : Math.min(1.5, Math.hypot(x - previous[0], y - previous[1]) * 0.06);
    const point: Point = [x + random(-wobble, wobble), y + random(-wobble, wobble)];
    const last = p.at(-1);

    if (!last || Math.hypot(point[0] - last[0], point[1] - last[1]) > 1) p.push(point);
    if (i === start) pStart = p.length - 1;
  }

  // Past either end, continue in a straight line
  const at = (i: number): Point => {
    if (i < 0) return [2 * p[0][0] - p[1][0], 2 * p[0][1] - p[1][1]];
    if (i >= p.length) return [2 * p[p.length - 1][0] - p[p.length - 2][0], 2 * p[p.length - 1][1] - p[p.length - 2][1]];
    return p[i];
  };

  // Trace the Catmull-Rom curve every pixel or so, and walk along that, taking a point every
  // TRACE_STEP, so the blur reaches the same distance everywhere. The fine trace isn't kept: across
  // the whole timeline it's over a hundred thousand points, and collecting them takes longer than
  // the rest of this.
  const trace: Point[] = [p[0]];
  let previous = p[0];
  let travelled = 0;
  let travelledToStart = 0;

  for (let i = 0; i < p.length - 1; i++) {
    if (i === pStart) travelledToStart = travelled;

    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];

    // Square roots of the segment lengths
    const d1 = Math.sqrt(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]));
    const d2 = Math.sqrt(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]));
    const d3 = Math.sqrt(Math.hypot(p3[0] - p2[0], p3[1] - p2[1]));

    const control1 = [0, 1].map(
      (k) => (d1 * d1 * p2[k] - d2 * d2 * p0[k] + (2 * d1 * d1 + 3 * d1 * d2 + d2 * d2) * p1[k]) / (3 * d1 * (d1 + d2)),
    ) as Point;
    const control2 = [0, 1].map(
      (k) => (d3 * d3 * p1[k] - d2 * d2 * p3[k] + (2 * d3 * d3 + 3 * d3 * d2 + d2 * d2) * p2[k]) / (3 * d3 * (d3 + d2)),
    ) as Point;

    const hull =
      Math.hypot(control1[0] - p1[0], control1[1] - p1[1]) +
      Math.hypot(control2[0] - control1[0], control2[1] - control1[1]) +
      Math.hypot(p2[0] - control2[0], p2[1] - control2[1]);
    const steps = Math.max(1, Math.ceil(hull));

    for (let step = 1; step <= steps; step++) {
      const point = bezierAt(p1, control1, control2, p2, step / steps);
      const length = distance(previous, point);

      while (travelled + length >= TRACE_STEP * trace.length) {
        const t = (TRACE_STEP * trace.length - travelled) / length;
        trace.push([previous[0] + (point[0] - previous[0]) * t, previous[1] + (point[1] - previous[1]) * t]);
      }

      travelled += length;
      previous = point;
    }
  }

  // Finish exactly at the end, without a sliver of a step just before it
  const end = previous;
  const beforeEnd = trace[trace.length - 1];

  if (trace.length > 1 && Math.hypot(end[0] - beforeEnd[0], end[1] - beforeEnd[1]) < TRACE_STEP / 2) trace.pop();
  trace.push(end);

  // Blur the trace along its length. The blur fades out towards either end, so the ends stay exactly
  // where they are and keep their direction, and strokes that meet there still join up.
  const last = trace.length - 1;

  // The blur's weights depend only on how wide it is, so they're worked out once for each width
  const weightsByBlur = new Map<number, number[]>();

  const smooth = trace.map((point, i): Point => {
    const blur = Math.min(smoothing, (Math.min(i, last - i) * TRACE_STEP) / 3);
    const reach = Math.min(Math.ceil((3 * blur) / TRACE_STEP), i, last - i);
    if (reach === 0) return point;

    let weights = weightsByBlur.get(blur);

    if (!weights) {
      weights = [];
      for (let k = -reach; k <= reach; k++) weights.push(Math.exp(-((k * TRACE_STEP) ** 2) / (2 * blur ** 2)));
      weightsByBlur.set(blur, weights);
    }

    let x = 0;
    let y = 0;
    let total = 0;

    for (let k = -reach; k <= reach; k++) {
      const weight = weights[k + reach];

      x += trace[i + k][0] * weight;
      y += trace[i + k][1] * weight;
      total += weight;
    }

    return [x / total, y / total];
  });

  // Rebuild the smoothed trace from as few curves as keep within TRACE_TOLERANCE of it: long ones
  // where it runs straight, short ones round tight turns
  const direction = (i: number): Point => {
    const [a, b] = [smooth[Math.max(0, i - 1)], smooth[Math.min(last, i + 1)]];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
  };

  const curveBetween = (i: number, j: number): [Point, Point, Point, Point] => {
    const reachOut = ((j - i) * TRACE_STEP) / 3;
    const [from, to] = [direction(i), direction(j)];

    return [
      smooth[i],
      [smooth[i][0] + from[0] * reachOut, smooth[i][1] + from[1] * reachOut],
      [smooth[j][0] - to[0] * reachOut, smooth[j][1] - to[1] * reachOut],
      smooth[j],
    ];
  };

  const fits = (i: number, j: number) => {
    const [p0, p1, p2, p3] = curveBetween(i, j);

    for (let m = i + 1; m < j; m++) {
      if (distance(bezierAt(p0, p1, p2, p3, (m - i) / (j - i)), smooth[m]) > TRACE_TOLERANCE) return false;
    }

    return true;
  };

  const traceStart = Math.min(last, Math.round(travelledToStart / TRACE_STEP));
  let path = `M${xy(smooth[traceStart])}`;

  for (let i = traceStart; i < last; ) {
    // How far one curve from here can reach: double the reach until a curve no longer fits, then
    // narrow down between the furthest that fit and the nearest that didn't. Checking every few
    // points in turn instead takes most of a second on a line as long as the timeline's.
    let fit = i + 1;
    let tooFar = 0;

    for (let reach = 4; fit < last && !tooFar; reach *= 2) {
      const j = Math.min(last, i + reach);

      if (fits(i, j)) fit = j;
      else tooFar = j;
    }

    while (tooFar - fit > 1) {
      const middle = Math.floor((fit + tooFar) / 2);

      if (fits(i, middle)) fit = middle;
      else tooFar = middle;
    }

    const [, control1, control2, next] = curveBetween(i, fit);
    path += ` C${xy(control1)} ${xy(control2)} ${xy(next)}`;
    i = fit;
  }

  return path;
}

// The point a fraction `t` of the way along a cubic Bézier curve
function bezierAt(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const u = 1 - t;
  const [w0, w1, w2, w3] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];

  return [w0 * p0[0] + w1 * p1[0] + w2 * p2[0] + w3 * p3[0], w0 * p0[1] + w1 * p1[1] + w2 * p2[1] + w3 * p3[1]];
}

// Math.hypot is several times slower, and sketch() measures a lot of distances
function distance(a: Point, b: Point) {
  return Math.sqrt((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2);
}

// Seeded random numbers (mulberry32), so a post keeps its shape whenever the line is redrawn
function seededRandom(seed: string) {
  let state = 0;
  for (const char of seed) state = (Math.imul(31, state) + char.charCodeAt(0)) | 0;

  return (min: number, max: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return min + (((t ^ (t >>> 14)) >>> 0) / 4294967296) * (max - min);
  };
}

// Points on a tilted oval around an element, going from angle `from` to angle `to` (radians,
// where π/2 is the bottom). Coordinates are relative to `origin`.
function loopAround(element: HTMLElement, origin: DOMRect, tilt: number, from: number, to: number): Point[] {
  const rect = element.getBoundingClientRect();
  const centerX = rect.left + rect.width / 2 - origin.left;
  const centerY = rect.top + rect.height / 2 - origin.top;

  // offsetWidth/offsetHeight are the element's size before any rotation
  const radiusX = element.offsetWidth / 2 + 28;
  const radiusY = element.offsetHeight / 2 + 12;

  const points: Point[] = [];
  const steps = Math.max(4, Math.ceil(Math.abs(to - from) / 0.4));

  for (let i = 0; i <= steps; i++) {
    const angle = from + ((to - from) * i) / steps;
    const x = radiusX * Math.cos(angle);
    const y = radiusY * Math.sin(angle);

    points.push([
      centerX + x * Math.cos(tilt) - y * Math.sin(tilt),
      centerY + x * Math.sin(tilt) + y * Math.cos(tilt),
    ]);
  }

  return points;
}

// Where on the tag loop's left end the line starts: its top left, heading up and to the right
const TAIL_ANGLE = (-3 * Math.PI) / 4;

// Points on a circle going clockwise from angle `from` to angle `to` (radians, where π/2 is the
// bottom). The straight top and bottom of the tag's pill come from joining two of these.
function arc([centerX, centerY]: Point, radius: number, from: number, to: number): Point[] {
  const steps = Math.ceil(Math.abs(to - from) / 0.3);
  const points: Point[] = [];

  for (let i = 0; i <= steps; i++) {
    const angle = steps === 0 ? from : from + ((to - from) * i) / steps;
    points.push([centerX + radius * Math.cos(angle), centerY + radius * Math.sin(angle)]);
  }

  return points;
}

// A cursive loop-de-loop in a line heading across at height `y` (`direction` 1 to the right, -1 to
// the left), curling out to `side` (-1 above, 1 below). Like a cursive "l", the line dips past `x`,
// swings round a tall teardrop, and comes back up across itself at an angle, carrying on just past
// the far side of the line.
const LOOP_DE_LOOP_SHAPE: Point[] = [
  [-0.2, 0],
  [0.6, 0.25],
  [0.95, 1.1],
  [0.35, 1.95],
  [-0.6, 1.3],
  [-0.35, 0.25],
  [0.3, -0.35],
  [1.4, -0.25],
];

function loopDeLoop([x, y]: Point, direction: number, side: number, radius: number): Point[] {
  return LOOP_DE_LOOP_SHAPE.map(([dx, dy]) => [x + direction * dx * radius, y + side * dy * radius]);
}

// Pen-drawn icons for the video buttons, in a 20 × 20 box. The speaker is a box with a cone, and
// two sound waves to its right; when muted, the waves rub out and a slash draws across it.
const PLAY_ICON = "M5.2 3.4 L16.1 10.3 L5.5 16.7 Z";
const PAUSE_ICON = "M6.4 3.8 L6.8 16.2 M13.6 4.1 L13.2 15.9";
const SPEAKER_ICON = "M2.3 7.6 L5.9 7.3 L10.6 3.4 L10.9 16.5 L6.2 12.8 L2.5 12.6 Z";
const WAVE_ICONS = ["M13.7 7.4 Q15.5 10.1 13.9 12.8", "M16.1 5.1 Q19.4 10.3 16.3 15.2"];
const SLASH_ICON = "M2.1 2.8 L17.6 17.4";

// A pen-drawn arrow pointing up and to the right, after a post's link, in a 12 × 12 box
const LINK_ARROW_ICON = "M1.8 10.3 L10.1 1.9 M3.6 1.7 L10.1 1.9 L10.3 8.2";

// A pen-drawn arrow pointing left, back to the start, in a 32 × 32 box: the shaft is drawn
// leftwards, then the head from top to bottom through its tip
const BACK_SHAFT_ICON = "M28.4 16.6 Q16.8 15.4 4.2 16.1";
const BACK_HEAD_ICON = "M12.6 7.9 L4.2 16.1 L13.1 24.4";

// A video with pen-drawn controls under it: play/pause, a wobbly line that grows as it plays,
// ending in a tick at the playhead, and mute/unmute. Click or drag along the line to seek.
// Videos play muted and on a loop while they're on screen. They don't load until they're nearly
// on screen, and pause when they leave it, unless they were paused by hand.
function Video({ src, width, height }: { src: string; width: number; height: number }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const controlsRef = useRef<HTMLDivElement>(null);
  const pausedByHand = useRef(false);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(true);

  // The line's wobble is fixed per video. It's drawn across a 100 × 16 box that stretches to fit, so
  // it's smoothed less than lines drawn in pixels, or the stretch would flatten its wobble out.
  // It's worked out once, not on every play, pause, and mute.
  const track = useMemo(() => {
    const random = seededRandom(src);
    return sketch([[0, 8], ...[20, 40, 60, 80].map((x): Point => [x, 8 + random(-4, 4)]), [100, 8]], src, 4);
  }, [src]);

  useEffect(() => {
    const video = videoRef.current!;
    const controls = controlsRef.current!;
    const trackElement = controls.querySelector<HTMLElement>(".video-track")!;

    // Points along the line, in its 100 × 16 box, so the tick can follow its height and slope
    const path = trackElement.querySelector("path")!;
    const length = path.getTotalLength();
    const samples = Array.from({ length: 101 }, (_, i) => path.getPointAtLength((length * i) / 100));

    // Set the progress and the tick's position straight on the element every frame while it plays,
    // rather than re-rendering
    let frame = 0;

    const update = () => {
      const progress = video.duration ? video.currentTime / video.duration : 0;

      // The samples on either side of the playhead, by x
      const x = progress * 100;
      const after = Math.min(samples.length - 1, Math.max(1, samples.findIndex((point) => point.x >= x)));
      const before = samples[after - 1];
      const next = samples[after];
      const t = Math.min(1, Math.max(0, (x - before.x) / (next.x - before.x)));
      const y = before.y + (next.y - before.y) * t;

      // The box is stretched to the track's size, so convert to pixels before taking the angle
      const scaleX = trackElement.clientWidth / 100;
      const scaleY = trackElement.clientHeight / 16;
      const angle = Math.atan2((next.y - before.y) * scaleY, (next.x - before.x) * scaleX);

      controls.style.setProperty("--progress", String(progress));
      controls.style.setProperty("--tick-y", `${(y - 8) * scaleY}px`);
      controls.style.setProperty("--tick-angle", `${angle}rad`);
    };

    const tick = () => {
      update();
      frame = requestAnimationFrame(tick);
    };

    const stop = () => {
      cancelAnimationFrame(frame);
      update();
    };

    video.addEventListener("play", tick);
    video.addEventListener("pause", stop);
    video.addEventListener("seeked", update);
    update();

    // Start a little before the video scrolls into view, so it has a moment to load. scrollMargin
    // stretches the clip of the sideways-scrolling timeline too; browsers without it start on arrival.
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) video.pause();
        else if (!pausedByHand.current) video.play().catch(() => {});
      },
      { rootMargin: "50%", scrollMargin: "50%" } as IntersectionObserverInit,
    );
    observer.observe(video);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      video.removeEventListener("play", tick);
      video.removeEventListener("pause", stop);
      video.removeEventListener("seeked", update);
    };
  }, []);

  function seek(event: React.PointerEvent<HTMLDivElement>) {
    const video = videoRef.current!;
    const rect = event.currentTarget.getBoundingClientRect();
    const fraction = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));

    if (video.duration) video.currentTime = fraction * video.duration;
  }

  return (
    <div className="video">
      <video
        ref={videoRef}
        src={src}
        width={width}
        height={height}
        preload="none"
        muted={muted}
        loop
        playsInline
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
      />

      <div ref={controlsRef} className="video-controls">
        <button
          type="button"
          aria-label={playing ? "Pause" : "Play"}
          onClick={() => {
            const video = videoRef.current!;
            pausedByHand.current = !video.paused;

            if (video.paused) video.play();
            else video.pause();
          }}
          className="video-toggle"
        >
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path d={playing ? PAUSE_ICON : PLAY_ICON} />
          </svg>
        </button>

        <div
          role="slider"
          aria-label="Seek"
          aria-valuemin={0}
          aria-valuemax={100}
          className="video-track"
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            seek(event);
          }}
          onPointerMove={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) seek(event);
          }}
        >
          <svg viewBox="0 0 100 16" preserveAspectRatio="none" aria-hidden="true">
            <path d={track} vectorEffect="non-scaling-stroke" />
          </svg>
        </div>

        <button
          type="button"
          aria-label={muted ? "Unmute" : "Mute"}
          onClick={() => setMuted(!muted)}
          className="video-toggle video-mute"
          data-muted={muted}
        >
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path d={SPEAKER_ICON} />
            {WAVE_ICONS.map((wave) => (
              <path key={wave} d={wave} pathLength={1} className="video-wave" />
            ))}
            <path d={SLASH_ICON} pathLength={1} className="video-slash" />
          </svg>
        </button>
      </div>
    </div>
  );
}

// Dates are calendar days stored as UTC midnight, so read them back in UTC: in any local time
// zone behind UTC, the local date would be the day before.
function formatDate(date: Date) {
  const year = String(date.getUTCFullYear()).slice(-2);
  return `${date.getUTCMonth() + 1}/${date.getUTCDate()}/${year}`;
}

// The page at /<tag> starts filtered to that tag (see pages/[...tag].astro)
export default function Timeline({ posts, initialTag }: { posts: Post[]; initialTag: string | null }) {
  const [tag, setTag] = useState(initialTag);
  const [pillTag, setPillTag] = useState(initialTag);
  const [lines, setLines] = useState<Lines | null>(null);
  const visiblePosts = tag ? posts.filter((post) => post.tags.includes(tag)) : posts;

  // Tags on only one post would filter down to just that post, so they aren't shown
  const sharedTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const post of posts) for (const postTag of post.tags) counts.set(postTag, (counts.get(postTag) ?? 0) + 1);

    return new Set([...counts].filter(([, count]) => count > 1).map(([postTag]) => postTag));
  }, [posts]);

  // A new line for every visit; the line is only drawn in the browser, so this never reaches the HTML
  const [visitSeed] = useState(() => Math.floor(Math.random() * 2 ** 30) + 1);

  const timelineRef = useRef<HTMLDivElement>(null);
  const leadRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLHeadingElement>(null);
  const tagRef = useRef<HTMLSpanElement>(null);
  const postsRef = useRef<HTMLOListElement>(null);
  const mainLineRef = useRef<SVGPathElement>(null);

  // How long the line takes to draw itself in; null until it starts
  const [drawDuration, setDrawDuration] = useState<number | null>(null);
  const [drawnIn, setDrawnIn] = useState(false);

  // While the filter changes: the first new post that's still faded out (the ones before it are the same
  // before and after, so they stay put), and the line's shape before the change, so it can reshape from
  // there.
  // Each pick of a tag gets a number, so a later pick takes over from one still under way.
  const [hiddenFrom, setHiddenFrom] = useState<number | null>(null);
  const morphFrom = useRef<string | null>(null);
  const pick = useRef(0);
  const hasLine = lines !== null;

  // Once the media has loaded and the line has its final shape, draw it in at a steady pen speed.
  // A post's permalink opens partway along the timeline, past where the drawing would be, so the
  // line is there from the start instead.
  useEffect(() => {
    if (!hasLine) return;

    if (document.getElementById(decodeURIComponent(location.hash.slice(1)))) {
      setDrawDuration(0);
      setDrawnIn(true);
      return;
    }

    let frame = 0;

    const startDrawing = () => {
      const length = mainLineRef.current!.getTotalLength();

      // Two frames, so the browser has painted the undrawn line before it starts to transition
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => setDrawDuration(Math.max(1.5, length / PEN_SPEED)));
      });
    };

    if (document.readyState === "complete") startDrawing();
    else window.addEventListener("load", startDrawing, { once: true });

    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("load", startDrawing);
    };
  }, [hasLine]);

  useEffect(() => {
    document.title = tag ? `by.jero #${tag}` : "by.jero";
  }, [tag]);

  // Once the timeline has scrolled a screen's width sideways (or on narrow screens, where it runs
  // down the page, a screen's height down), an arrow back to the start draws in
  const [scrolledAway, setScrolledAway] = useState(false);

  useEffect(() => {
    const main = document.querySelector("main")!;
    const update = () => setScrolledAway(main.scrollLeft >= main.clientWidth || window.scrollY >= window.innerHeight);

    update();
    main.addEventListener("scroll", update, { passive: true });
    window.addEventListener("scroll", update, { passive: true });

    return () => {
      main.removeEventListener("scroll", update);
      window.removeEventListener("scroll", update);
    };
  }, []);

  // A post's permalink is /#<id>: open the timeline scrolled to that post, a little in from the start
  // of the screen (see scroll-margin in the CSS), or down the page, in the middle of the screen if it
  // fits. The browser doesn't scroll there itself. Clicking a date on this page glides there instead.
  useEffect(() => {
    const scrollToPost = (behavior: ScrollBehavior) => {
      const post = document.getElementById(decodeURIComponent(location.hash.slice(1)));
      if (!post) return;

      post.scrollIntoView({
        behavior,
        inline: "start",
        block: post.offsetHeight < innerHeight ? "center" : "start",
      });
    };

    const onHashChange = () => {
      scrollToPost(matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");
    };

    scrollToPost("auto");
    window.addEventListener("hashchange", onHashChange);

    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  // Resolves once the timeline is back at the start, or has stopped short of it (say the reader
  // scrolled the other way in the meantime). Not every browser has a scrollend event, so this
  // watches the scroll position every frame instead.
  function scrollToStart() {
    const main = document.querySelector("main")!;
    const behavior = matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";

    main.scrollTo({ left: 0, behavior });
    window.scrollTo({ top: 0, behavior });

    return new Promise<void>((resolve) => {
      let position = "";
      let stillFrames = 0;

      const check = () => {
        const now = `${main.scrollLeft} ${window.scrollY}`;
        if (now === "0 0") return resolve();

        // A smooth scroll can take a frame or two to get going, so only give up after a few still ones
        stillFrames = now === position ? stillFrames + 1 : 0;
        position = now;

        if (stillFrames > 10) resolve();
        else requestAnimationFrame(check);
      };

      check();
    });
  }

  // Draw the line from where everything actually is, and again whenever something changes size
  // (media loading, filtering)
  useLayoutEffect(() => {
    const timeline = timelineRef.current!;
    const label = tagRef.current!;

    function draw() {
      const origin = timeline.getBoundingClientRect();

      // The tag's loop is a pill, so its round left end is the same circle whatever the tag is.
      // The tag's left edge and height never change, so neither does that circle.
      const labelRect = label.getBoundingClientRect();
      const capRadius = labelRect.height / 2 + 12;
      const capY = labelRect.top + labelRect.height / 2 - origin.top;
      const leftCap: Point = [labelRect.left - origin.left + capRadius - 28, capY];
      const rightCap: Point = [labelRect.right - origin.left - capRadius + 28, capY];

      // The line starts at a tail on the top left of that circle, heading up and to the right.
      // The tag's loop carries on from there in the same direction, so they read as one stroke.
      const tail = arc(leftCap, capRadius, TAIL_ANGLE, TAIL_ANGLE)[0];
      const heading: Point = [-Math.sin(TAIL_ANGLE), Math.cos(TAIL_ANGLE)];

      // From the tail, curve down into the bottom of the name, loop round the left and over the
      // top, then down its right side, crossing the incoming line
      const nameLoop = loopAround(nameRef.current!, origin, NAME_TILT, Math.PI / 2, 2 * Math.PI + 0.45);
      const [entry] = nameLoop;
      const points: Point[] = [tail, [tail[0] - heading[0] * 20, tail[1] - heading[1] * 20], ...nameLoop];

      // Each is smoothed led in by the start of the other, so they curve into one another at the
      // tail. The line is led in by the start of the tag's loop, round the top of its left end and
      // along its top, whether or not the loop is there, so picking a tag doesn't move the line.
      const lineLeadIn: Point[] = [
        [leftCap[0] + 30, capY - capRadius - 2],
        ...arc(leftCap, capRadius, -Math.PI / 2, TAIL_ANGLE).slice(0, -1),
      ];
      const loopLeadIn = points.slice(0, 4).reverse().slice(0, -1);

      // The picked tag gets its own loop out of the tail, ending in an × that clears it
      let tagMark: Lines["tagMark"] = null;

      if (pillTag) {
        // From the tail round the top of the left end, along the top, round the right end, and
        // back along the bottom, stopping short of the tail so the × stays clear of the main line
        // The top and bottom bow out a little, like a hand-drawn pill
        const middleX = (leftCap[0] + rightCap[0]) / 2;

        const loop: Point[] = [
          ...arc(leftCap, capRadius, TAIL_ANGLE, -Math.PI / 2),
          [middleX, capY - capRadius - 4],
          ...arc(rightCap, capRadius, -Math.PI / 2, Math.PI / 2),
          [middleX, capY + capRadius + 4],
          ...arc(leftCap, capRadius, Math.PI / 2, Math.PI - 0.8),
        ];
        const [before, last] = loop.slice(-2);

        const length = Math.hypot(last[0] - before[0], last[1] - before[1]);
        const direction: Point = [(last[0] - before[0]) / length, (last[1] - before[1]) / length];
        const across: Point = [-direction[1], direction[0]];

        const end: Point = [last[0] + direction[0] * 18, last[1] + direction[1] * 18];
        const crossAt: Point = [last[0] + direction[0] * 6, last[1] + direction[1] * 6];

        // A short stroke across the end of the loop, bowed slightly like a quick pen flick
        const crossStart: Point = [crossAt[0] - across[0] * 16, crossAt[1] - across[1] * 16];
        const crossEnd: Point = [crossAt[0] + across[0] * 16, crossAt[1] + across[1] * 16];
        const bow: Point = [crossAt[0] + direction[0] * 3, crossAt[1] + direction[1] * 3];

        tagMark = {
          loop: sketch([...loopLeadIn, ...loop, end], `${visitSeed}:tag`, undefined, loopLeadIn.length),
          cross: `M${xy(crossStart)} Q${xy(bow)} ${xy(crossEnd)}`,
          crossAt,
        };
      }

      // On narrow screens the posts run down the page (see the CSS), and so does the line
      const postsStyle = getComputedStyle(postsRef.current!);
      const vertical = postsStyle.flexDirection === "column";
      const gap = parseFloat(postsStyle.rowGap);

      // Weave between the posts: under the first, over the second, and so on, crossing through
      // the gap between each pair. Each post gets its own random dips, and now and then a loop-de-loop.
      // Down the page, the line weaves the same way through the margins: right of the first post,
      // left of the second, and so on. On wide screens a post's date and tags hang above its box,
      // so the post's top is theirs.
      const items = [...postsRef.current!.children].map((item, i) => {
        const rect = item.getBoundingClientRect();
        const tagsRect = item.querySelector(".tags")!.getBoundingClientRect();

        return {
          id: visiblePosts[i].id,
          left: rect.left - origin.left,
          right: rect.right - origin.left,
          top: tagsRect.top - origin.top,
          bottom: rect.bottom - origin.top,
        };
      });

      if (items.length > 0) {
        points.push(
          vertical
            ? [(items[0].left + items[0].right) / 2, items[0].top - 44]
            : [items[0].left - 44, (items[0].top + items[0].bottom) / 2],
        );
      }

      items.forEach((item, i) => {
        const random = seededRandom(`${visitSeed}:${item.id}`);
        const under = i % 2 === 0;

        if (vertical) {
          const x = under ? item.right + random(14, 24) : item.left - random(14, 24);
          const top = item.top - random(0, 16);
          const bottom = item.bottom + random(0, 16);

          // Just in from the run above and below it, so the line turns into the margin before it gets
          // there; swinging in at an angle, it would bow out past the edge of the screen
          const inward = under ? -10 : 10;

          points.push(
            [x + inward, top - 28],
            [x + random(-4, 4), top],
            [x + random(-4, 4), bottom],
            [x + inward, bottom + 28],
          );

          // The margins are too narrow for a loop-de-loop, so it goes in the gap after the post,
          // as the line crosses to the other side
          const crossing: Point = [(item.left + item.right) / 2 + random(-40, 40), item.bottom + gap * random(0.42, 0.58)];

          if (random(0, 1) < LOOP_DE_LOOP_CHANCE) {
            points.push(...loopDeLoop(crossing, under ? -1 : 1, random(0, 1) < 0.5 ? -1 : 1, random(18, 22)));
          } else {
            points.push(crossing);
          }

          if (i === items.length - 1) points.push([crossing[0], origin.height]);
          return;
        }

        const y = under ? item.bottom + random(28, 64) : item.top - random(36, 72);

        // Only the two ends: a point in between makes a dimple
        const run: Point[] = [
          [item.left - random(0, 24), y + random(-6, 6)],
          [item.right + random(0, 24), y + random(-6, 6)],
        ];

        if (random(0, 1) < LOOP_DE_LOOP_CHANCE) {
          const x = item.left + (item.right - item.left) * random(0.3, 0.7);
          run.splice(1, 0, ...loopDeLoop([x, y], 1, under ? 1 : -1, random(26, 34)));
        }

        points.push(...run);

        // Cross through the gap after the post, even after the last one. Each stretch of the curve
        // bends according to the points on either side of it, so this keeps the run around this post
        // the same whatever follows it (filtering shouldn't make it jump). The gap between posts is
        // always the same, so this needs nothing from the next post.
        points.push([item.right + gap * random(0.35, 0.65), (item.top + item.bottom) / 2 + random(-40, 40)]);

        if (i === items.length - 1) points.push([origin.width, (item.top + item.bottom) / 2]);
      });

      if (items.length === 0) points.push(vertical ? [entry[0], origin.height] : [origin.width, entry[1]]);

      // Safari dashes a whole path again whenever any part of it repaints, and drawing in needs a dash,
      // so a dashed line the length of the timeline makes scrolling stutter. Only the stretch across the
      // first screen draws in; the rest is a separate path, cut from the same curve so there's no seam.
      const line = sketch([...lineLeadIn, ...points], `${visitSeed}:line`, undefined, lineLeadIn.length);
      const [move, ...curves] = line.split(" C");

      const offscreen = curves.findIndex((curve) => {
        const [x, y] = curve.split(" ").slice(-2).map(Number);
        return vertical ? y > innerHeight + 100 : x > innerWidth + 100;
      });
      const split = offscreen === -1 ? curves.length : offscreen + 1;
      const splitAt = curves[split - 1].split(" ").slice(-2).join(" ");

      setLines({
        main: [move, ...curves.slice(0, split)].join(" C"),
        rest: split < curves.length ? `M${splitAt} C${curves.slice(split).join(" C")}` : "",
        tagMark,
      });
    }

    // The observer reports every size as soon as it starts watching, so only redraw when one has
    // actually changed since the line was last drawn: working out the line takes a while
    const watched = [timeline, leadRef.current!, label, postsRef.current!];

    const sizes = () =>
      watched
        .map((element) => {
          const { width, height } = element.getBoundingClientRect();
          return `${width} ${height}`;
        })
        .join();

    draw();
    let drawnAt = sizes();

    const observer = new ResizeObserver(() => {
      const now = sizes();
      if (now === drawnAt) return;

      drawnAt = now;
      draw();
    });

    for (const element of watched) observer.observe(element);

    return () => observer.disconnect();
  }, [tag, pillTag]);

  // Reshape the line from its old shape to its new one as the filtered posts fade in. Both start the
  // same way (round the name, and often on past the first post), so that stretch stays put, and only
  // what comes after it changes: each is traced through the same number of points, and every point
  // moves from where it was on the old line to where it is on the new one. Only the stretch across the
  // first screen reshapes; the rest is past the edge of the screen, back at the start.
  //
  // The filter always redraws the line, so the old shape is let go of on the first redraw after it,
  // even when the first screen's line came out the same.
  useLayoutEffect(() => {
    const from = morphFrom.current;
    const path = mainLineRef.current;
    if (!from || !path || !lines) return;

    morphFrom.current = null;

    const mainLine = lines.main;
    if (from === mainLine) return;

    const [fromMove, ...fromCurves] = from.split(" C");
    const [toMove, ...toCurves] = mainLine.split(" C");
    if (fromMove !== toMove) return;

    let shared = 0;
    while (shared < Math.min(fromCurves.length, toCurves.length) - 1 && fromCurves[shared] === toCurves[shared]) shared++;

    const sharedPath = [toMove, ...toCurves.slice(0, shared)].join(" C");
    const branch = shared === 0 ? toMove.slice(1) : toCurves[shared - 1].split(" ").slice(-2).join(" ");

    // Measured on a hidden copy of the line, since only a path in the page can be measured everywhere
    const pointsAlong = (curves: string[]) => {
      const copy = document.createElementNS("http://www.w3.org/2000/svg", "path");
      copy.setAttribute("d", `M${branch} C${curves.slice(shared).join(" C")}`);
      copy.style.visibility = "hidden";
      path.parentNode!.appendChild(copy);

      const length = copy.getTotalLength();
      const points = Array.from({ length: MORPH_POINTS + 1 }, (_, i) => copy.getPointAtLength((length * i) / MORPH_POINTS));

      copy.remove();
      return points;
    };

    const before = pointsAlong(fromCurves);
    const after = pointsAlong(toCurves);
    const start = performance.now();
    let frame = 0;
    let written = "";

    const step = () => {
      const t = Math.min(1, (performance.now() - start) / MORPH_MS);

      if (t === 1) {
        path.setAttribute("d", mainLine);
        return;
      }

      const eased = easeOutCubic(t);
      const points = before.map((point, i): Point => [
        point.x + (after[i].x - point.x) * eased,
        point.y + (after[i].y - point.y) * eased,
      ]);

      written = `${sharedPath} L${points.slice(1).map(xy).join(" L")}`;
      path.setAttribute("d", written);
      frame = requestAnimationFrame(step);
    };

    // The first step runs now, before the new shape is ever painted
    step();

    // If the line is redrawn partway through, stop. A redraw to a new shape has already replaced the
    // reshaping one; otherwise (say the tag's loop went), put the shape it was heading for in its place.
    return () => {
      cancelAnimationFrame(frame);
      if (path.getAttribute("d") === written) path.setAttribute("d", mainLine);
    };
  }, [lines]);

  // Glide back to the start, then crossfade the posts that change to the filtered ones as the line
  // reshapes around them and the tag's loop draws in. Posts at the start that are the same either way
  // are left alone: everything up to them is the same, so they don't move.
  async function selectTag(newTag: string | null) {
    const thisPick = ++pick.current;
    const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

    await scrollToStart();
    if (thisPick !== pick.current) return;

    // If the scroll stopped short, finish it, so the filtered posts start at the start
    document.querySelector("main")!.scrollTo({ left: 0 });
    window.scrollTo({ top: 0 });

    const newPosts = newTag ? posts.filter((post) => post.tags.includes(newTag)) : posts;
    let unchanged = 0;
    while (visiblePosts[unchanged] && visiblePosts[unchanged].id === newPosts[unchanged]?.id) unchanged++;

    const copy = reduceMotion ? null : copyPosts(unchanged);

    morphFrom.current = reduceMotion ? null : (mainLineRef.current?.getAttribute("d") ?? null);

    // The new posts arrive faded out under the copy (rendered straight away, so they're on the page
    // faded out before it starts to fade), and once the browser has painted them that way, they fade
    // in as it fades out
    flushSync(() => {
      setTag(newTag);
      if (newTag) setPillTag(newTag);
      if (copy) setHiddenFrom(unchanged);
    });

    history.replaceState(null, "", newTag ? `/${encodeURIComponent(newTag)}` : "/");
    if (!copy) return;

    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

    copy.classList.add("is-gone");
    setTimeout(() => copy.remove(), FADE_MS);
    if (thisPick === pick.current) setHiddenFrom(null);
  }

  // A still copy of the posts as they are, laid over them, to fade out while the filtered posts fade in
  // underneath. The first `unchanged` posts stay as they are, so they're left out of it. Videos are
  // copied as their current frame.
  function copyPosts(unchanged: number) {
    const list = postsRef.current!;
    const copy = list.cloneNode(true) as HTMLOListElement;
    const videos = list.querySelectorAll("video");

    copy.querySelectorAll("video").forEach((video, i) => {
      const canvas = document.createElement("canvas");
      canvas.width = video.width;
      canvas.height = video.height;
      if (videos[i].readyState >= 2) canvas.getContext("2d")!.drawImage(videos[i], 0, 0, video.width, video.height);
      video.replaceWith(canvas);
    });

    [...copy.children].slice(0, unchanged).forEach((post) => ((post as HTMLElement).style.visibility = "hidden"));

    copy.classList.add("posts-copy");
    copy.inert = true;
    copy.setAttribute("aria-hidden", "true");

    // Measured exactly, as the posts can sit a fraction of a pixel off
    const timeline = timelineRef.current!;
    const listRect = list.getBoundingClientRect();
    const origin = timeline.getBoundingClientRect();

    Object.assign(copy.style, {
      left: `${listRect.left - origin.left}px`,
      top: `${listRect.top - origin.top}px`,
      width: `${listRect.width}px`,
    });

    timeline.appendChild(copy);
    return copy;
  }

  return (
    <div ref={timelineRef} className="timeline">
      <svg className="line" aria-hidden="true">
        {lines && (
          <>
            <path
              ref={mainLineRef}
              d={lines.main}
              pathLength={1}
              className={`main-line ${drawDuration === null ? "" : "is-drawn"} ${drawnIn ? "is-done" : ""}`}
              style={drawDuration === null ? undefined : { transitionDuration: `${drawDuration}s` }}
              onTransitionEnd={() => setDrawnIn(true)}
            />
            <path d={lines.rest} className="main-line-rest" />
          </>
        )}

        {/* The loop draws in, then the cross; they undraw in reverse, and the tag goes once the loop is gone */}
        {lines?.tagMark && (
          <g className={`tag-mark ${tag ? "is-shown" : ""}`}>
            <path
              d={lines.tagMark.loop}
              pathLength={1}
              className="tag-loop"
              onTransitionEnd={() => {
                if (!tag) setPillTag(null);
              }}
            />
            <path d={lines.tagMark.cross} pathLength={1} className="tag-cross" />
          </g>
        )}
      </svg>

      {lines?.tagMark && (
        <button
          type="button"
          inert={!tag}
          aria-label={`Clear #${pillTag}`}
          onClick={() => selectTag(null)}
          className="tag-clear"
          style={{ left: lines.tagMark.crossAt[0], top: lines.tagMark.crossAt[1] }}
        />
      )}

      <button
        type="button"
        inert={!scrolledAway}
        aria-label="Back to the start"
        onClick={() => {
          // Leaving the post behind, so drop its permalink too
          history.replaceState(null, "", location.pathname + location.search);
          scrollToStart();
        }}
        className={`back-to-start ${scrolledAway ? "is-shown" : ""}`}
      >
        <svg viewBox="0 0 32 32" aria-hidden="true">
          <path d={BACK_SHAFT_ICON} pathLength={1} className="back-shaft" />
          <path d={BACK_HEAD_ICON} pathLength={1} className="back-head" />
        </svg>
      </button>

      <div ref={leadRef} className="lead">
        <h1 ref={nameRef} className="name">
          by.jero
        </h1>

        {/* Always there so the tail can be measured; it keeps the last tag while the loop undraws */}
        <span ref={tagRef} className={`tag-label ${tag ? "is-shown" : ""}`}>
          {pillTag && `#${pillTag}`}
        </span>
      </div>

      <ol ref={postsRef} className="posts">
        {visiblePosts.map((post, postIndex) => (
          <li
            key={post.id}
            id={post.id}
            className={`post ${hiddenFrom !== null && postIndex >= hiddenFrom ? "is-hidden" : ""}`}
          >
            <ul className="tags">
              <li>
                {/* A post's permalink is the whole timeline, scrolled to the post */}
                <a href={`/#${post.id}`}>
                  <time dateTime={post.date.toISOString()}>{formatDate(post.date)}</time>
                </a>
              </li>

              {post.tags
                .filter((postTag) => sharedTags.has(postTag))
                .sort()
                .map((postTag) => (
                  <li key={postTag}>
                    <button type="button" onClick={() => selectTag(postTag)}>
                      #{postTag}
                    </button>
                  </li>
                ))}

              {post.url && (
                <li>
                  <a href={post.url} target="_blank" rel="noopener noreferrer">
                    {new URL(post.url).hostname.replace(/^www\./, "")}
                    <svg viewBox="0 0 12 12" aria-hidden="true" className="link-arrow">
                      <path d={LINK_ARROW_ICON} />
                    </svg>
                  </a>
                </li>
              )}
            </ul>

            <div className="media">
              {/* Pictures past the first post wait until they're nearly on screen. Their size is set
                  up front, so nothing shifts (or redraws the line) as they arrive. */}
              {post.media.map((media) =>
                media.type === "video" ? (
                  <Video key={media.src} src={media.src} width={media.width} height={media.height} />
                ) : (
                  <img
                    key={media.src}
                    loading={postIndex === 0 ? "eager" : "lazy"}
                    decoding="async"
                    sizes={media.sizes}
                    srcSet={media.srcSet}
                    src={media.src}
                    width={media.width}
                    height={media.height}
                    alt=""
                  />
                ),
              )}
            </div>

            {post.caption && <p className="caption">{post.caption}</p>}
          </li>
        ))}
      </ol>
    </div>
  );
}
