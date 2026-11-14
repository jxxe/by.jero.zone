import fs from "node:fs";
import { getImage } from "astro:assets";
import type { ImageMetadata } from "astro";

export type Media =
  | { type: "image"; src: string; srcSet: string; sizes: string; width: number; height: number }
  | { type: "video"; src: string; width: number; height: number };

// Posts list their media as /media/<file>, which lives in src/media so pictures go through Astro's
// image pipeline and every file gets a hashed URL that can be cached forever
const images = import.meta.glob<ImageMetadata>("./media/*.{jpg,jpeg,png,webp,gif}", { eager: true, import: "default" });
const videos = import.meta.glob<string>("./media/*.{mp4,webm,mov}", { eager: true, query: "?url", import: "default" });

// Matches the media height in styles.css (28rem). On phones, pictures are the width of the post instead.
const MEDIA_HEIGHT = 448;
const PHONE_SIZE = "(max-width: 640px) calc(100vw - 88px)";

// Image widths to offer, from a small phone up to a wide picture on a 2x screen. Astro drops any
// wider than the original.
const WIDTHS = [480, 800, 1200, 1600, 2000];

export async function resolveMedia(path: string): Promise<Media> {
  const key = path.replace(/^\/media\//, "./media/");

  if (images[key]) {
    const image = images[key];
    const displayWidth = Math.round((MEDIA_HEIGHT * image.width) / image.height);
    const result = await getImage({ src: image, widths: WIDTHS, format: "webp" });

    return {
      type: "image",
      src: result.src,
      srcSet: result.srcSet.attribute,
      sizes: `${PHONE_SIZE}, ${displayWidth}px`,
      width: image.width,
      height: image.height,
    };
  }

  if (videos[key]) {
    return { type: "video", src: videos[key], ...videoSize(`src/media/${key.slice("./media/".length)}`) };
  }

  throw new Error(`Post media ${path} isn't in src/media`);
}

// A video's display size, read from its MP4 track header, so the page can reserve its space before
// any of the video loads
function videoSize(file: string) {
  const data = fs.readFileSync(file);

  function findTrackHeaders(start: number, end: number): Buffer[] {
    const found: Buffer[] = [];

    for (let offset = start; offset + 8 <= end; ) {
      const size = data.readUInt32BE(offset);
      const type = data.toString("latin1", offset + 4, offset + 8);
      const boxEnd = size === 1 ? offset + Number(data.readBigUInt64BE(offset + 8)) : size === 0 ? end : offset + size;
      const contentStart = offset + (size === 1 ? 16 : 8);

      if (type === "moov" || type === "trak") found.push(...findTrackHeaders(contentStart, boxEnd));
      if (type === "tkhd") found.push(data.subarray(contentStart, boxEnd));

      offset = boxEnd;
    }

    return found;
  }

  for (const tkhd of findTrackHeaders(0, data.length)) {
    // Width and height are the last 8 bytes, as 16.16 fixed point; audio tracks have zero
    const width = Math.round(tkhd.readUInt32BE(tkhd.length - 8) / 65536);
    const height = Math.round(tkhd.readUInt32BE(tkhd.length - 4) / 65536);
    if (width === 0 || height === 0) continue;

    // The transform matrix comes just before them; its first entry is 0 when the video is turned on its side
    const rotated = tkhd.readInt32BE(tkhd.length - 44) === 0;
    return rotated ? { width: height, height: width } : { width, height };
  }

  throw new Error(`Couldn't read the size of ${file}`);
}
